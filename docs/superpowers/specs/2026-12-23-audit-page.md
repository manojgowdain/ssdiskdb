# Audit page (step 13.5)

The dashboard has written `audit_log` since step 7.6 (one row before every
non-GET data request, plus setup/sign-in, sign-out, remote connection and the
0.5 import), but nothing showed it. This step adds the page and its route.

## Route

`GET /api/audit`, admin only (`permitted`), served from the dashboard's own
database before the remote check, so it also works while the session is
connected to a remote server. GET, so reading the log is not itself logged.

Query: `limit` 1–500 (default 100), `before` (an id: keyset paging on the
primary key, newest first), `actor` (exact), `action` (prefix with `LIKE …
ESCAPE`, so `request.` means every change). Reply
`{"entries":[{id,at,actor,role,action,target,detail,remoteAddr}],"next":id|null}`;
`next` is set when one more row exists past the page (the query asks for
`limit+1`). No schema change: the `audit_log_at` index is not needed because
the order is by `id`, which grows with `at`.

## Page

"Audit log" in the Server group, for admins only (also when remote). A table
(When, Account with role badge, What, From), a filter (account; Everything,
Changes, Sign-ins, Sign-outs, Remote connections, Imports), Refresh and
**Show older**. `describeAction` turns `request.POST /api/servers/scopes`
into "Changed servers/scopes", `logout` into "Signed out", and so on; the raw
action and target are the cell's title.

## Not in this step

No retention or export: entries stay until removed from the SQLite file
(documented under Limitations). Requests made by applications with their API
keys are not logged one by one (that is the engine's traffic, covered by
metrics and the 13.4 limits); tracing (13.6) is the per-request view.

## Tests

Go: `TestLocalSignInLifecycle` (entries after a change, filter, paging flag,
400s, 401), `TestRoleMatrix` (`GET/audit` admin only), the UI route contract
(`ui-routes.json` regenerated, `GET /api/audit` spec). Vitest
`pages/Audit.test.tsx` (paging, filter query, admin only, wording).
Playwright: the page in `lib/dashboard.ts` (opens, menu) and the flow
"Audit log: a change made in the dashboard is listed".
