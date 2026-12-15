package ssdiskdb

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// The HTTP endpoint carries tagged JSON. JSON has no "undefined" and no bytes,
// so both travel as objects with the reserved key "$ssdb". A user's object that
// itself has that key is wrapped, so it cannot be mistaken for a tag.
const tagKey = "$ssdb"

type missing struct{}

// Missing stands for "no value" where nil means a stored null; see Client.Cas.
var Missing = missing{}

// encode turns a value into a form that json.Marshal writes as wire JSON.
func encode(value any) (any, error) {
	switch v := value.(type) {
	case nil, bool:
		return v, nil
	case missing:
		return map[string]any{tagKey: "undefined"}, nil
	case string:
		if !utf8.ValidString(v) {
			return nil, fmt.Errorf("ssdiskdb: the string %q is not valid UTF-8; use []byte", v)
		}
		return v, nil
	case []byte:
		return map[string]any{tagKey: "buffer", "base64": base64.StdEncoding.EncodeToString(v)}, nil
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, fmt.Errorf("ssdiskdb: %v cannot be stored: JSON has no NaN or infinity", v)
		}
		return v, nil
	case json.Number:
		return v, checkInteger(v.String())
	case []any:
		encoded := make([]any, len(v))
		for i, item := range v {
			var err error
			if encoded[i], err = encode(item); err != nil {
				return nil, err
			}
		}
		return encoded, nil
	case map[string]any:
		encoded := make(map[string]any, len(v))
		for key, item := range v {
			if !utf8.ValidString(key) {
				return nil, fmt.Errorf("ssdiskdb: the object key %q is not valid UTF-8", key)
			}
			if _, skip := item.(missing); skip {
				continue
			}
			entry, err := encode(item)
			if err != nil {
				return nil, err
			}
			encoded[key] = entry
		}
		if _, tagged := v[tagKey]; tagged {
			return map[string]any{tagKey: "object", "value": encoded}, nil
		}
		return encoded, nil
	}

	// Integers, structs, typed slices and maps, json.Marshaler: let
	// encoding/json reduce them to the types above.
	data, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("ssdiskdb: cannot store a value of type %T: %w", value, err)
	}
	var plain any
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&plain); err != nil {
		return nil, fmt.Errorf("ssdiskdb: cannot store a value of type %T: %w", value, err)
	}
	return encode(plain)
}

// checkInteger refuses an integer that the server, whose numbers are float64,
// would give back as a different one.
func checkInteger(literal string) error {
	if strings.ContainsAny(literal, ".eE") {
		return nil
	}
	number, err := strconv.ParseFloat(literal, 64)
	if err != nil || strconv.FormatFloat(number, 'f', -1, 64) != literal {
		return fmt.Errorf("ssdiskdb: the integer %s would be rounded; store it as a string", literal)
	}
	return nil
}

// decode turns a parsed wire value into nil, bool, float64, string, []byte,
// []any or map[string]any. A nested "undefined" becomes nil.
func decode(value any) (any, error) {
	switch v := value.(type) {
	case []any:
		decoded := make([]any, len(v))
		for i, item := range v {
			var err error
			if decoded[i], err = decode(item); err != nil {
				return nil, err
			}
		}
		return decoded, nil
	case map[string]any:
		switch v[tagKey] {
		case "undefined":
			return nil, nil
		case "buffer":
			if text, ok := v["base64"].(string); ok {
				return base64.StdEncoding.DecodeString(text)
			}
		case "object":
			if inner, ok := v["value"].(map[string]any); ok {
				v = inner
			}
		}
		decoded := make(map[string]any, len(v))
		for key, item := range v {
			entry, err := decode(item)
			if err != nil {
				return nil, err
			}
			decoded[key] = entry
		}
		return decoded, nil
	}
	return value, nil
}

// wireValue is a wire value inside an answer; it decodes itself.
type wireValue struct{ value any }

func (w *wireValue) UnmarshalJSON(data []byte) error {
	var raw any
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	value, err := decode(raw)
	w.value = value
	return err
}

// object returns the value as a map, which is empty if it is something else.
func (w wireValue) object() map[string]any {
	if object, ok := w.value.(map[string]any); ok {
		return object
	}
	return map[string]any{}
}

// isUndefined reports whether a whole answer is the "undefined" tag.
func isUndefined(raw json.RawMessage) bool {
	if len(raw) > 64 {
		return false // the tag is far shorter; do not parse large answers twice
	}
	var tagged map[string]any
	return json.Unmarshal(raw, &tagged) == nil && tagged[tagKey] == "undefined"
}

// marshalASCII writes JSON with every non-ASCII character escaped. The server
// decodes a request chunk by chunk, which can damage a multi-byte character
// that spans two chunks.
func marshalASCII(value any) ([]byte, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	escaped := make([]byte, 0, len(data))
	for i := 0; i < len(data); {
		if data[i] < utf8.RuneSelf {
			escaped = append(escaped, data[i])
			i++
			continue
		}
		r, size := utf8.DecodeRune(data[i:])
		i += size
		if high, low := utf16.EncodeRune(r); high != utf8.RuneError {
			escaped = fmt.Appendf(escaped, `\u%04x\u%04x`, high, low)
		} else {
			escaped = fmt.Appendf(escaped, `\u%04x`, r)
		}
	}
	return escaped, nil
}

// Decode converts a value returned by this package, such as a map[string]any,
// to T by the rules of encoding/json:
//
//	user, err := ssdiskdb.Decode[User](value)
func Decode[T any](value any) (T, error) {
	if typed, ok := value.(T); ok {
		return typed, nil
	}
	var result T
	data, err := json.Marshal(value)
	if err != nil {
		return result, fmt.Errorf("ssdiskdb: cannot decode %T into %T: %w", value, result, err)
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return result, fmt.Errorf("ssdiskdb: cannot decode %T into %T: %w", value, result, err)
	}
	return result, nil
}
