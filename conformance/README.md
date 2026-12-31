# Conformance

This directory holds machine-readable conformance suites for TheFreeOffice protocols.

- `view-api-v0.cases.json` — required behaviours for View API v0 (see `spec/view-api-v0.md`). Executable evidence lives in `packages/core/test/core.test.ts` and `apps/server/test/server.test.ts`.

Run all executable tests with `npm test` (requires dependencies installed and `npm run build:tokens` once if building the UI). Suites are updated in the same change as any protocol change; CI is the authority.
