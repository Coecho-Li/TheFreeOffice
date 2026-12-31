# OpenAPI Contracts (planned)

HTTP APIs (Host loopback `/host`, server public/admin APIs, WOPI extensions,
PDF worker internal API) are described with **OpenAPI 3.1** documents here:
`<service>.openapi.json`, linked from `spec/protocols/catalog.json`.

Status: planned for phase 0/1. Existing hand-written routes in
`apps/host-gateway` and `apps/server` must be documented and validated in CI
before those interfaces are marked stable. Error responses use the shared TFO
error schema (standard HTTP status + `code`/`message`/`details` with `E_*` TFO
code, retryability/retry-after where relevant).
