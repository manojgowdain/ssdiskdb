# Stream consumer groups (Phase 12, step 12.3)

Status: done, 2026-12-22. Parent: [all-in-one, cluster, backups](2026-12-19-all-in-one-cluster-backups.md) section 2.3.

## Storage

The stream stays the 0.5 record `x:<name>` (an array of `{id, fields}`), so
0.5 data opens unchanged. All groups of one stream live in **one new record**,
`xg:<escaped name>` (`escape_key_name`, so `:` in names cannot collide), an
encoded object:

```
{ <group>: { last: "<ms>-<seq>",
             consumers: { <name>: <last seen ms> },
             pending: [ ["<id>", "<consumer>", <delivered at ms>, <deliveries>], ... ] } }
```

`pending` is kept sorted by ID. Every group operation takes the stream's key
lock, reads the stream and the groups, and writes the groups record only when
it changed, so it never interleaves with `XADD`, `XDEL` or `XTRIM`.
`xg` is not a data prefix: KEYS, SCAN, DBSIZE and TYPE do not show it, FLUSH
removes it, the integrity check counts it as "unknown".

## Behaviour

- `XGROUP CREATE key group id|$ [MKSTREAM]` (`BUSYGROUP`; the key must exist
  unless MKSTREAM), `DESTROY`, `SETID`, `CREATECONSUMER`, `DELCONSUMER`.
- `XREADGROUP GROUP g c [COUNT n] [BLOCK ms] [NOACK] STREAMS k… id…`: `>`
  delivers entries after the group's last ID and adds them to the pending
  list (not with NOACK); an ID re-reads the consumer's own pending entries
  (a deleted entry comes back with nil fields). `BLOCK` uses the 12.2 waiter
  registry, woken by `XADD`.
- `XACK`, `XPENDING` (summary, and `[IDLE ms] start end count [consumer]`),
  `XCLAIM` (`IDLE`, `TIME`, `RETRYCOUNT`, `FORCE`, `JUSTID`, `LASTID`
  accepted), `XAUTOCLAIM` (cursor, `COUNT`, `JUSTID`, deleted IDs returned
  and dropped from the pending list), `XINFO GROUPS` (`entries-read` is nil).
- Retention: `MAXLEN` and `MINID` (existing), and **`MAXAGE <ms>`**, an
  SSDiskDB extension of `XADD`/`XTRIM` meaning `MINID <now - ms>`.
- `NOGROUP` and `BUSYGROUP` reach clients as their own error codes (no `ERR`
  in front), which Redis libraries check for.
- DEL of the stream deletes its groups. Emptying a stream with XDEL or XTRIM
  keeps them (the 0.5 record is removed when empty, the groups stay).

## Known differences

- `RENAME`/`COPY` of a stream do not carry its groups.
- A stream that expires by TTL leaves its groups record until the stream is
  deleted with DEL or the group is destroyed.
- `entries-read` and `lag` are approximations (`lag` counts entries after the
  last delivered ID).

Over gRPC and REST, and as the SDK "topic" helper, groups come with 12.4.
