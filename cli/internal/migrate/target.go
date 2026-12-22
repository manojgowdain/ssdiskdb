package migrate

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"unicode/utf8"

	"github.com/manojgowdain/ssdiskdb/cli/internal/resp"
)

// Target is where migrated data is written and read back for verification.
type Target interface {
	Description() string
	Exists(key string) (bool, error)
	Delete(key string) error
	WriteString(key string, value []byte, ttl int64) error // ttl 0: no expiry
	WriteHash(key string, fields []Field, ttl int64) error
	WriteList(key string, items [][]byte, ttl int64) error
	WriteSet(key string, members [][]byte, ttl int64) error
	WriteZset(key string, members []Field, ttl int64) error
	Type(key string) (string, error)
	PTTL(key string) (int64, error)
	ReadString(key string) ([]byte, bool, error)
	ReadHash(key string) (map[string][]byte, error)
	ReadList(key string) ([][]byte, error)
	ReadSet(key string) ([][]byte, error)
	ReadZset(key string) (map[string]float64, error)
	Count() (int64, error)
	Close() error
}

const chunk = 500

// RespTarget writes through a Redis-protocol server, normally SSDiskDB's RESP listener.
type RespTarget struct{ Client *resp.Client }

func (t *RespTarget) Description() string { return resp.Redact(t.Client.URL) }
func (t *RespTarget) Close() error        { return t.Client.Close() }

func (t *RespTarget) Exists(key string) (bool, error) {
	r, err := t.Client.Call("EXISTS", key)
	return resp.Int(r) > 0, err
}
func (t *RespTarget) Delete(key string) error { _, err := t.Client.Call("DEL", key); return err }
func (t *RespTarget) expire(key string, ttl int64) error {
	if ttl <= 0 {
		return nil
	}
	_, err := t.Client.Call("PEXPIRE", key, ttl)
	return err
}
func (t *RespTarget) WriteString(key string, value []byte, ttl int64) error {
	args := []any{"SET", key, value}
	if ttl > 0 {
		args = append(args, "PX", ttl)
	}
	_, err := t.Client.Call(args...)
	return err
}
func (t *RespTarget) writeChunks(command, key string, n int, item func(i int) []any) error {
	for i := 0; i < n; i += chunk {
		args := []any{command, key}
		for j := i; j < n && j < i+chunk; j++ {
			args = append(args, item(j)...)
		}
		if _, err := t.Client.Call(args...); err != nil {
			return err
		}
	}
	return nil
}
func (t *RespTarget) WriteHash(key string, fields []Field, ttl int64) error {
	if err := t.writeChunks("HSET", key, len(fields), func(i int) []any { return []any{fields[i].Name, fields[i].Value} }); err != nil {
		return err
	}
	return t.expire(key, ttl)
}
func (t *RespTarget) WriteList(key string, items [][]byte, ttl int64) error {
	if err := t.writeChunks("RPUSH", key, len(items), func(i int) []any { return []any{items[i]} }); err != nil {
		return err
	}
	return t.expire(key, ttl)
}
func (t *RespTarget) WriteSet(key string, members [][]byte, ttl int64) error {
	if err := t.writeChunks("SADD", key, len(members), func(i int) []any { return []any{members[i]} }); err != nil {
		return err
	}
	return t.expire(key, ttl)
}
func (t *RespTarget) WriteZset(key string, members []Field, ttl int64) error {
	if err := t.writeChunks("ZADD", key, len(members), func(i int) []any {
		return []any{strconv.FormatFloat(members[i].Score, 'g', -1, 64), members[i].Name}
	}); err != nil {
		return err
	}
	return t.expire(key, ttl)
}
func (t *RespTarget) Type(key string) (string, error) {
	r, err := t.Client.Call("TYPE", key)
	return resp.Text(r), err
}
func (t *RespTarget) PTTL(key string) (int64, error) {
	r, err := t.Client.Call("PTTL", key)
	return resp.Int(r), err
}
func (t *RespTarget) ReadString(key string) ([]byte, bool, error) {
	r, err := t.Client.Call("GET", key)
	if err != nil || r == nil {
		return nil, false, err
	}
	return resp.Bytes(r), true, nil
}
func (t *RespTarget) ReadHash(key string) (map[string][]byte, error) {
	r, err := t.Client.Call("HGETALL", key)
	if err != nil {
		return nil, err
	}
	a := resp.Array(r)
	m := map[string][]byte{}
	for i := 0; i+1 < len(a); i += 2 {
		m[resp.Text(a[i])] = resp.Bytes(a[i+1])
	}
	return m, nil
}
func (t *RespTarget) bytesList(args ...any) ([][]byte, error) {
	r, err := t.Client.Call(args...)
	if err != nil {
		return nil, err
	}
	var out [][]byte
	for _, item := range resp.Array(r) {
		out = append(out, resp.Bytes(item))
	}
	return out, nil
}
func (t *RespTarget) ReadList(key string) ([][]byte, error) { return t.bytesList("LRANGE", key, 0, -1) }
func (t *RespTarget) ReadSet(key string) ([][]byte, error)  { return t.bytesList("SMEMBERS", key) }
func (t *RespTarget) ReadZset(key string) (map[string]float64, error) {
	r, err := t.Client.Call("ZRANGE", key, 0, -1, "WITHSCORES")
	if err != nil {
		return nil, err
	}
	a := resp.Array(r)
	m := map[string]float64{}
	for i := 0; i+1 < len(a); i += 2 {
		score, err := parseScore(a[i+1])
		if err != nil {
			return nil, err
		}
		m[resp.Text(a[i])] = score
	}
	return m, nil
}
func (t *RespTarget) Count() (int64, error) {
	r, err := t.Client.Call("DBSIZE")
	return resp.Int(r), err
}

// NativeCall runs a data operation: method name and JSON arguments in the
// $ssdb wire format, JSON result. The CLI passes the engine admin API's CallUnscoped.
type NativeCall func(method string, args []any) (json.RawMessage, error)

// NativeTarget writes through SSDiskDB's data operations (exact TTLs; binary
// values travel as {"$ssdb":"buffer","base64":…}).
type NativeTarget struct {
	Call    NativeCall
	Desc    string
	OnClose func() error
}

func (t *NativeTarget) Description() string { return t.Desc }
func (t *NativeTarget) Close() error {
	if t.OnClose != nil {
		return t.OnClose()
	}
	return nil
}

// wireValue is a string when the bytes are UTF-8, else a tagged buffer.
func wireValue(b []byte) any {
	if utf8.Valid(b) {
		return string(b)
	}
	return map[string]string{"$ssdb": "buffer", "base64": base64.StdEncoding.EncodeToString(b)}
}

// wireBytes turns a decoded result value back into bytes.
func wireBytes(v any) []byte {
	switch x := v.(type) {
	case string:
		return []byte(x)
	case map[string]any:
		if x["$ssdb"] == "buffer" {
			if s, ok := x["base64"].(string); ok {
				if b, err := base64.StdEncoding.DecodeString(s); err == nil {
					return b
				}
			}
		}
	}
	b, _ := json.Marshal(v)
	return b
}

func ttlOptions(ttl int64) map[string]any {
	if ttl <= 0 {
		return map[string]any{}
	}
	return map[string]any{"ttl": ttl}
}

func (t *NativeTarget) decode(method string, args []any, into any) error {
	raw, err := t.Call(method, args)
	if err != nil {
		return err
	}
	if into == nil || len(raw) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return fmt.Errorf("%s: unexpected result %s", method, raw)
	}
	return nil
}

func (t *NativeTarget) Exists(key string) (bool, error) {
	var v any
	err := t.decode("exists", []any{key}, &v)
	switch x := v.(type) {
	case bool:
		return x, err
	case float64:
		return x > 0, err
	}
	return false, err
}
func (t *NativeTarget) Delete(key string) error { return t.decode("del", []any{key}, nil) }
func (t *NativeTarget) expire(key string, ttl int64) error {
	if ttl <= 0 {
		return nil
	}
	return t.decode("pexpire", []any{key, ttl}, nil)
}
func (t *NativeTarget) WriteString(key string, value []byte, ttl int64) error {
	return t.decode("set", []any{key, wireValue(value), ttlOptions(ttl)}, nil)
}
func (t *NativeTarget) WriteHash(key string, fields []Field, ttl int64) error {
	for i := 0; i < len(fields); i += chunk {
		values := map[string]any{}
		for j := i; j < len(fields) && j < i+chunk; j++ {
			values[string(fields[j].Name)] = wireValue(fields[j].Value)
		}
		if err := t.decode("hmset", []any{key, values, ttlOptions(ttl)}, nil); err != nil {
			return err
		}
	}
	return nil
}
func (t *NativeTarget) writeValues(method, key string, items [][]byte, ttl int64) error {
	for i := 0; i < len(items); i += chunk {
		var values []any
		for j := i; j < len(items) && j < i+chunk; j++ {
			values = append(values, wireValue(items[j]))
		}
		if err := t.decode(method, []any{key, values}, nil); err != nil {
			return err
		}
	}
	return t.expire(key, ttl)
}
func (t *NativeTarget) WriteList(key string, items [][]byte, ttl int64) error {
	return t.writeValues("rpush", key, items, ttl)
}
func (t *NativeTarget) WriteSet(key string, members [][]byte, ttl int64) error {
	return t.writeValues("sadd", key, members, ttl)
}
func (t *NativeTarget) WriteZset(key string, members []Field, ttl int64) error {
	for _, m := range members {
		if err := t.decode("zset", []any{key, string(m.Name), m.Score, ttlOptions(ttl)}, nil); err != nil {
			return err
		}
	}
	return nil
}
func (t *NativeTarget) Type(key string) (string, error) {
	var s string
	err := t.decode("type", []any{key}, &s)
	return s, err
}
func (t *NativeTarget) PTTL(key string) (int64, error) {
	var n float64
	err := t.decode("pttl", []any{key}, &n)
	return int64(n), err
}
func (t *NativeTarget) ReadString(key string) ([]byte, bool, error) {
	var v any
	if err := t.decode("get", []any{key}, &v); err != nil || v == nil {
		return nil, false, err
	}
	if m, ok := v.(map[string]any); ok && m["$ssdb"] == "undefined" {
		return nil, false, nil
	}
	return wireBytes(v), true, nil
}
func (t *NativeTarget) ReadHash(key string) (map[string][]byte, error) {
	var m map[string]any
	if err := t.decode("hgetall", []any{key}, &m); err != nil {
		return nil, err
	}
	out := map[string][]byte{}
	for k, v := range m {
		out[k] = wireBytes(v)
	}
	return out, nil
}
func (t *NativeTarget) readArray(method string, args []any) ([][]byte, error) {
	var a []any
	if err := t.decode(method, args, &a); err != nil {
		return nil, err
	}
	out := make([][]byte, len(a))
	for i, v := range a {
		out[i] = wireBytes(v)
	}
	return out, nil
}
func (t *NativeTarget) ReadList(key string) ([][]byte, error) {
	return t.readArray("lrange", []any{key, 0, -1})
}
func (t *NativeTarget) ReadSet(key string) ([][]byte, error) {
	return t.readArray("smembers", []any{key})
}
func (t *NativeTarget) ReadZset(key string) (map[string]float64, error) {
	var entries []struct {
		Member string  `json:"member"`
		Score  float64 `json:"score"`
	}
	if err := t.decode("zrange", []any{key, 0, -1, map[string]any{"withScores": true}}, &entries); err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for _, e := range entries {
		out[e.Member] = e.Score
	}
	return out, nil
}
func (t *NativeTarget) Count() (int64, error) {
	var n float64
	err := t.decode("dbsize", []any{}, &n)
	if math.IsNaN(n) {
		n = 0
	}
	return int64(n), err
}
