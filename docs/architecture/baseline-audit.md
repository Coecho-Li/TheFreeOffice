# Baseline Audit Gap Register

Status: snapshot of the review of `dev-docs/Start/` vs. the current TypeScript
MVP on branch `start` (commit `fa81678`). This is the backlog to work down in
[roadmap.md](roadmap.md). Fixes should remove rows or update status with links
to evidence.

## P0 — blocks real LOK/native integration

| ID | Gap | Impact | Target files / work | Phase |
| --- | --- | --- | --- | --- |
| P0-1 | Dual document authority: TS `DocData`/`DocSession` owns state; LOK not wired | Cannot support real formats/styles/layout; divergent state | `packages/core/src/types.ts`, `document.ts`, new engine contract; [engine-adapter.md](engine-adapter.md) | 1–2 |
| P0-2 | No engine adapter interface; server/local engine directly instantiate `DocSession`; local engine still string-switches over raw paths (standard-format persistence added; legacy `.tfo` read-only) | No isolation/crash model and raw-path engine authority; native LOK adapter still missing | `apps/server/src/view-ws.ts`, `apps/local-engine/src/*`, `apps/host-gateway/src/engine-client.ts`; [engine-adapter.md](engine-adapter.md), [lok-engine-process.md](lok-engine-process.md) | 1–2 |
| P0-3 | Host↔engine IPC not a protocol: newline JSON, single connection, no handshake/cancel/binary/auth/reconnect | Unstable, insecure local editing; no tile/a11y path | `apps/local-engine/src/protocol.ts`, `engine.ts`, `apps/host-gateway/src/engine-client.ts`; [host-engine-ipc.md](host-engine-ipc.md) | 1 |
| P0-4 | View API v0 incomplete: single-doc ticket vs multiplex; tile.get ignores rect/zoom; placeholder tiles; capability a11y can downgrade; client tile payload missing; reconnect/replay/unacked/resync incomplete; optimistic edits no rollback; IME duplicate commit; viewer/self author detection bug | Protocol not freezable; data loss/duplicate input risk | `packages/core/src/protocol.ts`, `view-client.ts`, `apps/server/src/view-ws.ts`, `packages/editor/src/hooks.ts`, `EditorWorkspace.tsx`, `A11yMirror.tsx`; [view-api-v0-internals.md](view-api-v0-internals.md) | 1 |
| P0-5 | UI renders hand-drawn `DocData`; no tile viewport/zoom/HiDPI/presence; structured textarea fallback; no real tile pipeline | Not an Office editor; can't show real LOK output | `packages/editor/src/EditorCanvas.tsx`, `hooks.ts`, `EditorWorkspace.tsx`, `OfficeApp.tsx`; [runtime-design-quality.md](runtime-design-quality.md) | 1–2 |
| P0-6 | No Qt6/Kotlin Host, WebView bridge/PlatformPort, FAL/SAF/DocumentRef/StorageProvider or native packaging | Client cannot run as complete offline Office; no OS integration | New native host apps + `apps/host-gateway` reference; [host-web-bridge.md](host-web-bridge.md), [storage-and-sync.md](storage-and-sync.md) | 3 |
| P0-7 | Server is not WSD/ForKit/Kit; no sandbox/limits/crash recovery; JSON auth file non-atomic; tickets/locks/WS state in memory; no multi-instance shared storage/atomic ticket consumption | Production security/deployment not viable | `apps/server/src/{auth,store,locks,view-ws,app,webdav}.ts`; [storage-and-sync.md](storage-and-sync.md), [server-security.md](server-security.md) | 1 (ports) + 4 (runtime) |
| P0-8 | PDF editing absent; clean-room `exportPdfDocument()` ASCII text-layer placeholder only; no PDF worker/QPDF/PDFium/Tesseract/OpenSSL; no WOPI endpoints/Nextcloud plugin | Version-1 scope gap | `packages/core/src/pdf-export.ts`, new `pdf-worker`, WOPI module; [pdf.md](pdf.md) | 4 (spike earlier) |

## P1 — blocks version-1 acceptance/quality gates

| ID | Gap | Impact | Target files / work | Phase |
| --- | --- | --- | --- | --- |
| P1-1 | Extensions are a Node worker demo: no Wasmtime/WasmEdge, broker not on RPC path, signature boolean trusted, no `.tfoext` unzip validation/sandbox/limits, no reference/malicious extensions | Security/supply-chain risk; not 0044 compliant | `packages/extensions/src/*`, native runtime adapter; [extensions.md](extensions.md) | 4 |
| P1-2 | Fonts manifest has null sha256/no bundles/fetch scripts; substitution table TS not `font-substitution.json`; OpenSymbol license mismatch; no font matrix/missing glyph/fsType embedding | Licensing/packaging and PDF correctness | `packages/core/src/fonts.ts`, `fonts/*`, build scripts; [fonts-build-ci.md](fonts-build-ci.md) | 1 (single source) + 5 |
| P1-3 | Design/a11y/quality gates absent: provisional tokens only CSS, no primitives/Storybook, no Playwright/pixelmatch/axe, no runtime matrix/capability blocking, no virtual keyboard handling, no budget harness | Cannot verify UI/a11y/budget gates; drift from 0045/0048 | `packages/design`, `packages/editor`, `apps/ui-*`, CI; [runtime-design-quality.md](runtime-design-quality.md), [accessibility.md](accessibility.md) | 1 (baseline) + 5 |
| P1-4 | WebDAV sync client in Host absent; only pure sync functions + server WebDAV endpoint; conflict persistence/queue/status UI not wired; server WebDAV lacks symlink checks and quota scan is O(n) | Offline/WebDAV cloud-storage requirement unmet | Host sync module, `apps/server/src/webdav.ts`; [storage-and-sync.md](storage-and-sync.md) | 3–4 |
| P1-5 | Conformance is a JSON case list without runner/assertions; capability registry overstates "可用" for mock-backed features; validation only checks fields | False release confidence | `conformance/*`, `packages/core/src/{capability.ts,capabilities.json}`, tests; [view-api-v0-internals.md](view-api-v0-internals.md) | 0–1 |
| P1-6 | CI lacks lockfile/`npm ci`, SBOM, license/secret/security scans, Playwright/axe, LOK/native builds, internal testing build workflow; no THIRD_PARTY/reproducible recipe/F-Droid metadata; cross-app import `apps/host-gateway` → `apps/server/src/utils.ts`; package drift (React Aria/XState unused, CSS Modules not used) | Not reproducible/shippable/compliant | `.github/workflows/ci.yml`, `package-lock.json`, `NOTICE`/SBOM generation, imports/package manifests; [fonts-build-ci.md](fonts-build-ci.md), [branch-and-release.md](branch-and-release.md) | 0/1 + 3–5 |

## Quick wins already within current scope

- Update status/README to stop claiming production engine interfaces exist.
- Add `package-lock.json` (generated via npm) and use `npm ci` in CI.
- Fix CSP `style-src 'unsafe-inline'` / broad `connect-src` where feasible.
- Make `auth.ts` save atomic rename; add symlink containment in `webdav.ts`.
- Make `negotiateCapabilities` enforce mandatory a11y/compression per spec.
- Fix self-edit author detection, optimistic rollback, IME composition commit,
  tile payload correlation.
- Turn conformance case list into runnable tests; correct capability statuses to
  "可适配/未验证" when only mock evidence exists.
- Add protocol catalog validator + normative schema artifacts for every listed
  interface (plugin manifest/ABI first); reject new ad-hoc interfaces in review.
- Reconcile package manifests with actual usage and remove cross-app imports.
