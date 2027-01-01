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

Format support boundaries:

- **Importable standard formats:** `docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`,
  `txt`, `md`, `html` and `csv` (see `STANDARD_IMPORT_EXTENSIONS`;
  `.txt`/`.text`, `.md`/`.markdown`, `.htm` are extension aliases).
- **Export-only:** `pdf` (`exportPdfDocument`/`exportPdfFile`,
  `exportStandardDocument`, HTTP/Host export and local-engine persistence).
  PDF import is rejected with `E_IMPORT_UNSUPPORTED` when detected by extension
  or `%PDF-` magic.
- **Explicitly rejected:** legacy binary Office formats `.doc`/`.xls`/`.ppt`
  throw `E_IMPORT_UNSUPPORTED`; the Host `/host/files/import` endpoint also
  explicitly rejects `.tfo` with `E_IMPORT_UNSUPPORTED`.
- **Legacy `.tfo`:** never a writable standard format (`resolveStandardPersistenceFormat`
  rejects `.tfo` with `E_FORMAT_UNSUPPORTED`); the local engine `loadFile`
  parses `tfo-doc-v1` envelopes only for read-only migration. The clean-room
  core importer does not decode `.tfo` envelopes and `.tfo` is not in
  `STANDARD_IMPORT_EXTENSIONS`. Byte inputs that are neither ZIP containers nor
  PDF resolve via `formatFromExtension(name) ?? "txt"` in
  `detectStandardFormat`: unknown extensions (including `.tfo`) fall through to
  the `txt` import path, while a recognised office extension is routed to its
  office importer and fails package validation if the bytes are not a ZIP.
  Server `/api/docs/import` delegates directly to the core importer, while Host
  import has the explicit `.tfo` rejection above.
- **Unknown formats:** `exportOfficeDocument` rejects unknown office format
  identifiers with `E_INVALID_PAYLOAD`; persistence targets with missing,
  `.tfo` or unknown extensions return `E_FORMAT_UNSUPPORTED`.

Machine-readable operation contracts:

- [`spec/schema/office-formats/v0/format-descriptor.schema.json`](../schema/office-formats/v0/format-descriptor.schema.json) — format descriptors.
- [`spec/schema/office-formats/v0/format-options.schema.json`](../schema/office-formats/v0/format-options.schema.json) — format/kind/direction and implemented import/export options (`locale`, `titleOverride`, `filename`); Writer DOCX/ODT carry the P0 page-format model while txt/md/html degrade unsupported page features with report warnings.
- [`spec/schema/office-formats/v0/import-result.schema.json`](../schema/office-formats/v0/import-result.schema.json) — structured import result / report envelope. The root object has `additionalProperties: false` with required `warnings` and `errors`, and optional `format`, `kind`, `title` and `doc`. `warnings[]` items are `{ code, message, path? }` (including the stable `E_PAGE_*` codes in §8.1) and `errors[]` items use the shared common error schema. The schema matches the runtime report shape: `importDocumentFileReport` populates `doc`, `warnings`, `errors`, `format`, `kind` and `title` on success, while the schema requires only `warnings`/`errors` and allows the other fields; `format` excludes `pdf` because successful PDF import is impossible. Schema `title` is capped at 200 characters (`titleOverride` enforces the cap; a derived title from an over-long filename is not currently truncated). Export report APIs carry `warnings[]` with the same item shape but their own success fields (`bytes`/`content`/`filename`/`mime`), so they are not instances of the import-result object.
- [`spec/schema/common/v0/error.schema.json`](../schema/common/v0/error.schema.json) — shared `E_*` error object.

Warning item type shared by every report API (exported as `FormatWarning` from `@tfo/core`):

```ts
interface FormatWarning {
  code: string;    // stable code, matches ^E_[A-Z0-9_]+$
  message: string; // non-empty human-readable diagnostic
  path?: string;   // optional archive part, XML path or field locator
}
```

Legacy `importDocumentFile` still throws `TfoError` and returns `DocData`; the report
APIs (`importDocumentFileReport`, `exportDocumentReport`,
`exportOfficeDocumentReport`, `exportOfficeFileReport`) return structured
`warnings[]` without silently dropping content. Page-format degradation and
approximation warnings use the stable `E_PAGE_*` codes catalogued in §8.1.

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
  It does not expose warnings in v0 (use the report APIs below when diagnostics
  are needed).
- `exportPdfDocument(doc): Uint8Array` and `exportPdfFile(doc): { filename, mime, bytes }` —
  clean-room PDF 1.4 text export helper shared by server, Host and local engine.
  PDF exports do not produce `FormatWarning` diagnostics in v0.
- `exportOfficeDocument(doc, format, warnings?: FormatWarning[]): Uint8Array` — synchronous serializer.
  Rejects a kind/format mismatch with `E_FORMAT_MISMATCH` and an unknown
  format with `E_INVALID_PAYLOAD`. When a third `warnings` array is supplied,
  DOCX/ODT export appends structured diagnostics to it; with two arguments the
  legacy return shape is unchanged.
- `exportOfficeFile(doc, format, warnings?: FormatWarning[]): { filename, mime, bytes }` — filename is
  derived from the document title with unsafe path characters replaced. Same
  optional warnings-collector behavior as `exportOfficeDocument`.
- `exportOfficeDocumentReport(doc, format): { bytes: Uint8Array, warnings: FormatWarning[] }` —
  report form of `exportOfficeDocument`: creates a fresh `warnings` array,
  delegates to the legacy serializer and returns both `bytes` and `warnings`.
  A successful call always includes `warnings` (empty array when the format
  emitted none).
- `exportOfficeFileReport(doc, format): { filename: string, mime: string, bytes: Uint8Array, warnings: FormatWarning[] }` —
  report form of `exportOfficeFile`; returns every legacy file-descriptor field
  plus `warnings`. `exportOfficeFile`/`exportOfficeDocument` remain source- and
  return-shape-compatible for existing callers.
- `detectStandardFormat(fileName, bytes?): Promise<StandardFormat | undefined>` —
  uses the extension plus ZIP magic/package entries (`word/document.xml`,
  `xl/workbook.xml`, `ppt/presentation.xml`, ODF `mimetype`/`content.xml`),
  PDF magic `%PDF-`, or the extension for text formats.
- `importTextDocument(fileName, text, warnings?: FormatWarning[]): DocData` —
  text importer (`txt`/`md`/`csv`/`html`); accepts an optional warnings collector
  (used by the unified report importer).
- `importDocumentFile(fileName, data, titleOverride?): Promise<DocData>` —
  accepts `Uint8Array`, `ArrayBuffer` or string text; enforces the 64 MB size
  limit (`E_IMPORT_TOO_LARGE`) and the supported formats above. Delegates to
  `importDocumentFileReport` and returns only `doc`, preserving the legacy
  signature. `importDocumentFileWithReport` is an alias of
  `importDocumentFileReport`; `importDocument` is an alias of the legacy
  `importDocumentFile`.
- `importDocumentFileReport(fileName, data, titleOverride?): Promise<DocumentImportReport>` —
  report form of the importer, returning
  `{ doc, warnings, errors, format?, kind?, title? }` (the TypeScript fields
  `format`, `kind` and `title` are optional in the interface, but the current
  implementation always populates them on success).
  - On a successful import the current implementation always includes
    `doc`, `warnings`, `errors: []`, `format`, `kind` and `title`: for binary
    input `format` is the detected/imported format among `docx`, `xlsx`,
    `pptx`, `odt`, `ods`, `odp`, `txt`, `md`, `csv`, `html`; `kind` is
    `doc.kind`; `title` is the derived or overridden title.
  - String input (`data: string`) takes a simplified path: only `.pdf` and
    `.doc`/`.xls`/`.ppt` are rejected up-front; `format` is
    `formatFromExtension(name) ?? "txt"` and `importTextDocument` routes by
    extension (`md`/`csv`/`html`) or falls back to plain text for every other
    extension (including office extensions). Binary `Uint8Array`/`ArrayBuffer`
    input goes through `detectStandardFormat` and requires a supported detected
    format.
  - This matches `import-result.schema.json`: the schema requires only
    `warnings` and `errors`, allows the optional `format`/`kind`/`title`/`doc`
    properties, forbids additional root properties, and its `format` enum
    excludes `pdf` because successful PDF import is impossible (PDF import
    throws `E_IMPORT_UNSUPPORTED`). The TypeScript `DocumentImportReport.errors`
    element type currently declares only `code`/`message`, while the schema's
    shared error object also requires `retryable`; this is safe today because
    `errors` is always empty on success, but any future populated error object
    must include `retryable`.
  - Fatal failures still throw `TfoError` instead of returning a populated
    `errors[]`; in the current implementation `errors` is always empty on
    success. Empty binary input throws `E_IMPORT_FAILED`; files over 64 MB throw
    `E_IMPORT_TOO_LARGE`; `.doc`/`.xls`/`.ppt` extensions and PDF (extension or
    `%PDF-` magic) throw `E_IMPORT_UNSUPPORTED`; other non-ZIP/non-PDF bytes
    follow the extension/text fallback described in §1.
  - `warnings[]` items are `FormatWarning` (`code`/`message`/`path?`) and satisfy
    the schema's warning item constraints. Non-fatal page-format issues
    (clamping, preset inference, unsupported or raw-only page features) are
    reported here instead of failing the import.
  - `titleOverride` is trimmed and truncated to 200 characters and applied to
    both `doc.title` and the returned `title`; a title derived from the
    filename is not truncated by the current importer.
- `exportDocumentReport(doc, format, locale?): { content: string, mime: string, filename: string, warnings: FormatWarning[] }` —
  report form of the text export facade (`format` defaults to `"txt"` and
  accepts `txt`/`md`/`html`/`csv`; `locale` defaults to `"en"`). `exportDocument`
  remains the legacy wrapper returning the same `{ filename, mime, content }`
  object without `warnings`. Text/Markdown/HTML degradation of Writer page
  settings emits `E_PAGE_EXPORT_DEGRADED` / `E_PAGE_UNSUPPORTED_FEATURE`
  warnings (see §4 and §8.1); CSV export currently emits no warnings.

### 2.1 Warning emission and compatibility matrix

- Legacy functions keep their historical signatures and return shapes:
  `importDocumentFile` → `DocData` (throws on failure),
  `exportDocument` → `{ filename, mime, content }`,
  `exportOfficeDocument` → `Uint8Array`,
  `exportOfficeFile` → `{ filename, mime, bytes }`. Adding an optional trailing
  `warnings` collector to the office/text exporters is additive and does not
  change results when omitted.
- Report functions always return a fresh `warnings` array and never drop the
  legacy fields: `exportOfficeDocumentReport` yields `{ bytes, warnings }`,
  `exportOfficeFileReport` yields `{ filename, mime, bytes, warnings }`,
  `exportDocumentReport` yields `{ filename, mime, content, warnings }`, and
  `importDocumentFileReport` yields the six-field envelope described above.
- Current warning emitters in v0:
  - DOCX import/export (`exportDocx` / `importDocx`) and ODT import/export
    (`exportOdt` / `importOdfPackage`) populate `FormatWarning` diagnostics for
    page-format clamping, preset inference, unsupported/raw-only features,
    degraded exports and section approximations.
  - Writer `txt`/`md`/`html` export via `exportDocumentReport` emits
    `E_PAGE_*` page degradation/approximation warnings; Markdown/HTML import
    reports `E_PAGE_UNSUPPORTED_FEATURE` for ignored page-format
    comments/metadata and `E_PAGE_VALUE_CLAMPED`/`E_PAGE_PRESET_INFERRED` for
    invalid HTML page attributes. CSV does not emit warnings.
  - XLSX/PPTX/ODS/ODP serializers and the PDF helper currently do not
    populate a warning collector, so they produce `warnings: []` when invoked
    through the office report APIs. This is a known v0 limitation, not a claim
    that those formats never have lossy features; future emitters must use the
    same `FormatWarning` shape and stable `E_*` / `E_PAGE_*` codes.
- No report-form wrapper exists yet for `exportStandardDocument` or
  `exportPdfDocument`/`exportPdfFile` (unimplemented in v0; callers needing
  diagnostics must use the office/text report APIs or wait for a future
  compatible extension).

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
- **Text formats (txt/md/html):**
  - `txt` keeps block text only; Writer page setup, header/footer content,
    columns and sections are dropped and reported as `E_PAGE_EXPORT_DEGRADED`
    by `exportDocumentReport`.
  - `md` keeps block text and legacy default-slot header/footer comments
    (`<!-- header: ... -->` / `<!-- footer: ... -->`); other page setup
    details, variants, columns, sections, page numbering and decorations are
    degraded with `E_PAGE_EXPORT_DEGRADED`. Importing Markdown recognises
    header/footer comments and falls back to default page setup; ignored
    page-format comments report `E_PAGE_UNSUPPORTED_FEATURE`.
  - `html` keeps block text plus modeled page metadata in `data-*` attributes,
    CSS `@page` rules, section markup and header/footer markup; unsupported
    details (complex decorations, unequal CSS columns, hidden slots) are
    approximated or dropped with `E_PAGE_EXPORT_DEGRADED`. HTML import restores
    modeled dimensions/orientation/margins/columns/header-footer projections,
    while field spans, variant metadata and section-break metadata degrade with
    `E_PAGE_UNSUPPORTED_FEATURE` and invalid numeric attributes clamp or infer
    with `E_PAGE_VALUE_CLAMPED`/`E_PAGE_PRESET_INFERRED`.
- **Calc:** sheet name, cell values, formulas (stored and re-evaluated where
  possible), cell formatting (bold, italic, underline, align, color, background,
  font size) and number formats (number, currency, percent, date, text).
  Formula text is preserved for supported and unsupported functions: XLSX
  import expands shared formulas (`<f t="shared" si=...>`) with relative
  reference translation, and ODS export/import converts A1 references
  (including ranges, `$` anchors and quoted sheet names) to/from OpenFormula
  `[.A1]` syntax while keeping argument and string separators intact. Exported
  formula cells include cached values when evaluable; unknown functions are
  written as cached `#NAME?` without dropping the formula. Legacy `.doc`,
  `.xls` and `.ppt` are not supported for import and return
  `E_IMPORT_UNSUPPORTED` rather than being imported partially.
- **Impress:** slide title/body/notes, layout hint, background color, and a real
  slide shape tree (`Slide.shapes[]`, array order = z-order). Each shape keeps
  stable id, kind (`text-box|shape|image|unknown`), optional name/placeholder,
  normalized x/y/width/height fractions, rotation/geometry, fill/stroke,
  text/run style/alignment/vertical alignment, embedded image metadata/bytes
  and bounded `rawXml` for unmodelled objects. PPTX/ODP import preserves real
  shapes (including grouped transforms, pictures and unknown shapes) and
  roundtrips them; legacy slides without `shapes` continue to use `title`/`body`
  projections, which are synchronized from placeholder shapes when shapes are
  edited. Bounded raw XML and images preserve unsupported constructs losslessly
  where practical without evaluating arbitrary content.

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
| `E_IMPORT_UNSUPPORTED` | Unsupported format (PDF import, `.doc/.xls/.ppt`, Host `.tfo` import, or rejected unsupported type) | no |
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

Warnings are non-fatal diagnostics returned by the report APIs
(`importDocumentFileReport`, `exportDocumentReport`,
`exportOfficeDocumentReport`, `exportOfficeFileReport`) or appended to the
optional collector of the legacy-compatible exporters; currently DOCX/ODT
import/export, Writer txt/md/html export and Markdown/HTML import populate them
(CSV, XLSX/PPTX/ODS/ODP and PDF helpers currently emit no warnings).
`warnings[].code` matches `^E_[A-Z0-9_]+$` and codes are stable across v0.
Commands never silently truncate page fields (except legacy `margin` 5..40 mm
clamp) and instead fail with `E_INVALID_PAYLOAD`.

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
