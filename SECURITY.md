# Security

## Reporting
Report vulnerabilities privately to the maintainers (GitHub Security
Advisories on the repository). Do not open public issues for undisclosed
vulnerabilities. Include reproduction steps, affected version/commit and
impact.

## Baseline implemented in this repository
- Argon2id local passwords; uniform login errors; per IP+account backoff.
- Top-level sessions use HttpOnly/SameSite=Lax cookies plus per-session CSRF
  synchronizer token; rotation on password change; session list/revoke.
- Passwords/PATs are stored hashed; PATs support scopes, expiry and revocation.
- Embedded Nextcloud mode: HMAC-signed connector ticket issuance, one-time
  high-entropy ticket in URL fragment, exchanged for a memory-only bearer token;
  embedded endpoints accept Bearer only, top-level endpoints accept cookie/PAT only.
- WebSocket requires one-time ticket in first `hello` frame, checks Origin
  against same-origin/registered connector origins and re-checks permissions
  per command.
- CSP `default-src 'self'`, no inline script/eval/CDN, `frame-ancestors` exact
  connector origin allowlist (default `'none'`), `nosniff`, referrer policy,
  HSTS on HTTPS.
- WebDAV: path traversal rejection, ETag preconditions, lock manager,
  per-user quota, upload size limits, attachment downloads with sanitized
  names.
- Audit log JSONL records auth/ticket/session/share/save/export actions with
  correlation IDs, excluding document content, passwords and full tokens.

## Out of scope / future work
OWASP ASVS L2/ZAP/Trivy/gitleaks/Semgrep gates, real LibreOfficeKit sandboxing,
multi-instance shared state (Redis/DB), OIDC integration tests against a real
IdP, and TLS termination (Caddy/nginx examples) are tracked in `dev-docs/`.
