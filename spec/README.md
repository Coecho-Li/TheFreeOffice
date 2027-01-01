# Protocol Specifications

This directory is the home of TheFreeOffice protocol specifications and their
machine-readable contracts.

- `protocols/catalog.json` — index of every interface protocol (public, local,
  internal and plugin-facing) with version, status, transport, auth mode, spec
  paths and conformance evidence. See
  `../docs/architecture/interface-protocols.md` for the rule and required
  sections.
- `view-api-v0.md` — View API v0 baseline (public WSS protocol). Binary tile
  frame IDL: `idl/view-frame-v0.md`; AsyncAPI 3 discovery contract:
  `asyncapi/view-v0.yaml`.
- `server-api-v0.md` — embedded server `/api/*` HTTP API v0 (auth, docs, embed,
  connectors, health); OpenAPI contract `openapi/server-v0.yaml`.
- `host-api-v0.md` — Host loopback `/host/*` + `/app` bootstrap HTTP API v0 and
  `/view` WebSocket reuse; OpenAPI contract `openapi/host-v0.yaml`.
- `engine-ipc-v0.md` — current private Host↔local-engine IPC (4-byte big-endian
  length-prefixed JSON frames; NOT JSON-RPC 2.0 yet) with planned JSON-RPC 2.0 target.
- `local-doc-v0.md` — deprecated legacy `.tfo` local document envelope `tfo-doc-v1`
  (read-only migration compatibility; never written for new saves).
- `ai-agent-v0.md` — AI provider / whole-document agent v0 contract and AI
  content-attribution rules (`username_AI` pseudo identity; real usernames
  forbid `_`).
- `office-formats-v0.md` — clean-room standard office format contract
  (DOCX/XLSX/PPTX, ODT/ODS/ODP, text/Markdown/CSV/HTML import, PDF 1.4 text
  export helper, default standard formats and local-engine/Host persistence) and
  the server import/export plus Host local create/import endpoints; format
  options/import-result schemas and deprecated `.tfo` compatibility link.
- `../docs/architecture/feature-audit.md` — LibreOffice client feature audit
  mapped to the 33-command semantic catalog, UI, schemas and conformance cases.
- `schema/` — normative JSON Schema 2020-12 artifacts (`common/v0`, `view/v0`,
  `ai/v0`, `office-formats/v0`, `engine/v0`, `local-doc/v1`).
- `openapi/` — OpenAPI 3.1 contracts (`server-v0.yaml`, `host-v0.yaml`).
- `asyncapi/` — AsyncAPI 3 channel/message documents (`view-v0.yaml` for
  `tfo-view@0`; other event streams remain planned). Discovery/docs only;
  normative payloads stay in `schema/` and `idl/`.
- `idl/` — binary wire IDLs (`view-frame-v0.md` for the View API v0 20-byte
  `TFO0` tile frame header; other binary protocols planned). Shared golden
  vector fixtures/runner remain planned; core codec tests cover the vector now.

## Rules

1. Every interface boundary must have a catalog entry with a versioned spec and
   schema before it is marked stable.
2. External standards are preferred: WebSocket, JSON-RPC 2.0, JSON Schema
   2020-12, OpenAPI 3.1, AsyncAPI 3, RFC 4918 WebDAV, WOPI, W3C DTCG,
   OpenAI-compatible REST.
3. Breaking changes require a new major version/namespace and an explicit
   architecture decision; additive compatible changes keep the major version.
4. Plugin-facing contracts (manifest, host ABI/RPC, extension points, errors)
   must be sufficient for third-party implementation without reading internal
   code; SDK types are generated from schemas.
5. Every stable protocol has executable conformance cases run in CI, linked from
   the catalog and referenced by the capability registry.
