/**
 * Page-format standard-format tests (T2): DOCX/ODT page foundations, header/
 * footer slots and fields, sections/columns/page numbering, paper presets,
 * raw extras/warnings, text export degradation and report APIs.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  exportDocument,
  exportDocumentReport,
  exportOfficeFile,
  exportOfficeFileReport,
  importDocumentFile,
  importDocumentFileReport,
  resolvePageSetup,
  TfoError,
  type DocData,
  type FormatWarning,
  type HeaderFooterSlot,
  type WriterBlock,
  type WriterPageSetup,
  type WriterSection
} from "../src/index.ts";
import { createZip, readZip, zipText } from "../src/zip.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"';

function close(actual: number | undefined, expected: number, tolerance = 0.05, label = "value"): void {
  assert.equal(typeof actual, "number", `${label} should be a number`);
  assert.ok(Math.abs((actual as number) - expected) <= tolerance, `${label}: expected ${expected} ±${tolerance}, got ${actual}`);
}

function para(id: string, text: string): WriterBlock {
  return { id, type: "paragraph", text };
}

function sectionBreak(id: string, sectionId: string): WriterBlock {
  return { id, type: "sectionBreak", text: "", sectionId };
}

function page(raw: Partial<WriterPageSetup>): WriterPageSetup {
  return resolvePageSetup(raw);
}

function writerDoc(
  title: string,
  blocks: WriterBlock[],
  pageRaw: Partial<WriterPageSetup>,
  sections?: Array<{ id: string; startType: NonNullable<WriterSection["startType"]>; page: Partial<WriterPageSetup> }>
): DocData {
  return {
    kind: "writer",
    title,
    writer: {
      blocks,
      page: page(pageRaw),
      ...(sections
        ? {
            sections: sections.map((s) => ({
              id: s.id,
              startType: s.startType,
              page: page(s.page)
            }))
          }
        : {})
    }
  };
}

function slot(paragraphs: HeaderFooterSlot["paragraphs"]): HeaderFooterSlot {
  return { enabled: true, paragraphs };
}

function assertWarningsShape(warnings: FormatWarning[]): void {
  for (const warning of warnings) {
    assert.match(warning.code, /^E_[A-Z0-9_]+$/);
    assert.ok(warning.message.length > 0);
    if (warning.path !== undefined) assert.ok(warning.path.length > 0);
  }
}

function codes(warnings: FormatWarning[]): string[] {
  return warnings.map((w) => w.code);
}

function manualDocx(documentXml: string, extra: Array<{ name: string; data: string }> = []): Uint8Array {
  return createZip([
    { name: "word/document.xml", data: documentXml },
    ...extra
  ]);
}

function manualOdt(contentXml: string, stylesXml: string | undefined): Uint8Array {
  const entries: Array<{ name: string; data: string }> = [
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
    { name: "content.xml", data: contentXml }
  ];
  if (stylesXml !== undefined) entries.push({ name: "styles.xml", data: stylesXml });
  return createZip(entries);
}

test("writer.docx-page-foundations round-trips custom page geometry and placeholders", async () => {
  const doc = writerDoc(
    "Docx Foundations",
    [para("b1", "Body"), { id: "pb1", type: "pageBreak", text: "" }, para("b2", "After break")],
    {
      size: "custom",
      widthMm: 180,
      heightMm: 240,
      margins: { top: 18, right: 22, bottom: 26, left: 14 },
      gutter: 5,
      gutterPosition: "top",
      headerDistance: 10,
      footerDistance: 15,
      pageBorder: { sides: ["top", "right", "bottom", "left"], style: "single", widthMm: 1.5, color: "#336699", paddingMm: 4 },
      pageBackground: { color: "#fafafa" }
    }
  );
  const exported = exportOfficeFileReport(doc, "docx");
  assertWarningsShape(exported.warnings);
  const report = await importDocumentFileReport("foundations.docx", exported.bytes);
  assertWarningsShape(report.warnings);
  assert.equal(report.errors.length, 0);
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.size, "custom");
  assert.equal(p.orientation, "portrait");
  close(p.widthMm, 180);
  close(p.heightMm, 240);
  close(p.margins.top, 18);
  close(p.margins.right, 22);
  close(p.margins.bottom, 26);
  close(p.margins.left, 14);
  close(p.gutter, 5);
  assert.equal(p.gutterPosition, "top");
  close(p.headerDistance, 10);
  close(p.footerDistance, 15);
  const border = p.pageBorder;
  assert.ok(border);
  assert.deepEqual([...border.sides].sort(), ["bottom", "left", "right", "top"]);
  assert.equal(border.style, "single");
  close(border.widthMm, 1.5, 0.05);
  close(border.paddingMm, 4, 0.05);
  assert.equal(border.color, "#336699");
  assert.equal(p.pageBackground?.color, "#fafafa");
  const blockTypes = report.doc.writer!.blocks.map((b) => b.type);
  assert.deepEqual(blockTypes, ["paragraph", "pageBreak", "paragraph"]);
});

test("writer.docx-header-footer-variants-fields round-trips slots, alignment and fields", async () => {
  const doc = writerDoc(
    "Docx Headers",
    [para("b1", "Text")],
    {
      differentFirstPage: true,
      oddEven: true,
      headers: {
        default: slot([
          { align: "center", runs: [{ text: "Page " }, { field: "PAGE" }, { text: " of " }, { field: "NUMPAGES" }] },
          { align: "right", runs: [{ field: "DATE" }, { text: " " }, { field: "TIME" }] }
        ]),
        first: slot([{ align: "left", runs: [{ text: "First " }, { field: "PAGE" }] }]),
        even: slot([{ align: "right", runs: [{ text: "Even " }, { field: "NUMPAGES" }] }])
      },
      footers: {
        default: slot([{ align: "center", runs: [{ text: "Footer " }, { field: "DATE" }] }]),
        first: slot([{ runs: [{ text: "First footer" }] }]),
        even: slot([{ align: "right", runs: [{ field: "TIME" }] }])
      }
    }
  );
  const exported = exportOfficeFileReport(doc, "docx");
  const report = await importDocumentFileReport("headers.docx", exported.bytes);
  assert.equal(report.errors.length, 0);
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.differentFirstPage, true);
  assert.equal(p.oddEven, true);
  assert.equal(p.headers?.default.paragraphs.length, 2);
  assert.equal(p.headers?.default.paragraphs[0]?.align, "center");
  assert.deepEqual(
    p.headers?.default.paragraphs[0]?.runs.map((r) => r.field ?? r.text),
    ["Page ", "PAGE", " of ", "NUMPAGES"]
  );
  assert.equal(p.headers?.default.paragraphs[1]?.align, "right");
  assert.equal(p.headers?.first.paragraphs[0]?.align, "left");
  assert.equal(p.headers?.even.paragraphs[0]?.align, "right");
  assert.equal(p.footers?.default.paragraphs[0]?.align, "center");
  assert.equal(p.footers?.even.paragraphs[0]?.runs[0]?.field, "TIME");
  assert.match(p.header ?? "", /\{PAGE\}/);
  assert.match(p.header ?? "", /\{NUMPAGES\}/);
  assert.match(p.footer ?? "", /\{DATE\}/);
});

test("writer.docx-sections-columns-pagenumber round-trips sections and columns", async () => {
  const doc = writerDoc(
    "Docx Sections",
    [para("b1", "One"), sectionBreak("sb1", "sec-1"), para("b2", "Two")],
    {
      pageNumbering: { format: "upperRoman", start: 3 },
      columns: { count: 2, equalWidth: true, gapMm: 12, separator: true }
    },
    [
      {
        id: "sec-1",
        startType: "continuous",
        page: {
          pageNumbering: { format: "lowerRoman", start: 5 },
          columns: { count: 2, equalWidth: false, gapMm: 8, separator: false, relativeWidths: [30, 70] }
        }
      }
    ]
  );
  const exported = exportOfficeFileReport(doc, "docx");
  const report = await importDocumentFileReport("sections.docx", exported.bytes);
  assert.equal(report.errors.length, 0);
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.pageNumbering.format, "upperRoman");
  assert.equal(p.pageNumbering.start, 3);
  assert.equal(p.columns?.count, 2);
  assert.equal(p.columns?.equalWidth, true);
  assert.equal(p.columns?.separator, true);
  close(p.columns?.gapMm, 12);
  assert.equal(report.doc.writer!.blocks.filter((b) => b.type === "sectionBreak").length, 1);
  assert.equal(report.doc.writer!.blocks.find((b) => b.type === "sectionBreak")?.sectionId, "sec-1");
  const sections = report.doc.writer!.sections ?? [];
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.id, "sec-1");
  assert.equal(sections[0]?.startType, "continuous");
  const secPage = resolvePageSetup(sections[0]!.page);
  assert.equal(secPage.pageNumbering.format, "lowerRoman");
  assert.equal(secPage.pageNumbering.start, 5);
  assert.equal(secPage.columns?.count, 2);
  assert.equal(secPage.columns?.equalWidth, false);
  assert.equal(secPage.columns?.separator, false);
  close(secPage.columns?.gapMm, 8);
  close(secPage.columns?.relativeWidths?.[0], 30, 0.5);
  close(secPage.columns?.relativeWidths?.[1], 70, 0.5);
});

test("writer.odt-page-foundations round-trips custom geometry, gutter and placeholders", async () => {
  const doc = writerDoc(
    "Odt Foundations",
    [para("b1", "Body")],
    {
      size: "custom",
      widthMm: 180,
      heightMm: 240,
      margins: { top: 18, right: 22, bottom: 26, left: 14 },
      gutter: 6,
      gutterPosition: "right",
      headerDistance: 9,
      footerDistance: 14,
      pageBorder: { sides: ["top", "right", "bottom", "left"], style: "single", widthMm: 1.5, color: "#336699", paddingMm: 3 },
      pageBackground: { color: "#ffeeaa" }
    }
  );
  const exported = exportOfficeFileReport(doc, "odt");
  assertWarningsShape(exported.warnings);
  assert.ok(codes(exported.warnings).includes("E_PAGE_SECTION_APPROXIMATED"));
  const report = await importDocumentFileReport("foundations.odt", exported.bytes);
  assertWarningsShape(report.warnings);
  assert.ok(codes(report.warnings).includes("E_PAGE_SECTION_APPROXIMATED"));
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.size, "custom");
  assert.equal(p.orientation, "portrait");
  close(p.widthMm, 180);
  close(p.heightMm, 240);
  close(p.margins.top, 18);
  close(p.margins.right, 22);
  close(p.margins.bottom, 26);
  close(p.margins.left, 14);
  close(p.gutter, 6);
  assert.equal(p.gutterPosition, "left");
  close(p.headerDistance, 9, 0.05);
  close(p.footerDistance, 14, 0.05);
  assert.equal(p.pageBorder?.style, "single");
  close(p.pageBorder?.widthMm, 1.5);
  close(p.pageBorder?.paddingMm, 3);
  assert.equal(p.pageBorder?.color, "#336699");
  assert.equal(p.pageBackground?.color, "#ffeeaa");
});

test("writer.odt-header-footer-variants-fields round-trips loext slots and warns on hidden content", async () => {
  const doc = writerDoc(
    "Odt Headers",
    [para("b1", "Text")],
    {
      differentFirstPage: true,
      oddEven: true,
      headers: {
        default: slot([{ align: "center", runs: [{ text: "Page " }, { field: "PAGE" }, { text: "/" }, { field: "NUMPAGES" }] }]),
        first: slot([{ align: "left", runs: [{ text: "First" }, { field: "DATE" }] }]),
        even: slot([{ align: "right", runs: [{ field: "TIME" }] }])
      },
      footers: {
        default: slot([{ runs: [{ text: "Foot " }, { field: "PAGE" }] }]),
        first: slot([{ runs: [{ text: "First foot" }] }]),
        even: slot([{ runs: [{ text: "Even foot" }] }])
      }
    }
  );
  const exported = exportOfficeFileReport(doc, "odt");
  assert.equal(exported.warnings.length, 0);
  const entries = await readZip(exported.bytes);
  const styles = zipText(entries, "styles.xml") ?? "";
  assert.match(styles, /style:header-left/);
  assert.match(styles, /loext:header-first/);
  const report = await importDocumentFileReport("headers.odt", exported.bytes);
  assert.equal(report.errors.length, 0);
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.differentFirstPage, true);
  assert.equal(p.oddEven, true);
  assert.equal(p.headers?.default.paragraphs[0]?.align, "center");
  assert.deepEqual(
    p.headers?.default.paragraphs[0]?.runs.map((r) => r.field ?? r.text),
    ["Page ", "PAGE", "/", "NUMPAGES"]
  );
  assert.equal(p.headers?.first.paragraphs[0]?.align, "left");
  assert.equal(p.headers?.even.paragraphs[0]?.align, "right");
  assert.equal(p.headers?.even.paragraphs[0]?.runs[0]?.field, "TIME");
  assert.equal(p.footers?.even.paragraphs[0]?.runs[0]?.text, "Even foot");
  assert.match(p.header ?? "", /\{PAGE\}/);

  const hidden = writerDoc(
    "Odt Hidden",
    [para("b1", "Text")],
    {
      oddEven: false,
      headers: {
        default: slot([{ runs: [{ text: "Default" }] }]),
        first: slot([{ runs: [{ text: "Hidden first" }] }]),
        even: slot([{ runs: [{ text: "Hidden even" }] }])
      }
    }
  );
  const hiddenExport = exportOfficeFileReport(hidden, "odt");
  assert.ok(codes(hiddenExport.warnings).includes("E_PAGE_EXPORT_DEGRADED"));
  const hiddenEntries = await readZip(hiddenExport.bytes);
  const hiddenStyles = zipText(hiddenEntries, "styles.xml") ?? "";
  assert.doesNotMatch(hiddenStyles, /Hidden even/);
  assert.doesNotMatch(hiddenStyles, /Hidden first/);
});

test("writer.odt-sections-columns-pagenumber round-trips sections, columns and numbering", async () => {
  const doc = writerDoc(
    "Odt Sections",
    [para("b1", "One"), sectionBreak("sb1", "sec-1"), para("b2", "Two")],
    {
      pageNumbering: { format: "upperRoman", start: 3 },
      columns: { count: 2, equalWidth: true, gapMm: 12, separator: true }
    },
    [
      {
        id: "sec-1",
        startType: "nextColumn",
        page: {
          pageNumbering: { format: "lowerLetter", start: 7 },
          columns: { count: 2, equalWidth: false, gapMm: 8, separator: false, relativeWidths: [30, 70] }
        }
      }
    ]
  );
  const exported = exportOfficeFileReport(doc, "odt");
  assert.equal(exported.warnings.length, 0);
  const report = await importDocumentFileReport("sections.odt", exported.bytes);
  assert.equal(report.errors.length, 0);
  const p = resolvePageSetup(report.doc.writer!.page!);
  assert.equal(p.pageNumbering.format, "upperRoman");
  assert.equal(p.pageNumbering.start, 3);
  assert.equal(p.columns?.count, 2);
  assert.equal(p.columns?.equalWidth, true);
  assert.equal(p.columns?.separator, true);
  close(p.columns?.gapMm, 12);
  const sections = report.doc.writer!.sections ?? [];
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.startType, "nextColumn");
  const secPage = resolvePageSetup(sections[0]!.page);
  assert.equal(secPage.pageNumbering.format, "lowerLetter");
  assert.equal(secPage.pageNumbering.start, 7);
  assert.equal(secPage.columns?.equalWidth, false);
  close(secPage.columns?.relativeWidths?.[0], 30, 0.01);
  close(secPage.columns?.relativeWidths?.[1], 70, 0.01);
  assert.equal(report.doc.writer!.blocks.find((b) => b.type === "sectionBreak")?.sectionId, "sec-1");

  const evenDoc = writerDoc("Odt Even", [para("b1", "One"), sectionBreak("sb1", "sec-1"), para("b2", "Two")], {}, [
    { id: "sec-1", startType: "evenPage", page: { margins: { top: 10, right: 10, bottom: 10, left: 10 } } }
  ]);
  const evenExport = exportOfficeFileReport(evenDoc, "odt");
  assert.ok(codes(evenExport.warnings).includes("E_PAGE_SECTION_APPROXIMATED"));
  const evenReport = await importDocumentFileReport("even.odt", evenExport.bytes);
  assert.ok(codes(evenReport.warnings).includes("E_PAGE_SECTION_APPROXIMATED"));
  assert.equal(evenReport.doc.writer!.sections?.[0]?.startType, "evenPage");
});

test("writer.paper-preset-roundtrip matches known presets in both orientations and keeps custom", async () => {
  const presets: Array<Exclude<WriterPageSetup["size"], "custom">> = ["a3", "a4", "a5", "b5", "16k", "32k", "letter"];
  for (const preset of presets) {
    for (const orientation of ["portrait", "landscape"] as const) {
      const doc = writerDoc(`Preset ${preset} ${orientation}`, [para("b1", "Body")], { size: preset, orientation });
      const expected = resolvePageSetup({ size: preset, orientation });
      for (const format of ["docx", "odt"] as const) {
        const file = exportOfficeFileReport(doc, format);
        const report = await importDocumentFileReport(`preset.${format}`, file.bytes);
        const p = resolvePageSetup(report.doc.writer!.page!);
        assert.equal(p.size, preset, `${format} ${preset} ${orientation} size`);
        assert.equal(p.orientation, orientation, `${format} ${preset} ${orientation} orientation`);
        close(p.widthMm, expected.widthMm, 0.05, `${format} ${preset} width`);
        close(p.heightMm, expected.heightMm, 0.05, `${format} ${preset} height`);
      }
    }
  }
  const customDoc = writerDoc("Custom", [para("b1", "Body")], { size: "custom", widthMm: 177, heightMm: 233 });
  for (const format of ["docx", "odt"] as const) {
    const report = await importDocumentFileReport(`custom.${format}`, exportOfficeFile(customDoc, format).bytes);
    const p = resolvePageSetup(report.doc.writer!.page!);
    assert.equal(p.size, "custom");
    close(p.widthMm, 177);
    close(p.heightMm, 233);
  }
});

test("writer.unknown-page-feature-warning preserves bounded extras and reports raw/unsupported warnings", async () => {
  const documentXml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:background w:color="FFEEDD"/><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/><w:pgBorders w:offsetFrom="page"><w:top w:val="double" w:sz="4" w:space="0" w:color="FF0000"/><w:bottom w:val="wave" w:sz="4" w:space="0" w:color="FF0000"/></w:pgBorders><w:lnNumType w:countBy="1"/><w:docGrid w:linePitch="360"/><w:vAlign w:val="center"/></w:sectPr></w:body></w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH1" Type="${R_NS}/header" Target="header1.xml"/></Relationships>`;
  const headerXml = `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>By </w:t></w:r><w:fldSimple w:instr=" AUTHOR "><w:r><w:t>Jane</w:t></w:r></w:fldSimple></w:p></w:hdr>`;
  const docx = manualDocx(documentXml, [
    { name: "word/_rels/document.xml.rels", data: relsXml },
    { name: "word/header1.xml", data: headerXml }
  ]);
  const docxReport = await importDocumentFileReport("unknown.docx", docx);
  assertWarningsShape(docxReport.warnings);
  const docxCodes = codes(docxReport.warnings);
  assert.ok(docxCodes.includes("E_PAGE_DECOR_RAW_ONLY"));
  assert.ok(docxCodes.includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const docxPage = resolvePageSetup(docxReport.doc.writer!.page!);
  assert.equal(docxPage.pageBackground?.color, "#ffeedd");
  assert.equal(docxPage.pageBorder, null);
  assert.ok(docxPage.extras?.docx?.sectPrChildren?.some((c) => c.name === "pgBorders"));
  assert.ok(docxPage.extras?.docx?.sectPrChildren?.some((c) => c.name === "lnNumType"));
  assert.ok(docxPage.extras?.docx?.sectPrChildren?.some((c) => c.name === "docGrid"));
  assert.ok(docxPage.extras?.docx?.sectPrChildren?.some((c) => c.name === "vAlign"));
  assert.match(docxPage.header ?? "", /By Jane/);

  const docxExport = exportOfficeFileReport(docxReport.doc, "docx");
  assertWarningsShape(docxExport.warnings);
  const exportedDocXml = zipText(await readZip(docxExport.bytes), "word/document.xml") ?? "";
  assert.match(exportedDocXml, /<w:lnNumType\b/);
  assert.match(exportedDocXml, /<w:docGrid\b/);
  assert.match(exportedDocXml, /<w:vAlign\b/);
  assert.match(exportedDocXml, /<w:pgBorders\b/);
  assert.match(exportedDocXml, /w:offsetFrom="page"/);

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NS} office:version="1.2"><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" style:print-orientation="portrait" fo:margin="2cm" style:layout-grid-mode="lines" style:foo-bar="x" style:shadow="1pt 1pt #000000"/><style:footnote-sep style:width="0.1cm"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"><style:header><text:p>Hello <text:bookmark text:name="bm"/></text:p></style:header></style:master-page></office:master-styles></office:document-styles>`;
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS} office:version="1.2"><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`;
  const odtReport = await importDocumentFileReport("unknown.odt", manualOdt(contentXml, stylesXml));
  assertWarningsShape(odtReport.warnings);
  const odtCodes = codes(odtReport.warnings);
  assert.ok(odtCodes.includes("E_PAGE_DECOR_RAW_ONLY"));
  assert.ok(odtCodes.includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const odtPage = resolvePageSetup(odtReport.doc.writer!.page!);
  assert.equal(odtPage.extras?.odt?.pageLayoutAttrs?.["style:layout-grid-mode"], "lines");
  assert.equal(odtPage.extras?.odt?.pageLayoutAttrs?.["style:foo-bar"], "x");
  assert.ok((odtPage.extras?.odt?.rawXml ?? []).some((f) => /footnote-sep/.test(f)));
  assert.ok((odtPage.extras?.odt?.rawXml ?? []).some((f) => /bookmark/.test(f)));
  const odtExport = exportOfficeFileReport(odtReport.doc, "odt");
  assertWarningsShape(odtExport.warnings);
  const exportedStyles = zipText(await readZip(odtExport.bytes), "styles.xml") ?? "";
  assert.match(exportedStyles, /style:layout-grid-mode="lines"/);

  const bigGrid = `<w:lnNumType w:countBy="1" w:note="${"A".repeat(70_000)}"/>`;
  const bigDoc = manualDocx(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/>${bigGrid}</w:sectPr></w:body></w:document>`);
  const bigReport = await importDocumentFileReport("big.docx", bigDoc);
  assert.ok(codes(bigReport.warnings).includes("E_PAGE_UNSUPPORTED_FEATURE"));
  assert.equal(bigReport.doc.writer!.page!.extras?.docx?.sectPrChildren?.some((c) => c.name === "lnNumType") ?? false, false);
});

test("clamped illegal DOCX/ODT page values report E_PAGE_VALUE_CLAMPED", async () => {
  const badDocx = manualDocx(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}"><w:body><w:p/><w:sectPr><w:pgSz w:w="9999999" w:h="9999999"/><w:pgMar w:top="9999999" w:right="-5000" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="9999999"/><w:pgNumType w:fmt="madeUpFormat" w:start="0"/><w:cols w:num="99" w:space="1440"/></w:sectPr></w:body></w:document>`);
  const docxReport = await importDocumentFileReport("bad.docx", badDocx);
  assert.ok(codes(docxReport.warnings).includes("E_PAGE_VALUE_CLAMPED"));
  assert.ok(codes(docxReport.warnings).includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const dp = resolvePageSetup(docxReport.doc.writer!.page!);
  assert.ok(dp.widthMm <= 1000);
  assert.ok(dp.margins.top <= 100);
  assert.ok(dp.margins.right >= 0);
  assert.ok((dp.gutter ?? 0) <= 50);
  assert.equal(dp.pageNumbering.format, "decimal");
  assert.equal(dp.pageNumbering.start, 1);
  assert.equal(dp.columns?.count, 12);

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NS} office:version="1.2"><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin-top="999cm" fo:margin-right="2cm" fo:margin-bottom="2cm" fo:margin-left="-5cm" style:num-format="bogus" style:first-page-number="0"><style:columns fo:column-count="99" fo:column-gap="1cm"/></style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`;
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS} office:version="1.2"><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`;
  const odtReport = await importDocumentFileReport("bad.odt", manualOdt(contentXml, stylesXml));
  assert.ok(codes(odtReport.warnings).includes("E_PAGE_VALUE_CLAMPED"));
  assert.ok(codes(odtReport.warnings).includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const op = resolvePageSetup(odtReport.doc.writer!.page!);
  assert.ok(op.margins.top <= 100);
  assert.ok(op.margins.left >= 0);
  assert.equal(op.pageNumbering.format, "decimal");
  assert.equal(op.pageNumbering.start, 1);
  assert.equal(op.columns?.count, 12);
});

test("writer.text-export-degradation preserves projections and reports warnings", async () => {
  const doc = writerDoc(
    "Text Degrade",
    [para("b1", "Alpha"), { id: "pb1", type: "pageBreak", text: "" }, para("b2", "Beta")],
    {
      size: "letter",
      orientation: "landscape",
      margins: { top: 15, right: 25, bottom: 20, left: 30 },
      gutter: 4,
      gutterPosition: "right",
      headerDistance: 8,
      footerDistance: 10,
      differentFirstPage: true,
      oddEven: true,
      headers: {
        default: slot([{ align: "center", runs: [{ text: "Page " }, { field: "PAGE" }] }, { runs: [{ text: "Line2" }] }]),
        first: slot([{ runs: [{ field: "NUMPAGES" }] }]),
        even: slot([{ runs: [{ text: "Even" }] }])
      },
      footers: {
        default: slot([{ runs: [{ text: "Foot " }, { field: "DATE" }] }]),
        first: { enabled: false, paragraphs: [] },
        even: { enabled: false, paragraphs: [] }
      },
      columns: { count: 2, equalWidth: false, gapMm: 11, separator: true, relativeWidths: [40, 60] },
      pageNumbering: { format: "upperRoman", start: 2 },
      pageBorder: { sides: ["top"], style: "dashed", widthMm: 0.75, color: "#112233", paddingMm: 2, offsetFrom: "text" },
      pageBackground: { color: "#f0f0f0" }
    },
    [{ id: "sec-1", startType: "nextPage", page: { margins: { top: 10, right: 10, bottom: 10, left: 10 } } }]
  );
  // Add a matching sectionBreak block so multi-section HTML wraps sections.
  const blocks = doc.writer!.blocks;
  blocks.splice(2, 0, sectionBreak("sb1", "sec-1"));

  const txt = exportDocumentReport(doc, "txt");
  assert.ok(codes(txt.warnings).includes("E_PAGE_EXPORT_DEGRADED"));
  assert.match(txt.content, /Alpha/);
  assert.match(txt.content, /Beta/);
  assert.doesNotMatch(txt.content, /Page \{PAGE\}/);

  const md = exportDocumentReport(doc, "md");
  assert.ok(codes(md.warnings).includes("E_PAGE_EXPORT_DEGRADED"));
  assert.match(md.content, /<!-- header: Page \{PAGE\} Line2 -->/);
  assert.match(md.content, /<!-- footer: Foot \{DATE\} -->/);
  assert.ok(md.warnings.filter((w) => w.code === "E_PAGE_EXPORT_DEGRADED").length >= 5);

  const html = exportDocumentReport(doc, "html");
  assert.ok(codes(html.warnings).includes("E_PAGE_EXPORT_DEGRADED"));
  assert.match(html.content, /class="page"/);
  assert.match(html.content, /data-width-mm="279\.4"/);
  assert.match(html.content, /data-height-mm="215\.9"/);
  assert.match(html.content, /data-margins="15,25,20,30"/);
  assert.match(html.content, /data-columns="2,11,1,40:60"/);
  assert.match(html.content, /@page\{size:/);
  assert.match(html.content, /<header>.*class="tfo-field" data-tfo-field="PAGE">\{PAGE\}<\/span>/);
  assert.match(html.content, /<footer>.*class="tfo-field" data-tfo-field="DATE">\{DATE\}<\/span>/);
  assert.match(html.content, /data-tfo-variant="first"/);
  assert.match(html.content, /data-tfo-variant="even"/);
  assert.match(html.content, /<section class="tfo-section" data-tfo-break-before="nextPage">/);
  assert.match(html.content, /<hr class="tfo-page-break"\/>/);
  assert.match(html.content, /column-count:2/);
  assert.match(html.content, /background-color:#f0f0f0/);

  const htmlImport = await importDocumentFileReport("degrade.html", html.content);
  assert.ok(codes(htmlImport.warnings).includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const hp = resolvePageSetup(htmlImport.doc.writer!.page!);
  close(hp.widthMm, 279.4);
  close(hp.heightMm, 215.9);
  assert.equal(hp.orientation, "landscape");
  close(hp.margins.top, 15);
  close(hp.margins.right, 25);
  close(hp.margins.bottom, 20);
  close(hp.margins.left, 30);
  assert.equal(hp.columns?.count, 2);
  assert.equal(hp.columns?.separator, true);
  close(hp.columns?.gapMm, 11);
  assert.match(hp.header ?? "", /\{PAGE\}/);

  const mdImport = await importDocumentFileReport(
    "degrade.md",
    "# Title\n\n<!-- header: Page {PAGE} -->\n\n<!-- footer: Foot -->\n\n<!-- tfo-page: size=a3 -->\n\nBody\n"
  );
  assert.ok(codes(mdImport.warnings).includes("E_PAGE_UNSUPPORTED_FEATURE"));
  const mdPage = resolvePageSetup(mdImport.doc.writer!.page!);
  assert.equal(mdPage.header, "Page {PAGE}");
  assert.equal(mdPage.footer, "Foot");
  assert.equal(mdPage.size, "a4");

  const txtImport = await importDocumentFileReport("plain.txt", "Line 1\nLine 2\n");
  assert.equal(txtImport.warnings.length, 0);
  assert.equal(resolvePageSetup(txtImport.doc.writer!.page!).size, "a4");
  assert.equal(txtImport.doc.writer!.blocks.length, 2);
});

test("writer.report-api-warnings returns schema-shaped reports and keeps legacy APIs compatible", async () => {
  const doc = writerDoc("Report API", [para("b1", "Body")], {
    size: "a4",
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
    headers: {
      default: slot([{ runs: [{ text: "H" }] }]),
      first: { enabled: false, paragraphs: [] },
      even: { enabled: false, paragraphs: [] }
    }
  });
  for (const format of ["docx", "odt"] as const) {
    const file = exportOfficeFile(doc, format);
    assert.equal(typeof file.filename, "string");
    assert.ok(file.bytes.length > 0);
    const report = await importDocumentFileReport(`report.${format}`, file.bytes as Uint8Array, "Override Title");
    assert.equal(report.doc.kind, "writer");
    assert.equal(report.doc.title, "Override Title");
    assert.equal(report.title, "Override Title");
    assert.equal(report.kind, "writer");
    assert.equal(report.format, format);
    assert.deepEqual(report.errors, []);
    assert.ok(Array.isArray(report.warnings));
    assertWarningsShape(report.warnings);
    const legacy = await importDocumentFile(`report.${format}`, file.bytes as Uint8Array, "Legacy Title");
    assert.equal(legacy.title, "Legacy Title");
    assert.equal(legacy.kind, "writer");
  }

  const textReport = exportDocumentReport(doc, "md");
  assert.deepEqual(Object.keys(textReport).sort(), ["content", "filename", "mime", "warnings"]);
  assertWarningsShape(textReport.warnings);
  const legacyText = exportDocument(doc, "md");
  assert.deepEqual(Object.keys(legacyText).sort(), ["content", "filename", "mime"]);
  assert.equal(legacyText.content, textReport.content);

  const hiddenOdt = writerDoc("Hidden ODT", [para("b1", "Body")], {
    oddEven: false,
    headers: {
      default: slot([{ runs: [{ text: "H" }] }]),
      first: { enabled: false, paragraphs: [] },
      even: slot([{ runs: [{ text: "Hidden even" }] }])
    }
  });
  const hiddenReport = exportOfficeFileReport(hiddenOdt, "odt");
  assertWarningsShape(hiddenReport.warnings);
  assert.ok(codes(hiddenReport.warnings).includes("E_PAGE_EXPORT_DEGRADED"));
  const officeBytes = exportOfficeFile(hiddenOdt, "odt");
  assert.ok(officeBytes.bytes.length > 0);

  await assert.rejects(
    () => importDocumentFileReport("old.doc", new Uint8Array([1, 2, 3])),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_UNSUPPORTED"
  );
  await assert.rejects(
    () => importDocumentFileReport("empty.docx", new Uint8Array(0)),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_FAILED"
  );
  await assert.rejects(
    () => importDocumentFile("scan.pdf", new TextEncoder().encode("%PDF-1.7\n")),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_UNSUPPORTED"
  );
});
