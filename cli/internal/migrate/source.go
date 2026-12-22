// Package migrate copies Redis data into SSDiskDB, verifies the copy and
// reports which Redis commands an application uses. Port of
// legacy/node-0.x/core/migrate/redis.ts.
//
// Supported Redis types: string, hash, list, set, zset. Anything else
// (streams, module types such as ReJSON-RL, ...) is never dropped silently:
// it is reported as unsupported with its key.
//
// Consistency: the source is read with SCAN while it may still be changing,
// so a migration is not a point-in-time snapshot. Stop writes to the source
// (or accept that later changes are not copied) and run verification after.
//
// TTLs: the source's remaining TTL becomes an absolute expiry time when the
// key is read and is re-applied when it is written, so keys expire at the
// same moment (within the read-to-write delay). A key that expires during
// migration is counted as expired, not as failed.
package migrate

import (
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/manojgowdain/ssdiskdb/cli/internal/resp"
)

var supportedTypes = map[string]bool{"string": true, "hash": true, "list": true, "set": true, "zset": true}

// Printable is a key as people read it: UTF-8 text, or base64:… for binary keys.
func Printable(key []byte) string {
	if utf8.Valid(key) {
		return string(key)
	}
	return "base64:" + base64.StdEncoding.EncodeToString(key)
}

// utf8Name is a key, field or member as text; binary ones cannot be stored.
func utf8Name(value []byte, what string) (string, error) {
	if !utf8.Valid(value) {
		return "", fmt.Errorf("binary (non UTF-8) %s is not supported by SSDiskDB", what)
	}
	return string(value), nil
}

func parseScore(reply any) (float64, error) {
	text := strings.ToLower(resp.Text(reply))
	var v float64
	switch text {
	case "inf", "+inf":
		v = math.Inf(1)
	case "-inf":
		v = math.Inf(-1)
	default:
		var err error
		if v, err = strconv.ParseFloat(text, 64); err != nil {
			v = math.NaN()
		}
	}
	if math.IsInf(v, 0) || math.IsNaN(v) {
		return 0, fmt.Errorf("sorted-set score %s is not finite; SSDiskDB scores must be finite numbers", text)
	}
	return v, nil
}

// Source reads keys and values from a Redis server.
type Source struct{ Client *resp.Client }

// Description is the source URL without its password.
func (s *Source) Description() string { return resp.Redact(s.Client.URL) }

// Scan runs one SCAN step.
func (s *Source) Scan(cursor, match string, count int) (string, [][]byte, error) {
	args := []any{"SCAN", cursor, "COUNT", count}
	if match != "" {
		args = append(args, "MATCH", match)
	}
	reply, err := s.Client.Call(args...)
	if err != nil {
		return "", nil, err
	}
	a := resp.Array(reply)
	if len(a) != 2 {
		return "", nil, errors.New("unexpected SCAN reply")
	}
	var keys [][]byte
	for _, k := range resp.Array(a[1]) {
		keys = append(keys, resp.Bytes(k))
	}
	return resp.Text(a[0]), keys, nil
}

// Meta is a key's type and remaining TTL in milliseconds (-1 none, -2 gone).
type Meta struct {
	Type string
	PTTL int64
}

// TypesAndTTLs pipelines TYPE and PTTL for keys.
func (s *Source) TypesAndTTLs(keys [][]byte) ([]Meta, error) {
	var cmds [][]any
	for _, k := range keys {
		cmds = append(cmds, []any{"TYPE", k}, []any{"PTTL", k})
	}
	replies, err := s.Client.Pipeline(cmds)
	if err != nil {
		return nil, err
	}
	out := make([]Meta, len(keys))
	for i := range keys {
		for _, r := range replies[i*2 : i*2+2] {
			if e, ok := r.(*resp.Error); ok {
				return nil, e
			}
		}
		out[i] = Meta{Type: resp.Text(replies[i*2]), PTTL: resp.Int(replies[i*2+1])}
	}
	return out, nil
}

// ReadString is GET; ok is false when the key is gone.
func (s *Source) ReadString(key []byte) ([]byte, bool, error) {
	reply, err := s.Client.Call("GET", key)
	if err != nil || reply == nil {
		return nil, false, err
	}
	return resp.Bytes(reply), true, nil
}

func (s *Source) scanCollection(command string, key []byte) ([][]byte, error) {
	var items [][]byte
	cursor := "0"
	for {
		reply, err := s.Client.Call(command, key, cursor, "COUNT", 1000)
		if err != nil {
			return nil, err
		}
		a := resp.Array(reply)
		if len(a) != 2 {
			return nil, fmt.Errorf("unexpected %s reply", command)
		}
		cursor = resp.Text(a[0])
		for _, item := range resp.Array(a[1]) {
			items = append(items, resp.Bytes(item))
		}
		if cursor == "0" {
			return items, nil
		}
	}
}

// Field is a hash field or a sorted-set member with its value or score.
type Field struct {
	Name  []byte
	Value []byte
	Score float64
}

// ReadHash is HSCAN, deduplicated (HSCAN may repeat fields).
func (s *Source) ReadHash(key []byte) ([]Field, error) {
	flat, err := s.scanCollection("HSCAN", key)
	if err != nil {
		return nil, err
	}
	seen := map[string]int{}
	var out []Field
	for i := 0; i+1 < len(flat); i += 2 {
		if j, ok := seen[string(flat[i])]; ok {
			out[j].Value = flat[i+1]
			continue
		}
		seen[string(flat[i])] = len(out)
		out = append(out, Field{Name: flat[i], Value: flat[i+1]})
	}
	return out, nil
}

// ReadSet is SSCAN, deduplicated.
func (s *Source) ReadSet(key []byte) ([][]byte, error) {
	members, err := s.scanCollection("SSCAN", key)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out [][]byte
	for _, m := range members {
		if !seen[string(m)] {
			seen[string(m)] = true
			out = append(out, m)
		}
	}
	return out, nil
}

// ReadList is LRANGE in pages of 1000.
func (s *Source) ReadList(key []byte) ([][]byte, error) {
	const page = 1000
	var items [][]byte
	for start := 0; ; start += page {
		reply, err := s.Client.Call("LRANGE", key, start, start+page-1)
		if err != nil {
			return nil, err
		}
		a := resp.Array(reply)
		for _, item := range a {
			items = append(items, resp.Bytes(item))
		}
		if len(a) < page {
			return items, nil
		}
	}
}

// ReadZset is ZRANGE … WITHSCORES in pages of 1000.
func (s *Source) ReadZset(key []byte) ([]Field, error) {
	const page = 1000
	var out []Field
	for start := 0; ; start += page {
		reply, err := s.Client.Call("ZRANGE", key, start, start+page-1, "WITHSCORES")
		if err != nil {
			return nil, err
		}
		a := resp.Array(reply)
		for i := 0; i+1 < len(a); i += 2 {
			score, err := parseScore(a[i+1])
			if err != nil {
				return nil, err
			}
			out = append(out, Field{Name: resp.Bytes(a[i]), Score: score})
		}
		if len(a) < page*2 {
			return out, nil
		}
	}
}

// CommandUsage is one command from INFO commandstats.
type CommandUsage struct {
	Command   string `json:"command"`
	Calls     int64  `json:"calls"`
	Supported bool   `json:"supported"`
}

// CommandReport is the result of `ssdiskdb migrate commands`.
type CommandReport struct {
	Source      string         `json:"source"`
	Commands    []CommandUsage `json:"commands"`
	Unsupported []CommandUsage `json:"unsupported"`
	Note        string         `json:"note"`
}

// AnalyzeCommands reads INFO commandstats (commands and call counts since
// the source's last restart or CONFIG RESETSTAT) and marks which ones
// SSDiskDB's RESP listener implements. Commands that only administer Redis
// itself (SLOWLOG, ...) also show as unsupported; they matter only if the
// application sends them.
func AnalyzeCommands(s *Source) (CommandReport, error) {
	reply, err := s.Client.Call("INFO", "commandstats")
	if err != nil {
		return CommandReport{}, err
	}
	usage := map[string]int64{}
	for line := range strings.SplitSeq(resp.Text(reply), "\n") {
		line = strings.TrimRight(line, "\r")
		rest, ok := strings.CutPrefix(line, "cmdstat_")
		if !ok {
			continue
		}
		name, stats, ok := strings.Cut(rest, ":")
		calls, found := strings.CutPrefix(stats, "calls=")
		if !ok || !found {
			continue
		}
		calls, _, _ = strings.Cut(calls, ",")
		n, err := strconv.ParseInt(calls, 10, 64)
		if err != nil {
			continue
		}
		name, _, _ = strings.Cut(name, "|")
		usage[strings.ToUpper(name)] += n
	}
	if len(usage) == 0 {
		return CommandReport{}, errors.New("the source returned no INFO commandstats: it may not be Redis, or its statistics were just reset (run your workload first)")
	}
	report := CommandReport{Source: s.Description(), Commands: []CommandUsage{}, Unsupported: []CommandUsage{},
		Note: "Counts come from the source's INFO commandstats since its last restart. Run your application's normal workload first."}
	for name, calls := range usage {
		report.Commands = append(report.Commands, CommandUsage{Command: name, Calls: calls, Supported: SupportedCommand(name)})
	}
	sort.Slice(report.Commands, func(i, j int) bool {
		a, b := report.Commands[i], report.Commands[j]
		if a.Calls != b.Calls {
			return a.Calls > b.Calls
		}
		return a.Command < b.Command
	})
	for _, c := range report.Commands {
		if !c.Supported {
			report.Unsupported = append(report.Unsupported, c)
		}
	}
	return report, nil
}

// commands is the Rust engine's RESP command table (COMMANDS in
// engine/crates/ssdb-server/src/resp/data_commands.rs; a test keeps them equal).
const commands = "APPEND AUTH BITCOUNT BITOP BLMOVE BLPOP BRPOP BRPOPLPUSH BZPOPMAX BZPOPMIN CLIENT COMMAND CONFIG COPY DBSIZE DECR DECRBY DEL DISCARD ECHO EXEC EXISTS EXPIRE EXPIREAT EXPIRETIME FLUSHALL FLUSHDB GEOADD GEODIST GEOPOS GEOSEARCH GET GETBIT GETDEL GETEX GETRANGE GETSET HDEL HELLO HEXISTS HGET HGETALL HINCRBY HINCRBYFLOAT HKEYS HLEN HMGET HMSET HRANDFIELD HSCAN HSET HSETNX HSTRLEN HVALS INCR INCRBY INCRBYFLOAT INFO JSON.DEL JSON.GET JSON.SET KEYS LINDEX LINSERT LLEN LMOVE LPOP LPOS LPUSH LPUSHX LRANGE LREM LSET LTRIM MGET MSET MSETNX MULTI PERSIST PEXPIRE PEXPIREAT PEXPIRETIME PFADD PFCOUNT PFMERGE PING PSETEX PSUBSCRIBE PTTL PUBLISH PUBSUB PUNSUBSCRIBE QUIT RANDOMKEY RENAME RENAMENX RESET RPOP RPOPLPUSH RPUSH RPUSHX SADD SCAN SCARD SDIFF SDIFFSTORE SELECT SET SETBIT SETEX SETNX SETRANGE SINTER SINTERCARD SINTERSTORE SISMEMBER SMEMBERS SMISMEMBER SMOVE SPOP SRANDMEMBER SREM SSCAN STRLEN SUBSCRIBE SUNION SUNIONSTORE TIME TOUCH TTL TYPE UNLINK UNSUBSCRIBE UNWATCH WATCH XACK XADD XAUTOCLAIM XCLAIM XDEL XGROUP XINFO XLEN XPENDING XRANGE XREAD XREADGROUP XREVRANGE XTRIM ZADD ZCARD ZCOUNT ZDIFF ZDIFFSTORE ZINCRBY ZINTER ZINTERSTORE ZLEXCOUNT ZMSCORE ZPOPMAX ZPOPMIN ZRANDMEMBER ZRANGE ZRANGEBYLEX ZRANGEBYSCORE ZRANK ZREM ZREMRANGEBYLEX ZREMRANGEBYRANK ZREMRANGEBYSCORE ZREVRANGE ZREVRANGEBYSCORE ZREVRANK ZSCAN ZSCORE ZUNION ZUNIONSTORE"

var supportedCommands = func() map[string]bool {
	m := map[string]bool{}
	for c := range strings.FieldsSeq(commands) {
		m[c] = true
	}
	return m
}()

// SupportedCommand reports whether the engine's RESP listener implements name.
func SupportedCommand(name string) bool { return supportedCommands[strings.ToUpper(name)] }
