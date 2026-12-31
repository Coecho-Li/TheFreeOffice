# Fonts, Build and CI Architecture

Status: baseline for 0050 / 0040 / 0046 + current CI gaps.

## Fonts and language resources (F5 / 0050)

- Free-licensed fonts only; never bundle or auto-install proprietary fonts
  (Arial/Times New Roman/Calibri/Cambria/CJK system fonts/Wingdings/Webdings/
  Symbol). Excluded list in `fonts/manifest.json`.
- **Single substitution source**: move substitution table out of
  `packages/core/src/fonts.ts` into `fonts/font-substitution.json` (or a shared
  data file) and generate/use it for fontconfig, Windows VCL xcu, LOK missing-
  font detection, UI banner and tests. `fonts.ts` should import/generate, not
  duplicate.
- `fonts/manifest.json` locks upstream, version, SPDX license, RFN/copyright,
  fsType and SHA-256. Current file has `sha256: null` and `bundled: false` — add
  download/fetch/verify/pack scripts in CI so packaged artifacts have verified
  hashes and license notices. Verify OpenSymbol license against the chosen LO tag
  (avoid GPL-only variants) and align `fonts.ts` and manifest.
- Packaging policy: APK bundles Noto Sans/Serif CJK SC Regular+Bold by default;
  TC/JP/KR are optional user-installed language packs showing license and
  SHA-256, not auto-downloaded. UI webfont subset OFL. PDF embeds by fsType
  (0x0002/0x0100/0x0200), otherwise substitute/outline; validate FontFile and
  ToUnicode. New docs default Carlito/Caladea. Missing fonts are non-blocking:
  keep original font name + banner with retain/substitute/install guidance.
- Fonts injected from a private app directory; never write system font dirs.
  Dictionaries/hyphenation/synonyms audited for free-compatible licenses
  (exclude GPL-only); IME left to OS.
- CI font/language matrix: formats × languages × scenarios × platforms,
  `.notdef`/missing-glyph detection, PDF embedding checks, license/SHA checks.

## Build and CI baseline

Current `.github/workflows/ci.yml`: single Node job, `npm install` (no lockfile
committed), token build, typecheck, tests, UI build, capability report,
LICENSE/NOTICE existence. Missing required gates:

| Gate | Required implementation |
| --- | --- |
| Reproducible install | Commit `package-lock.json`; use `npm ci`; pin Node 20 and toolchain versions; no implicit registry drift |
| Type/test | typecheck + unit/integration tests + conformance runner (not just case list); coverage report |
| Design/a11y/visual | Playwright + pixelmatch + axe-core per 0045; component/shell snapshots, fixed CI baseline, manual approval for changes |
| Runtime matrix | `runtime-matrix.json` locking `C_qt`, Android WebView ≥ max(109, `C_qt`), browser versions; syntax/feature checks; blocked-edit page + Safari unsupported page tests |
| LOK build | GitHub CI compiles pinned LibreOffice core/LOK (tmpCI matrix for headless options); cached artifacts consumed by server/local engine jobs; no local LO build requirement |
| Native hosts | Linux Qt6 deb build, Android APK build (+ emulator smoke), Windows smoke early / package later; all in CI |
| Internal testing build | Manual `workflow_dispatch` with component/ref/platform/artifact params; name `TheFreeOffice-testing-<sha7>-<platform>-<arch>-<runid>`; no GitHub Release/version tags, invite-only, 30-day artifacts, no telemetry, disclaimer, Android test signing key (release key not in CI) — 0046 |
| Security | Trivy, gitleaks, Semgrep, OWASP ZAP baseline/auth scan, CSP regression, dependency/advisory audit; only permissive CI tools |
| License/SBOM | Dependency license whitelist scan (runtime closure MIT/BSD/ISC/Apache-2.0/MPL-2.0/LGPL-3.0+ only; no AGPL/incompatible GPL/proprietary), CycloneDX/SPDX SBOM artifact, NOTICE/THIRD_PARTY generation, font/PDF manifest hash verification, source tarball/build recipe |
| Conformance | Executable View API v0 runner + replay/golden traces + fuzz/property tests; same suite on fake engine (server + Host) and real LOK smoke |
| Capabilities | Capability registry CI validation: fields, evidence test IDs actually exist/run, no unsupported "可用" claims, LO baseline/patch links, PR gate when features change |
| Packaging | Linux `.deb`, Windows zip/exe+MSI, Android APK per ABI, container image + native server package; FG? final v1 release from `main` only after all gates |

- Backend/server build artifacts: container image + native packages (P28); dev
  uses container compose.
- All compilation/testing per 0037/0039 is GitHub CI; local Node tests/fake
  engine are for development convenience, not release evidence.

## Dependency/license hygiene

- Current runtime deps include `ws`, `@node-rs/argon2`, `react`, `react-aria`,
  `xstate`, `@formatjs/intl`, `vite`/`typescript`/`tsx` (dev). Verify each
  package's SPDX and transitive closure in CI; regenerate NOTICE/SBOM from the
  actual lockfile rather than a hand-written static list.
- Do not add AGPL or GPL-incompatible dependencies to self-developed code.
  PDF/fonts/external tools have separate manifests and license review (0041/0050).
- Remove unused declarations (`react-aria`/`xstate` must actually be used or
  removed from manifests), avoid cross-app imports (`apps/host-gateway` imports
  `apps/server/src/utils.ts`), and keep package boundaries clean.

## Current gaps (prioritized)

1. No `package-lock.json`, `npm ci`, reproducible build, SBOM, license/secret/
   security scans.
2. No real LOK/native build or release artifacts; no `workflow_dispatch`
   internal testing build; no Playwright/axe/pixelmatch/conformance runner.
3. Fonts manifest has no hashes/binaries/fetch scripts; substitution table not
   single-sourced in JSON; OpenSymbol license inconsistency.
4. Capability registry overstates "可用" for mock-backed features; validation
   only checks fields, not evidence/test execution.
5. No component repository aggregation workflow (`workflow_dispatch` inputs for
   component/ref/platform/artifact per 0028) and no release/compliance package
   (THIRD_PARTY, source tarball, F-Droid metadata, reproducible recipe).

## Acceptance

- CI from a clean clone reproduces install/build/test; no `npm install` drift.
- Every merge runs type/test/UI/lint(future)/conformance/security/license gates;
  every release candidate has SBOM, NOTICE/THIRD_PARTY, font/PDF licenses,
  source/build recipe and reproducible artifact evidence.
- Fonts/dictionaries contain only free-licensed verified files; missing glyph/
  embedding matrix passes.
