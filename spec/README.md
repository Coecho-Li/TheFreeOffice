# Protocol Specifications

This directory is the home of TheFreeOffice protocol specifications and their
machine-readable contracts.

- `protocols/catalog.json` — index of every interface protocol (public, local,
  internal and plugin-facing) with version, status, transport, auth mode, spec
  paths and conformance evidence. See
  `../docs/architecture/interface-protocols.md` for the rule and required
  sections.
- `view-api-v0.md` — View API v0 baseline (public WSS protocol).
- `ai-agent-v0.md` — AI provider / whole-document agent v0 contract and AI
  content-attribution rules (`username_AI` pseudo identity; real usernames
  forbid `_`).
- `office-formats-v0.md` — clean-room standard office format contract
  (DOCX/XLSX/PPTX, ODT/ODS/ODP, text/Markdown/CSV/HTML import) and the server
  import/export plus Host local import endpoints.
- `../docs/architecture/feature-audit.md` — LibreOffice client feature audit
  mapped to the 33-command semantic catalog, UI, schemas and conformance cases.
- `schema/`, `openapi/`, `asyncapi/`, `idl/` (planned) — normative JSON Schema
  2020-12, OpenAPI 3.1, AsyncAPI 3 and binary frame IDL artifacts referenced by
  the catalog.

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
