# Security Review Notes

## Scope and limitations

This is a repository-level review of configuration and implementation paths
related to network exposure, authentication, and the recent RESP listener. It
is not a penetration test, dependency audit, formal threat model, or claim that
the system is safe for public exposure. Findings should be revalidated before
production deployment.

## Findings

| Severity | Finding | Status / mitigation |
|---|---|---|
| High | The RESP listener previously bound to all interfaces without auth. | Fixed in this pass: CLI default is loopback; a non-loopback bind requires a password and TLS key/certificate. Docker Compose no longer publishes RESP by default. |
| Medium | RESP is a small command subset, not a complete Redis protocol. Unsupported operations can surprise clients. | Documented as partial; bounded parser and per-socket response ordering added. Differential interoperability testing remains required. |
| High | RESP password and traffic would be exposed on the network without TLS. | Non-loopback configuration now requires TLS as well as a password. TLS clients must validate the server certificate. |
| High | Existing dashboard credential/session/API-key handling has areas requiring a dedicated security design review (password hashing, session controls, CSRF, rate limiting, secret handling). | Not remediated by the RESP changes. Do not treat dashboard auth as hardened by this review. |
| High | gRPC and dashboard bind/deployment defaults need a separate exposure review; a secure RESP listener does not protect other listeners. | Not remediated here. Restrict network access and terminate TLS according to deployment requirements. |
| Medium | Per-key locks, Pub/Sub state, and transaction state are process-local. | Multi-process access to one LevelDB directory and distributed consistency are unsupported. |
| Medium | Application-level data encryption does not replace transport TLS and does not cover every metadata/configuration record. | Use TLS for network services and review encryption key lifecycle independently. |

## RESP safeguards implemented

- Default host is `127.0.0.1`.
- Only literal `127.0.0.1` and `::1` are treated as loopback for bypassing
  external-listener protections.
- Other bind addresses require both a configured password and TLS key/cert.
- TLS minimum is 1.2; mutual TLS can be requested with a configured CA.
- Password comparison hashes both inputs to fixed-length digests before using
  `timingSafeEqual`.
- Requests are size-bounded and malformed requests close the socket.
- Commands from one connection are executed in receive order.
- Docker Compose does not enable or publish the RESP port by default.

## Operational guidance

- Keep RESP on loopback unless remote access is essential. For remote use,
  provide a trusted certificate, strong unique password, firewall restrictions,
  and preferably mutual TLS.
- Do not put credentials in command history or publicly exposed environment
  listings; use a secret manager in production.
- Do not expose dashboard/gRPC listeners solely because RESP is protected.
- Test certificate rotation, shutdown behavior, authentication failures, and
  network policy in the deployment environment.
- Re-run this review after changing listener defaults, auth, TLS, or key
  storage.
