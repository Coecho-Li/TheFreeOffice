# Conformance

This directory holds machine-readable conformance suites for TheFreeOffice protocols.

The repository catalog and standard-format rules live in `spec/README.md` and
`docs/architecture/interface-protocols.md`.

- `view-api-v0.cases.json` — required behaviours for View API v0 (see `spec/view-api-v0.md`). Executable evidence lives in `packages/core/test/core.test.ts`, `apps/server/test/server.test.ts` and `apps/host-gateway/test/gateway.test.ts`.
- `ai-agent-v0.cases.json` — required behaviours for the AI provider/document agent and content attribution (see `spec/ai-agent-v0.md`).
- `office-formats-v0` — required behaviours for standard office format facade/API,
  shared PDF helper, standard-format persistence/Host create rules and deprecated
  read-only `.tfo` compatibility (see `spec/office-formats-v0.md`).
- `spec/protocols/catalog.json` — index of all public/local/internal/plugin interface protocols; `node scripts/validate-protocols.mjs` validates that entries are well-formed and referenced spec/schema/OpenAPI files exist.
- Server/Host HTTP API conformance evidence currently lives in `apps/server/test/server.test.ts` and `apps/host-gateway/test/gateway.test.ts` (linked from the catalog); dedicated OpenAPI request/response runner is planned.

Run all executable tests with `npm test` (requires dependencies installed and `npm run build:tokens` once if building the UI). Suites are updated in the same change as any protocol change; CI is the authority.
