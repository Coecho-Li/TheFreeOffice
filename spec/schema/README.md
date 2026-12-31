# Schema Artifacts (planned)

Normative **JSON Schema 2020-12** files for protocol payloads live here:
`<protocol-id>/<version>/<message>.schema.json` (for example
`view/v0/hello.schema.json`, `ext-manifest/v1/manifest.schema.json`).

Status: initial v0 schemas added for `tfo-view` (`view/v0/input-command.schema.json`,
`view/v0/rev-committed.schema.json`) and `tfo-ai-provider` (`ai/v0/agent-reply.schema.json`),
linked from `spec/protocols/catalog.json`. Further schemas are added per
`docs/architecture/roadmap.md`. A protocol cannot become `stable` until its
schemas exist and CI validates both schemas and conformance cases.

Rules: `$schema: "https://json-schema.org/draft/2020-12/schema"`, explicit
`additionalProperties` policy, `$id` with a stable TFO namespace, shared
`$defs` for errors/capabilities identifiers, no secrets/document content in
examples.
