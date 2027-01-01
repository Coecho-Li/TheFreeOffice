# Phased Implementation Roadmap

Status: architecture-preparation roadmap following the MVP review. Work packages
are dependency-ordered inside version 1 (no M0–M4 milestones; 0039). Each phase
is complete only when its acceptance evidence exists in CI or archived manual
records. Work stays on `start` until the branch transition in
[branch-and-release.md](branch-and-release.md) is approved.

## Phase 0 — Baseline, contracts and honest evidence (1–2 weeks)

**Goal:** reproducible baseline, agreed architecture decisions, no false claims.

Deliverables:
- Confirm ADR-A101…A108 in [decisions.md](decisions.md) with the user.
- **Protocol-first baseline**: create `spec/protocols/catalog.json` (done as
  skeleton) + CI catalog validator; create normative schema folders
  (`spec/schema/`, `openapi/`, `asyncapi/`, `idl/`); freeze the View API v0 JSON
  Schema/binary IDL and begin `tfoext-manifest.v1`, Host API, Host↔engine IPC and
  plugin ABI/RPC draft schemas. See
  [interface-protocols.md](interface-protocols.md).
- Add `package-lock.json` committed; CI uses `npm ci`; add license whitelist/SBOM
  generation and gitleaks/Trivy/Semgrep minimal gates (CI tools only).
- Add engine contract (`EnginePort`/`EngineSession`/`EngineView` types +
  validator + `FakeEngineAdapter`) without breaking existing tests.
- Update README/capability statuses: mock-backed rows become `可适配/未验证` or
  keep only claims backed by executable evidence; add architecture links.
- Add `font-substitution.json` single source + generate/load it in `fonts.ts`;
  fix OpenSymbol license metadata.
- Replace JSON case list with an executable conformance runner skeleton mapped
  to test IDs; update `capabilities.json` validation to require existing test
  IDs.
- Fix critical P0-4/P1 quick wins that don't need LOK: mandatory capability
  negotiation, client tile payload correlation, self-edit detection, optimistic
  rollback scaffolding, IME single commit, atomic `auth.ts` save, WebDAV symlink
  containment, CSP tightening where feasible.
- Add `runtime-matrix.json` skeleton and WebView/browser capability probe helper
  (blocking/Safari unsupported page).

**Acceptance/evidence:** clean-clone `npm ci && npm run build && npm test`
passes in CI; SBOM/license/secret artifacts uploaded; conformance runner runs
fake cases; no `可用` row lacks real evidence test ID; architecture docs linked
and decisions recorded.

## Phase 1 — Engine boundary, private IPC and View API v0 freeze

**Goal:** one adapter contract used by both server and local Host with
deterministic tests, then freeze public schema.

Deliverables:
- Migrate `apps/server/src/view-ws.ts` `ViewSessionManager` and
  `apps/local-engine` to `EnginePort`; `DocData`/`DocSession` confined to fake
  adapter/tests. Local engine standard-format persistence is in place for
  standard/text/PDF extensions and legacy `.tfo` is read-only; finish native
  LOK/EnginePort save and remove the compatibility read path after migration.
- Implement Host↔engine IPC v0 (JSON-RPC 2.0 control + binary frames, schema files,
  handshake/capabilities, request ids/cancel, multi-doc/view, peer auth/0600
  runtime socket, crash detection/reconnect) in local engine + `engine-client`;
  shared typed errors.
- Define/freeze protocol schemas for plugin-facing and local interfaces:
  `tfoext-manifest.v1`, `tfo-ext-rpc.v1` + extension-point schemas, Host API
  OpenAPI, Host bridge `PlatformPort` method schema, storage provider/lock
  manager schemas; generate SDK/types from them where practical.
- View API v0:
  - JSON Schema files under `spec/schema/`, binary frame IDL + validator tests
    in core.
  - Multi-document/multi-view multiplexing per connection (ticket scope design),
    a11y mandatory fields, schema/error catalog/limits.
  - Server: real tile request params, snapshot/sync contract, permission
    revocation affecting live sessions, rate/backpressure, reconnect/replay/
    unacked/resync, save CAS result.
  - Client: tile pending map, reconnect/backoff/unacked resend/resync/replay
    handling, self/other author echo, rejected-ack rollback.
- UI: atomic replace transactions, IME commit only on compositionend, semantic
  mirror driven from engine adapter/View API data (fake), tile-based
  `doc-surface` consuming fake tiles (viewport/zoom/scroll/HiDPI cache/presence
  scaffold).
- Local Host gateway: share View API implementation with server, loopback/
  bootstrap/Origin/CSP hardening, FAL abstraction + `DocumentRef` handle +
  realpath containment; remove cross-app imports.
- Executable conformance suite (server + Host local) with golden traces/fuzz
  cases; capability registry evidence hookup.

**Acceptance/evidence:** same conformance suite passes against server and local
Host in CI; two-client multi-view editing/permission/viewer/undo interleaving/
replay/tile tests pass on fake engine; local Host create/attach/edit/save test
passes with opaque handle; no `DocSession` import in production server/local
engine; schema validation tests pass; CI `npm test` includes conformance.

## Phase 2 — Real LOK engine and P0 technical spikes (GitHub CI)

**Goal:** replace fake engine with real headless LOK behind the contract; resolve
P0 spikes with time-boxed evidence.

Deliverables:
- GitHub CI LOK build matrix (tmpCI: standard LOK + headless options, pin LO
  baseline/tags, cache artifacts); build recipe documented/reproducible.
- `LokEngineAdapter`: process boundary (`LibreOfficeKit.hxx`, separate
  process), load native ODF/OOXML/old formats, render tiles/viewports, semantic
  command mapping, events/changed ranges, multi-view, save in native format
  (atomic), export, PDF view/export, clipboard/IME hooks, a11y probe.
- Server Kit model: one Kit per document, supervisor/ForKit prewarm pool,
  resource limits/sandbox (non-root, no network, memory/CPU/fd), crash
  detection/recovery/autosave, idle eviction. WSD adapter uses it.
- Time-boxed spikes (parallel):
  - F2 multi-view + per-user undo journal/compensation on real LOK.
  - a11y `XAccessible*` bridge go/no-go (1–2 weeks) on Writer/Calc/Impress/PDF.
  - PDF route C 4-week time-boxed spike (starts here, W1–W4; see [pdf.md](pdf.md)).
  - Font substitution injection/missing-font detection with real LOK; fsType
    embedding probe.
  - Server process sandbox and shared-state adapter spike (multi-instance port).
- Update capability registry with real evidence; mock rows stay unverified until
  tested on real LOK.

**Acceptance/evidence:** CI compiles LOK and runs Linux smoke end-to-end: open
real Writer/Calc/Impress file in local engine and server Kit, render tile, edit
via View API, save native, reopen/verify, export PDF; Kit crash isolation/
recovery test; spike reports with go/no-go and threshold tables archived;
capability CI report updates honestly.

## Phase 3 — Native Hosts, offline client and platform baseline (Linux → Android; Windows smoke)

**Goal:** complete offline Office client on Linux and Android built in CI.

Deliverables:
- Qt 6 Host (Linux first): Qt WebEngine, window/menu/OS file dialogs/
  associations, FAL + Storage Provider/Lock Manager, local engine process
  manager, loopback gateway serving bundled UI, `PlatformPort` typed bridge,
  keychain/credential storage, print/notifications, single-instance/window
  coordination; `.deb` packaging.
- Android Kotlin Host: system WebView (runtime baseline check), SAF
  DocumentRef + cache copy/atomic write-back, local engine service/foreground
  lifecycle + IPC (Binder/local socket), Keystore, share/print/keyboard insets/
  safe areas, process-death recovery; arm64 APK per ABI build/sign/test key.
- Host WebDAV client sync module (journal/queue/credentials/conflict persistence/
  status UI wiring/P14 defaults); multi-window coordination.
- Runtime capability probe/blocking update page/Safari unsupported page +
  `visualViewport` keyboard handling; React Aria/XState/CSS Modules adoption
  decision + implementation baseline; design tokens/primitives/Storybook and
  Playwright/pixelmatch/axe baseline; initial budget measurement/calibration.
- Internal testing build `workflow_dispatch` workflow per 0046 (Linux/Android
  first, Windows smoke compile).

**Acceptance/evidence:** CI builds Linux `.deb` + Android APK from clean
checkout; emulator/device + Linux desktop tests: offline open/edit/save native
file, crash recovery, SAF write-back failure retention, rotation/soft keyboard,
WebDAV conflict matrix; Web UI assets served entirely locally (no network
requests); Playwright/axe/visual baseline passes; WCAG 50-criterion tracker and
manual Orca/TalkBack initial audit scripts run; internal testing workflow
produces named artifact with required disclaimer/no telemetry.

## Phase 4 — Complete server, security, WOPI/Nextcloud, PDF and extensions

**Goal:** production-grade server and integration modules.

Deliverables:
- Shared-state adapters (Postgres/Redis/S3 or approved equivalent) for
  documents/snapshots/sessions/PATs/tickets/locks/event bus/audit; atomic
  ticket consumption, CAS save, multi-instance broadcast/sticky routing; remove
  embedded-only assumptions from production config. AuthStore atomic writes,
  OIDC real-IdP integration tests, key `kid` rotation, trusted proxy handling,
  rate/backoff/body/upload limits, CSP final hardening, Caddy/nginx examples.
- WSD/ForKit/Kit production runtime with sandbox/recovery/autosave; replace the
  clean-room `exportPdfDocument()` text-layer placeholder with engine/PDF-worker
  rendering; WOPI endpoints (`CheckFileInfo`, `GetFile`, `PutFile`,
  `Lock/Unlock/RefreshLock`, callbacks/token binding) + separate AGPL Nextcloud
  plugin integration tests (current + previous stable major; iframe third-party-
  cookie-blocked flow).
- PDF worker production integration per spike result: page/content/annotation/
  form/AES-256/signatures/OCR with corpus fidelity thresholds, local + server
  parity, atomic save, package size/license checks.
- Extension host production: Wasmtime (desktop/server) + WasmEdge (Android if
  chosen) adapters, real `.tfoext` zip/signature verification, broker on every
  RPC, OS sandbox, resource limits/audit, reference extensions + malicious
  negative/fuzz matrix, server routes/hooks/settings per-user isolation.
- Security gates: ASVS L2 checklist, Playwright security flows, ZAP/Trivy/
  gitleaks/Semgrep, CSP regression, multi-instance ticket/session/lock tests;
  license/SBOM/NOTICE generation from lockfile; container image + native server
  packages.

**Acceptance/evidence:** multi-instance integration tests pass (atomic ticket,
revocation, locks, WS routing); WOPI/Nextcloud integration tests pass including
cookie-blocked iframe; PDF corpus thresholds/licensing pass with local+server
parity and no unimplemented claimed capability; extension negative matrix/fuzz
and sandbox/resource tests pass on real runtime; security scans/ASVS evidence
archived; no high/critical findings.

## Phase 5 — Complete Office features, accessibility, quality and release

**Goal:** finish all version-1 scope and satisfy release gates.

Deliverables:
- Complete Writer/Calc/Impress/PDF client+server capability matrix (0027 + 0047)
  on real LOK, including comments/tracked changes, old formats, export/print,
  local/cloud collaboration switching, AI sidebar with per-user encrypted
  account AI provider settings (multi-provider, same-origin proxy) and Host
  Keychain/Keystore key handling plus local provider validation.
- Full a11y: WCAG 2.1 AA 50-criterion evidence matrix, semantic mirror/input
  proxy QA, manual Orca/NVDA/TalkBack/keyboard/zoom/high-contrast/reduced-motion
  audits, platform ACR + EN 301 549 self-assessment, S0/S1 zero and no in-scope
  partial support; A11y Lead sign-off.
- Design/quality: final HTML sampling card for status colors and tokens (0032/
  0045), primitive/Storybook completeness, Playwright/pixelmatch/axe baselines,
  Linux/Android/Windows WebView/Qt matrix, budgets within 0045 thresholds on
  fixed reference devices; UI research/iterations/internal testing builds
  completed per 0035/0046.
- Fonts/language resources: verified hashes/licenses/fsType, Noto CJK SC
  bundled, optional TC/JP/KR language pack install UX, missing-glyph/font
  matrix, PDF embedding checks, dictionary audit.
- Windows delivery (zip/exe + MSI, CI smoke earlier), Linux `.deb`, Android APK
  + F-Droid/self-hosted repo metadata/prereqs, browser Chrome/Edge/Firefox,
  server container + native package; SBOM/NOTICE/THIRD_PARTY/source tarball/
  build recipe/reproducible build/font/PDF licenses/clean-room records.
- Final release gate checklist (see [branch-and-release.md](branch-and-release.md));
  release/tag only from `main` after user/project sign-off.

**Acceptance/evidence:** capability registry has no unverified rows/partial
support in scope with real automated evidence; all platform packages built from
`main` in CI; WCAG/ACR/A11y Lead sign-off; security/license/perf/visual gates
green; release checklist completed; no in-scope gap without explicit user
confirmation.

## Immediate priority queue (next work items)

1. User confirms ADR-A101–A107 (esp. LOK sole authority, storage backend,
   per-user undo, PDF worker placement, branch governance).
2. Commit lockfile + CI reproducibility/SBOM/secret/license gates (Phase 0).
3. Land engine contract + fake adapter migration plan and executable conformance
   runner; fix View API/client/IME/rollback quick wins.
4. Start LOK CI build spike and `LokEngineAdapter` skeleton in parallel.
5. Add `font-substitution.json` single source + honest capability statuses.
6. Schedule the time-boxed a11y `XAccessible*` and PDF route-C spikes.
