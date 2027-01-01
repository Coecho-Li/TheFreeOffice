# Standard Office Formats Protocol v0

Status: draft · Version: 0 (page-format model contract synced in v0) · Visibility: public (core facade, HTTP API and Host loopback)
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
| `pdf` | `pdf` (or single-page plain-text projection of other kinds) | `application/pdf` | PDF 1.4 (ASCII Helvetica text layer) | `pdf` |

Primary/default persistence format per document kind:

| Kind | Default format | Selectable standard formats |
| --- | --- | --- |
| `writer` | `docx` (`.docx`) | `docx`, `odt` (plus text persistence `txt`/`md`/`html`) |
| `calc` | `xlsx` (`.xlsx`) | `xlsx`, `ods` (plus `csv`) |
| `impress` | `pptx` (`.pptx`) | `pptx`, `odp` |
| `pdf` | `pdf` (`.pdf`) | `pdf` |

Text formats (import and persistence targets for their semantic kind):

| Format | Kind | Extensions | Entry |
| --- | --- | --- | --- |
| `txt` | `writer` | `.txt`, `.text` | One paragraph per line |
| `md` | `writer` | `.md`, `.markdown` | Headings, paragraphs, lists, GFM tables, inline bold/italic/strike/underline, header/footer comments |
| `csv` | `calc` | `.csv` | RFC 4180-style quoted fields, zero-based cells |
| `html` | `writer` | `.html`, `.htm` | `<h1>`–`<h6>`, `<p>`, `<li>`, `<table>`, `<title>`, header/footer |

`pdf` is export/persistence-only and is never imported. The clean-room,
dependency-free helper in `packages/core/src/pdf-export.ts`
(`exportPdfDocument(doc) -> Uint8Array`,
`exportPdfFile(doc) -> { filename, mime, bytes }`) emits a minimal valid PDF 1.4
with an ASCII Type1 Helvetica text layer, usable from browser, server and Host.
For `pdf`-kind documents it emits one PDF page per semantic `doc.pdf.pages`
page (preserving page count); for other kinds it emits one page containing the
document's plain-text projection (`plainText(doc)`), and such other kinds may
still be exported to PDF via the helper/HTTP route. Persistence validation
(`resolveStandardPersistenceFormat`) allows `.pdf` only for `pdf`-kind
documents, where it is the default format. PDF import, OCR and PDF editing
remain unsupported. Legacy binary formats (`.doc`, `.xls`, `.ppt`) are
explicitly unsupported.

Legacy `.tfo` JSON envelopes (`tfo-doc-v1`) are documented separately as
**deprecated read-only compatibility** in [`spec/local-doc-v0.md`](local-doc-v0.md).
They are never created or written as normal/default persistence; standard formats
above are the primary file architecture.

Machine-readable operation contracts:

- [`spec/schema/office-formats/v0/format-descriptor.schema.json`](../schema/office-formats/v0/format-descriptor.schema.json) — format descriptors.
- [`spec/schema/office-formats/v0/format-options.schema.json`](../schema/office-formats/v0/format-options.schema.json) — format/kind/direction and implemented import/export options (`locale`, `titleOverride`, `filename`); Writer DOCX/ODT carry the P0 page-format model while txt/md/html degrade unsupported page features with report warnings.
- [`spec/schema/office-formats/v0/import-result.schema.json`](../schema/office-formats/v0/import-result.schema.json) — structured import result / report with optional `doc` (`DocData`) and `warnings[]` (`code`/`message`/`path`, including `E_PAGE_*` warning codes) plus `errors[]` (shared error schema).
- [`spec/schema/common/v0/error.schema.json`](../schema/common/v0/error.schema.json) — shared `E_*` error object.

Legacy `importDocumentFile` still throws `TfoError` and returns `DocData`; the report
APIs (`importDocumentFileReport` / `exportDocumentReport`) return structured
`warnings[]` without silently dropping content. Page-format degradation and approximation
warnings use the stable `E_PAGE_*` codes catalogued in §8.1.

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
- `STANDARD_FORMAT_INFO`, `DEFAULT_STANDARD_FORMATS` (`writer -> docx`,
  `calc -> xlsx`, `impress -> pptx`, `pdf -> pdf`),
  `defaultStandardFormatForKind(kind)`, `defaultStandardExtensionForKind(kind)`,
  `standardFormatExtension(format)`, `standardFormatMime(format)`,
  `isStandardFormatForKind(format, kind)`, `extensionOf(fileName)`,
  `formatFromExtension(fileName)`.
- `resolveStandardPersistenceFormat(kind, fileName)` —
  returns the format for a writable standard/text extension and rejects
  `.tfo`, missing or unknown extensions with `E_FORMAT_UNSUPPORTED`, and
  kind/extension mismatches with `E_FORMAT_MISMATCH`.
- `exportStandardDocument(doc, format, locale?)` — dispatches to
  `exportOfficeDocument`, the PDF helper or `exportDocument` and returns bytes.
- `exportPdfDocument(doc): Uint8Array` and `exportPdfFile(doc): { filename, mime, bytes }` —
  clean-room PDF 1.4 text export helper shared by server, Host and local engine.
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
  limit (`E_IMPORT_TOO_LARGE`) and the supported formats above. Delegates to
  `importDocumentFileReport` and returns only `doc`, preserving the legacy
  signature.
- `importDocumentFileReport(fileName, data, titleOverride?): Promise<{ doc: DocData, warnings: Warning[], errors: Error[], format?, kind?, title? }>` —
  report form of the importer; structured `warnings[]` (`code`/`message`/`path`)
  satisfy `import-result.schema.json`. Non-fatal page-format issues (clamping,
  preset inference, unsupported or raw-only page features) are reported here
  instead of failing the import.
- `exportDocumentReport(doc, format, locale?): { content: string, mime: string, filename: string, warnings: Warning[] }` —
  report form of the text export facade; `exportDocument` remains the legacy
  wrapper returning the same object without `warnings`. Text/Markdown/HTML
  degradation of page settings emits `E_PAGE_EXPORT_DEGRADED` /
  `E_PAGE_UNSUPPORTED_FEATURE` warnings (see §4 and §8.1).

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
  before/after, tables (rows, header row), explicit `pageBreak` and
  `sectionBreak` blocks, and the P0 page-format model:
  - paper presets (`a3`, `a4`, `a5`, `b5` ISO 176×250 mm, `16k` 184×260 mm,
    `32k` 130×184 mm, `letter`, `custom`) and physical `widthMm`/`heightMm` with
    orientation; unknown sizes remain `custom` and are never folded to A4/Letter;
  - four independent margins, gutter and gutter position, header/footer
    distances, different-first-page and odd/even flags;
  - structured default/first/even header/footer slots with paragraphs, run
    alignment and fields `PAGE`/`NUMPAGES`/`DATE`/`TIME`, plus legacy
    `header`/`footer` projections (200-char limit, fields projected as literal
    `{PAGE}` tokens);
  - columns (count 1..12, equal/relative widths, gap, separator), page-number
    format and start (`1..99999`), page-border and page-background simple
    placeholders;
  - multi-section `writer.sections` (`startType`: continuous/nextPage/
    nextColumn/evenPage/oddPage) with independent page setup per section;
  - docs still reserve `extras` for bounded raw page-level XML that is not
    modelled in P0; export merges known safe fragments or emits warnings instead
    of silently discarding them.
  Round-trip tolerances: length values quantized to 0.001 mm; DOCX twips use
  `Math.round(mm * 1440 / 25.4)`; ODT emits cm with 4 decimals. Numeric
  out-of-range import values clamp with `E_PAGE_VALUE_CLAMPED`; commands reject
  invalid values with the command errors in `spec/view-api-v0.md`.
- **Text formats (txt/md/html):** retain only block text and the legacy
  default-slot header/footer projections where representable; structured page
  settings, other slots, columns, multi-section, page numbering and decorations
  are degraded and reported through `exportDocumentReport().warnings`
  (`E_PAGE_EXPORT_DEGRADED` / `E_PAGE_UNSUPPORTED_FEATURE`).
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
- `format=pdf` uses the shared core `exportPdfDocument(snap.data)` helper
  (one page per semantic PDF page; otherwise a single plain-text page);
  no server-local PDF encoder remains.
- `E_FORMAT_MISMATCH` (400) when the document kind cannot be exported as the
  requested Office format; unsupported format values return `E_INVALID_PAYLOAD`
  (400).
- Audit: `action = "doc.export"`, `metadata = { format }`.

## 6. Host local gateway

### `POST /host/files/create`

- Auth: Host session cookie plus `x-csrf-token`.
- Request: `{ name?, title?, kind? }` (`kind` defaults to `writer`).
- Naming: when `name` has no extension, append the kind's default standard
  extension (`writer -> .docx`, `calc -> .xlsx`, `impress -> .pptx`,
  `pdf -> .pdf`). When only `title` is supplied, append the same default. A
  `title` ending in `.tfo` is migrated to the kind default extension.
- Validation: explicit `.tfo` and unknown extensions are rejected
  (`415 E_FORMAT_UNSUPPORTED`); kind/extension mismatches are rejected
  (`400 E_FORMAT_MISMATCH`); ODF variants (`odt`/`ods`/`odp`) and text formats
  remain selectable when consistent with `kind`.
- Behavior: opens a new document through the local engine and immediately saves
  it, producing a real standard-format file via the local engine; existing
  names return `409 E_FILE_EXISTS`. Response includes `format` and `mime`.

### `POST /host/files/import?filename=<name>`

- Auth: Host session cookie plus `x-csrf-token` (same as other Host mutations).
- Request body: raw file bytes (≤ 64 MB).
- Behavior: imports standard Office formats and text formats (`txt`/`md`/`csv`/
  `html`) into `DocData`, writes the original bytes into the local workspace
  root with a sanitized unique name (` (n)` suffix on duplicates), opens the
  document through the local engine, and returns the same ticket payload as
  `/host/files/open` (`201`, including `docId`, `path`, `title`, `kind`, `rev`,
  `snapshot`, `ticket`, and `format`/`mime` when standard).
- Rejections: `.tfo` imports, PDF imports, legacy binary Office formats and
  unsupported compression return `415 E_IMPORT_UNSUPPORTED` (or
  `E_UNSUPPORTED_COMPRESSION`).
- Local engine `loadFile` parses existing legacy `.tfo` JSON envelopes
  (read-only migration), standard formats (OOXML/ODF/text) and returns a
  semantic snapshot. `save` / `close` write back in the file's extension format
  (`docx`/`odt`/`xlsx`/`ods`/`pptx`/`odp`/`pdf`/`txt`/`md`/`html`/`csv`) via
  atomic temp-file + rename. Saving a legacy `.tfo` (or any unknown/missing
  extension) fails with `E_FORMAT_UNSUPPORTED` and leaves the original file
  untouched. `save` returns `{ status, rev, etag, path, format, mime }`.

### 6.1 Deprecated `.tfo` local document envelope (`tfo-doc-v1`)

Legacy `.tfo` files use the historical internal JSON envelope
`{ "format": "tfo-doc-v1", "kind": DocKind, "title": string, "data": DocData }`.
It is documented as a deprecated read-only compatibility boundary:
[`spec/local-doc-v0.md`](local-doc-v0.md) (catalog entry `tfo-local-doc-v0@1`) with schema
[`spec/schema/local-doc/v1/envelope.schema.json`](../schema/local-doc/v1/envelope.schema.json).
The loader checks only `format === "tfo-doc-v1" && data`; schema validation, size limits
and version migrations are not implemented yet. New saves never write this envelope,
Host create/import never create `.tfo`, and the envelope is not exposed through the
public `/api/docs/import` endpoint. Existing `.tfo` files can be opened read-only for
migration; saving them requires a standard target extension.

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
| `E_IMPORT_UNSUPPORTED` | Unsupported format (PDF import, `.tfo` import, `.doc/.xls/.ppt`) | no |
| `E_IMPORT_TOO_LARGE` | File or archive expansion exceeds limits | no |
| `E_INVALID_ARCHIVE` | Invalid ZIP structure, CRC mismatch or truncated entry | no |
| `E_UNSUPPORTED_COMPRESSION` | ZIP method other than STORE/DEFLATE or no `DecompressionStream` | no |
| `E_INVALID_XML` | Malformed XML package part | no |
| `E_FORMAT_MISMATCH` | Document kind cannot be serialized in the requested format | no |
| `E_FORMAT_UNSUPPORTED` | Legacy `.tfo`, missing or unknown persistence extension/write target | no |
| `E_INVALID_PAYLOAD` | Unknown format identifier | no |
| `E_PAYLOAD_TOO_LARGE` | HTTP upload exceeds the 64 MiB body limit | no |

Shared error object schema: [`spec/schema/common/v0/error.schema.json`](../schema/common/v0/error.schema.json)
(`code`/`message`/`retryable`, optional `retry_after_ms`/`details`). Structured report
warnings use `import-result.schema.json` with `warnings[].code`/`message`/`path`.

### 8.1 Page-format warning codes

Warnings are non-fatal diagnostics returned by `importDocumentFileReport` and
`exportDocumentReport`; `warnings[].code` matches `^E_[A-Z0-9_]+$` and codes are
stable across v0. Commands never silently truncate page fields (except legacy
`margin` 5..40 mm clamp) and instead fail with `E_INVALID_PAYLOAD`.

| Code | Direction | Meaning |
| --- | --- | --- |
| `E_PAGE_VALUE_CLAMPED` | import | A page numeric field was out of range and clamped; `path` identifies the field. |
| `E_PAGE_PRESET_INFERRED` | import | Paper size did not match a preset within ±0.5 mm or an orientation/size inconsistency forced `custom`/inference; width/height are preserved. |
| `E_PAGE_UNSUPPORTED_FEATURE` | import/export | A page-level feature outside the P0 model (e.g. line numbering, text grid, unknown field, complex section start) was preserved as raw extras or degraded. |
| `E_PAGE_DECOR_RAW_ONLY` | import/export | Complex page border/background/watermark could not be represented by the simple placeholder and was kept only as raw extras or dropped from a lossy export. |
| `E_PAGE_EXPORT_DEGRADED` | export | Target format (txt/md/html, or ODF limitations such as hidden header/footer slots) cannot faithfully express the page setting; lossy export is explicitly reported. |
| `E_PAGE_SECTION_APPROXIMATED` | import/export | Multi-section or gutter/even-odd semantics were approximated by the target format (e.g. ODT `evenPage`/`oddPage` break, non-left gutter, document-level odd/even flag mismatch). |

Existing generic codes `E_UNSUPPORTED_FEATURE` / `E_DEGRADED_LAYOUT` remain valid
for non-page content; new page diagnostics should use the `E_PAGE_*` codes above.

## 9. Limitations and follow-up

- Legacy binary Office formats and PDF import/OCR are outside v0 and return
  `E_IMPORT_UNSUPPORTED`. Legacy `.tfo` files are readable only for migration;
  new saves/creates/imports reject `.tfo`.
- Styling fidelity is limited to the semantic model fields above; themes,
  images, charts, comments, tracked changes and macros are not converted.
- P0 page decoration is limited to simple placeholder page borders and solid
  page backgrounds; complex borders/shadows/watermarks/images, line numbering,
  text grids, vertical alignment, footnote-area settings and other unmodelled
  page-level XML are kept only as bounded raw `page.extras` (or degraded with
  `E_PAGE_*` warnings on export). Hidden first/even header/footer content while
  its switch is off is preserved in the model/DOCX but dropped from ODT with
  `E_PAGE_EXPORT_DEGRADED`; ODT uses `loext:` extensions for first/even slots
  and gutter while keeping `office:version="1.2"`.
- Native LibreOfficeKit format conversion remains the long-term production
  authority; these clean-room converters provide deterministic browser/server/
  Host support without native dependencies.

## 10. Conformance

Executable cases are listed in
[`conformance/office-formats-v0.cases.json`](../conformance/office-formats-v0.cases.json)
and implemented in:

- `packages/core/test/core.test.ts`
- `packages/core/test/page-format-formats.test.ts` (T2 page-format round-trip/warning cases)
- `apps/server/test/server.test.ts`
- `apps/host-gateway/test/gateway.test.ts` (standard-format create/import/save
  including kind defaults, ODT, PDF helper output, `.tfo` create/import rejection
  and legacy `.tfo` read-only open/save refusal)
