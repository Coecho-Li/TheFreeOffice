# Schema Artifacts

Normative **JSON Schema 2020-12** files for protocol payloads live here:
`<protocol-id>/<version>/<message>.schema.json`.

Current contents:

- `common/v0/error.schema.json` — shared TFO error object (`code`/`message`/`retryable`,
  optional `retry_after_ms`/`details`/`request_id`).
- `view/v0/` — View API messages: `hello`, `welcome`, `doc-attach`, `doc-attached`,
  `doc-sync`, `view-create`, `view-close`, `snapshot`, `input-command`, `ack`, `error`,
  `event`, `rev-committed`.
- `ai/v0/agent-reply.schema.json`.
- `office-formats/v0/` — `format-descriptor`, `format-options`, `import-result`.
- `engine/v0/request.schema.json`, `engine/v0/response.schema.json` — current
  length-prefixed JSON engine IPC (NOT JSON-RPC 2.0; target planned).
- `local-doc/v1/envelope.schema.json` — deprecated legacy internal `.tfo`
  `tfo-doc-v1` envelope (read-only compatibility; standard formats are primary).

All schemas are linked from `spec/protocols/catalog.json`; `node scripts/validate-protocols.mjs`
checks JSON syntax, basic JSON Schema 2020-12 structure (`$schema`, `$id`, `type`/composition),
catalog references and OpenAPI YAML presence. A protocol cannot become `stable` until its
schemas exist and conformance cases run in CI.

Rules: `$schema: "https://json-schema.org/draft/2020-12/schema"`, explicit
`additionalProperties` policy, `$id` with a stable TFO namespace
(`https://thefreeoffice.org/spec/schema/...`), shared `$defs`/shared schemas for errors and
capabilities identifiers, no secrets/document content in examples.
