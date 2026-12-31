# TheFreeOffice

A free (LGPL-3.0-or-later) office suite built around LibreOfficeKit (LOK):
Writer, Calc, Impress and PDF viewing/editing, two browser-compatible UIs
(desktop and mobile) sharing one core, a direct-access collaboration server,
and an offline local client mode with a separate local engine process.

This repository is the **version 1 implementation workspace** (branch
`start` for implementation; `main` stable, `dev` latest). Planning documents
live in `dev-docs/Start/`.

## Architecture implemented in this MVP

```
packages/core        Shared pure TS: document model + semantic commands,
                     DocSession (rev/snapshot/event buffer/per-user undo),
                     View API v0 protocol + client, sync conflict rules,
                     permissions, a11y semantic mirror, AI client, i18n,
                     capability registry validation.
packages/design      DTCG JSON tokens (single source) -> generated CSS vars,
                     accessible primitives CSS.
packages/editor      Shared React UI: canvas visual renderer + semantic mirror
                     + input proxy (IME), structured accessible editor,
                     AI sidebar (user-supplied key, local only), conflict dialog.
packages/extensions  Extension manifest validation, permission broker with
                     scopes/audit/crash suspend, WASI-free wasm-in-worker runner.
apps/server          Direct-access server: Argon2id accounts, Cookie+CSRF and
                     embedded one-time-ticket->memory Bearer isolation, PAT,
                     OIDC (PKCE), View API v0 WSS multiplexer, built-in WebDAV
                     with ETag/LOCK/quota, connectors/WOPI ticket issuance,
                     uploads/exports, audit log, CSP/security headers.
apps/local-engine    Standalone local engine over Unix domain socket (LOK
                     contract stand-in; same document commands as server).
apps/host-gateway    Loopback-only local gateway: one-time bootstrap -> host
                     session, /host local FAL file API, local View API -> UDS
                     IPC -> engine, serves bundled desktop/mobile UI.
apps/ui-desktop      Vite + React desktop shell (also served at `/` by server).
apps/ui-mobile       Vite + React mobile shell (served at `/m/` by host).
spec/                View API v0 specification.
conformance/         Machine-readable conformance case list.
fonts/               Free font baseline manifest and substitution policy.
```

Production builds replace the mock LOK stand-ins (synthetic document model and
tile renderer) with the real headless LibreOfficeKit process behind the same
interfaces. See `dev-docs/Start/` for full planned native hosts, PDF surgery
and distribution details; this environment has no LibreOffice/Qt/Android
toolchain, so native hosts are documented interfaces rather than compiled
binaries.

## Quick start

Requires Node 20+.

```bash
npm install --no-audit --no-fund --legacy-peer-deps
npm run build:tokens
npm run typecheck
npm test
npm run build            # builds both UIs into apps/*/dist

# Server (direct WebDAV + collaboration + host of desktop UI)
TFO_DATA_DIR=/tmp/tfo-data TFO_UI_DIR=$PWD/apps/ui-desktop/dist npm run dev:server
# open http://127.0.0.1:8787, register first account (becomes admin)

# Local offline client mode (host gateway + bundled UI + local engine over UDS)
TFO_LOCAL_ROOT=/tmp/tfo-local npm run dev:host
# open the printed one-time bootstrap URL (it redirects to /app/)
```

Server configuration via environment: `HOST`, `PORT`, `TFO_PUBLIC_URL`,
`TFO_DATA_DIR`, `TFO_UI_DIR`, `TFO_MOBILE_UI_DIR`, `TFO_COOKIE_SECURE`,
`TFO_CONNECTOR_SECRET`, `TFO_TRUSTED_PROXIES`, `TFO_MAX_UPLOAD_BYTES`,
`TFO_QUOTA_BYTES`, `TFO_OIDC_ISSUER`, `TFO_OIDC_CLIENT_ID`,
`TFO_OIDC_CLIENT_SECRET`, `TFO_OIDC_REDIRECT_URI`.

Server endpoints:
- `POST /api/auth/register|login|logout`, `GET /api/auth/me`,
  `GET/DELETE /api/auth/sessions`, `POST /api/auth/password`,
  `GET/POST/DELETE /api/auth/tokens`, OIDC start/callback.
- `GET/POST /api/docs`, `GET/DELETE /api/docs/:id`, history/snapshot,
  `POST /api/docs/:id/share|view-ticket|save`, `GET .../export?format=txt|pdf`.
- `/api/embed/exchange|me|doc|ws-ticket|refresh` (Bearer only).
- `POST /api/connectors`, `POST /api/connectors/:uuid/embed-ticket` (HMAC).
- `/webdav/*` (Basic/PAT Bearer: GET/HEAD/PUT/DELETE/PROPFIND/MKCOL/MOVE/COPY/LOCK/UNLOCK).
- `WSS /view` with subprotocol `tfo-view.v0`.

## Tests

`npm test` runs:
- `packages/core/test` — commands, idempotency, per-user undo/redo, protocol
  frames, capability negotiation, sync conflict defaults, a11y mirror, AI
  endpoint validation.
- `packages/extensions/test` — manifest/capability/scope enforcement, defaults,
  audit, crash suspension, wasm worker execution.
- `apps/server/test` — accounts, CSRF, document flow, WS edit/save, sharing
  read-only enforcement, WebDAV, connector signing and embedded Bearer
  isolation, security headers.
- `apps/host-gateway/test` — one-time bootstrap, local file create, local View
  API through UDS engine, save to disk.

## Licensing

Self-developed code is LGPL-3.0-or-later (`LICENSE`). Documentation and
specifications are CC BY-SA 4.0. Based on LibreOffice/LibreOfficeKit; see
`NOTICE`. Contributions use DCO 1.1 (`DCO`, `CONTRIBUTING.md`). Never bundle
proprietary fonts or AGPL/GPL-incompatible dependencies in this repository.
