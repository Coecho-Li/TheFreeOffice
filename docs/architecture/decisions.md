# Architecture Decisions

This is the implementation-level decision log. Product/architecture decisions
already confirmed by the user live in `dev-docs/Start/decisions/0040–0050` and
are referenced rather than restated. Items marked **待确认** need an explicit
answer before the corresponding implementation is committed to.

## Accepted (derived from confirmed product decisions)

| ID | Decision | Source |
| --- | --- | --- |
| ADR-A001 | Self-developed code is LGPL-3.0-or-later; docs/specs CC BY-SA 4.0; Nextcloud plugin is a separate AGPL repository; contributions use DCO 1.1. | 0040, P1 |
| ADR-A002 | Canvas visual layer + semantic DOM mirror + AT-visible hidden input proxy; View API carries `a11y` capability; A11y Lead has release veto. | 0042 |
| ADR-A003 | View API v0: single WSS, JSON control + binary tile frames, one-time ticket in `hello`, semantic input commands with txn idempotency, per-user undo/redo, tile/rev invalidation, replay/resync. | 0043 |
| ADR-A004 | Extension model: offline side-load, disabled by default, explicit grants, Wasm-in-worker without WASI, host broker enforcement, `.tfoext` + manifest, Ed25519/minisign, audit/limits. | 0044 |
| ADR-A005 | Runtime/design baseline: DTCG tokens single source, React Aria/XState/CSS Modules, WCAG 2.1 AA, Playwright/pixelmatch/axe, Android WebView ≥ max(109, `C_qt`), block editing below baseline. | 0045, 0048 |
| ADR-A006 | Dual session model: top-level Cookie+CSRF vs embedded one-time ticket → memory-only Bearer; WS ticket + Origin + per-message auth; CSP/`frame-ancestors` allowlist; no third-party cookie dependency. | 0049 |
| ADR-A007 | Fonts: free licenses only, APK bundles Noto CJK SC by default, TC/JP/KR optional language packs, PDF embeds by fsType; substitution table is a single config source. | 0050 |
| ADR-A008 | Branch model: long-lived `main` (stable) and `dev` (latest LO); all compiles in GitHub CI; internal testing builds are `workflow_dispatch` artifacts, not releases. | 0037, 0046 |
| ADR-A009 | **Protocol-first for every interface** (public, local, internal, plugin-facing): versioned spec + machine-readable schema (JSON Schema 2020-12 / OpenAPI 3.1 / AsyncAPI 3 / binary IDL) + standard JSON-RPC 2.0 for RPC + error catalog + conformance suite, indexed in `spec/protocols/catalog.json`; preferred external standards; plugin contracts sufficient for third-party SDK implementation. | User instruction 2026-12-31; 0043, 0044; see [interface-protocols.md](interface-protocols.md) |

## Proposed — awaiting confirmation

### ADR-A101: LOK is the sole production document authority

- **Status:** 待确认 (recommended).
- **Proposal:** Production server and local engine never use the TypeScript
  `DocData`/`DocSession` as the authoritative document. LOK owns document model,
  layout, undo stack, rendering and format conversion. Shared TS core owns
  protocol messages, permissions, command validation, presence, metadata,
  revision/snapshot bookkeeping and UI state. `DocData`/`DocSession` moves to
  `packages/core/test` (or a `fake-engine` package) and implements the same
  `EnginePort` contract for deterministic tests and local demos.
- **Consequences:** New `EnginePort` types; server `ViewSessionManager` and
  `apps/local-engine` depend on the port, not `DocSession`; snapshot/command
  responses come from the engine; UI renders engine tiles, not hand-drawn
  `DocData`.
- **Why:** Avoids dual authority and makes real ODF/OOXML/PDF editing,
  styles/tables/images/comments/tracked changes possible.

### ADR-A102: Multi-instance state strategy

- **Status:** 待确认 (recommended: storage port + shared adapters).
- **Proposal:** Define ports for documents/snapshots, sessions/PATs, one-time
  tickets, WS tickets, locks, revision cache and event bus. Ship an embedded
  single-node adapter for development/tests. For production multi-instance,
  provide a shared adapter (recommended baseline: PostgreSQL for durable data,
  Redis for tickets/locks/pub-sub, S3-compatible object store for blobs), or
  document sticky routing as a limited alternative. Ticket consumption must be
  an atomic compare-and-set/delete with TTL.
- **Consequences:** No in-memory ticket/lock/WS state may be required for
  correctness across instances; `auth.json`/per-document JSON files become
  development adapters only; all writes use atomic replace/CAS.

### ADR-A103: Per-user undo on a shared Kit

- **Status:** 待确认 + spike required (recommended: journal + compensating
  transactions).
- **Proposal:** Do not expose LOK's single global undo stack to collaborators.
  Record each user's semantic transactions in a server-side journal; undo/redo
  submits a compensating command/transaction derived from that user's journal
  and re-validates against current document state. Never undo another user's
  changes. If a compensation cannot be safely applied (target changed/removed),
  return `E_NOTHING_TO_UNDO` or a conflict response rather than guessing. Spike
  on real LOK to verify semantic inversion for text/calc/slide commands and
  decide the supported v0 command subset.
- **Consequences:** `undo`/`redo` are adapter-level commands with explicit
  preconditions; tests must cover interleaved edits by two users.

### ADR-A104: PDF surgery process placement

- **Status:** 待确认 (recommended: separate `pdf-worker` process/service).
- **Proposal:** Route C (0041): LO Draw/LOK handles rendering/layout-oriented
  operations; a separate stateless PDF surgery worker (QPDF/PDFium/Tesseract/
  OpenSSL) performs object-level edits, page operations, annotations/forms,
  encryption, signatures and OCR. WSD/Kit adapter calls it over an internal API
  or bounded IPC; Kit sandboxes do not shell out. The 4-week CI time-boxed spike
  measures each operation against the fidelity thresholds in 0041.
- **Consequences:** Clear license/security boundary, independent crash isolation
  and replaceable implementation; the MVP clean-room `exportPdfDocument()`
  helper (`packages/core/src/pdf-export.ts`) is explicitly a non-production
  ASCII text-layer placeholder to be replaced by engine/PDF-worker output.

### ADR-A105: Accessibility data source

- **Status:** 待确认 + go/no-go spike (recommended: thin LOK `XAccessible*` bridge,
  fallback engine-model extraction).
- **Proposal:** First choice is a thin LOK/UNO `XAccessible*` bridge exposed as a
  revisioned View API `a11y` snapshots/deltas/range-query stream. If the spike
  shows unacceptable instability or coverage gaps, extract from the LOK model
  through the engine adapter and document the gap. Either way, the semantic tree
  carries stable node IDs tied to document rev and is generated on the engine
  side, not inferred from `DocData` in the browser.
- **Consequences:** View API schema gain a11y message types; the existing
  `packages/core/src/a11y.ts` mirror remains a test/demo fallback until real
  engine data is wired.

### ADR-A106: Prototype/branch governance for `start`

- **Status:** 待确认 (recommended).
- **Proposal:** Treat `start` as the architecture/prototype integration branch.
  Do not update `main`/`dev` while real LOK/native hosts are absent. After
  phase 1 contracts/conformance tests pass, merge `start` into `dev` and continue
  component work on feature branches from `dev`; releases only from `main`.
  Native builds and LOK compilation happen only in GitHub CI.
- **Consequences:** Every future change in this effort stays on `start` until
  this decision changes; see [branch-and-release.md](branch-and-release.md).

### ADR-A107: Extension runtime baseline

- **Status:** 待确认 (recommended: Wasmtime first, WasmEdge for Android if needed).
- **Proposal:** Freeze the Wasm host ABI + JSON-RPC schema before reference
  extensions. Use Wasmtime (Apache-2.0 WITH LLVM-exception) on server/desktop;
  evaluate WasmEdge on Android only if Wasmtime package size/runtime misses the
  APK budget. Both must implement the same ABI. No WASI capabilities; all file,
  network, clipboard, secret and document access go through the host broker per
  RPC with scope validation and audit.
- **Consequences:** `packages/extensions` Node worker becomes a test harness only;
  real runtime is a native host dependency; signing/`.tfoext` parsing must be
  implemented before accepting third-party packages.

## Rejected options (do not reintroduce)

- A second authoritative document model in TypeScript alongside LOK.
- CRDT/OT as the v1 collaboration mechanism (interface reserved only; 0033).
- Mixing embedded Bearer and top-level Cookie/CSRF endpoints.
- Storing embedded bearer tokens in localStorage/Cookie or putting tickets in
  URLs (must be fragment → memory only; 0049).
- Bundling proprietary fonts or embedding fonts whose `fsType` forbids it.
- Using a single global LOK undo stack for multi-user undo.
- Running third-party extension code in the UI/WSD process or granting WASI.
- Building native/LOK artifacts locally or publishing a v1 pre-release before
  all version-1 gates pass (0034/0039/0046).
