# Accessibility Architecture

Status: baseline for 0042 + implementation gaps. Target: WCAG 2.1 AA (50 A/AA
criteria) and EN 301 549 chapters 9–12 self-assessment/ACR; software UI and
editing capabilities in scope (not user document content).

## Architecture: canvas + semantic mirror + input proxy

- **Visual layer**: Canvas renders tiles/document visuals, marked `aria-hidden`;
  no meaningful text is only inside the canvas for assistive technology.
- **Semantic mirror**: an AT-visible DOM tree (visually hidden/positioned but
  focusable/readable) exposing roles, names, states, selection, document
  structure/reading order. It is windowed/virtualized with stable node IDs tied
  to document revision and supports range queries. It must not be rebuilt from
  client-side `DocData` in production; data comes from the engine adapter / View
  API `a11y` stream (ADR-A105).
- **Hidden input proxy**: AT-visible text input proxy captures keyboard/IME input
  for canvas; committed once on `compositionend`, with correct caret/selection
  announcements. Clipboard/multi-MIME and mobile virtual keyboard handled via
  Host/browser events; IME on old WebView falls back to Host native input bridge.
- **Shell**: standard React/DOM + ARIA patterns (React Aria/APG), focus
  management, skip links, landmarks, accessible dialogs/menus/toolbars, status
  live regions for sync/read-only/conflict/error states (icons + shape + text +
  accessible name, never color-only).
- **Standards**: ES2022 baseline; runtime capability detection; zoom/reflow at
  200–400%; high contrast/forced-colors; reduced motion; keyboard-only operation
  for all editor tasks.

## View API `a11y` capability (v0 additions)

Define schema/messages:

- `a11y.snapshot` (or included in `doc.attach`/`doc.sync`): document rev, root
  nodes, roles/states/names/bounds/reading order/table headers, stable IDs.
- `a11y.delta` on revision commit: added/removed/changed nodes with rev/seq.
- `a11y.query`: range/window/viewport/focus queries for virtualization and
  large documents; results reference rev and stable node IDs.
- `a11y.focus`/`selection` announcements if needed; bounded payloads and
  backpressure. Unknown fields ignored; a11y is a mandatory server capability
  in v0 (cannot be silently downgraded).

## Data source spike (go/no-go)

1. Try thin bridge to LOK/UNO `XAccessible*` tree (roles, names, states,
   children, relations, text/table interfaces) inside a 1–2 week CI spike on
   Writer/Calc/Impress/PDF.
2. Measure coverage, stability across revs, performance for large documents and
   ability to map to WCAG operations.
3. If not viable, extract from the engine model through `EnginePort` and record
   gaps; either way document the choice and keep the semantic tree revisioned.

## Testing and release gates

- **Automated**: core a11y mirror contract tests, axe-core (`wcag2a`/`wcag2aa`)
  on all shells/dialogs/side panels, keyboard/focus tests, live-region/state
  tests, contrast checks from tokens (4.5:1 text, 3:1 UI), reduced-motion and
  high-contrast CSS tests, Playwright flows with keyboard only.
- **Manual (A11y Lead has veto)**: Orca/NVDA/Android TalkBack, keyboard-only,
  screen reader reading order, 200–400% zoom/reflow, high contrast, reduced
  motion, IME/Vietnamese/CJK composition; scripts and device list recorded.
- **Tracking**: WCAG 2.1 AA 50-criterion matrix with interface/document type,
  steps, expected result, method, evidence, N/A justification. Platform ACR
  (ITI VPAT), EN 301 549 self-assessment, accessibility statement.
- **Gate**: S0/S1 (data loss, focus trap, core task impossible, A/AA failure)
  zero; no "partial support" in scope; evidence archived in CI artifacts.

## Current MVP gaps

- `packages/core/src/a11y.ts` builds semantic mirror from synthetic `DocData`;
  `A11yMirror.tsx` is a simplified DOM with limited focus/keyboard/range/query
  behavior and no engine/View API stream.
- `InputProxy` calls `onText` during composition and again on `compositionend`
  in some paths → duplicate input risk; must submit only on commit/compositionend.
- Editor canvas has no real tile viewport/selection/presence semantics; status
  points/read-only/conflict states need live regions and non-color cues.
- No axe/Playwright/contrast/reduced-motion/forced-colors CI; no WCAG matrix,
  ACR, manual scripts or device tests; React Aria declared but not integrated.
- No `a11y` View API schema/messages or engine data source.

## Acceptance

- View API a11y conformance (snapshot/delta/range/rev/stability) on fake + real
  engine; Orca/NVDA/TalkBack manual passes for core editing tasks.
- CI runs axe + keyboard + contrast + zoom/reflow checks on every PR and
  visual/a11y baselines are reviewed; A11y Lead sign-off recorded.
- S0/S1 zero, WCAG 50-criterion evidence matrix complete, ACR/EN 301 549
  published before release.
