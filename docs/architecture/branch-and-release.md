# Branch, Build and Release Governance

Status: proposal for ADR-A106, aligning the current `start` branch with 0037 /
0034 / 0039 / 0040 / 0046.

## Branches

- `main`: stable/releasable baseline; releases and tags only from here after all
  version-1 gates pass (0034/0039). Do not modify until architecture/real-engine
  phases are ready.
- `dev`: latest development baseline; follows newest stable LibreOffice and
  integrates completed component work before merging to `main`.
- `start` (current): architecture preparation + TypeScript MVP/prototype
  integration branch. It was intentionally created from an empty `main` as
  requested. It contains planning docs (`dev-docs/Start/`), protocol/UI/security
  skeleton and fake engine. Treat it as a prototype/integration branch, not a
  release branch.
- Component branches (future): each component/module (frontend shell/core, LOK
  wrapper, server, PDF worker, native hosts, extensions, etc.) uses its own
  feature branch from `dev` (or from `start` while still in prototype), with
  small PRs back to upstream LibreOffice where applicable (0037).
- Cross-repo aggregation: main repository collects artifacts from separate
  component repos via parameterized `workflow_dispatch` (component, ref/tag,
  platform, artifact/version) per 0028.

## Transition plan for `start`

1. Keep working on `start` while phase 0–1 (contracts, conformance runner,
   lockfile/CI baseline, fake-engine migration) is incomplete. No changes to
   `main`/`dev` yet.
2. When engine contract + View API conformance runner + lifecycle/security tests
   pass against the fake engine, open a PR to merge `start` into `dev` (after
   user confirmation). `dev` then becomes the integration baseline; `start` may
   be retired or kept as prototype history.
3. Run real LOK/native-host work on feature branches from `dev`; merge into
   `dev` after CI evidence; periodically merge verified `dev` into `main` when
   release gates are met.
4. Releases/tags only from `main`; `dev` never publishes release artifacts.

## CI-only builds and internal testing builds

- All compilation including tests and internal builds runs in GitHub CI
  (0037); GitHub Actions cost for public repos is zero (P49). Large runner
  resources/limits and tmpCI matrix follow 0031/0047.
- **Internal testing builds (0046)**: manual `workflow_dispatch`; name
  `TheFreeOffice-testing-<sha7>-<platform>-<arch>-<runid>`; no GitHub Release,
  no v1 semver/alpha/beta/RC tags; invite-only; artifacts 30 days (short 14);
  source/build recipe/licenses/NOTICE retained and available to recipients;
  About/build info and package notes state "internal testing build, incomplete,
  not prerelease, no support/compatibility promise, back up data"; feedback via
  template/issues/discussions/internal channel; **no telemetry**; distro FOSS
  rights still apply (no no-redistribution clause); Android test signing key
  separate, release key never in CI; Windows unsigned SmartScreen warning.
- No public links/app stores/F-Droid/auto-update for testing builds.
- Native compilation matrix: Linux + Android in parallel (Linux Qt6 `.deb`,
  Android arm64 APK split by ABI); Windows continuous CI compile smoke early,
  packaged/delivered late in v1 (zip/exe+MSI); all artifacts built in CI with
  pinned toolchains.

## Release gates (version 1)

No version-1 distribution or prerelease until all non-future-version work is
complete (0034/0039):

- Capability registry has no `未验证`, no in-scope partial support; each "可用"
  row has real command path/state/result + automated evidence (LOK baseline,
  patch link, owner) (0047).
- Accessibility WCAG 2.1 AA 50 criteria + EN 301 549 self-assessment/ACR,
  S0/S1 zero, manual Orca/NVDA/TalkBack/keyboard/zoom passes (0042).
- Design/visual/a11y regression gates and 0045 budgets pass on reference
  devices; runtime matrix blocks below baseline; Safari unsupported page (0045/
  0048).
- Security: ASVS L2/WSTG checklist, ZAP/Trivy/gitleaks/Semgrep, CSP/dual-session/
  ticket/WS/proxy/upload/path tests pass, no high/critical findings, multi-
  instance/shared-state tests pass (0049).
- License/compliance: LGPL-3.0-or-later LICENSE, NOTICE, THIRD_PARTY/SBOM,
  source/tag, build recipe, reproducible build instructions, LibreOffice notices/
  source offer/relinking instructions, fonts/PDF manifests and licenses,
  DCO/contributing/security docs, clean-room records, F-Droid prerequisites
  (0040/0050/0041).
- Packaging: Linux `.deb`, Windows zip/exe+MSI, Android APK (F-Droid self-hosted
  first), browsers Chrome/Edge/Firefox, server container image + native package;
  all built from `main` and signed appropriately.
- Internal testing build (0046) is not a release and does not satisfy any of the
  above gates.

## Acceptance

- Branch/CI policy documented and enforced; no local build artifacts released.
- Merging `start` → `dev` only after phase 1 evidence and user confirmation;
  release only from `main` after gate checklist signed off.
- Internal build workflow produces artifacts with required naming/disclaimers
  and no telemetry.
