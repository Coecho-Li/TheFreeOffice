# TheFreeOffice Architecture

Status: architecture baseline for the version 1 implementation (branch `start`).
Last updated: 2026-12-31.

This directory turns the confirmed decisions in `dev-docs/Start/decisions/0040–0050`
into concrete module boundaries, interfaces, migration steps and acceptance gates.
It also records the gap between the current TypeScript MVP and the production
target so that the next implementation phases do not accidentally harden
prototype assumptions.

## Current baseline (important)

The `start` branch currently contains a **protocol/UI/security skeleton with a
synthetic reference engine**. It is useful for exercising View API v0, the
authentication/session model, WebDAV, the local Host gateway and the shared
editor shell. It is **not** yet wired to LibreOfficeKit (LOK), Qt or Android.

| Area | What exists today | What is still a prototype / placeholder |
| --- | --- | --- |
| Shared core | `packages/core`: document model, semantic commands, `DocSession`, View API codec/client, sync rules, permissions, a11y mirror, AI validation, i18n, capability registry | `DocData`/`DocSession` is a synthetic model. Production document authority must be LOK. |
| Server | `apps/server`: accounts/sessions/CSRF, embedded ticket → memory Bearer, PAT, OIDC (minimal), WebDAV, View API WSS, connectors HMAC, audit, security headers, clean-room standard-format import/export + shared PDF helper | In-process `DocSession`; in-memory tickets/locks/WS state; JSON-file storage; minimal ASCII text-layer PDF placeholder (`exportPdfDocument`/`exportPdfFile`) rather than full LOK/PDF-worker rendering; no WOPI endpoints. |
| Local engine | `apps/local-engine`: UDS framed-JSON process, synthetic document commands, standard-format atomic persistence (OOXML/ODF/PDF/text) and read-only legacy `.tfo` compatibility | No typed `EnginePort` contract, no framing/capability handshake, no native LOK save; `.tfo` files cannot be saved in place (must migrate to a standard extension). |
| Host gateway | `apps/host-gateway`: loopback bootstrap → host cookie, `/host` API, local View API, UDS client | No Qt/Kotlin Host; no real FAL/SAF/DocumentRef; engine IPC is a single connection under `/tmp`. |
| Editor/UI | `packages/editor`, `apps/ui-desktop`: shared React shell with single auto-detecting responsive desktop/mobile UI, Canvas renderer, semantic mirror + input proxy, structured editor fallback, AI sidebar, conflict dialog, Vite build | Canvas draws `DocData` instead of consuming LOK tiles; no tile viewport/zoom/presence; optimistic edits have no rollback; IME proxy has duplicate-commit risk. |
| Extensions | `packages/extensions`: manifest validation, permission broker, wasm-in-worker scalar runner, signing-hash checks | Node `worker_threads` demo, no Wasmtime/WasmEdge, no real host ABI/RPC enforcement, no `.tfoext` unzip/signature verification. |
| Design/fonts/CI | DTCG tokens → CSS, `fonts/manifest.json`, `spec/view-api-v0.md`, `conformance/` case list, Node CI workflow | Tokens are provisional; no font binaries/hashes; no conformance runner, Playwright/axe/pixelmatch, SBOM/license/secret scans, LOK/native CI matrix. |

## Architecture principles

1. **LOK is the single document authority in production.** The Shared core owns
   protocol/UI state, permissions, command validation, presence and metadata;
   it must not maintain a second authoritative document model. The current
   `DocData`/`DocSession` becomes a test/reference fake behind an engine adapter.
2. **One public protocol for browser, desktop, mobile and local editing.** The
   View API v0 boundary is the same for service and local Host gateway; local
   Host ↔ engine IPC is private, typed and transport-abstracted.
3. **Process isolation at every native boundary.** Server: WSD → ForKit → Kit
   (one Kit per document). Client: Web UI → Host loopback gateway → Host main
   process → local engine process. Native libraries and untrusted extensions
   do not run in the UI or WSD process.
4. **Fail closed.** Tickets are single-use and scoped; top-level Cookie/CSRF and
   embedded memory Bearer endpoints never mix; every View API command re-checks
   permissions; CSP/Origin/path traversal checks are explicit and tested.
5. **Contracts before adapters.** Define and freeze engine, IPC, View API schema
   and host bridge contracts with fake implementations and conformance tests
   before wiring real LOK or native Hosts.
6. **Evidence-based capability status.** A capability is only "可用" when its
   command path, state readback, result verification and automated evidence
   exist against real LOK. Mock-backed behaviour stays "可适配/未验证".
7. **Protocol-first for every interface (including plugins).** Every boundary —
   public, local, internal or plugin-facing — has a versioned protocol spec,
   machine-readable schema, error catalog and conformance suite, indexed in
   `spec/protocols/catalog.json`. External standards (WebSocket, JSON-RPC 2.0,
   JSON Schema 2020-12, OpenAPI 3.1, AsyncAPI 3, WOPI, WebDAV) are preferred.
   Third-party extensions can integrate from the protocol alone.
8. **All native/LOK builds happen in GitHub CI.** Local development uses the
   fake engine and Node test suite; CI produces installable artifacts using the
   pinned LibreOffice/Qt/Android toolchains.

## Document map

| Document | Purpose |
| --- | --- |
| [decisions.md](decisions.md) | Architecture decision log (ADR-A) and decisions awaiting confirmation |
| [interface-protocols.md](interface-protocols.md) | Protocol-first rule, standard formats, plugin API contract and protocol catalog conventions |
| [baseline-audit.md](baseline-audit.md) | P0/P1 gap register between the current MVP and production |
| [engine-adapter.md](engine-adapter.md) | `EnginePort`/`KitSession` contract, command mapping, fake engine isolation |
| [lok-engine-process.md](lok-engine-process.md) | Server WSD/ForKit/Kit and client local-engine process model, sandbox, CI build |
| [host-engine-ipc.md](host-engine-ipc.md) | Private Host ↔ local engine IPC v0 protocol and transports |
| [host-web-bridge.md](host-web-bridge.md) | Loopback Host gateway, bootstrap security, typed `PlatformPort` bridge |
| [view-api-v0-internals.md](view-api-v0-internals.md) | View API v0 design details, gaps, snapshot/replay/undo semantics, schema plan |
| [storage-and-sync.md](storage-and-sync.md) | Storage/provider abstractions, multi-instance state, FAL/SAF and WebDAV sync |
| [server-security.md](server-security.md) | Threat model, session/token matrix, CSP, keys, audit, security gates |
| [pdf.md](pdf.md) | PDF hybrid route C boundary, process placement and 4-week spike gates |
| [accessibility.md](accessibility.md) | Canvas + semantic mirror + input proxy, a11y source decision, WCAG/ACR gates |
| [extensions.md](extensions.md) | Wasm runtime, `.tfoext`, signature, host ABI/broker and server extension points |
| [fonts-build-ci.md](fonts-build-ci.md) | Font single-source/lockfile, SBOM/license scanning, CI matrix and reproducible builds |
| [runtime-design-quality.md](runtime-design-quality.md) | Runtime matrix, design tokens/primitives, visual/a11y budgets and WebView baseline |
| [branch-and-release.md](branch-and-release.md) | Branch governance, CI-only builds, internal testing builds and release gates |
| [roadmap.md](roadmap.md) | Phased implementation plan with acceptance and CI evidence per phase |
| [feature-audit.md](feature-audit.md) | LibreOffice client feature audit: coverage, commands, UI, protocol/schema, evidence and LOK follow-up |
| [office-formats-v0.md](../../spec/office-formats-v0.md) | Standard office format import/export contract (OOXML/ODF/text/PDF helper, HTTP APIs, Host create/import, standard-format persistence) |

## How to use this with `dev-docs/Start/`

- `dev-docs/Start/main.md` and `decisions/` remain the source of truth for
  confirmed product decisions. This directory must not silently override them.
- New implementation decisions are recorded in `decisions.md`; once accepted
  they should be reflected back into `dev-docs/Start/` as a numbered decision
  when they change a confirmed constraint.
- Each phase in `roadmap.md` lists its acceptance evidence. A phase is not done
  because code exists; it is done when the stated tests/CI gates pass.

## Next architecture actions

1. Confirm the decisions marked "待确认" in [decisions.md](decisions.md) —
   especially LOK as sole authority, multi-instance storage backend, per-user
   undo strategy and PDF service placement.
2. Add `package-lock.json` and switch CI to `npm ci`; add the first license/SBOM
   and secret-scan gates.
3. Land the engine contract (`EnginePort`/`KitSession`) and run the existing
   fake engine through it; then migrate server and local engine to the contract.
4. Add normative schema artifacts for the catalog (`spec/schema`, `openapi`,
   `asyncapi`, `idl`) and the executable conformance runner; validate the
   protocol catalog in CI.
5. Define the plugin contract first (`tfoext-manifest.v1`, `tfo-ext-rpc.v1`,
   extension-point schemas) so reference/malicious extensions and SDK generation
   share the same standard protocol.
6. Start the LOK CI spike in parallel with the Host/local IPC contract work.
