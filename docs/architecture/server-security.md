# Server Security Architecture

Status: baseline for 0049. The MVP implements the shape of the dual-session
model and several headers/checks; this document records the trust boundaries,
what is verified, and the gates still required before production.

## Trust boundaries and session modes

1. **Top-level direct access** (same-origin browser, new tab, independent login):
   - `HttpOnly; Secure; SameSite=Lax` session cookie with scoped `Path`;
     CSRF synchronizer token bound to session for all mutating requests;
     Origin/Referer allowlist; default no CORS.
   - Rotate session ID on login/password/privilege change; session list/revoke;
     logout/revoke invalidates immediately (including live WS).
   - PATs only for API/WebDAV/client; hashed at rest, scoped, expiring,
     revocable, last-used metadata; never placed in browser storage.
2. **Embedded Nextcloud iframe**: no reliance on third-party cookies or Storage
   Access API.
   - Server-to-server signed connector call issues a high-entropy one-time
     ticket (~60s, single-use) bound to account/file_id/permission/connector
     UUID/WOPI token reference/expiry.
   - Ticket is delivered to page in URL **fragment** (not query/logs/Referer),
     read by JS and immediately cleared; exchanged for a tab-memory short-lived
     bearer (15–30 min, renewable, JS memory only, `Authorization` header, never
     query/localStorage/Cookie).
   - Embedded endpoints accept only Bearer; top-level endpoints accept only
     Cookie/CSRF (+ PAT only where explicitly API/WebDAV). Regressions are
     security bugs. Iframe refresh shows "reopen from Nextcloud"; "open in new
     tab" enters top-level Cookie mode; no account settings/PAT mgmt in iframe;
     capability limited to the single embedded document.
3. **WebSocket**: authenticated HTTPS (or local Host loopback) issues a
   one-time WS ticket; first `hello` frame carries it; Origin checked against
   same-origin/registered connector origins; per-message authorization;
   session revocation closes live connections; tickets not in URL.
4. **WOPI / Nextcloud**: WOPI `access_token` is a separate capability from
   sessions/PATs/bearer; validate binding to file/user/permissions, expiry,
   lock state, callbacks; connector HMAC registration uses per-instance secret
   and timestamp/replay window; connector origins feed `frame-ancestors`.

Token layering (never interchangeable): Cookie session, embed memory Bearer,
WS ticket, PAT, WOPI access token, connector secret. Mapping to internal accounts
is explicit; default-deny authorization; Nextcloud ticket is delegated capability
not a login session.

## HTTP security baseline

- CSP: `default-src 'none'` or `'self'`; scripts only `'self'` + build-time
  hash/nonce, no inline/eval/CDN. Current MVP still has `style-src 'unsafe-inline'`
  and broad `connect-src`; replace with hashed/nonce styles where possible and
  exact `connect-src 'self' wss://<host>`; keep `base-uri 'none'`,
  `form-action 'self'`, `object-src 'none'`, `frame-ancestors` exact connector
  origin allowlist or `'none'`.
- HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`,
  `Cross-Origin-*` headers as appropriate; versioned immutable static cache.
- Uploads/downloads/exports: streaming, size/quota/type limits, random temp
  names, isolated dirs, no execute/macros, `Content-Disposition: attachment` +
  `nosniff`, sanitized export filenames against traversal, short-lived
  download/export credentials bound to session.
- Passwords: Argon2id; uniform login errors to prevent enumeration; backoff per
  IP+account; password change rotates/revokes sessions.
- OIDC: authorization code + PKCE, `state`/`nonce`, exact redirect allowlist,
  validate `iss/aud/exp`; do not auto-grant admin from claims; real IdP tests.
- Trusted proxies: default ignore forwarding headers; only explicit proxy
  IP/CIDR may supply `Forwarded`/`X-Forwarded-*`; external HTTPS enforced;
  request body limits; WS upgrade/timeouts.
- Multi-instance: shared sessions/tickets/locks/storage; atomic ticket consumption;
  WS broadcast or sticky routing; key rotation with `kid`; secrets outside repo
  0600 mount; first-run generation/backup procedure.
- Audit: login, password/session changes, ticket issue/exchange, permission
  changes, open/save/export, admin actions, connector registration, extension
  permission grants/denials; correlation IDs; never document content,
  passwords, full tokens. Configurable IP/UA retention.

## Current MVP status

Implemented and tested:
- Argon2id (`@node-rs/argon2`), session cookie + CSRF token checks, registration
  first user admin, `/api/auth/me`, logout, password change, sessions list/delete,
  PAT issue/list/delete with scopes.
- Connector HMAC embed-ticket issue; embed ticket single-use exchange to memory
  bearer; `/api/embed/*` Bearer-only; top-level API rejects embed bearer
  (covered by `apps/server/test/server.test.ts`); top-level cookie rejected at
  exchange endpoint.
- WS ticket required in hello, Origin check, permission re-check, viewer input
  rejection, security headers tests, WebDAV path traversal/If-Match/LOCK tests.

Gaps / hardening required:
- `auth.ts`: non-atomic JSON write; OIDC minimal RS256/JWKS handling and no IdP
  tests; not all session/token state shared/multi-instance; audit coverage and
  key rotation incomplete.
- `view-ws.ts`: state in memory only; tickets/limits/backpressure incomplete;
  permission revocation must close/degrade live sessions; single-doc ticket vs
  multiplex requirement; no reconnect/unacked handling.
- `app.ts`: CSP `style-src 'unsafe-inline'` / broad `connect-src`; placeholder
  PDF; WOPI endpoints not implemented; Zig? (none) no connector refresh/callback;
  static security headers still to finalize; no rate limiting on all sensitive
  endpoints; request body/upload limits need verification at all routes.
- `webdav.ts`: symlink containment and O(n) quota scan; in-memory locks; Basic
  auth/PAT scope checks to verify; method coverage CORS/CSRF not relevant to
  WebDAV but Origin/abuse limits.
- Multi-instance/shared adapters absent; `TicketStore`/`LockManager`/`EventBus`
  ports not defined in code yet. See [storage-and-sync.md](storage-and-sync.md).
- Deployment reverse-proxy/TLS examples, trusted proxy parsing and tests absent.
- CI gates absent: ASVS L2 checklist, ZAP, Trivy, gitleaks, Semgrep, CSP
  regression tests, SBOM/license scan.

## Threat-test matrix (minimum CI + manual)

- Third-party cookies blocked → embedded iframe flow still works; iframe refresh
  prompts reopen; open-in-new-tab works.
- Origin allowlist and `frame-ancestors` exact match; forged Origin on WS/HTTP.
- Ticket expired/replayed/wrong user/wrong doc/wrong connector; bearer in query
  rejected; cookie on embed endpoint rejected; bearer on top-level rejected.
- Session rotation on password change; revoke invalidates WS immediately; logout
  clears cookie; CSRF missing/wrong rejected including cross-site form/fetch.
- Proxy header spoofing with/without configured trusted proxy; HTTPS enforcement.
- Path traversal/symlink escape/upload size/type/quota/download filename
  sanitization; export authorization.
- CSP violation report/test; HSTS/nosniff/referrer policy; no inline script/CDN.
- Rate/backoff/brute-force limits; Argon2 cost parameters; timing/uniform errors.
- Multi-instance ticket atomicity, lock conflict, WS routing/revocation.
- ZAP baseline + authenticated scan; Trivy image/fs; gitleaks; Semgrep; dependency
  license/whitelist scan; ASVS L2 mapping with evidence.

## Acceptance

- All above tests automated where feasible, with manual ASVS/pen-test checklist
  recorded; no high/critical findings; CSP regressions block merge.
- Secrets never in repo/CI logs/artifacts; threat model and key rotation runbook
  documented; no document content in audit/logs.
