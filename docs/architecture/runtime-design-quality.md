# Runtime, Design System and Quality

Status: baseline for 0045/0048 + MVP gaps.

## Runtime matrix and baseline

- Electron? No — native Host uses **Qt 6 LTS + Qt WebEngine** for Linux/Windows
  desktop and **Android 10 (API 29) + system WebView Chromium ≥ max(109, `C_qt`)**
  for Android. `C_qt` is the hard floor across all runtimes.
- Browser: Chrome/Edge current stable + previous stable; Firefox current +
  previous ESR; Safari unsupported page in v1 (no editing, no unreliable
  fallback).
- Capability detection over UA sniffing: Canvas2D mandatory; WebSocket
  `ArrayBuffer` mandatory (no base64 fallback); OffscreenCanvas/WebGL/WebP are
  optional with fallback. ES2022 baseline; avoid relying on `:has`, container
  queries, `dvh`, `color-mix` for critical styles.
- Below minimum baseline blocks entering editor with a clear update message;
  Safari shows unsupported page. Virtual keyboard uses `visualViewport` + Host
  injected keyboard height + CSS variable fallback, safe areas/rotation/split-
  screen. Storage authority is Host FAL/server; **no IndexedDB/Service Worker
  offline dependency**, localStorage only for preferences.
- `runtime-matrix.json` locks versions/font hashes; CI checks syntax/features and
  startup capability handshake.

## Shared frontend architecture (F13 / 0048)

- Single workspace/single-entry Vite build; no micro-frontends. Shared pure TS `core`
  (state/commands/registry/View API client/permissions/capabilities/i18n/a11y
  semantic model) + `platform` adapter (`PlatformPort`) + shared
  `input-proxy`/`doc-surface`/`a11y-mirror`; the single responsive shell
  `apps/ui-desktop` auto-detects desktop/mobile layout via `shell.ts` and must
  not duplicate business logic/permission checks (the former dual desktop/mobile
  shells and `/m/` entry were merged).
- React + TypeScript + React Aria (Apache-2.0) + XState (MIT; connection/sync/
  read-only state machines) + `useSyncExternalStore`; CSS Modules + CSS custom
  properties (no runtime CSS-in-JS); FormatJS/ICU; Vite/Rollup/esbuild;
  Vitest/Playwright/axe-core; runtime dependency allowlist.
- Current package manifests declare React Aria/XState but code does not use them
  and CSS is plain global `editor.css` (no CSS Modules); converge or update
  manifests/architecture via explicit decision.
- `doc-surface` must render real tiles from View API (tile cache/viewport/zoom/
  HiDPI/selection/presence), not hand-drawn synthetic `DocData`. The current
  `EditorCanvas.tsx` is a demo renderer.

## Design system and UI quality (0045)

- **DTCG JSON tokens** are single source; generate CSS variables (current
  `packages/design/scripts/build-tokens.mjs`) and later Qt/Android resources.
  Current tokens are provisional placeholders; colors/status mapping await the
  HTML sampling card at development completion (0032/0045), not now.
- Primitives: self-developed accessible React primitives following WAI-ARIA APG
  (button/menu/dialog/toolbar/tabs/list/grid/status) with keyboard/focus/
  contrast requirements; Storybook (no telemetry) for component states. Current
  `primitives.css` only; no primitive components/Storybook.
- Visual: modern, unified design system across desktop/mobile, light/dark,
  feedback/motion with `prefers-reduced-motion`; UI aesthetics is a hard
  requirement (P47); three-round UI research flow (0035/0046) ends in internal
  testing build.
- Accessibility: see [accessibility.md](accessibility.md); contrast 4.5:1 text /
  3:1 UI, 44×44 touch targets, status semantic enum + icon/shape/text/ARIA.
- Testing: Playwright + pixelmatch + axe-core; fixed CI baseline, explicit
  approval for changes, masks for dynamic regions; thresholds from 0045 (e.g.
  color diff 0.1, component 0.05%/100px, full page 0.2%/500px); CI layers:
  PR fast Chromium key pages/component axe/screenshots; nightly Firefox/minimum
  Chromium/Qt/Android; manual screen reader/keyboard/zoom/high-contrast before
  candidate. Qt WebEngine Linux (Xvfb)/Windows and Android emulator+device
  keyboard matrix.
- Budgets (initial p95, measured then only tightened): Linux `.deb` 150/175/200MB,
  Windows MSI 180/210/240MB, Android arm64 APK 120/140/160MB, web first-load
  JS+CSS 500/700/1000KB gzip, editor lazy chunk 3/4/5MB gzip, local UI assets
  15/20/25MB, desktop idle 250/300/400MB, open sample 700/850/1100MB, Android
  idle/open PSS 150/400→180/500→250/650MB, LOK RSS 100/300→130/400→160/512MB,
  cold start/open sample 3/3→4/4→5/6s desktop, 2.5/4→3.5/5.5→5/8s Android, input
  feedback 100/150/250ms. Sample S = 10-page Writer / 1000-row Calc / 10-page
  Impress. Shared runner, 5 runs median/p95; >10% relative regression warn,
  >20% block; absolute hard limits on fixed reference devices/candidate release.
- No telemetry; performance metrics collected by test harness locally/CI.

## Current MVP gaps

- `OfficeApp.tsx` `checkBrowserSupport()` only checks Canvas2D/WebSocket
  existence; no ArrayBuffer/WebView version/Safari unsupported/block-editing
  page; no `visualViewport`/keyboard height; no runtime-matrix config.
- No Playwright/pixelmatch/axe/visual baseline; no Storybook/primitives components;
  no Storybook/Penpot/HTML prototypes.
- Editor uses Canvas2D hand-drawn model + structured textarea fallback; no tile
  viewport/zoom/HiDPI cache/selection/presence; mobile zoom hardcoded 0.52.
- No budget measurement harness/CI.
- React Aria/XState/CSS Modules baselines not actually used yet.
- No UI research images/internal testing build pipeline.

## Acceptance

- Runtime matrix enforced by capability probe tests; unsupported runtimes show
  blocked/Safari page; virtual keyboard/safe-area tested on device/emulator.
- Tile-based doc-surface renders real LOK tiles with cache/zoom/scroll/presence;
  desktop/mobile shells share core and permission logic (no duplication).
- Tokens generate CSS/Qt/Android; contrast unit tests; primitives pass APG
  keyboard/a11y tests; Storybook states; visual/axe baselines stable in CI.
- Budget report per 0045 thresholds; hard limits verified on reference devices;
  internal testing build workflow produces artifacts per 0046.
