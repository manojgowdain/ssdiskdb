package ssdiskdb

import "time"

// setOptions is the options object of the server's write operations.
type setOptions struct {
	TTL     *int64 `json:"ttl,omitempty"`
	NX      bool   `json:"nx,omitempty"`
	XX      bool   `json:"xx,omitempty"`
	KeepTTL bool   `json:"keepTtl,omitempty"`
	Get     bool   `json:"get,omitempty"`
}

// SetOption changes how Client.Set and Client.SetGet write.
type SetOption interface {
	apply(*setOptions)
}

// TTLOption is the expiry of a written key or field; see TTL.
type TTLOption struct{ milliseconds int64 }

func (o TTLOption) apply(s *setOptions) { s.TTL = &o.milliseconds }

// TTL makes a written key or field expire after d, which has millisecond
// precision. Without it the key never expires, even if it had an expiry before.
func TTL(d time.Duration) TTLOption {
	return TTLOption{milliseconds: milliseconds(d)}
}

type setFlag func(*setOptions)

func (f setFlag) apply(s *setOptions) { f(s) }

// IfNotExists writes only if the key does not exist.
func IfNotExists() SetOption {
	return setFlag(func(s *setOptions) { s.NX = true })
}

// IfExists writes only if the key exists.
func IfExists() SetOption {
	return setFlag(func(s *setOptions) { s.XX = true })
}

// KeepTTL keeps the key's current expiry.
func KeepTTL() SetOption {
	return setFlag(func(s *setOptions) { s.KeepTTL = true })
}

func setOptionsOf(opts []SetOption) setOptions {
	var s setOptions
	for _, opt := range opts {
		opt.apply(&s)
	}
	return s
}

func ttlOptionsOf(opts []TTLOption) setOptions {
	var s setOptions
	for _, opt := range opts {
		opt.apply(&s)
	}
	return s
}

// milliseconds rounds a positive duration below one millisecond up, because 0
// would make the key expire at once.
func milliseconds(d time.Duration) int64 {
	if d > 0 && d < time.Millisecond {
		return 1
	}
	return d.Milliseconds()
}

// Operation is one write of Client.Batch or Client.Atomic.
type Operation struct{ fields map[string]any }

// SetOp stores a string key.
func SetOp(key string, value any, opts ...TTLOption) Operation {
	return Operation{withTTL(map[string]any{"type": "set", "key": key, "value": value}, opts)}
}

// SetKeepTTLOp stores a string key and keeps its expiry. Only for Client.Atomic.
func SetKeepTTLOp(key string, value any) Operation {
	return Operation{map[string]any{"type": "set", "key": key, "value": value, "keepTtl": true}}
}

// DeleteOp deletes a string key.
func DeleteOp(key string) Operation {
	return Operation{map[string]any{"type": "delete", "key": key}}
}

// IncrOp adds to an integer counter. Only for Client.Atomic.
func IncrOp(key string, by int64) Operation {
	return Operation{map[string]any{"type": "incr", "key": key, "by": by}}
}

// HSetOp stores a hash field. Only for Client.Atomic.
func HSetOp(key, field string, value any, opts ...TTLOption) Operation {
	return Operation{withTTL(map[string]any{"type": "hset", "key": key, "field": field, "value": value}, opts)}
}

// HDelOp deletes a hash field. Only for Client.Atomic.
func HDelOp(key, field string) Operation {
	return Operation{map[string]any{"type": "hdel", "key": key, "field": field}}
}

// HIncrOp adds to an integer hash field. Only for Client.Atomic.
func HIncrOp(key, field string, by int64) Operation {
	return Operation{map[string]any{"type": "hincrby", "key": key, "field": field, "by": by}}
}

func withTTL(fields map[string]any, opts []TTLOption) map[string]any {
	if ttl := ttlOptionsOf(opts).TTL; ttl != nil {
		fields["ttl"] = *ttl
	}
	return fields
}

func operationFields(operations []Operation) []any {
	fields := make([]any, len(operations))
	for i, operation := range operations {
		fields[i] = operation.fields
	}
	return fields
}

// Check is a condition of Client.Atomic.
type Check struct{ fields map[string]any }

// CheckEquals holds if the string key has exactly this value.
func CheckEquals(key string, value any) Check {
	return Check{map[string]any{"key": key, "equals": value}}
}

// CheckExists holds if the string key exists, or with false if it does not.
func CheckExists(key string, exists bool) Check {
	return Check{map[string]any{"key": key, "exists": exists}}
}

// CheckFieldEquals holds if the hash field has exactly this value.
func CheckFieldEquals(key, field string, value any) Check {
	return Check{map[string]any{"key": key, "field": field, "equals": value}}
}

// CheckFieldExists holds if the hash field exists, or with false if it does not.
func CheckFieldExists(key, field string, exists bool) Check {
	return Check{map[string]any{"key": key, "field": field, "exists": exists}}
}

// AtomicResult is the outcome of Client.Atomic.
type AtomicResult struct {
	// OK is false if a check failed; nothing was written then.
	OK bool
	// FailedCheck is the index of the first failed check if OK is false.
	FailedCheck int
	// Results has one entry per operation if OK is true.
	Results []any
}

// ScanKeysOptions selects keys for Client.ScanKeys and Client.ScanIter.
type ScanKeysOptions struct {
	// Cursor continues a scan; empty starts one.
	Cursor string `json:"cursor,omitempty"`
	// Match is a glob pattern with * and ?.
	Match string `json:"match,omitempty"`
	// Count is about how many keys to fetch per request, up to 10000. The
	// default is 100.
	Count int `json:"count,omitempty"`
	// Type selects one type: string, hash, zset, list, set, pf, geo, stream or
	// json.
	Type string `json:"type,omitempty"`
}

// ScanKeysResult is one page of keys.
type ScanKeysResult struct {
	// Cursor is for the next call; "0" means that the scan is complete.
	Cursor string
	Keys   []string
}

// ScanOptions selects string keys for Client.Scan.
type ScanOptions struct {
	Prefix string `json:"prefix,omitempty"`
	// Limit is the page size, up to 5000. The default is 100.
	Limit int `json:"limit,omitempty"`
	// Cursor continues a scan; empty starts one.
	Cursor string `json:"cursor,omitempty"`
}

// ScanResult is one page of string keys with their values.
type ScanResult struct {
	// Cursor is for the next call; empty after the last page.
	Cursor  string
	Entries []Entry
}

// Entry is a key with its value.
type Entry struct {
	Key   string
	Value any
}

// KeyPageOptions selects records for Client.GetAllKeysPage.
type KeyPageOptions struct {
	// Cursor continues a listing; empty starts one.
	Cursor string `json:"cursor,omitempty"`
	// Limit is the page size, up to 500. The default is 100.
	Limit int `json:"limit,omitempty"`
	// Search is text that the storage key contains, ignoring case.
	Search string `json:"search,omitempty"`
	// Type selects one type: string, hash, zset, list, set, exact-set,
	// geospatial, stream or json.
	Type string `json:"type,omitempty"`
}

// KeyPage is one page of stored records.
type KeyPage struct {
	// Cursor is for the next call; empty after the last page.
	Cursor  string
	Entries []KeyEntry
}

// KeyEntry is a stored record.
type KeyEntry struct {
	// Key is the storage key, which starts with the type: "s:name",
	// "h:hash:field" and so on.
	Key   string
	Value any
	// ExpiresAt is zero if the record does not expire.
	ExpiresAt time.Time
}

// ScoredMember is a sorted-set member with its score.
type ScoredMember struct {
	Member string
	Score  float64
}

// ScoreRange selects sorted-set members by score. Min and Max are numbers,
// "-inf" or "+inf", or start with "(" to exclude the bound itself, as in "(5".
// Empty means no bound.
type ScoreRange struct {
	Min, Max string
	// Offset skips this many matching members.
	Offset int
	// Count is the most members to return; 0 means all.
	Count int
}

// BitOperation is one operation of Client.BitField on a single bit.
type BitOperation struct {
	// Operation is GET, SET or INCRBY.
	Operation string `json:"operation"`
	Offset    int64  `json:"offset"`
	// Value is the bit to SET or the amount to INCRBY.
	Value int64 `json:"value"`
}

// GeoMember is a place in a geospatial key.
type GeoMember struct {
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
	Member    string  `json:"member"`
}

// StreamEntry is one entry of a stream.
type StreamEntry struct {
	ID     string
	Fields map[string]any
}

// RateLimitOptions configures Client.RateLimit: Limit requests per Period,
// at most Burst at once.
type RateLimitOptions struct {
	// Limit is the number of requests allowed per Period (at least 1).
	Limit int
	// Period is sent in whole milliseconds (at least 1 ms).
	Period time.Duration
	// Burst is the most requests allowed at once; 0 means Limit.
	Burst int
	// Cost is how many requests this call counts as; nil means 1, and 0
	// checks without counting.
	Cost *int
}

// rateLimitOptions is RateLimitOptions as the server takes it.
type rateLimitOptions struct {
	Limit  int   `json:"limit"`
	Period int64 `json:"period"`
	Burst  int   `json:"burst,omitempty"`
	Cost   *int  `json:"cost,omitempty"`
}

// RateLimitResult is the answer of Client.RateLimit.
type RateLimitResult struct {
	Allowed bool
	Limit   int
	// Remaining is how many requests would be allowed right now, after this call.
	Remaining int
	// RetryAfter is how long until this call would be allowed: 0 when it was,
	// and -1 ns when Cost is above Burst, so it never can be.
	RetryAfter time.Duration
	// ResetAfter is how long until the bucket is full again.
	ResetAfter time.Duration
}

// rateLimitAnswer is the server's rateLimit result; times in milliseconds.
type rateLimitAnswer struct {
	Allowed    bool  `json:"allowed"`
	Limit      int   `json:"limit"`
	Remaining  int   `json:"remaining"`
	RetryAfter int64 `json:"retryAfter"`
	ResetAfter int64 `json:"resetAfter"`
}
