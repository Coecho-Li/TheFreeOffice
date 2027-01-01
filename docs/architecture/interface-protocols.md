# Interface Protocols and Plugin API Standard

Status: architecture requirement (user instruction 2026-12-31: every interface
must have a standard, documented, versioned protocol so plugins and external
integrations can rely on it). See ADR-A108 in [decisions.md](decisions.md).

## Rule

**Every interface boundary — public, local, internal, or plugin-facing — must
have a versioned protocol specification with a machine-readable schema, an
error catalog, a conformance suite and a compatibility policy.** No feature may
ship behind an undocumented ad-hoc JSON shape, a string `switch` on message
names, a raw filesystem path, or an internal function signature that third
parties could accidentally depend on.

Third-party extensions (`.tfoext` Wasm modules), native Host plugins, AI
providers, storage providers and alternative engines must be able to implement
or consume the protocol from its schema and conformance tests alone, without
reading our implementation.

## Standard formats by interface class

| Interface class | Standard wire/contract format | Notes |
| --- | --- | --- |
| Public WebSocket / event API (View API) | WebSocket subprotocol `tfo-view.v0`; JSON text frames validated by **JSON Schema 2020-12**; server→client binary frames defined by a versioned binary IDL; optional **AsyncAPI 3** channel document for discovery | `spec/schema/view/v0/*.json`, `spec/idl/view-frame-v0.md`, `spec/view-api-v0.md`; conformance traces in `conformance/` |
| Public/loopback HTTP APIs (server admin/API, Host `/host`) | **OpenAPI 3.1** + JSON Schema 2020-12 request/response bodies; standard HTTP status codes; RFC 7807-style error body with TFO code; SSE/WS events covered by AsyncAPI | `spec/openapi/server-v0.yaml` (`tfo-server-api`, spec `spec/server-api-v0.md`) and `spec/openapi/host-v0.yaml` (`tfo-host-api`, spec `spec/host-api-v0.md`); shared error schema `spec/schema/common/v0/error.schema.json`. Host API served by native Host loopback gateway; auth via Cookie+CSRF or Host bootstrap, never ambient |
| Local / plugin / provider RPC (Host bridge, Host↔engine control channel, extension host ABI, PDF worker API, storage provider/FAL/Lock Manager, AI provider adapters) | **JSON-RPC 2.0** over length-prefixed stdio / UDS / named pipe / Binder-local socket / WebSocket; method namespaces; params/result validated by JSON Schema 2020-12; binary payloads via base64 only when interface is control-plane (tile/data streams use binary frames) | JSON-RPC error uses standard `code`/`message`/`data`; `data` carries `{ tfo_code, retryable, retry_after_ms?, details? }`. Notifications have no `id`. Request cancellation via `$/cancelRequest` or explicit `cancel` method with request id. **Exception (current implementation):** private local-engine IPC v0 (`tfo-engine-ipc@0`) uses 4-byte big-endian length-prefixed JSON frames with a custom `{id, ok, result|error}` envelope (not newline JSON and not JSON-RPC 2.0); JSON-RPC 2.0 + binary frames is the planned target and requires a protocol revision |
| Binary frames (tiles, local engine data) | Versioned binary frame IDL (magic, version, type, flags, sequence, length, payload) + shared codec package and golden vectors; PNG/WebP payload magic verified | One canonical codec in shared core; both server and Host import it |
| WOPI / Nextcloud | Microsoft WOPI REST/JSON protocol subset documented with our extension points (locks, callbacks, proof-key/validation); connector-side protocol uses HMAC-signed JSON over HTTPS with timestamp/nonce | Separate endpoint namespace and token type; see [server-security.md](server-security.md) |
| WebDAV | RFC 4918 WebDAV (HTTP methods, multistatus XML, locks, ETag/If-Match) plus our quota/PAT conventions | Server and Host client share conformance cases |
| AI provider / document agent | OpenAI-compatible Chat Completions / Ollama for per-user account provider profiles; structured `{message, commands}` JSON agent reply schema (v0); backward-compatible `tfo-ai-agent.v1` native tool calling with local date/time tool and same-origin server web-search/web-fetch proxy with strict SSRF/DNS-pinning/limits/untrusted-data markers; commands filtered to the user-editable View API allowlist; content-attribution rules (`username_AI`) documented; no global key | Logged-in server edition stores multiple per-user providers in `user_ai_providers` with API keys encrypted at rest (AES-256-GCM, `tfo-ai-key-v1`); browser talks only to same-origin `/api/account/ai/*` (Cookie+CSRF, PAT rejected) and `/api/ai/tools/*`; server decrypts keys only for upstream calls (`redirect:error`, timeouts/size limits, error mapping, audit without keys/URL queries/content) and never stores chats; Host/local direct mode keeps keys in Keychain/Keystore or session memory; attribution/language/selection are session state; specs `spec/ai-agent-v0.md`, `spec/ai-agent-v1-tools.md` |
| Design tokens | W3C DTCG JSON tokens as single source, generated to CSS/Qt/Android | Already in `packages/design/tokens/tokens.json` |
| Extension package/manifest | `.tfoext` zip layout + normalized `manifest.json` validated by JSON Schema 2020-12; Ed25519/minisign signature detached/embedded per documented canonicalization | Installer rejects unknown major manifest/ABI; version + hash pinned |

External standards (HTTP, WebSocket, JSON-RPC 2.0, JSON Schema 2020-12,
OpenAPI 3.1, AsyncAPI 3, WOPI, WebDAV RFC 4918, W3C DTCG, OpenAI-compatible API)
are preferred over inventing new encodings. Custom parts are limited to the
TFO message/method catalog, error codes and binary frame layout.

## Mandatory contents of each protocol spec

Every protocol document (even private/internal ones) must define:

1. **Identity and versioning** — protocol ID, semantic version, major/minor
   compatibility rules, status (draft/stable/deprecated), owner.
2. **Transport and framing** — endpoint/transport, subprotocol/namespace,
   encoding, max frame/body/stream sizes, timeouts, backpressure/cancellation.
3. **Auth and trust boundary** — credentials/tokens, peer authentication,
   Origin checks, permission model, what is never sent (secrets/document content).
4. **Handshake and capabilities** — version/feature negotiation, mandatory vs
   optional fields, unknown field/message handling, downgrade rules.
5. **Message/method catalog** — request/response/notification/event/error
   schemas with examples, fields required/optional, limits and idempotency keys.
6. **Lifecycle and ordering** — session/document/view/transaction lifecycle,
   revision/sequence rules, reconnect/resync, cancellation, shutdown.
7. **Error catalog** — stable `E_*` codes, retryability, retry-after, mapping to
   standard error objects (JSON-RPC/HTTP).
8. **Compatibility policy** — additive minor changes allowed; breaking changes
   require a new major/version namespace, migration note and explicit decision;
   deprecation window; unknown fields ignored; unknown message types answered
   with structured error, not connection crash (unless protocol violation).
9. **Schema artifacts** — paths under `spec/schema/`, `spec/openapi/`,
   `spec/asyncapi/`, `spec/idl/` or `spec/protocols/`; schemas are normative.
10. **Conformance evidence** — executable cases linked in the protocol catalog
    and run in CI; capability registry "可用" rows must reference them.

## Protocol catalog

`spec/protocols/catalog.json` is the machine-readable index of every interface
protocol: ID, version, status, transport, schema/spec paths, auth mode,
conformance suite, and plugin visibility. CI must:

- fail if a catalog entry points to a missing spec/schema path once marked
  stable;
- fail if a plugin-facing or capability-registered feature has no protocol
  entry;
- generate protocol documentation/types from schemas where practical;
- run each protocol's conformance suite when its code changes (and at least a
  smoke subset on every PR).

Proposed catalog entries (see the JSON file for current status):

| Protocol | Boundary | Standard | Status |
| --- | --- | --- | --- |
| `tfo-view.v0` | Browser/desktop/mobile UI ↔ server or Host local gateway (WSS) | WS + JSON Schema + binary frame IDL + AsyncAPI 3 | draft (spec summary + MVP code/tests; schemas for handshake/attach/sync/view/ack/error/event/snapshot/input-command/rev-committed added; binary frame IDL `spec/idl/view-frame-v0.md` + AsyncAPI 3 `spec/asyncapi/view-v0.yaml` added in `c69b904`; additive v0 minor 1 `find_replace=1` capability, 43-command catalog (incl. Impress shape commands), `doc.find` read-only/`doc.replace` atomic semantics and `ack.result` schema documented in `spec/view-api-v0.md` §3.2 and conformance cases; executable schema/AsyncAPI runner and shared golden-vector fixtures pending) |
| `tfo-host-api.v0` | Bundled Web UI ↔ native Host loopback (`/host`, `/view`) | HTTP OpenAPI 3.1 + WS events + JSON Schema | draft (MVP reference gateway; `spec/host-api-v0.md` + `spec/openapi/host-v0.yaml` added; native Qt/Android Host pending) |
| `tfo-server-api.v0` | Browser UI / embed / Nextcloud connectors ↔ embedded server `/api/*` | HTTP OpenAPI 3.1 + JSON Schema + Cookie/CSRF + Bearer/PAT + email-code/TOTP/Passkey | draft (implemented in `apps/server`: SQLite accounts/settings/sessions/PATs/security credentials via `AuthRepository` seam, email-code login, TOTP+recovery, Passkey/WebAuthn, avatar, combined docs+WebDAV quota with 413 `E_QUOTA_EXCEEDED`, admin settings/users/roles/disable/reset-password/quota/audit, and admin mail/SMTP management (encrypted write-only password, dynamic runtime precedence admin settings > outbox > `TFO_SMTP_URL`, STARTTLS/implicit TLS/plain, connection/send test with rate limit and audit) in `GET/PATCH/PUT/DELETE /api/admin/mail`, `POST /api/admin/mail/reset`, `POST /api/admin/mail/test`; `spec/server-api-v0.md` + `spec/openapi/server-v0.yaml` updated, tests `apps/server/test/auth-features.test.ts` + `apps/server/test/mail-settings.test.ts`; pre-release intentionally does not read/migrate legacy `auth.json`/`settings.json`; `DocumentStore` persists standard-format revision files + metadata-only `meta.json`, legacy `docs/{id}.json` migrated/archived; browser frontend wired: `/api/auth/config`-driven auth panel, account overlay (profile/avatar/security/sessions/PAT/quota), admin settings/users/audit/mail UI in `packages/editor` (`685c857`, CI run `53094992944` passed; SMTP admin UI in `AccountAdmin.tsx`/`account.ts`, i18n `en`/`zh-CN`); host mode keeps logout only and embed mode hides account UI; per-user AI provider profiles and same-origin chat proxy `/api/account/ai/*` (multi-provider `openai-compatible`/`ollama`, `tfo-ai-key-v1` AES-256-GCM encrypted write-only keys, defaults/test/limits/audit, Account AI tab `AccountAi.tsx`, proxy chat in `packages/core/src/ai*.ts`); SMTP and AI-provider increments pending CI verification) |
| `tfo-engine-ipc.v0` | Host main ↔ local engine process | **current:** 4-byte BE length-prefixed JSON frames over UDS (custom `{id,ok,result\|error}`, not newline JSON); **planned:** JSON-RPC 2.0 + binary frames | draft (reference `apps/local-engine` + `host-gateway` client; `spec/engine-ipc-v0.md` + request/response schemas added; JSON-RPC 2.0/capability handles planned) |
| `tfo-host-bridge.v0` | WebView ↔ Qt/Kotlin Host `PlatformPort` | JSON-RPC 2.0 + JSON Schema | planned |
| `tfo-kit-ipc.v0` | WSD ↔ ForKit/Kit processes | Private JSON-RPC 2.0 + binary frames | planned |
| `tfo-pdf-worker.v0` | WSD/Host/engine adapter ↔ PDF surgery worker | Internal HTTP/JSON-RPC 2.0 + OpenAPI/JSON Schema + binary result | planned (spike docs in 0041) |
| `tfoext-manifest.v1` | Extension package/manifest | JSON Schema 2020-12 + zip layout + Ed25519/minisign | draft (MVP validation in `packages/extensions`; schema file pending) |
| `tfo-ext-rpc.v1` | Extension Wasm worker ↔ host supervisor/broker | JSON-RPC 2.0 over framed stdio/pipe + JSON Schema + permission mapping + binary/tile limits | planned |
| `tfo-storage-provider.v0` | Host/engine ↔ local/SAF/WebDAV storage provider; server storage adapters | JSON-RPC 2.0 + JSON Schema (or internal TS interface with schema) | planned |
| `tfo-lock-manager.v0` | Host/server ↔ document/lock manager | JSON Schema over JSON-RPC 2.0/HTTP; fencing tokens | planned |
| `tfo-ai-provider.v0` | AI sidebar/extension ↔ per-user AI provider profiles / OpenAI-compatible or Ollama endpoint; agent reply ↔ document command stream | OpenAI-compatible REST / Ollama + JSON Schema + `tfo-view.v0` commands + same-origin `/api/account/ai/*` proxy | draft (agent + attribution implemented; per-user encrypted multi-provider settings and same-origin chat proxy implemented; schemas/conformance added; streaming/extension adapter pending) |
| `tfo-ai-agent.v1` | AI sidebar ↔ per-user provider native tool calling (same-origin `/api/account/ai/chat`) + same-origin server web tool proxy (`/api/ai/tools/*`) | OpenAI-compatible `/chat/completions` / Ollama `/api/chat` native tools + OpenAPI 3.1 + JSON Schema 2020-12 | draft (backward-compatible extension of `tfo-ai-provider.v0`: bounded 6-step tool loop, local `get_current_datetime`, server web-search (Tavily/Brave/SearXNG) and SSRF-hardened web-fetch with clean-room HTML extraction, sidebar tool switches/privacy/cancel; proxy-mode tool rejection fallback; Host/local degrades gracefully to v0 single-turn; tests `packages/core/test/ai-tools.test.ts`, `apps/server/test/ai-tools.test.ts`, `apps/server/test/account-ai.test.ts`) |
| `tfo-office-formats.v0` | Core facade / HTTP import-export / Host local create+import / local engine and server document persistence | OOXML/ODF/ZIP + PDF 1.4 helper + JSON Schema 2020-12 | draft (clean-room converters + shared PDF helper + descriptor/options/import-result schemas; standard-format persistence/Host/server-store rules implemented; structured report APIs emit warnings for DOCX/ODT import/export, Writer text export and Markdown/HTML import (`c69b904`); xlsx/pptx/ods/odp/CSV/PDF warning emission and executable schema runner pending) |
| `tfo-local-doc-v0@1` | Legacy `.tfo` local workspace file ↔ local engine load (migration) | JSON envelope + JSON Schema 2020-12 | **deprecated** (read-only compatibility; never written for new saves; Host create/import and local-engine save reject `.tfo`) |
| WOPI/Nextcloud | Server ↔ Nextcloud plugin/WOPI host | WOPI REST/JSON subset + HMAC-signed connector JSON/OpenAPI | draft (connector ticket only; `/api/connectors` covered by `tfo-server-api`) |
| WebDAV | Server WebDAV endpoint; Host WebDAV client | RFC 4918 + ETag/lock/quota conventions | draft (server endpoint incl. PAT/Basic auth and per-user combined docs+WebDAV quota with 413 `E_QUOTA_EXCEEDED`; Host sync client planned) |

Catalog IDs/versions are authoritative in `spec/protocols/catalog.json`; the table above
summarizes boundaries. `tfo-server-api` captures `/api/*`, while `/view` and `/webdav`
remain separate protocol entries on the same server process.

### Versioning and artifact policy

- Each catalog entry has a protocol ID and version; wire/spec names use the major version
  (`spec/view-api-v0.md`, `spec/openapi/server-v0.yaml`, schema path `<area>/v<major>/`).
- Within a major version only additive, compatible changes are allowed (optional request/
  response fields, new enum values handled with fallback, new methods/routes). Breaking
  changes require a new major version/namespace, a migration note and an explicit
  architecture decision; deprecations get a documented window.
- `status` semantics: `planned` entries must keep `schemas: []` (no dangling schema paths)
  and `conformance: "planned..."` until artifacts exist; `draft` entries may have partial
  schemas/specs and must reference only existing files; `stable` requires at least one
  machine-readable schema, normative spec and executable conformance evidence.
- Schema `$id` values live under `https://thefreeoffice.org/spec/schema/...`; shared errors
  use `spec/schema/common/v0/error.schema.json`. OpenAPI contracts are versioned per service
  (`server-v0.yaml`, `host-v0.yaml`). Engine IPC current v0 framing is documented as-is;
  moving to JSON-RPC 2.0 is a planned protocol revision, not a silent v0 wire change.
- `node scripts/validate-protocols.mjs` statically verifies catalog fields, file existence,
  JSON/JSON Schema 2020-12 basics, `$ref` file targets, planned-entry schema policy and basic
  OpenAPI YAML presence in CI.

## Plugin-facing API requirements (0044)

Plugins/extensions are first-class consumers of standard protocols. The
extension system must expose:

- **Manifest v1 schema** (`tfoext-manifest.v1`): id, version, ABI/protocol
  version ranges, entry point, module SHA-256, signature metadata, permissions
  with scopes (exact origins for `net.outbound`), extension points and limits.
  Unknown major versions rejected; unknown fields ignored only as defined by
  schema (`additionalProperties` policy explicit).
- **`.tfoext` package format**: deterministic zip layout, no traversal/symlink/
  zip-bomb, size limits, detached or embedded Ed25519/minisign signature with
  defined canonicalization; installer verifies signature/hash before enabling.
  Server default rejects unsigned packages; admin allow requires warning/audit.
- **Host ABI/RPC v1** (`tfo-ext-rpc.v1`): JSON-RPC 2.0 lifecycle methods
  (`initialize`, `activate`, `deactivate`, `shutdown`), event notifications
  (`doc.changed`, `selection.changed`, ...), host-call methods grouped by
  permission (`doc.*`, `files.*`, `net.fetch`, `clipboard.*`, `ai.*`,
  `secret.use`, `ui.*`, `http.route`/`events.subscribe`/`user.read` on server).
  Each method has JSON Schema params/result, permission mapping, size/rate limits,
  idempotency/timeout rules and structured errors (`E_EXT_PERMISSION_DENIED`,
  `E_EXT_SCOPE_DENIED`,...). No WASI/raw filesystem/process methods exist.
- **Extension points**: client command/menu registration, declarative sidebar,
  AI provider adapter, import/export hooks, server namespaced HTTP routes,
  read-only event hooks, declarative settings — each point has its own schema
  and version in the manifest. Arbitrary HTML/script UI, native code, storage
  providers and content-write hooks are forbidden in v1.
- **UI/declarative schema** for settings/sidebar contributions: JSON schema
  describing controls/validation/localization keys, rendered by the host, never
  arbitrary remote script.
- **Broker enforcement**: host checks permission+scope+params+limits on every
  RPC, commits writes transactionally, injects secrets without exposing plaintext,
  validates outbound HTTP against exact origin/SSRF/DNS-rebinding/redirect rules,
  and writes audit records the extension cannot modify.
- **Portability**: the same manifest and RPC contract applies on desktop,
  Android and server (server exposes only its allowed server extension points).
  SDK/type definitions are generated from the JSON Schemas; reference extensions
  `doc-stats`, `openai-compatible-provider`, `server-webhook` and malicious
  fixtures exercise the contract in CI.

## Migration of current ad-hoc interfaces

| Current code | Problem | Protocol target |
| --- | --- | --- |
| `apps/local-engine/src/protocol.ts` / `engine.ts` | 4-byte BE length-prefixed JSON frames (not newline JSON) with custom `{id, ok, result\|error}` envelope, string switch, single connection, raw path access (standard-format save + legacy `.tfo` read-only compatibility only) | `tfo-engine-ipc.v0` current framing documented; framed JSON-RPC 2.0 + binary tiles + capability handles planned |
| `apps/host-gateway/src/app.ts` `/host/*` routes | hand-written routes, no OpenAPI, crosses app import | `tfo-host-api.v0` OpenAPI (`spec/openapi/host-v0.yaml`) + shared View API gateway |
| `apps/server/src/app.ts` `/api/*` routes | hand-written routes (core auth/account/admin/docs/embed/connector routes covered by OpenAPI + shared `E_*` error schema; some edge routes/WOPI still outside schema) | `tfo-server-api.v0` OpenAPI (`spec/openapi/server-v0.yaml`) + shared `E_*` error schema; complete coverage and runtime validation planned |
| `packages/extensions/src/wasm-worker.ts` / `broker.ts` | Node worker scalar call, broker not on RPC path | `tfo-ext-rpc.v1` + `tfoext-manifest.v1` native runtime |
| `apps/server/src/view-ws.ts` | JSON shapes in TS; schemas/IDL/AsyncAPI now documented (`c69b904`), but no executable schema/AsyncAPI runner or shared binary golden-vector fixtures | `tfo-view.v0` JSON Schema + IDL + AsyncAPI + executable conformance runner |
| Internal storage/auth/locks | Accounts/settings/security credentials in SQLite (`AuthRepository` seam); docs/avatars/audit on files; tickets/locks/WS/rate-limit in process memory | `tfo-storage-provider.v0`/`tfo-lock-manager.v0` interfaces + adapter conformance; PostgreSQL/MySQL `AuthRepository` adapters planned |
| `packages/core/src/sync.ts` | pure functions only | Host WebDAV sync state machine protocol + persistent journal schema |

## Acceptance

- `spec/protocols/catalog.json` lists every boundary/protocol with version,
  owner, schema/spec paths, auth, conformance suite and visibility; CI validates
  paths and required fields.
- Each public/plugin-facing protocol has normative schema files (JSON Schema
  2020-12 / OpenAPI 3.1 / AsyncAPI where applicable), error catalog, versioning
  policy, examples and an executable conformance suite.
- Extension SDK types/docs are generated/derived from the manifest and RPC
  schemas; reference + malicious extensions pass the same contract.
- No new interface or feature merges without a catalog entry and conformance
  evidence; breaking changes require a new major version and explicit decision.
