package ssdiskdb

import (
	"context"
	"errors"
	"time"
)

// NoExpiry is what Client.TTL returns for a key that never expires.
const NoExpiry time.Duration = -1

// Stats returns counters and latencies of the whole server, not only of this
// namespace.
func (c *Client) Stats(ctx context.Context) (map[string]any, error) {
	return queryObject(ctx, c, "stats")
}

// ---- Strings and keys ----

// Get returns the value of a string key, or ErrNotFound.
func (c *Client) Get(ctx context.Context, key string) (any, error) {
	return queryValue(ctx, c, read, "get", key)
}

// GetAs is Client.Get followed by Decode.
func GetAs[T any](ctx context.Context, c *Client, key string) (T, error) {
	value, err := c.Get(ctx, key)
	if err != nil {
		var zero T
		return zero, err
	}
	return Decode[T](value)
}

// Set stores a value under a string key. It returns false if IfNotExists or
// IfExists stopped the write.
func (c *Client) Set(ctx context.Context, key string, value any, opts ...SetOption) (bool, error) {
	return writeFlag(ctx, c, "set", key, value, setOptionsOf(opts))
}

// SetGet is Set, but returns the previous value and whether there was one.
func (c *Client) SetGet(ctx context.Context, key string, value any, opts ...SetOption) (previous any, existed bool, err error) {
	options := setOptionsOf(opts)
	options.Get = true
	return found(queryValue(ctx, c, write, "set", key, value, options))
}

// SetNX stores a value only if the string key does not exist.
func (c *Client) SetNX(ctx context.Context, key string, value any, opts ...TTLOption) (bool, error) {
	return writeFlag(ctx, c, "setnx", key, value, ttlOptionsOf(opts))
}

// GetSet stores a value and returns the previous one and whether there was one.
func (c *Client) GetSet(ctx context.Context, key string, value any, opts ...TTLOption) (previous any, existed bool, err error) {
	return found(queryValue(ctx, c, write, "getset", key, value, ttlOptionsOf(opts)))
}

// found turns ErrNotFound into false, for writes that happened either way.
func found(value any, err error) (any, bool, error) {
	if errors.Is(err, ErrNotFound) {
		return nil, false, nil
	}
	return value, err == nil, err
}

// Append appends to a string value and returns its new length in UTF-8 bytes.
func (c *Client) Append(ctx context.Context, key, suffix string) (int64, error) {
	return query[int64](ctx, c, write, "append", key, suffix)
}

// StrLen returns the length of a string value in UTF-8 bytes, 0 if it is missing.
func (c *Client) StrLen(ctx context.Context, key string) (int64, error) {
	return query[int64](ctx, c, read, "strlen", key)
}

// Del deletes a key of any type and reports whether it existed.
func (c *Client) Del(ctx context.Context, key string) (bool, error) {
	return writeFlag(ctx, c, "del", key)
}

// DelType deletes only one type of a key: string, hash, zset, list, set, pf,
// geo, stream or json.
func (c *Client) DelType(ctx context.Context, key, keyType string) (bool, error) {
	return writeFlag(ctx, c, "del", key, map[string]any{"type": keyType})
}

// Unlink is the same as Del.
func (c *Client) Unlink(ctx context.Context, key string) (bool, error) {
	return writeFlag(ctx, c, "unlink", key)
}

// Exists reports whether a key exists as any type.
func (c *Client) Exists(ctx context.Context, key string) (bool, error) {
	return query[bool](ctx, c, read, "exists", key)
}

// Expire makes a key of any type expire after d. It returns false if the key
// does not exist.
func (c *Client) Expire(ctx context.Context, key string, d time.Duration) (bool, error) {
	return query[bool](ctx, c, write, "expire", key, milliseconds(d))
}

// PExpire is the same as Expire.
func (c *Client) PExpire(ctx context.Context, key string, d time.Duration) (bool, error) {
	return query[bool](ctx, c, write, "pexpire", key, milliseconds(d))
}

// ExpireAt makes a key expire at a time.
func (c *Client) ExpireAt(ctx context.Context, key string, at time.Time) (bool, error) {
	return query[bool](ctx, c, write, "expireat", key, at.UnixMilli())
}

// TTL returns the time until a key expires, NoExpiry if it never does, or
// ErrNotFound.
func (c *Client) TTL(ctx context.Context, key string) (time.Duration, error) {
	return c.remaining(ctx, "ttl", key)
}

// PTTL is the same as TTL.
func (c *Client) PTTL(ctx context.Context, key string) (time.Duration, error) {
	return c.remaining(ctx, "pttl", key)
}

func (c *Client) remaining(ctx context.Context, action, key string) (time.Duration, error) {
	left, err := query[int64](ctx, c, read, action, key)
	switch {
	case err != nil:
		return 0, err
	case left == -2:
		return 0, ErrNotFound
	case left == -1:
		return NoExpiry, nil
	}
	return time.Duration(left) * time.Millisecond, nil
}

// Persist removes a key's expiry and reports whether it had one.
func (c *Client) Persist(ctx context.Context, key string) (bool, error) {
	return query[bool](ctx, c, write, "persist", key)
}

// Type returns a key's type (see DelType for the names), or "none".
func (c *Client) Type(ctx context.Context, key string) (string, error) {
	return query[string](ctx, c, read, "type", key)
}

// Rename renames a key and replaces newKey. A missing key is an OperationError.
func (c *Client) Rename(ctx context.Context, key, newKey string) error {
	return run(ctx, c, "rename", key, newKey)
}

// RenameNX renames a key unless newKey exists.
func (c *Client) RenameNX(ctx context.Context, key, newKey string) (bool, error) {
	return query[bool](ctx, c, write, "renamenx", key, newKey)
}

// Keys returns every key matching a glob pattern with * and ?. For many keys
// prefer ScanIter.
func (c *Client) Keys(ctx context.Context, pattern string) ([]string, error) {
	return query[[]string](ctx, c, read, "keys", pattern)
}

// ScanKeys returns one page of keys. See ScanIter.
func (c *Client) ScanKeys(ctx context.Context, options ScanKeysOptions) (ScanKeysResult, error) {
	if options.Count == 0 {
		options.Count = 100
	}
	return query[ScanKeysResult](ctx, c, read, "scanKeys", options)
}

// ScanIter iterates over keys. Keys created or deleted meanwhile may or may not
// appear, and a key that exists as two types appears twice.
//
//	it := db.ScanIter(ssdiskdb.ScanKeysOptions{Match: "user:*"})
//	for it.Next(ctx) {
//		fmt.Println(it.Key())
//	}
//	if err := it.Err(); err != nil {
//		return err
//	}
func (c *Client) ScanIter(options ScanKeysOptions) *KeyIterator {
	return &KeyIterator{client: c, options: options}
}

// KeyIterator iterates over keys; see Client.ScanIter. It is not safe for
// concurrent use.
type KeyIterator struct {
	client  *Client
	options ScanKeysOptions
	page    []string
	key     string
	done    bool
	err     error
}

// Next moves to the next key. It returns false at the end and after an error.
func (it *KeyIterator) Next(ctx context.Context) bool {
	for len(it.page) == 0 {
		if it.done || it.err != nil {
			return false
		}
		result, err := it.client.ScanKeys(ctx, it.options)
		if err != nil {
			it.err = err
			return false
		}
		it.page = result.Keys
		it.options.Cursor = result.Cursor
		it.done = result.Cursor == "0"
	}
	it.key, it.page = it.page[0], it.page[1:]
	return true
}

// Key returns the current key.
func (it *KeyIterator) Key() string { return it.key }

// Err returns the error that ended the iteration, if any.
func (it *KeyIterator) Err() error { return it.err }

// Scan returns one page of string keys and their values, in key order.
func (c *Client) Scan(ctx context.Context, options ScanOptions) (ScanResult, error) {
	page, err := query[recordPage](ctx, c, read, "scan", options)
	if err != nil {
		return ScanResult{}, err
	}
	entries := make([]Entry, len(page.Entries))
	for i, item := range page.Entries {
		entries[i] = Entry{Key: item.Key, Value: item.Value.value}
	}
	return ScanResult{Cursor: page.Cursor, Entries: entries}, nil
}

// RandomKey returns a random key, or ErrNotFound if there are none.
func (c *Client) RandomKey(ctx context.Context) (string, error) {
	return query[string](ctx, c, read, "randomkey")
}

// DBSize returns the number of keys in this namespace.
func (c *Client) DBSize(ctx context.Context) (int64, error) {
	return query[int64](ctx, c, read, "dbsize")
}

// MGet returns the values of several string keys, nil for the missing ones.
func (c *Client) MGet(ctx context.Context, keys ...string) ([]any, error) {
	return queryValues(ctx, c, "mget", list(keys))
}

// MSet stores several string keys in one atomic write and returns how many.
// The expiry applies to each.
func (c *Client) MSet(ctx context.Context, entries map[string]any, opts ...TTLOption) (int64, error) {
	return query[int64](ctx, c, write, "mset", entryFields(entries, opts))
}

// MSetNX stores several string keys only if none of them exists.
func (c *Client) MSetNX(ctx context.Context, entries map[string]any, opts ...TTLOption) (bool, error) {
	return writeFlag(ctx, c, "msetnx", entryFields(entries, opts))
}

func entryFields(entries map[string]any, opts []TTLOption) []any {
	fields := make([]any, 0, len(entries))
	for key, value := range entries {
		fields = append(fields, withTTL(map[string]any{"key": key, "value": value}, opts))
	}
	return fields
}

// MDelete deletes several string keys, and only string keys, in one write. It
// returns the number of distinct keys given, existing or not.
func (c *Client) MDelete(ctx context.Context, keys ...string) (int64, error) {
	return query[int64](ctx, c, write, "mdelete", list(keys))
}

// Batch applies SetOp and DeleteOp operations in one atomic write and returns
// how many.
func (c *Client) Batch(ctx context.Context, operations ...Operation) (int64, error) {
	return query[int64](ctx, c, write, "batch", operationFields(operations))
}

// GetAllKeys returns every stored record of this namespace in one answer.
// Prefer GetAllKeysPage.
func (c *Client) GetAllKeys(ctx context.Context) ([]KeyEntry, error) {
	records, err := query[[]record](ctx, c, read, "getAllKeys")
	if err != nil {
		return nil, err
	}
	return keyEntries(records), nil
}

// GetAllKeysPage returns one page of stored records of every type. A hash is
// one record per field.
func (c *Client) GetAllKeysPage(ctx context.Context, options KeyPageOptions) (KeyPage, error) {
	page, err := query[recordPage](ctx, c, read, "getAllKeysPage", options)
	if err != nil {
		return KeyPage{}, err
	}
	return KeyPage{Cursor: page.Cursor, Entries: keyEntries(page.Entries)}, nil
}

// record is an entry in the answers of scan, getAllKeys and getAllKeysPage.
type record struct {
	Key       string
	Value     wireValue
	ExpiresAt int64
}

type recordPage struct {
	Cursor  string // null after the last page, which leaves it empty
	Entries []record
}

func keyEntries(records []record) []KeyEntry {
	entries := make([]KeyEntry, len(records))
	for i, item := range records {
		entries[i] = KeyEntry{Key: item.Key, Value: item.Value.value}
		if item.ExpiresAt != 0 {
			entries[i].ExpiresAt = time.UnixMilli(item.ExpiresAt)
		}
	}
	return entries
}

// ---- Counters ----

// Incr adds 1 to an integer counter (missing counts as 0) and returns the new value.
func (c *Client) Incr(ctx context.Context, key string) (int64, error) {
	return query[int64](ctx, c, write, "incr", key)
}

// Decr subtracts 1 from an integer counter and returns the new value.
func (c *Client) Decr(ctx context.Context, key string) (int64, error) {
	return query[int64](ctx, c, write, "decr", key)
}

// IncrBy adds to an integer counter and returns the new value.
func (c *Client) IncrBy(ctx context.Context, key string, amount int64) (int64, error) {
	return query[int64](ctx, c, write, "incrby", key, amount)
}

// DecrBy subtracts from an integer counter and returns the new value.
func (c *Client) DecrBy(ctx context.Context, key string, amount int64) (int64, error) {
	return query[int64](ctx, c, write, "decrby", key, amount)
}

// ---- Hashes ----

// HSet stores one hash field. Each field has its own expiry.
func (c *Client) HSet(ctx context.Context, name, field string, value any, opts ...TTLOption) error {
	return run(ctx, c, "hset", name, field, value, ttlOptionsOf(opts))
}

// HGet returns one hash field, or ErrNotFound.
func (c *Client) HGet(ctx context.Context, name, field string) (any, error) {
	return queryValue(ctx, c, read, "hget", name, field)
}

// HDel deletes one hash field and reports whether it existed.
func (c *Client) HDel(ctx context.Context, name, field string) (bool, error) {
	return writeFlag(ctx, c, "hdel", name, field)
}

// HGetAll returns a whole hash, which is empty if it does not exist.
func (c *Client) HGetAll(ctx context.Context, name string) (map[string]any, error) {
	return queryObject(ctx, c, "hgetall", name)
}

// HMGet returns several hash fields, nil for the missing ones.
func (c *Client) HMGet(ctx context.Context, name string, fields ...string) ([]any, error) {
	return queryValues(ctx, c, "hmget", name, list(fields))
}

// HMSet stores several hash fields in one atomic write and returns how many.
// The expiry applies to each.
func (c *Client) HMSet(ctx context.Context, name string, values map[string]any, opts ...TTLOption) (int64, error) {
	return query[int64](ctx, c, write, "hmset", name, values, ttlOptionsOf(opts))
}

// HExists reports whether a hash has a field.
func (c *Client) HExists(ctx context.Context, name, field string) (bool, error) {
	return query[bool](ctx, c, read, "hexists", name, field)
}

// HLen returns the number of fields.
func (c *Client) HLen(ctx context.Context, name string) (int64, error) {
	return query[int64](ctx, c, read, "hlen", name)
}

// HKeys returns the field names.
func (c *Client) HKeys(ctx context.Context, name string) ([]string, error) {
	return query[[]string](ctx, c, read, "hkeys", name)
}

// HVals returns the field values.
func (c *Client) HVals(ctx context.Context, name string) ([]any, error) {
	return queryValues(ctx, c, "hvals", name)
}

// HIncrBy adds to an integer hash field and returns the new value.
func (c *Client) HIncrBy(ctx context.Context, name, field string, amount int64) (int64, error) {
	return query[int64](ctx, c, write, "hincrby", name, field, amount)
}

// ---- Sorted sets ----

// ZSet adds a member or changes its score. Each member has its own expiry.
func (c *Client) ZSet(ctx context.Context, name, member string, score float64, opts ...TTLOption) error {
	return run(ctx, c, "zset", name, member, score, ttlOptionsOf(opts))
}

// ZGet returns a member's score, or ErrNotFound.
func (c *Client) ZGet(ctx context.Context, name, member string) (float64, error) {
	return query[float64](ctx, c, read, "zget", name, member)
}

// ZScore is the same as ZGet.
func (c *Client) ZScore(ctx context.Context, name, member string) (float64, error) {
	return query[float64](ctx, c, read, "zscore", name, member)
}

// ZDel removes a member and reports whether it existed.
func (c *Client) ZDel(ctx context.Context, name, member string) (bool, error) {
	return writeFlag(ctx, c, "zdel", name, member)
}

// ZRem is the same as ZDel.
func (c *Client) ZRem(ctx context.Context, name, member string) (bool, error) {
	return writeFlag(ctx, c, "zrem", name, member)
}

// ZRange returns members by rank, lowest score first. Both ends are included
// and negative ranks count from the end.
func (c *Client) ZRange(ctx context.Context, name string, start, stop int64) ([]string, error) {
	return query[[]string](ctx, c, read, "zrange", name, start, stop)
}

// ZRangeWithScores is ZRange with scores.
func (c *Client) ZRangeWithScores(ctx context.Context, name string, start, stop int64) ([]ScoredMember, error) {
	return query[[]ScoredMember](ctx, c, read, "zrange", name, start, stop, withScores())
}

// ZRevRange returns members by rank, highest score first.
func (c *Client) ZRevRange(ctx context.Context, name string, start, stop int64) ([]string, error) {
	return query[[]string](ctx, c, read, "zrevrange", name, start, stop)
}

// ZRevRangeWithScores is ZRevRange with scores.
func (c *Client) ZRevRangeWithScores(ctx context.Context, name string, start, stop int64) ([]ScoredMember, error) {
	return query[[]ScoredMember](ctx, c, read, "zrevrange", name, start, stop, withScores())
}

// ZRangeByScore returns the members in a score range, lowest first.
func (c *Client) ZRangeByScore(ctx context.Context, name string, scores ScoreRange) ([]string, error) {
	low, high := scores.bounds()
	return query[[]string](ctx, c, read, "zrangebyscore", name, low, high, scores.page(map[string]any{}))
}

// ZRangeByScoreWithScores is ZRangeByScore with scores.
func (c *Client) ZRangeByScoreWithScores(ctx context.Context, name string, scores ScoreRange) ([]ScoredMember, error) {
	low, high := scores.bounds()
	return query[[]ScoredMember](ctx, c, read, "zrangebyscore", name, low, high, scores.page(withScores()))
}

// ZRevRangeByScore returns the members in a score range, highest first.
func (c *Client) ZRevRangeByScore(ctx context.Context, name string, scores ScoreRange) ([]string, error) {
	low, high := scores.bounds()
	return query[[]string](ctx, c, read, "zrevrangebyscore", name, high, low, scores.page(map[string]any{}))
}

// ZRevRangeByScoreWithScores is ZRevRangeByScore with scores.
func (c *Client) ZRevRangeByScoreWithScores(ctx context.Context, name string, scores ScoreRange) ([]ScoredMember, error) {
	low, high := scores.bounds()
	return query[[]ScoredMember](ctx, c, read, "zrevrangebyscore", name, high, low, scores.page(withScores()))
}

func withScores() map[string]any {
	return map[string]any{"withScores": true}
}

func (r ScoreRange) bounds() (low, high string) {
	low, high = r.Min, r.Max
	if low == "" {
		low = "-inf"
	}
	if high == "" {
		high = "+inf"
	}
	return low, high
}

// page adds Offset and Count to an options object.
func (r ScoreRange) page(options map[string]any) map[string]any {
	if r.Offset != 0 {
		options["offset"] = r.Offset
	}
	if r.Count != 0 {
		options["count"] = r.Count
	}
	return options
}

// ZRank returns a member's 0-based rank by ascending score, or ErrNotFound.
func (c *Client) ZRank(ctx context.Context, name, member string) (int64, error) {
	return query[int64](ctx, c, read, "zrank", name, member)
}

// ZRevRank returns a member's 0-based rank by descending score, or ErrNotFound.
func (c *Client) ZRevRank(ctx context.Context, name, member string) (int64, error) {
	return query[int64](ctx, c, read, "zrevrank", name, member)
}

// ZCard returns the number of members.
func (c *Client) ZCard(ctx context.Context, name string) (int64, error) {
	return query[int64](ctx, c, read, "zcard", name)
}

// ZCount returns the number of members with a score from low to high. The
// bounds are written as in ScoreRange, but may not be empty.
func (c *Client) ZCount(ctx context.Context, name, low, high string) (int64, error) {
	return query[int64](ctx, c, read, "zcount", name, low, high)
}

// ZIncrBy adds to a member's score (a missing member starts at 0) and returns
// the new score.
func (c *Client) ZIncrBy(ctx context.Context, name, member string, amount float64) (float64, error) {
	return query[float64](ctx, c, write, "zincrby", name, member, amount)
}

// ZRemRangeByScore removes the members with a score from low to high and
// returns how many. The bounds are written as in ScoreRange, but may not be
// empty.
func (c *Client) ZRemRangeByScore(ctx context.Context, name, low, high string) (int64, error) {
	return query[int64](ctx, c, write, "zremrangebyscore", name, low, high)
}

// ---- Conditional writes ----

// Atomic applies all operations, or none of them if a check fails.
func (c *Client) Atomic(ctx context.Context, checks []Check, operations ...Operation) (AtomicResult, error) {
	conditions := make([]any, len(checks))
	for i, check := range checks {
		conditions[i] = check.fields
	}
	request := map[string]any{"checks": conditions, "operations": operationFields(operations)}
	answer, err := query[atomicAnswer](ctx, c, write, "atomic", request)
	if err != nil {
		return AtomicResult{}, err
	}
	return AtomicResult{OK: answer.OK, FailedCheck: answer.FailedCheck, Results: plainValues(answer.Results)}, nil
}

type atomicAnswer struct {
	OK          bool
	FailedCheck int
	Results     []wireValue
}

// RateLimit counts a request against a token-bucket (GCRA) limit on key and
// reports whether it is allowed. A refused call changes nothing. Servers
// before SSDiskDB 0.5.1 answer with an "Unknown operation" error.
func (c *Client) RateLimit(ctx context.Context, key string, opts RateLimitOptions) (RateLimitResult, error) {
	options := rateLimitOptions{Limit: opts.Limit, Period: opts.Period.Milliseconds(), Burst: opts.Burst, Cost: opts.Cost}
	answer, err := query[rateLimitAnswer](ctx, c, write, "rateLimit", key, options)
	if err != nil {
		return RateLimitResult{}, err
	}
	retryAfter := time.Duration(answer.RetryAfter) * time.Millisecond
	if answer.RetryAfter < 0 {
		retryAfter = -1
	}
	return RateLimitResult{
		Allowed:    answer.Allowed,
		Limit:      answer.Limit,
		Remaining:  answer.Remaining,
		RetryAfter: retryAfter,
		ResetAfter: time.Duration(answer.ResetAfter) * time.Millisecond,
	}, nil
}

// Cas (compare and set) stores value only if the string key currently equals
// expected, and reports whether it did. Pass Missing as expected to require
// that the key does not exist.
func (c *Client) Cas(ctx context.Context, key string, expected, value any, opts ...TTLOption) (bool, error) {
	return query[bool](ctx, c, write, "cas", key, expected, value, ttlOptionsOf(opts))
}

// ---- Lists ----

// LPush puts values at the head, one after the other, so that the last one ends
// up first. It returns the length of the list.
func (c *Client) LPush(ctx context.Context, name string, values ...any) (int64, error) {
	return query[int64](ctx, c, write, "lpush", name, values)
}

// RPush puts values at the tail and returns the length of the list.
func (c *Client) RPush(ctx context.Context, name string, values ...any) (int64, error) {
	return query[int64](ctx, c, write, "rpush", name, values)
}

// LPop removes and returns the first value, or ErrNotFound if the list is empty.
func (c *Client) LPop(ctx context.Context, name string) (any, error) {
	return queryValue(ctx, c, write, "lpop", name)
}

// RPop removes and returns the last value, or ErrNotFound if the list is empty.
func (c *Client) RPop(ctx context.Context, name string) (any, error) {
	return queryValue(ctx, c, write, "rpop", name)
}

// LRange returns the values from start to stop. Both ends are included and
// negative indexes count from the end.
func (c *Client) LRange(ctx context.Context, name string, start, stop int64) ([]any, error) {
	return queryValues(ctx, c, "lrange", name, start, stop)
}

// LLen returns the length of the list.
func (c *Client) LLen(ctx context.Context, name string) (int64, error) {
	return query[int64](ctx, c, read, "llen", name)
}

// LIndex returns the value at an index, or ErrNotFound.
func (c *Client) LIndex(ctx context.Context, name string, index int64) (any, error) {
	return queryValue(ctx, c, read, "lindex", name, index)
}

// ---- Sets ----

// SAdd adds members and returns how many were new.
func (c *Client) SAdd(ctx context.Context, name string, members ...any) (int64, error) {
	return query[int64](ctx, c, write, "sadd", name, members)
}

// SRem removes members and returns how many existed.
func (c *Client) SRem(ctx context.Context, name string, members ...any) (int64, error) {
	return query[int64](ctx, c, write, "srem", name, members)
}

// SMembers returns the members.
func (c *Client) SMembers(ctx context.Context, name string) ([]any, error) {
	return queryValues(ctx, c, "smembers", name)
}

// SIsMember reports whether a value is a member.
func (c *Client) SIsMember(ctx context.Context, name string, member any) (bool, error) {
	return query[bool](ctx, c, read, "sismember", name, member)
}

// SCard returns the number of members.
func (c *Client) SCard(ctx context.Context, name string) (int64, error) {
	return query[int64](ctx, c, read, "scard", name)
}

// ---- Bits ----

// SetBit sets one bit (0 or 1) of a string key and returns the previous one.
func (c *Client) SetBit(ctx context.Context, key string, offset int64, bit int) (int64, error) {
	return query[int64](ctx, c, write, "setbit", key, offset, bit)
}

// GetBit returns one bit of a string key.
func (c *Client) GetBit(ctx context.Context, key string, offset int64) (int64, error) {
	return query[int64](ctx, c, read, "getbit", key, offset)
}

// BitCount returns the number of bits that are 1.
func (c *Client) BitCount(ctx context.Context, key string) (int64, error) {
	return query[int64](ctx, c, read, "bitcount", key)
}

// BitOp combines string keys bit by bit (AND, OR or XOR) into destination and
// returns its length in bytes.
func (c *Client) BitOp(ctx context.Context, operation, destination string, keys ...string) (int64, error) {
	return query[int64](ctx, c, write, "bitop", operation, destination, list(keys))
}

// BitField runs several operations on single bits. Unlike in Redis, each works
// on one bit, not on an integer field.
func (c *Client) BitField(ctx context.Context, key string, operations ...BitOperation) ([]int64, error) {
	return query[[]int64](ctx, c, write, "bitfield", key, list(operations))
}

// ---- Exact-member sets ----

// PFAdd adds values and reports whether any was new. Unlike a Redis
// HyperLogLog, the server keeps and counts the values exactly.
func (c *Client) PFAdd(ctx context.Context, key string, values ...any) (bool, error) {
	return writeFlag(ctx, c, "pfadd", key, values)
}

// PFCount returns the number of distinct values in the keys together.
func (c *Client) PFCount(ctx context.Context, keys ...string) (int64, error) {
	return query[int64](ctx, c, read, "pfcount", list(keys))
}

// PFMerge adds the values of sources to destination and returns its number of
// values.
func (c *Client) PFMerge(ctx context.Context, destination string, sources ...string) (int64, error) {
	return query[int64](ctx, c, write, "pfmerge", destination, list(sources))
}

// ---- Geospatial ----

// GeoAdd adds places and returns how many were new.
func (c *Client) GeoAdd(ctx context.Context, key string, members ...GeoMember) (int64, error) {
	return query[int64](ctx, c, write, "geoadd", key, list(members))
}

// GeoDist returns the distance between two members in m, km or mi, or
// ErrNotFound if one is missing.
func (c *Client) GeoDist(ctx context.Context, key, first, second, unit string) (float64, error) {
	return query[float64](ctx, c, read, "geodist", key, first, second, unit)
}

// GeoSearch returns the members within a radius in m, km or mi, not sorted by
// distance.
func (c *Client) GeoSearch(ctx context.Context, key string, longitude, latitude, radius float64, unit string) ([]string, error) {
	return query[[]string](ctx, c, read, "geosearch", key, longitude, latitude, radius, unit)
}

// ---- Streams ----

// XAdd appends an entry and returns its ID. An empty id lets the server choose.
func (c *Client) XAdd(ctx context.Context, key, id string, fields map[string]any) (string, error) {
	if id == "" {
		id = "*"
	}
	return query[string](ctx, c, write, "xadd", key, fields, id)
}

// XRange returns the entries from start to end, at most count of them if count
// is not 0. "-" and "+" are the first and last entry, and an ID that starts
// with "(" is excluded.
func (c *Client) XRange(ctx context.Context, key, start, end string, count int64) ([]StreamEntry, error) {
	entries, err := query[[]streamRecord](ctx, c, read, "xrange", key, start, end, count)
	if err != nil {
		return nil, err
	}
	return streamEntries(entries), nil
}

// XRead returns the entries after the given ID of each stream, at most count per
// stream if count is not 0. It never waits; streams without new entries are left
// out.
func (c *Client) XRead(ctx context.Context, streams map[string]string, count int64) (map[string][]StreamEntry, error) {
	positions := make(map[string]any, len(streams))
	for key, id := range streams {
		positions[key] = id
	}
	answer, err := query[[]streamAnswer](ctx, c, read, "xread", positions, count)
	if err != nil {
		return nil, err
	}
	result := make(map[string][]StreamEntry, len(answer))
	for _, stream := range answer {
		result[stream.Key] = streamEntries(stream.Entries)
	}
	return result, nil
}

type streamAnswer struct {
	Key     string
	Entries []streamRecord
}

type streamRecord struct {
	ID     string
	Fields wireValue
}

func streamEntries(records []streamRecord) []StreamEntry {
	entries := make([]StreamEntry, len(records))
	for i, item := range records {
		entries[i] = StreamEntry{ID: item.ID, Fields: item.Fields.object()}
	}
	return entries
}

// ---- JSON documents ----

// JSONSet stores a JSON document, or the part of it at a dotted path such as
// "$.user.name". An empty path is the whole document.
func (c *Client) JSONSet(ctx context.Context, key, path string, value any) error {
	return run(ctx, c, "jsonset", key, value, path)
}

// JSONGet returns a JSON document or a part of it, or ErrNotFound.
func (c *Client) JSONGet(ctx context.Context, key, path string) (any, error) {
	return queryValue(ctx, c, read, "jsonget", key, path)
}

// JSONDel deletes a JSON document or a part of it and reports whether it existed.
func (c *Client) JSONDel(ctx context.Context, key, path string) (bool, error) {
	return writeFlag(ctx, c, "jsondel", key, path)
}

// ---- Administration ----

// Flush deletes every key of this namespace. Other namespaces are not touched.
func (c *Client) Flush(ctx context.Context) error {
	return run(ctx, c, "flush")
}

// FlushAll is the same as Flush.
func (c *Client) FlushAll(ctx context.Context) error {
	return run(ctx, c, "flushall")
}
