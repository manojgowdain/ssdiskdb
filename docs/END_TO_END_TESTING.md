# End-to-End Testing Guide

This guide separates automated repository tests from manual browser checks.
Passing these checks does not prove Redis compatibility or production readiness.

## Automated validation

From the repository root:

```powershell
npm run build
npm run typecheck
node --test tests/scan.test.js tests/namespace.test.js tests/grpc.test.js tests/auth.test.js tests/cli.test.js
```

Run the complete test suite when validating a release:

```powershell
npm test
```

The focused tests cover:

- Local key pagination, filtering, cursor behavior, and advanced storage types:
  `tests/scan.test.js`.
- Tenant scoping, advanced key listing, and namespace flush:
  `tests/namespace.test.js`.
- gRPC authentication, namespace isolation, and paginated key listing:
  `tests/grpc.test.js`.
- Dashboard authentication, role checks, method allowlisting, paging, remote
  RPC namespacing, and flush behavior: `tests/auth.test.js`.
- CLI help, local data methods, and destructive-operation confirmation:
  `tests/cli.test.js`.

The HTTP and gRPC tests start real local listeners and exercise them with Node's
HTTP/fetch and gRPC clients. They are integration tests, not browser automation.

## Manual dashboard smoke test

1. Build and start the local dashboard:

   ```powershell
   npm run build
   node dist/cjs/cli.js start --path .\tmp-dashboard --port 8971 --grpc-port 0
   ```

2. Open the setup link printed by `ssdiskdb start` (or run
   `ssdiskdb credentials --username NAME --password PASSWORD` first), create the
   admin account, and sign in at `http://127.0.0.1:8971`.
3. Add a String, Hash field, and Sorted Set member. Confirm they appear in the
   explorer.
4. Create a List or JSON document through Data Operations. Search for it, use
   the type filter, and verify its structure is identified.
5. Set the page size to 50 and check Previous/Next with more than 50 records.
   Search and change the type filter; each should reset to the first page.
6. Log in as a junior account and confirm reads work while writes, flush, and
   sub-account administration are denied.
7. Exercise destructive operations only in a disposable database; confirm the
   browser prompt and explicit server-side confirmation requirement.
8. Use `/health` only as an HTTP liveness check. It does not assert storage
   readiness or external dependency health.

## E2E limits

No browser-driven visual, accessibility, mobile-layout, or cross-browser test
is currently configured. The dashboard's generated JavaScript is syntax-checked
from the served HTML, and its endpoints are exercised over HTTP, but no
automated browser renders or interacts with the UI. RESP tests verify protocol
behavior separately; a live Redis-client compatibility matrix is not run by
this guide.
