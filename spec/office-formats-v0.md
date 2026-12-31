# Standard Office Formats Protocol v0

Status: draft · Version: 0 · Visibility: public (core facade, HTTP API and Host loopback)
License: spec CC BY-SA 4.0; implementation LGPL-3.0-or-later.

This document specifies the clean-room, dependency-free import and export of
standard office documents in TheFreeOffice. It covers the shared core facade
(`@tfo/core`), the embedded server REST endpoints, the Host local gateway
endpoints and the local-engine file persistence. All converters operate in
memory on the semantic `DocData` model and perform no network or database
access.

## 1. Supported formats

| Format | Kind | Media type | Container | Family |
| --- | --- | --- | --- | --- |
| `docx` | `writer` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | ZIP (OOXML/ECMA-376) | `ooxml` |
| `xlsx` | `calc` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | ZIP (OOXML/ECMA-376) | `ooxml` |
| `pptx` | `impress` | `application/vnd.openxmlformats-officedocument.presentationml.presentation` | ZIP (OOXML/ECMA-376) | `ooxml` |
| `odt` | `writer` | `application/vnd.oasis.opendocument.text` | ZIP (ODF 1.2) | `odf` |
| `ods` | `calc` | `application/vnd.oasis.opendocument.spreadsheet` | ZIP (ODF 1.2) | `odf` |
| `odp` | `impress` | `application/vnd.oasis.opendocument.presentation` | ZIP (ODF 1.2) | `odf` |

Import-only text formats:

| Format | Kind | Extensions | Entry |
| --- | --- | --- | --- |
| `txt` | `writer` | `.txt`, `.text` | One paragraph per line |
| `md` | `writer` | `.md`, `.markdown` | Headings, paragraphs, lists, GFM tables, inline bold/italic/strike/underline, header/footer comments |
| `csv` | `calc` | `.csv` | RFC 4180-style quoted fields, zero-based cells |
| `html` | `writer` | `.html`, `.htm` | `<h1>`–`<h6>`, `<p>`, `<li>`, `<table>`, `<title>`, header/footer |

`pdf` is export-only for the semantic model. PDF import and legacy binary
formats (`.doc`, `.xls`, `.ppt`) are explicitly unsupported.

Machine-readable operation contracts:

- [`spec/schema/office-formats/v0/format-descriptor.schema.json`](../schema/office-formats/v0/format-descriptor.schema.json) — format descriptors.
- [`spec/schema/office-formats/v0/format-options.schema.json`](../schema/office-formats/v0/format-options.schema.json) — format/kind/direction and implemented import/export options (`locale`, `titleOverride`, `filename`).
- [`spec/schema/office-formats/v0/import-result.schema.json`](../schema/office-formats/v0/import-result.schema.json) — structured import result with `warnings[]` (`code`/`message`/`path`) and `errors[]` (shared error schema).
- [`spec/schema/common/v0/error.schema.json`](../schema/common/v0/error.schema.json) — shared `E_*` error object.

Current importers throw `TfoError` and return `DocData`; they do not yet emit structured
`warnings[]`. The options/import-result schemas are the draft contract for adding lossless
degradation diagnostics in follow-up work without silently dropping content.

## 2. Core facade (`@tfo/core`, `packages/core/src/office-formats.ts`)

Machine-readable descriptor schema:
[`spec/schema/office-formats/v0/format-descriptor.schema.json`](../schema/office-formats/v0/format-descriptor.schema.json).
Options and import-result/warning contracts are listed in §1 above.

```ts
type OfficeFormat = "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp";
type TextImportFormat = "txt" | "md" | "csv" | "html";
type StandardFormat = OfficeFormat | TextImportFormat | "pdf";

interface OfficeFormatInfo {
  format: OfficeFormat;
  kind: DocKind;
  extension: string;
  mime: string;
  family: "ooxml" | "odf";
  label: string;
}
```

Exports:

- `OFFICE_FORMAT_INFO`, `officeFormatInfo(format)`, `isOfficeFormat(value)`,
  `isStandardFormat(value)`, `officeFormatsForKind(kind)`.
- `exportOfficeDocument(doc, format): Uint8Array` — synchronous serializer.
  Rejects a kind/format mismatch with `E_FORMAT_MISMATCH` and an unknown
  format with `E_INVALID_PAYLOAD`.
- `exportOfficeFile(doc, format): { filename, mime, bytes }` — filename is
  derived from the document title with unsafe path characters replaced.
- `detectStandardFormat(fileName, bytes?): Promise<StandardFormat | undefined>` —
  uses the extension plus ZIP magic/package entries (`word/document.xml`,
  `xl/workbook.xml`, `ppt/presentation.xml`, ODF `mimetype`/`content.xml`),
  PDF magic `%PDF-`, or the extension for text formats.
- `importTextDocument(fileName, text): DocData`.
- `importDocumentFile(fileName, data, titleOverride?): Promise<DocData>` —
  accepts `Uint8Array`, `ArrayBuffer` or string text; enforces the 64 MB size
  limit (`E_IMPORT_TOO_LARGE`) and the supported formats above.

## 3. Packaging and safety

- ZIP writer emits UTF-8 names and STORE entries; ZIP reader accepts STORE and
  DEFLATE (via platform `DecompressionStream("deflate-raw")`), verifies CRC-32,
  uncompressed size, entry count (≤ 4096), per-entry size (≤ 64 MB) and total
  expanded size (≤ 192 MB). Encrypted entries and unknown methods are rejected.
- XML parsing is a clean-room lightweight parser (`packages/core/src/xml.ts`)
  that rejects malformed markup with `E_INVALID_XML` and never resolves external
  entities or DTDs.
- Package relationship targets are normalized and resolved relative to the
  source part; no path escapes the archive namespace.
- All exporter input is escaped; colors are validated as six-digit hex;
  numeric ranges (font size, margins, indent, spacing) are clamped.

## 4. Semantic round-trip contract

- **Writer:** title, heading levels, paragraph/list blocks, list style/indent,
  inline formatting (bold, italic, underline, strike, superscript, subscript,
  color, highlight, font family/size), alignment, line spacing, space
  before/after, tables (rows, header row) and page setup (paper, orientation,
  margin, header, footer).
- **Calc:** sheet name, cell values, formulas (stored and re-evaluated where
  possible), cell formatting (bold, italic, underline, align, color, background,
  font size) and number formats (number, currency, percent, date, text).
- **Impress:** slide title/body/notes, layout hint, background color.

## 5. HTTP API (embedded server)

Authentication: top-level Cookie session plus CSRF header (`x-csrf-token`)
exactly like other `/api/docs` mutations. No embedded bearer tokens accepted.

### `POST /api/docs/import?filename=<name>&title=<optional>`

- Request body: raw file bytes. Filename comes from `filename` query parameter
  or `x-tfo-filename` header and is sanitized.
- Response `201`: `{ doc: DocMetaWithPermission, snapshot: StoredSnapshot }`.
- Audit: `action = "doc.import"`, `metadata = { filename, kind }`.
- Status codes: `400` (`E_IMPORT_FAILED`, `E_INVALID_ARCHIVE`, `E_INVALID_XML`),
  `413` (`E_IMPORT_TOO_LARGE`, `E_PAYLOAD_TOO_LARGE`), `415`
  (`E_IMPORT_UNSUPPORTED`, `E_UNSUPPORTED_COMPRESSION`), `403` (`E_CSRF`),
  `401` (unauthenticated).

### `GET /api/docs/:id/export?format=<format>&locale=<locale>`

- `format` defaults to `txt`. Accepted values: `docx`, `xlsx`, `pptx`, `odt`,
  `ods`, `odp`, `txt`, `md`, `html`, `csv`, `pdf`.
- Response `200`: bytes with the format MIME type and
  `Content-Disposition: attachment; filename*=UTF-8''<encoded filename>`.
- `E_FORMAT_MISMATCH` (400) when the document kind cannot be exported as the
  requested Office format; unsupported format values return `E_INVALID_PAYLOAD`
  (400).
- Audit: `action = "doc.export"`, `metadata = { format }`.

## 6. Host local gateway

### `POST /host/files/import?filename=<name>`

- Auth: Host session cookie plus `x-csrf-token` (same as other Host mutations).
- Request body: raw file bytes (≤ 64 MB).
- Behavior: imports into `DocData`, writes the original bytes into the local
  workspace root with a sanitized unique name, opens the document through the
  local engine, and returns the same ticket payload as `/host/files/open`
  (`201`, including `docId`, `path`, `title`, `kind`, `rev`, `snapshot`,
  `ticket`).
- Local engine `loadFile` parses `.tfo` JSON envelopes, standard formats
  (OOXML/ODF/text) and returns a semantic snapshot. `save` / `close` write back
  in the file's extension format (`docx`/`odt`/`xlsx`/`ods`/`pptx`/`odp`/
  `txt`/`md`/`html`/`csv`) or a `tfo-doc-v1` JSON envelope for `.tfo` files.

### 2.1 `.tfo` local document envelope (`tfo-doc-v1`)

`.tfo` files and non-standard persistence extensions use the internal JSON envelope
`{ "format": "tfo-doc-v1", "kind": DocKind, "title": string, "data": DocData }`.
It is documented as a separate internal protocol boundary:
[`spec/local-doc-v0.md`](local-doc-v0.md) (catalog entry `tfo-local-doc-v0@1`) with schema
[`spec/schema/local-doc/v1/envelope.schema.json`](../schema/local-doc/v1/envelope.schema.json).
Current loader checks only `format === "tfo-doc-v1" && data`; schema validation, size limits
and version migrations are not implemented yet, and this envelope is not exposed through the
public `/api/docs/import` endpoint.

## 7. UI surfaces

- Editor File menu and command palette offer `DOCX`/`ODT` (Writer),
  `XLSX`/`ODS` (Calc), `PPTX`/`ODP` (Impress) export with localized labels and
  toast feedback.
- Server and Host hubs expose an Import file button accepting
  `.docx,.xlsx,.pptx,.odt,.ods,.odp,.txt,.md,.csv,.html,.htm` and standard
  format export buttons on each document card.

## 8. Error catalog

| Code | Meaning | Retryable |
| --- | --- | --- |
| `E_IMPORT_FAILED` | Corrupt package, missing required part or empty file | no |
| `E_IMPORT_UNSUPPORTED` | Unsupported format (PDF import, `.doc/.xls/.ppt`) | no |
| `E_IMPORT_TOO_LARGE` | File or archive expansion exceeds limits | no |
| `E_INVALID_ARCHIVE` | Invalid ZIP structure, CRC mismatch or truncated entry | no |
| `E_UNSUPPORTED_COMPRESSION` | ZIP method other than STORE/DEFLATE or no `DecompressionStream` | no |
| `E_INVALID_XML` | Malformed XML package part | no |
| `E_FORMAT_MISMATCH` | Document kind cannot be serialized in the requested format | no |
| `E_INVALID_PAYLOAD` | Unknown format identifier | no |
| `E_PAYLOAD_TOO_LARGE` | HTTP upload exceeds the 64 MiB body limit | no |

Shared error object schema: [`spec/schema/common/v0/error.schema.json`](../schema/common/v0/error.schema.json)
(`code`/`message`/`retryable`, optional `retry_after_ms`/`details`). Import warnings (when
emitted in a future structured import result) use `import-result.schema.json` with
`warnings[].code`/`message`/`path`.

## 9. Limitations and follow-up

- Legacy binary Office formats and PDF import/OCR are outside v0 and return
  `E_IMPORT_UNSUPPORTED`.
- Styling fidelity is limited to the semantic model fields above; themes,
  images, charts, comments, tracked changes and macros are not converted.
- Native LibreOfficeKit format conversion remains the long-term production
  authority; these clean-room converters provide deterministic browser/server/
  Host support without native dependencies.

## 10. Conformance

Executable cases are listed in
[`conformance/office-formats-v0.cases.json`](../conformance/office-formats-v0.cases.json)
and implemented in:

- `packages/core/test/core.test.ts`
- `apps/server/test/server.test.ts`
- `apps/host-gateway/test/gateway.test.ts`
