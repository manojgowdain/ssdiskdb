package io.github.manojgowdain.ssdiskdb;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonPrimitive;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * A stored value: null, a boolean, a number, text, bytes, a list or an object.
 *
 * <p>Wherever the client takes a value it takes any {@link Object} and converts it with {@link #of}.
 */
public final class Value {
    /** The stored null. */
    public static final Value NULL = new Value(null);

    // The wire format is JSON. It has no "undefined" and no bytes, so both travel
    // as objects with this reserved key. A user's object that itself has the key
    // is wrapped, so it cannot be mistaken for a tag.
    private static final String TAG = "$ssdb";
    // The server's numbers are doubles: larger integers would be stored rounded.
    private static final long MAX_SAFE_INTEGER = (1L << 53) - 1;
    private static final Gson GSON = new Gson();

    /** null, Boolean, Long, Double, String, byte[], {@code List<Value>} or {@code Map<String, Value>}. */
    private final Object data;

    private Value(Object data) {
        this.data = data;
    }

    /**
     * Converts a Java object: null, booleans, numbers, text, {@code byte[]}, arrays, iterables, maps
     * with text keys, and any other object by its fields, as Gson does.
     *
     * @param object the object
     * @return the value
     * @throws IllegalArgumentException if it cannot be stored unchanged: a NaN or infinite number, or
     *     an integer above 2<sup>53</sup> - 1, which the server would round
     */
    public static Value of(Object object) {
        if (object == null) {
            return NULL;
        }
        if (object instanceof Value value) {
            return value;
        }
        if (object instanceof Boolean) {
            return new Value(object);
        }
        if (object instanceof CharSequence || object instanceof Character || object instanceof Enum<?>) {
            return new Value(object instanceof Enum<?> constant ? constant.name() : object.toString());
        }
        if (object instanceof Number number) {
            return number(number);
        }
        if (object instanceof byte[] bytes) {
            return new Value(bytes.clone());
        }
        if (object instanceof Object[] array) {
            return list(Arrays.asList(array));
        }
        if (object instanceof Iterable<?> items) {
            return list(items);
        }
        if (object instanceof Map<?, ?> map) {
            Map<String, Value> fields = new LinkedHashMap<>();
            map.forEach((key, value) -> fields.put(String.valueOf(key), of(value)));
            return new Value(Collections.unmodifiableMap(fields));
        }
        try {
            return plain(GSON.toJsonTree(object));
        } catch (JsonParseException | UnsupportedOperationException e) {
            throw new IllegalArgumentException("cannot store a " + object.getClass().getName() + ": " + e.getMessage(), e);
        }
    }

    private static Value list(Iterable<?> items) {
        List<Value> list = new ArrayList<>();
        items.forEach(item -> list.add(of(item)));
        return new Value(Collections.unmodifiableList(list));
    }

    private static Value number(Number number) {
        if (number instanceof Long || number instanceof Integer || number instanceof Short || number instanceof Byte
                || number instanceof BigInteger) {
            BigInteger whole = new BigInteger(number.toString());
            if (whole.abs().compareTo(BigInteger.valueOf(MAX_SAFE_INTEGER)) > 0) {
                throw new IllegalArgumentException("the integer " + number + " would be rounded; store it as text");
            }
            return new Value(whole.longValueExact());
        }
        double real = number.doubleValue();
        if (Double.isNaN(real) || Double.isInfinite(real)) {
            throw new IllegalArgumentException(number + " cannot be stored: JSON has no NaN or infinity");
        }
        if (number instanceof BigDecimal exact && BigDecimal.valueOf(real).compareTo(exact) != 0) {
            throw new IllegalArgumentException("the number " + number + " would be rounded; store it as text");
        }
        // The server does not tell 5.0 from 5, so neither does this class.
        return new Value(real == Math.rint(real) && Math.abs(real) <= MAX_SAFE_INTEGER ? (Object) (long) real : (Object) real);
    }

    /**
     * Whether this is a stored null.
     *
     * @return true for null
     */
    public boolean isNull() {
        return data == null;
    }

    /**
     * The text.
     *
     * @return the text
     * @throws IllegalStateException if this is not text
     */
    public String asString() {
        return as(String.class, "text");
    }

    /**
     * The whole number.
     *
     * @return the number
     * @throws IllegalStateException if this is not a whole number
     */
    public long asLong() {
        return as(Long.class, "a whole number");
    }

    /**
     * The number, whole or not.
     *
     * @return the number
     * @throws IllegalStateException if this is not a number
     */
    public double asDouble() {
        return as(Number.class, "a number").doubleValue();
    }

    /**
     * The boolean.
     *
     * @return true or false
     * @throws IllegalStateException if this is not a boolean
     */
    public boolean asBoolean() {
        return as(Boolean.class, "a boolean");
    }

    /**
     * The bytes.
     *
     * @return a copy of the bytes
     * @throws IllegalStateException if these are not bytes
     */
    public byte[] asBytes() {
        return as(byte[].class, "bytes").clone();
    }

    /**
     * The items of a list.
     *
     * @return the items, unmodifiable
     * @throws IllegalStateException if this is not a list
     */
    @SuppressWarnings("unchecked")
    public List<Value> asList() {
        return as(List.class, "a list");
    }

    /**
     * The fields of an object.
     *
     * @return the fields, unmodifiable
     * @throws IllegalStateException if this is not an object
     */
    @SuppressWarnings("unchecked")
    public Map<String, Value> asMap() {
        return as(Map.class, "an object");
    }

    private <T> T as(Class<T> type, String name) {
        if (!type.isInstance(data)) {
            String found = data == null ? "null" : data instanceof byte[] ? "bytes" : data.getClass().getSimpleName();
            throw new IllegalStateException("the value is not " + name + " but " + found);
        }
        return type.cast(data);
    }

    /**
     * Converts to a class or record of yours by its fields, as Gson does.
     *
     * @param type the class
     * @param <T> the class
     * @return the object, or null for a stored null
     * @throws IllegalArgumentException if the value does not fit the class
     */
    public <T> T to(Class<T> type) {
        if (type.isInstance(data)) {
            return type.cast(data instanceof byte[] bytes ? bytes.clone() : data);
        }
        try {
            return GSON.fromJson(json(false), type);
        } catch (JsonParseException | NumberFormatException e) {
            throw new IllegalArgumentException("the value does not convert to " + type.getName() + ": " + e.getMessage(), e);
        }
    }

    /** The wire form, or plain JSON, where bytes are a list of numbers. */
    private JsonElement json(boolean wire) {
        if (data == null) {
            return JsonNull.INSTANCE;
        }
        if (data instanceof Boolean flag) {
            return new JsonPrimitive(flag);
        }
        if (data instanceof Number number) {
            return new JsonPrimitive(number);
        }
        if (data instanceof String text) {
            return new JsonPrimitive(text);
        }
        if (data instanceof byte[] bytes) {
            if (wire) {
                JsonObject tagged = tagged("buffer");
                tagged.addProperty("base64", Base64.getEncoder().encodeToString(bytes));
                return tagged;
            }
            JsonArray numbers = new JsonArray(bytes.length);
            for (byte b : bytes) {
                numbers.add(b);
            }
            return numbers;
        }
        if (data instanceof List<?>) {
            JsonArray array = new JsonArray();
            asList().forEach(item -> array.add(item.json(wire)));
            return array;
        }
        JsonObject object = new JsonObject();
        asMap().forEach((key, value) -> object.add(key, value.json(wire)));
        if (wire && object.has(TAG)) {
            JsonObject wrapped = tagged("object");
            wrapped.add("value", object);
            return wrapped;
        }
        return object;
    }

    private static JsonObject tagged(String kind) {
        JsonObject object = new JsonObject();
        object.addProperty(TAG, kind);
        return object;
    }

    JsonElement toWire() {
        return json(true);
    }

    /** The wire form of "no value". */
    static JsonElement undefined() {
        return tagged("undefined");
    }

    static boolean isUndefined(JsonElement json) {
        return json.isJsonObject() && "undefined".equals(tag(json.getAsJsonObject()));
    }

    private static String tag(JsonObject object) {
        return object.get(TAG) instanceof JsonPrimitive text && text.isString() ? text.getAsString() : null;
    }

    /** Reads the wire form. A nested "undefined" becomes null. */
    static Value fromWire(JsonElement json) {
        if (json.isJsonObject()) {
            JsonObject object = json.getAsJsonObject();
            String tag = tag(object);
            if ("undefined".equals(tag)) {
                return NULL;
            }
            if ("buffer".equals(tag) && object.get("base64") instanceof JsonPrimitive text) {
                return new Value(Base64.getDecoder().decode(text.getAsString()));
            }
            if ("object".equals(tag) && object.get("value") instanceof JsonObject inner) {
                object = inner;
            }
            Map<String, Value> fields = new LinkedHashMap<>();
            object.entrySet().forEach(field -> fields.put(field.getKey(), fromWire(field.getValue())));
            return new Value(Collections.unmodifiableMap(fields));
        }
        if (json.isJsonArray()) {
            List<Value> items = new ArrayList<>();
            json.getAsJsonArray().forEach(item -> items.add(fromWire(item)));
            return new Value(Collections.unmodifiableList(items));
        }
        return plain(json);
    }

    private static Value plain(JsonElement json) {
        if (json.isJsonNull()) {
            return NULL;
        }
        if (json.isJsonArray()) {
            return list(json.getAsJsonArray().asList().stream().map(Value::plain).toList());
        }
        if (json.isJsonObject()) {
            Map<String, Value> fields = new LinkedHashMap<>();
            json.getAsJsonObject().entrySet().forEach(field -> fields.put(field.getKey(), plain(field.getValue())));
            return new Value(Collections.unmodifiableMap(fields));
        }
        JsonPrimitive primitive = json.getAsJsonPrimitive();
        if (primitive.isBoolean()) {
            return new Value(primitive.getAsBoolean());
        }
        if (primitive.isString()) {
            return new Value(primitive.getAsString());
        }
        Number number = primitive.getAsNumber();
        // Gson keeps a parsed number as its text.
        boolean parsed = !(number instanceof Long || number instanceof Integer || number instanceof Short || number instanceof Byte
                || number instanceof BigInteger || number instanceof BigDecimal);
        return number(parsed ? number.doubleValue() : number);
    }

    @Override
    public boolean equals(Object other) {
        return other instanceof Value value && Objects.deepEquals(data, value.data);
    }

    @Override
    public int hashCode() {
        return data instanceof byte[] bytes ? Arrays.hashCode(bytes) : Objects.hashCode(data);
    }

    /** The value for people to read, not for storage. */
    @Override
    public String toString() {
        return data instanceof byte[] bytes ? "bytes[" + bytes.length + "]" : String.valueOf(data);
    }
}
