# OpenAPI Contracts

HTTP APIs are described with **OpenAPI 3.1** documents here and linked from
`spec/protocols/catalog.json`:

- `server-v0.yaml` — embedded server `/api/*` (health, auth, docs, embed, connectors),
  associated with catalog entry `tfo-server-api@0` and `spec/server-api-v0.md`.
- `host-v0.yaml` — Host loopback `/app` bootstrap and `/host/*` routes, associated with
  catalog entry `tfo-host-api@0` and `spec/host-api-v0.md`.

Error responses use the shared TFO error schema
(`spec/schema/common/v0/error.schema.json`, `code`/`message`/`retryable`, optional
`retry_after_ms`/`details`) where the implementation provides it; Host v0 currently emits
`{error:{code,message}}` and may omit `retryable` (clients treat it as `false`).
`node scripts/validate-protocols.mjs` performs basic text checks (non-empty, starts with
`openapi: 3.1`, has `paths:`); full OpenAPI parsing/validation is a planned CI step.
WOPI extensions and the PDF worker internal API remain planned.
