---
title: "SSDiskDB HTTP API: Read and Write Data with curl"
description: "Fetch and change SSDiskDB data over plain HTTP or HTTPS: one URL per operation, GET for reads, a key resource, Basic sign-in, OpenAPI and any language or tool."
keywords: ["SSDiskDB HTTP API","SSDiskDB REST API","key value database HTTP API","fetch data from SSDiskDB with curl","SSDiskDB OpenAPI","database API over HTTPS"]
slug: /rest-api/
sidebar_position: 3
---

The HTTP API reaches every data operation of SSDiskDB with plain HTTP requests. You need nothing but curl, `fetch` or the HTTP library of your language: no SDK, no driver, no special protocol. It is served by the same port as the dashboard, 8971 by default, and over HTTPS when the server has a [TLS certificate](/security/tls/).

## Before you start {#setup}

Every request signs in as a **server ID** with its **API key**. Create one on the database server:

```bash
ssdiskdb server add my-app
```

It prints the API key. The examples below read both from the shell:

```bash
export SERVER_ID=my-app
export API_KEY=<the printed key>
```

The data you see is that server ID's own namespace. Another server ID, the dashboard's main keyspace and other applications are invisible to it.

## Write and read a key {#kv}

The simplest way is the key resource, `/v1/kv/<key>`:

```bash
# Write. The body is the value: JSON is stored as JSON, text as text, anything else as bytes.
curl -u "$SERVER_ID:$API_KEY" -X PUT http://localhost:8971/v1/kv/user:1 \
  -H 'Content-Type: application/json' -d '{"name": "Asha"}'

# Write with an expiry of one hour (in milliseconds)
curl -u "$SERVER_ID:$API_KEY" -X PUT 'http://localhost:8971/v1/kv/session:9?ttl=3600000' \
  -H 'Content-Type: text/plain' -d 'signed in'

# Read
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/kv/user:1
```

```json title="Answer"
{"key":"user:1","type":"string","ttl":null,"value":{"name":"Asha"}}
```

`GET /v1/kv/<key>` reads a key of any type: a hash as an object, a list or set as an array, a sorted set as members with scores, a stream as its entries, a JSON document as itself. `ttl` is the time left in milliseconds, or `null` if the key never expires. A value stored as bytes comes back as the raw bytes, with `Content-Type: application/octet-stream`, so you can store and serve a file:

```bash
curl -u "$SERVER_ID:$API_KEY" -X PUT http://localhost:8971/v1/kv/avatar:1 \
  -H 'Content-Type: image/png' --data-binary @avatar.png
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/kv/avatar:1 -o avatar.png
```

`DELETE /v1/kv/<key>` deletes a key of any type and answers `{"deleted": true}`, or `false` if there was none. A key name can contain slashes.

## Call any operation {#operations}

`POST /v1/<operation>` runs any of the 94 operations. The body is a JSON array of its arguments, in the order the [API reference](/api/) shows:

```bash
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/incrby -d '["views", 5]'
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/hset -d '["profile:1", "city", "Mysuru"]'
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/zrevrange -d '["scores", 0, 9, {"withScores": true}]'
```

The answer is always `{"result": ...}`. Operations without arguments take an empty body.

Operations that only read also answer `GET`, with each argument as a path segment and options as query parameters. Use it from a browser address bar, a monitoring check or anything that can only send `GET`:

```bash
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/get/user:1
curl -u "$SERVER_ID:$API_KEY" http://localhost:8971/v1/lrange/jobs/0/-1
curl -u "$SERVER_ID:$API_KEY" 'http://localhost:8971/v1/zrevrange/scores/0/9?withScores=true'
curl -u "$SERVER_ID:$API_KEY" 'http://localhost:8971/v1/scanKeys?match=user:*&count=100'
```

A segment becomes a number where the operation expects one. For arguments that don't fit in a path, such as the list of keys of `mget`, send the whole array as `args`:

```bash
curl -u "$SERVER_ID:$API_KEY" -G http://localhost:8971/v1/mget --data-urlencode 'args=[["user:1","user:2"]]'
```

A `GET` never changes data. An operation that writes answers `405` to it.

## Sign-in {#authentication}

Any of these works. Pick what your tool supports best:

| Headers | Example |
| --- | --- |
| Basic authentication, server ID as user name | `curl -u my-app:<api-key>` |
| Bearer token and server ID | `Authorization: Bearer <api-key>` and `X-Server-Id: my-app` |
| API key header and server ID | `X-API-Key: <api-key>` and `X-Server-Id: my-app` |

No key answers `401`; a wrong key, an unknown or blocked server ID, or an address outside the server's allow list answers `403`. The dashboard's sign-in cookie does not work here: the HTTP API is for applications.

Keep the key on servers. A request from a web page would show the key to every visitor, and SSDiskDB refuses requests that a browser sends from another site.

## From your language {#languages}

```js title="JavaScript (fetch)"
const auth = "Basic " + btoa(`my-app:${process.env.API_KEY}`);
const response = await fetch("http://localhost:8971/v1/get/user:1", { headers: { Authorization: auth } });
const { result } = await response.json();
```

```python title="Python (requests)"
import os, requests

reply = requests.post("http://localhost:8971/v1/hgetall", json=["profile:1"], auth=("my-app", os.environ["API_KEY"]))
reply.raise_for_status()
print(reply.json()["result"])
```

```go title="Go (net/http)"
body := strings.NewReader(`["views", 1]`)
req, _ := http.NewRequest("POST", "http://localhost:8971/v1/incrby", body)
req.SetBasicAuth("my-app", os.Getenv("API_KEY"))
res, err := http.DefaultClient.Do(req)
```

```php title="PHP"
$context = stream_context_create(["http" => [
    "header" => "Authorization: Basic " . base64_encode("my-app:" . getenv("API_KEY")),
]]);
$answer = json_decode(file_get_contents("http://localhost:8971/v1/get/user:1", false, $context), true);
```

For Python and Go there are also [native clients](/sdks/), which handle bytes, retries and errors for you.

## OpenAPI {#openapi}

`GET /v1/openapi.json` describes every route and operation in OpenAPI 3.1, and `GET /v1` lists the operations as JSON with their arguments and answers. Neither needs a sign-in. Import the description into Postman, Insomnia or Swagger UI, put it in an API gateway, or generate a client:

```bash
curl -s http://localhost:8971/v1/openapi.json -o ssdiskdb-openapi.json
npx @openapitools/openapi-generator-cli generate -i ssdiskdb-openapi.json -g typescript-fetch -o ./ssdiskdb-client
```

## HTTPS {#https}

Start the server with a certificate and the same API answers over HTTPS on the same port:

```bash
ssdiskdb start --tls-cert cert.pem --tls-key key.pem
curl -u "$SERVER_ID:$API_KEY" https://db.example.com:8971/v1/get/user:1
```

You can also put SSDiskDB behind a reverse proxy such as nginx or Caddy that handles the certificate. See [TLS and HTTPS](/security/tls/).

## Values and errors {#values}

Values keep their type: numbers stay numbers and objects stay objects. Bytes inside a JSON body are written `{"$ssdb": "buffer", "base64": "..."}`, in requests and in answers. Errors are JSON with a message, `{"error": "..."}`, and a status: `400` for wrong arguments, `404` for an unknown operation or key, `413` for a body over 16 MiB, `503` when the database is read-only. The [API overview](/api/#errors) has the full table.

## Frequently asked questions {#faq}

### Is this a REST API? {#faq-1}

Partly. `/v1/kv/<key>` is a resource you `GET`, `PUT` and `DELETE`. The rest is one URL per operation, because a database has many more operations than HTTP has verbs. Both are described in OpenAPI.

### How is this different from /api/rpc? {#faq-2}

[`/api/rpc`](/guides/how-to-use-http-api/) is the endpoint the native clients use: one URL, with the operation name in the body. It does the same work. The HTTP API is easier to call by hand, adds `GET` and the key resource, and has an OpenAPI description.

### Can I use it from a browser? {#faq-3}

Not with an API key in the page, because anyone could copy it. Call it from your backend, and have the browser talk to your backend.

## Related documentation {#related}

- [API reference: every operation](/api/)
- [Authentication and API keys](/security/authentication/)
- [TLS and HTTPS](/security/tls/)
- [gRPC](/grpc/)
- [Redis compatibility](/resp/)
