package migrate

import (
	"bytes"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"sync"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/resp"
)

// Options tune a migration.
type Options struct {
	Match          string // only keys matching this glob (SCAN MATCH)
	BatchSize      int    // keys per SCAN batch (default 500)
	DryRun         bool   // read and classify everything, write nothing
	OnConflict     string // skip (default), overwrite or fail
	Retries        int    // attempts per key after the first failure (default 3); -1 means 0
	Concurrency    int    // keys migrated in parallel (default 8)
	MaxReportItems int    // most items listed per report section (counts stay exact; default 1000)
	OnProgress     func(Totals)
}

// Totals are the migration counters.
type Totals struct {
	Scanned         int `json:"scanned"`
	Migrated        int `json:"migrated"`
	SkippedExisting int `json:"skippedExisting"`
	Expired         int `json:"expired"`
	Vanished        int `json:"vanished"`
	Failed          int `json:"failed"`
	Unsupported     int `json:"unsupported"`
}

// KeyType is a key with its Redis type.
type KeyType struct {
	Key  string `json:"key"`
	Type string `json:"type"`
}

// Failure is a key that could not be copied.
type Failure struct {
	Key      string `json:"key"`
	Type     string `json:"type,omitempty"`
	Error    string `json:"error"`
	Attempts int    `json:"attempts"`
}

// Report is the result of a migration (same fields as 0.5's JSON report).
type Report struct {
	Source          string         `json:"source"`
	Target          string         `json:"target"`
	DryRun          bool           `json:"dryRun"`
	OnConflict      string         `json:"onConflict"`
	StartedAt       string         `json:"startedAt"`
	FinishedAt      string         `json:"finishedAt"`
	DurationMs      int64          `json:"durationMs"`
	Totals          Totals         `json:"totals"`
	ByType          map[string]int `json:"byType"`
	Unsupported     []KeyType      `json:"unsupported"`
	Failed          []Failure      `json:"failed"`
	SkippedExisting []string       `json:"skippedExisting"`
	Aborted         bool           `json:"aborted"`
}

type abort struct{ msg string }

func (a *abort) Error() string { return a.msg }

var permanent = regexp.MustCompile(`not supported by SSDiskDB|not finite|WRONGTYPE`)

// sleep is replaced in tests.
var sleep = time.Sleep

func iso(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// Migrate copies every supported key from source to target.
func Migrate(source *Source, target Target, o Options) (*Report, error) {
	if o.BatchSize == 0 {
		o.BatchSize = 500
	}
	if o.BatchSize < 1 || o.BatchSize > 10000 {
		return nil, errors.New("batch size must be an integer from 1 to 10000")
	}
	switch {
	case o.Retries == 0:
		o.Retries = 3
	case o.Retries < 0:
		o.Retries = 0
	}
	if o.Retries > 20 {
		return nil, errors.New("retries must be an integer from 0 to 20")
	}
	if o.OnConflict == "" {
		o.OnConflict = "skip"
	}
	if o.OnConflict != "skip" && o.OnConflict != "overwrite" && o.OnConflict != "fail" {
		return nil, errors.New("on-conflict must be skip, overwrite or fail")
	}
	if o.Concurrency <= 0 {
		o.Concurrency = 8
	}
	if o.MaxReportItems <= 0 {
		o.MaxReportItems = 1000
	}
	started := time.Now()
	r := &Report{Source: source.Description(), Target: target.Description(), DryRun: o.DryRun, OnConflict: o.OnConflict,
		StartedAt: iso(started), ByType: map[string]int{}, Unsupported: []KeyType{}, Failed: []Failure{}, SkippedExisting: []string{}}
	var mu sync.Mutex
	add := func(fn func()) { mu.Lock(); fn(); mu.Unlock() }

	migrateKey := func(raw []byte, m Meta) error {
		shown := Printable(raw)
		if m.PTTL == -2 || m.Type == "none" {
			add(func() { r.Totals.Vanished++ })
			return nil
		}
		if !supportedTypes[m.Type] {
			add(func() {
				r.Totals.Unsupported++
				if len(r.Unsupported) < o.MaxReportItems {
					r.Unsupported = append(r.Unsupported, KeyType{shown, m.Type})
				}
			})
			return nil
		}
		var expiresAt time.Time
		if m.PTTL > 0 {
			expiresAt = time.Now().Add(time.Duration(m.PTTL) * time.Millisecond)
		}
		for attempts := 1; ; attempts++ {
			err := func() error {
				key, err := utf8Name(raw, "key")
				if err != nil {
					return err
				}
				exists, err := target.Exists(key)
				if err != nil {
					return err
				}
				if exists {
					if o.OnConflict == "fail" {
						return &abort{fmt.Sprintf("Key %s already exists in the target (onConflict: fail)", shown)}
					}
					if o.OnConflict == "skip" {
						add(func() {
							r.Totals.SkippedExisting++
							if len(r.SkippedExisting) < o.MaxReportItems {
								r.SkippedExisting = append(r.SkippedExisting, shown)
							}
						})
						return nil
					}
				}
				value, ok, err := readValue(source, raw, m.Type)
				if err != nil {
					return err
				}
				if !ok {
					add(func() { r.Totals.Vanished++ })
					return nil
				}
				var ttl int64
				if !expiresAt.IsZero() {
					if ttl = time.Until(expiresAt).Milliseconds(); ttl <= 0 {
						add(func() { r.Totals.Expired++ })
						return nil
					}
				}
				if !o.DryRun {
					if o.OnConflict == "overwrite" && exists {
						if err := target.Delete(key); err != nil {
							return err
						}
					}
					if err := value.write(target, key, ttl); err != nil {
						return err
					}
				}
				add(func() { r.Totals.Migrated++; r.ByType[m.Type]++ })
				return nil
			}()
			if err == nil {
				return nil
			}
			var a *abort
			if errors.As(err, &a) {
				return err
			}
			if permanent.MatchString(err.Error()) || attempts > o.Retries {
				add(func() {
					r.Totals.Failed++
					if len(r.Failed) < o.MaxReportItems {
						r.Failed = append(r.Failed, Failure{Key: shown, Type: m.Type, Error: err.Error(), Attempts: attempts})
					}
				})
				return nil
			}
			sleep(time.Duration(100<<(attempts-1)) * time.Millisecond)
			_ = source.Client.EnsureConnected()
		}
	}

	err := func() error {
		cursor := "0"
		for {
			var keys [][]byte
			if err := withRetries(o.Retries, source, func() (err error) {
				var next string
				next, keys, err = source.Scan(cursor, o.Match, o.BatchSize)
				if err == nil {
					cursor = next
				}
				return err
			}); err != nil {
				return err
			}
			if len(keys) > 0 {
				r.Totals.Scanned += len(keys)
				var meta []Meta
				if err := withRetries(o.Retries, source, func() (err error) { meta, err = source.TypesAndTTLs(keys); return err }); err != nil {
					return err
				}
				if err := pool(len(keys), o.Concurrency, func(i int) error { return migrateKey(keys[i], meta[i]) }); err != nil {
					return err
				}
				if o.OnProgress != nil {
					o.OnProgress(r.Totals)
				}
			}
			if cursor == "0" {
				return nil
			}
		}
	}()
	var a *abort
	if errors.As(err, &a) {
		r.Aborted = true
		r.Failed = append(r.Failed, Failure{Error: a.msg, Attempts: 1})
	} else if err != nil {
		return nil, err
	}
	finished := time.Now()
	r.FinishedAt, r.DurationMs = iso(finished), finished.Sub(started).Milliseconds()
	return r, nil
}

// pool runs fn(0..n-1) with at most limit at once; the first error stops new work.
func pool(n, limit int, fn func(i int) error) error {
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	next := 0
	worker := func() {
		defer wg.Done()
		for {
			mu.Lock()
			if first != nil || next >= n {
				mu.Unlock()
				return
			}
			i := next
			next++
			mu.Unlock()
			if err := fn(i); err != nil {
				mu.Lock()
				if first == nil {
					first = err
				}
				mu.Unlock()
			}
		}
	}
	for w := 0; w < limit && w < n; w++ {
		wg.Add(1)
		go worker()
	}
	wg.Wait()
	return first
}

func withRetries(retries int, source *Source, run func() error) error {
	for attempt := 0; ; attempt++ {
		err := run()
		if err == nil || attempt >= retries {
			return err
		}
		sleep(time.Duration(100<<attempt) * time.Millisecond)
		_ = source.Client.EnsureConnected()
	}
}

type value struct {
	typ    string
	str    []byte
	fields []Field
	items  [][]byte
}

func (v value) write(t Target, key string, ttl int64) error {
	switch v.typ {
	case "string":
		return t.WriteString(key, v.str, ttl)
	case "hash":
		return t.WriteHash(key, v.fields, ttl)
	case "list":
		return t.WriteList(key, v.items, ttl)
	case "set":
		return t.WriteSet(key, v.items, ttl)
	}
	return t.WriteZset(key, v.fields, ttl)
}

// readValue reads a key; ok is false when it vanished (or is empty).
func readValue(s *Source, key []byte, typ string) (value, bool, error) {
	v := value{typ: typ}
	var err error
	switch typ {
	case "string":
		var ok bool
		v.str, ok, err = s.ReadString(key)
		return v, ok, err
	case "hash":
		v.fields, err = s.ReadHash(key)
		if err == nil {
			for _, f := range v.fields {
				if _, err = utf8Name(f.Name, "hash field"); err != nil {
					break
				}
			}
		}
		return v, len(v.fields) > 0, err
	case "list":
		v.items, err = s.ReadList(key)
		return v, len(v.items) > 0, err
	case "set":
		v.items, err = s.ReadSet(key)
		return v, len(v.items) > 0, err
	}
	v.fields, err = s.ReadZset(key)
	if err == nil {
		for _, f := range v.fields {
			if _, err = utf8Name(f.Name, "sorted-set member"); err != nil {
				break
			}
		}
	}
	return v, len(v.fields) > 0, err
}

// VerifyOptions tune a verification.
type VerifyOptions struct {
	Match          string
	BatchSize      int
	TTLToleranceMs int64 // largest allowed difference between expiry times (default 5000); -1 means 0
	MaxReportItems int
}

// VerifyReport compares every supported source key with the target.
type VerifyReport struct {
	Source        string         `json:"source"`
	Target        string         `json:"target"`
	OK            bool           `json:"ok"`
	SourceKeys    int            `json:"sourceKeys"`
	TargetKeys    int64          `json:"targetKeys"`
	Checked       int            `json:"checked"`
	Matched       int            `json:"matched"`
	Missing       []string       `json:"missing"`
	TypeMismatch  []jsonType     `json:"typeMismatch"`
	ValueMismatch []jsonValue    `json:"valueMismatch"`
	TTLMismatch   []jsonTTL      `json:"ttlMismatch"`
	Unsupported   []KeyType      `json:"unsupported"`
	Counts        map[string]int `json:"counts"`
}

type jsonType struct {
	Key    string `json:"key"`
	Source string `json:"source"`
	Target string `json:"target"`
}
type jsonValue struct {
	Key    string `json:"key"`
	Type   string `json:"type"`
	Detail string `json:"detail"`
}
type jsonTTL struct {
	Key         string `json:"key"`
	SourceTTLMs int64  `json:"sourceTtlMs"`
	TargetTTLMs int64  `json:"targetTtlMs"`
}

// Verify compares presence, type, content and expiry of every key.
func Verify(source *Source, target Target, o VerifyOptions) (*VerifyReport, error) {
	if o.BatchSize <= 0 {
		o.BatchSize = 500
	}
	switch {
	case o.TTLToleranceMs == 0:
		o.TTLToleranceMs = 5000
	case o.TTLToleranceMs < 0:
		o.TTLToleranceMs = 0
	}
	if o.MaxReportItems <= 0 {
		o.MaxReportItems = 1000
	}
	r := &VerifyReport{Source: source.Description(), Target: target.Description(), Missing: []string{}, TypeMismatch: []jsonType{},
		ValueMismatch: []jsonValue{}, TTLMismatch: []jsonTTL{}, Unsupported: []KeyType{},
		Counts: map[string]int{"missing": 0, "typeMismatch": 0, "valueMismatch": 0, "ttlMismatch": 0, "unsupported": 0}}
	room := func(n int) bool { return n < o.MaxReportItems }
	cursor := "0"
	for {
		next, keys, err := source.Scan(cursor, o.Match, o.BatchSize)
		if err != nil {
			return nil, err
		}
		cursor = next
		if len(keys) > 0 {
			meta, err := source.TypesAndTTLs(keys)
			if err != nil {
				return nil, err
			}
			for i, raw := range keys {
				m := meta[i]
				if m.Type == "none" {
					continue
				}
				r.SourceKeys++
				shown := Printable(raw)
				if !supportedTypes[m.Type] {
					r.Counts["unsupported"]++
					if room(len(r.Unsupported)) {
						r.Unsupported = append(r.Unsupported, KeyType{shown, m.Type})
					}
					continue
				}
				missing := func() {
					r.Counts["missing"]++
					if room(len(r.Missing)) {
						r.Missing = append(r.Missing, shown)
					}
				}
				key, err := utf8Name(raw, "key")
				if err != nil {
					missing()
					continue
				}
				r.Checked++
				targetType, err := target.Type(key)
				if err != nil {
					return nil, err
				}
				if targetType == "none" {
					missing()
					continue
				}
				if targetType != m.Type {
					r.Counts["typeMismatch"]++
					if room(len(r.TypeMismatch)) {
						r.TypeMismatch = append(r.TypeMismatch, jsonType{shown, m.Type, targetType})
					}
					continue
				}
				detail, err := compareValue(source, target, raw, key, m.Type)
				if err != nil {
					return nil, err
				}
				if detail != "" {
					r.Counts["valueMismatch"]++
					if room(len(r.ValueMismatch)) {
						r.ValueMismatch = append(r.ValueMismatch, jsonValue{shown, m.Type, detail})
					}
					continue
				}
				targetTTL, err := target.PTTL(key)
				if err != nil {
					return nil, err
				}
				sourceHas, targetHas := m.PTTL > 0, targetTTL > 0
				diff := m.PTTL - targetTTL
				if diff < 0 {
					diff = -diff
				}
				if sourceHas != targetHas || (sourceHas && diff > o.TTLToleranceMs) {
					r.Counts["ttlMismatch"]++
					if room(len(r.TTLMismatch)) {
						r.TTLMismatch = append(r.TTLMismatch, jsonTTL{shown, m.PTTL, targetTTL})
					}
					continue
				}
				r.Matched++
			}
		}
		if cursor == "0" {
			break
		}
	}
	n, err := target.Count()
	if err != nil {
		return nil, err
	}
	r.TargetKeys = n
	c := r.Counts
	r.OK = c["missing"]+c["typeMismatch"]+c["valueMismatch"]+c["ttlMismatch"] == 0
	return r, nil
}

func sortedBytes(items [][]byte) [][]byte {
	out := append([][]byte(nil), items...)
	sort.Slice(out, func(i, j int) bool { return bytes.Compare(out[i], out[j]) < 0 })
	return out
}

func sameBytes(a, b [][]byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !bytes.Equal(a[i], b[i]) {
			return false
		}
	}
	return true
}

func compareValue(s *Source, t Target, raw []byte, key, typ string) (string, error) {
	switch typ {
	case "string":
		a, okA, err := s.ReadString(raw)
		if err != nil {
			return "", err
		}
		b, okB, err := t.ReadString(key)
		if err != nil {
			return "", err
		}
		if okA && okB && bytes.Equal(a, b) {
			return "", nil
		}
		return "string value differs", nil
	case "hash":
		a, err := s.ReadHash(raw)
		if err != nil {
			return "", err
		}
		b, err := t.ReadHash(key)
		if err != nil {
			return "", err
		}
		if len(a) != len(b) {
			return fmt.Sprintf("hash has %d fields in the target, %d in the source", len(b), len(a)), nil
		}
		for _, f := range a {
			if other, ok := b[string(f.Name)]; !ok || !bytes.Equal(other, f.Value) {
				return fmt.Sprintf("field %s differs", f.Name), nil
			}
		}
		return "", nil
	case "list":
		a, err := s.ReadList(raw)
		if err != nil {
			return "", err
		}
		b, err := t.ReadList(key)
		if err != nil {
			return "", err
		}
		if sameBytes(a, b) {
			return "", nil
		}
		return "list items or order differ", nil
	case "set":
		a, err := s.ReadSet(raw)
		if err != nil {
			return "", err
		}
		b, err := t.ReadSet(key)
		if err != nil {
			return "", err
		}
		if sameBytes(sortedBytes(a), sortedBytes(b)) {
			return "", nil
		}
		return "set members differ", nil
	}
	a, err := s.ReadZset(raw)
	if err != nil {
		return "", err
	}
	b, err := t.ReadZset(key)
	if err != nil {
		return "", err
	}
	if len(a) != len(b) {
		return fmt.Sprintf("sorted set has %d members in the target, %d in the source", len(b), len(a)), nil
	}
	for _, f := range a {
		if score, ok := b[string(f.Name)]; !ok || score != f.Score {
			return fmt.Sprintf("member %s score differs", f.Name), nil
		}
	}
	return "", nil
}

// Redact is the URL without its password, for the CLI.
var Redact = resp.Redact
