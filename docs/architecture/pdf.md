# PDF Architecture (Hybrid Route C)

Status: proposed roadmap/architecture matching 0041. The current shared
`exportPdfDocument()` helper in `packages/core/src/pdf-export.ts` (used by the
server export route) is a minimal ASCII Type1 Helvetica text-layer export
placeholder and **must not be treated as PDF editing support**.

## Scope (0041/0030)

Version 1 includes PDF viewing and full editing, same capability on client and
server, with in-place save: object-level content editing (text/images), page
operations (insert/delete/reorder/rotate/crop/merge/split/extract), annotations,
AcroForm filling/creation, AES-256 encryption/decryption and permissions, basic
signatures, local OCR (Tesseract) for scanned pages, and in-place fidelity
thresholds. Reject MuPDF/Ghostscript/commercial SDKs. Missing/partial behaviour
must be confirmed by the user, never silently dropped.

## Components and boundaries

```
View API / UI (PDF pages, tiles, annotations, forms, edit commands)
        │
WSD / Host gateway
        │
EnginePort / PDF adapter
   ├─ LO Draw + LOK (svp): rendering, layout-oriented operations, page tiles,
   │  export conversions, text extraction where reliable
   └─ pdf-worker (separate stateless process/service, ADR-A104):
        QPDF        structural/page/object operations, encryption, linearization
        PDFium      rendering/text/annotation/form inspection (license: BSD-3-Clause)
        Tesseract   local OCR (Apache-2.0) with free language data
        OpenSSL     AES-256/signature primitives (Apache-2.0-style)
        pdf.js / pdf-lib (optional UI/JS helpers; license audit)
```

- `pdf-worker` is separate from Kit and from the browser for crash isolation and
  licensing clarity; it receives document bytes/temp capability + operation
  parameters, never arbitrary paths. WSD/Kit adapter calls it over internal
  IPC/HTTP; no shell-outs from sandboxed Kits.
- On the client, local engine/PDF module uses the same worker binaries/contract;
  no server dependency for local PDF files.
- Every mutating operation returns a new file/stream + operation report; WSD
  performs atomic save/CAS and records revision/hash. Original bytes are preserved
  for untouched objects/pages unless the operation explicitly rewrites them.

## Operations and fidelity

| Area | Operations | Verification |
| --- | --- | --- |
| Page ops | insert/delete/reorder/rotate/crop/merge/split/extract | Page count/order/boxes; untouched pages visually unchanged |
| Content edit | text edit/add, image replace/insert, vector/object redaction where supported | Rendered diff thresholds vs baseline; text extraction; object check |
| Annotations | add/edit/remove/comment/highlight/link | Round-trip with common viewers; structure preserved |
| AcroForm | fill fields, flatten optionally | Field values/appearance preserved; XFA limitations documented |
| Security | AES-256 encrypt/decrypt, permissions, basic signatures | OpenSSL/QPDF checks; signatures detected/validated per scope |
| OCR | local Tesseract on scanned pages | Text layer quality thresholds; no network upload |
| Render/export | tiles via LOK/PDFium, PDF export, print | PNG/tile pipeline; visual baseline |

- Untouched pages must remain byte/object stable where possible; rendering diffs
  use fixed thresholds from the spike (e.g. SSIM/pixel diff reported in CI
  artifacts). Fonts embedded only when `fsType` permits (see [fonts](fonts-build-ci.md));
  otherwise substitute/outline and report.
- In-place save only via atomic temp+replace; never truncate original on failure.
- Scope/limits: document size/page complexity limits, OCR time/memory limits,
  encrypted files require password handling in memory only, never logged.

## 4-week CI time-boxed spike (W1–W4)

All builds/measurements run in GitHub CI with a fixed corpus and recorded
thresholds; no automatic extension past 4 weeks. Week outputs:

- **W1**: build dependencies in CI (QPDF/PDFium/Tesseract/OpenSSL), worker
  contract, encrypt/decrypt/page ops + render parity harness.
- **W2**: object-level text/image editing, annotations/forms; fidelity metrics
  on corpus; LOK↔PDFium text/dirty-box mapping.
- **W3**: signatures/AES-256/OCR, local server + client paths, save/CAS and
  crash-safety tests; browser/desktop rendering integration.
- **W4**: full corpus metrics, security/license audit, performance/package size,
  go/no-go report. If thresholds fail: route C-lite (explicit capability subset)
  or fall back to Draw-only with documented gaps — requires user confirmation;
  never silently claim full editing support.

## Current status / gaps

- No PDF worker, no QPDF/PDFium/Tesseract/OpenSSL integration.
- The shared clean-room `exportPdfDocument()` helper in
  `packages/core/src/pdf-export.ts` produces a minimal ASCII text-layer
  placeholder PDF only and must be replaced/isolated as a demo/test helper
  before any release.
- Core PDF model (`PdfPage{id,text}` in `DocData`) is synthetic and not a real
  PDF object model; real PDF operations go through `pdf-worker`/engine adapter.
- No corpus, fidelity thresholds, signature/encryption tests or OCR in CI.

## Acceptance

- CI spike report with per-operation pass/threshold table and licenses.
- Server and local client perform the same page/content/form/annotation/security/
  OCR operations on corpus files and save in place with atomic safety.
- Untouched page fidelity and encrypted/signature/form round-trip tests pass;
  failures are explicit errors/gaps, not silent corruption.
- Package/app size impact measured against 0045 budgets (Android 160MB cap).
