# SSDiskDB error contract (v1)

How each transport reports a failure **today** (Node 0.5, `852bdf0`). Every
1.x implementation, the Rust engine included, must answer with the same
status, the same body shape and the same message text. The Python and Go
clients, and users' code, match on them.

Sources: `legacy/node-0.x/core/service.ts` (`OperationError`, `statusForError`),
`legacy/node-0.x/dashboard/server.ts` (`/api/*`), `legacy/node-0.x/dashboard/http-api.ts` (`/v1`),
`legacy/node-0.x/core/grpc/server.ts` (`mapError`), `legacy/node-0.x/core/control.ts`,
`legacy/node-0.x/core/resp/protocol.ts`.

## 1. Error kinds raised by the engine

| Kind | Raised by | Example message |
|---|---|---|
| `OperationError(400)`: unknown operation | `callOperation` | `Unknown operation: <name>` |
| `OperationError(400)`: arguments not an array | `callOperation`, `callAdminOperation` | `Arguments must be a JSON array` |
| `OperationError(403)`: read-only account | `callOperation` with `readOnly` (junior dashboard account) | `<op> is not allowed for read-only accounts` |
| `OperationError(400)`: needs confirmation | CLI and dashboard calls of `requiresConfirmation` operations | `<op> requires confirmation` |
| `OperationError(400)`: unknown maintenance operation | `callAdminOperation` | `Unknown maintenance operation: <name>` |
| `OperationError(400)`: not local | `callAdminOperation` on a remote client | `<op> is only available on a local database` |
| `TypeError`, `RangeError`, `SyntaxError` | argument validation inside operations; JSON parsing | operation-specific, e.g. `rateLimit limit must be an integer of at least 1` |
| `ReadOnlyError` (`code = "READONLY"`) | a write while the database is read-only | `READONLY Write rejected: the database is in read-only mode` |
| `RateLimitError` (1.0, step 13.4) | the API key's request limit is reached | `the request limit of this API key is reached: retry in 250 ms` |
| `PermissionError` (1.0, step 13.2) | the API key's scopes do not allow the operation, key or pub/sub call | `NOPERM this API key has no 'write' permission (set)` |
| LevelDB `LEVEL_LOCKED` / `LEVEL_DATABASE_NOT_OPEN` | the folder is open in another process, or closed | from the binding |
| `BackupBusyError` | a backup task already runs | backup-specific |
| `BackupFormatError` | a damaged or foreign backup file | backup-specific |
| anything else | an internal failure | any |

`statusForError(error)`: `OperationError` → its status; `TypeError`,
`RangeError` and `SyntaxError` → **400**; `PermissionError` → **403**;
`RateLimitError` → **429**;
everything else → **500**.

## 2. HTTP RPC: `/api/handshake`, `/api/heartbeat`, `/api/rpc`

Used by the Node remote client, `python-sdk` and `go-sdk`.

| Case | Status | Content-Type | Body (exact text) |
|---|---|---|---|
| handshake: key or server ID not allowed | 403 | text/plain | `Forbidden: Invalid API Key or Server ID` |
| heartbeat or rpc: not allowed | 403 | text/plain | `Forbidden: Client server not allowed` |
| rpc: any error from §1 | `statusForError` | text/plain | `RPC Error: <message>` |
| heartbeat: any error | `statusForError` | text/plain | `Error: <message>` |
| rpc: body is not JSON | 400 (SyntaxError) | text/plain | `RPC Error: <JSON.parse message>` |
| success | 200 | application/json | `{"result": …}` (`$ssdb` tags when the request has `"wire": 2`) |

Notes that must be kept:
- `ReadOnlyError` is **500** on `/api/rpc` (it is not a TypeError), but
  **503** on `/v1`.
- Clients strip the `RPC Error: ` prefix (`python-sdk/_transport.py`
  `_parse`, `go-sdk/client.go`) and treat 403 as an authentication error,
  and 502/503/504 as a proxy error. A `PermissionError` on `/api/rpc` is
  therefore 403 `RPC Error: NOPERM …`: the message says which scope refused.

## 3. REST: `/v1/*`

Body: `{"error": "<message>"}`, `Content-Type: application/json; charset=utf-8`.

| Case | Status | Message (exact) |
|---|---|---|
| no API key | 401 | `Send your server ID and API key: Authorization: Bearer <api-key> with X-Server-Id, or Basic authentication` |
| key or server ID not allowed | 403 | `This server ID and API key are not allowed` |
| unknown operation | 404 | `There is no operation called <name>. GET /v1 lists them.` |
| `GET` on an operation that writes | 405 | `<name> changes data: send it with POST` |
| method other than GET or POST on `/v1/<op>` | 405 | `Use GET or POST` |
| method other than GET, PUT or DELETE on `/v1/kv/<key>` | 405 | `Use GET, PUT or DELETE` |
| `/v1/kv/` without a key | 400 | `Name a key: /v1/kv/<key>` |
| `/v1/kv/<key>` that does not exist | 404 | `There is no such key` |
| `/v1/kv/<key>` of a type it cannot read | 400 | `Use the <type> operations to read this key` |
| bad `ttl` query value | 400 | `ttl must be a whole number of milliseconds, 1 or more` |
| body is not JSON | 400 | `The body is not valid JSON` |
| body is not an array | 400 | `The body must be a JSON array of arguments` |
| bad percent-encoding in the path | 400 | `The path is not valid percent-encoding` |
| body over 16 MiB | 413 | `The request body is larger than 16 MiB` |
| `ReadOnlyError` | 503 | `READONLY Write rejected: …` |
| any other error from §1 | `statusForError` | `<message>` |

## 4. gRPC (`ssdiskdb.v1.SSDiskDB`)

| Case | Code | Details |
|---|---|---|
| no API key metadata | `UNAUTHENTICATED` | `Authentication required` |
| key or registration not allowed | `UNAUTHENTICATED` | `Invalid API key or server registration` |
| server ID differs from the one the key belongs to | `PERMISSION_DENIED` | `Server identity mismatch` |
| batch longer than the limit | `RESOURCE_EXHAUSTED` | `Batch exceeds the <n> operation limit` |
| `OperationError(403)` | `PERMISSION_DENIED` | `<message>` |
| `PermissionError` | `PERMISSION_DENIED` | `NOPERM <reason>` |
| `RateLimitError` | `RESOURCE_EXHAUSTED` | `the request limit of this API key is reached: retry in <ms> ms` |
| `OperationError(400)`, `TypeError`, `RangeError`, `SyntaxError` | `INVALID_ARGUMENT` | `<message>` |
| `LEVEL_LOCKED`, `LEVEL_DATABASE_NOT_OPEN` | `FAILED_PRECONDITION` | `<message>` |
| anything else (including `ReadOnlyError`) | `INTERNAL` | `Internal database error` (the real message is hidden) |

## 5. CLI control channel (`POST /call`, loopback)

| Case | Status | Body |
|---|---|---|
| wrong path or method | 404 | `{"error": "Not found"}` |
| wrong token | 403 | `{"error": "Invalid control token"}` |
| shutdown not supported by the process | 400 | `{"error": "This process does not accept a shutdown request"}` |
| any error from §1 | `statusForError` | `{"error": "<message>"}` |

## 6. RESP (Redis protocol)

An error reply keeps its message when it starts with one of `ERR`,
`WRONGTYPE`, `NOAUTH`, `EXECABORT`, `NOPROTO`, `WRONGPASS`, `READONLY`,
`NOPERM`, `NOGROUP`, `BUSYGROUP` followed by a space. Any other message gets an `ERR ` prefix.

| Case | Reply |
|---|---|
| unknown command | `ERR unknown command …` |
| not signed in | `NOAUTH Authentication required.` |
| `HELLO` with AUTH before signing in | `NOAUTH HELLO must be called with the client already authenticated, …` |
| wrong password | `WRONGPASS invalid username-password pair or user is disabled.` |
| `HELLO` with an unknown protocol version | `NOPROTO unsupported protocol version` |
| `EXEC` after a queued command failed | `EXECABORT Transaction discarded because of previous errors.` |
| wrong number of arguments | `ERR wrong number of arguments` |
| non-UTF-8 name argument | `ERR <what> must be valid UTF-8 text` |
| not a float / not an integer / negative | `ERR value is not a valid float` / `ERR value is not an integer or out of range` / `ERR value is out of range, must be positive` |
| syntax error | `ERR syntax error` |
| stale `SCAN` cursor | `ERR invalid cursor; start the scan again from 0` |
| a write in read-only mode | `READONLY Write rejected: …` |
| the key's scopes refuse the command (step 13.2) | `NOPERM <reason>` |
| the key's request limit is reached (step 13.4) | `ERR the request limit of this API key is reached: retry in <ms> ms` |

## 7. Rules for 1.x

1. Everything above is frozen for `v1`. Changing a status, a gRPC code, a
   body shape or one of the exact messages above is a breaking change.
2. Messages that come from argument validation inside operations (§1, third
   row) must keep the same wording. The differential harness (plan step
   5.41) compares them.
3. Machine-readable codes may be **added** later (for example a `code` field
   in the `/v1` JSON body and gRPC error details). Existing fields and texts
   stay.
4. The known differences between transports (§2 notes: read-only is 500 on
   `/api/rpc`, 503 on `/v1`, `INTERNAL` on gRPC) are kept in 1.0. Aligning
   them is a separate decision for a later version.
