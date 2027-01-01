/**
 * Clean-room OOXML (DOCX / XLSX / PPTX) export and import.
 * Produces standard ECMA-376 packages from the semantic document model and
 * maps common Office files back into the model. No third-party code.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type {
  CalcCellStyle,
  CalcNumberFormat,
  CalcSheet,
  DocData,
  HeaderFooterFieldName,
  HeaderFooterParagraph,
  HeaderFooterRun,
  HeaderFooterSet,
  HeaderFooterSlot,
  PageNumberFormat,
  Slide,
  SlideImage,
  SlideLayout,
  SlidePlaceholder,
  SlideShape,
  TextAlign,
  WriterBlock,
  WriterColumns,
  WriterPageBorderPlaceholder,
  WriterPageExtras,
  WriterPageSetup,
  WriterSectionStartType
} from "./types.ts";
import { TfoError } from "./types.ts";
import { newId } from "./document.ts";
import {
  BORDER_SIDES,
  COLUMN_GAP_DEFAULT_MM,
  PAGE_WARNING_CODES,
  cloneHeaderFooterSlot,
  createEmptyHeaderFooterSet,
  matchPaperPreset,
  mmToTwip,
  quantizeMm,
  resolvePageSetup,
  twipToMm,
  type PageSetupWarning,
  type ResolvedPageSetup
} from "./page-setup.ts";
import { CalcError, cellRef, columnLabel, evaluateCellValue, parseCellRef } from "./calc.ts";
import { createZip, readZip, resolveRelationshipTarget, zipText, type ZipEntry } from "./zip.ts";
import { attrOf, childrenOf, descendants, firstChild, firstDescendant, parseXml, serializeXml, textOf, xmlEscape, type XmlNode } from "./xml.ts";
import { defaultShapeBox, syncSlideProjection } from "./impress.ts";

/** Structured non-fatal diagnostic returned by report-style import/export helpers. */
export interface FormatWarning {
  code: string;
  message: string;
  path?: string;
}

function addWarning(warnings: FormatWarning[] | PageSetupWarning[] | undefined, code: string, message: string, path?: string): void {
  if (!warnings) return;
  if (path) (warnings as FormatWarning[]).push({ code, message, path });
  else warnings.push({ code, message });
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const X_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const REL_OFFICE_DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const REL_CORE = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const REL_APP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties";

function hex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const clean = value.replace(/^#/, "").trim();
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : undefined;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function corePropsXml(title: string, now = new Date()): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(title)}</dc:title><dc:creator>TheFreeOffice</dc:creator><cp:lastModifiedBy>TheFreeOffice</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;
}

function appPropsXml(): string {
  return `${XML_HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>TheFreeOffice</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><Company>TheFreeOffice</Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0</AppVersion></Properties>`;
}

function rootRelsXml(mainPart: string): string {
  return `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_OFFICE_DOC}" Target="${mainPart}"/><Relationship Id="rId2" Type="${REL_CORE}" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL_APP}" Target="docProps/app.xml"/></Relationships>`;
}

/* ========================================================================== */
/* Writer -> DOCX                                                              */
/* ========================================================================== */

function docxRunProperties(block: WriterBlock): string {
  const parts: string[] = [];
  if (block.fontFamily) parts.push(`<w:rFonts w:ascii="${xmlEscape(block.fontFamily, true)}" w:hAnsi="${xmlEscape(block.fontFamily, true)}" w:eastAsia="${xmlEscape(block.fontFamily, true)}"/>`);
  if (block.bold) parts.push("<w:b/>");
  if (block.italic) parts.push("<w:i/>");
  if (block.underline) parts.push('<w:u w:val="single"/>');
  if (block.strike) parts.push("<w:strike/>");
  if (block.superscript) parts.push('<w:vertAlign w:val="superscript"/>');
  if (block.subscript) parts.push('<w:vertAlign w:val="subscript"/>');
  const color = hex(block.color);
  if (color) parts.push(`<w:color w:val="${color}"/>`);
  const highlight = hex(block.highlight);
  if (highlight) parts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${highlight}"/>`);
  if (block.fontSize) parts.push(`<w:sz w:val="${Math.round(clampNumber(block.fontSize, 8, 96) * 2)}"/><w:szCs w:val="${Math.round(clampNumber(block.fontSize, 8, 96) * 2)}"/>`);
  return parts.length > 0 ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
}

function docxParagraph(block: WriterBlock): string {
  const pPr: string[] = [];
  if (block.type === "heading") pPr.push(`<w:pStyle w:val="Heading${Math.max(1, Math.min(6, block.level ?? 1))}"/>`);
  if (block.type === "list") {
    const ilvl = Math.max(0, Math.min(8, block.indent ?? 0));
    const numId = block.listStyle === "number" ? 2 : 1;
    pPr.push(`<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
  }
  const jc = block.align === "justify" ? "both" : block.align;
  if (jc) pPr.push(`<w:jc w:val="${jc}"/>`);
  const spacing: string[] = [];
  if (block.lineSpacing) spacing.push(`w:line="${Math.round(clampNumber(block.lineSpacing, 1, 3) * 240)}" w:lineRule="auto"`);
  if (block.spaceBefore !== undefined) spacing.push(`w:before="${Math.round(clampNumber(block.spaceBefore, 0, 96) * 20)}"`);
  if (block.spaceAfter !== undefined) spacing.push(`w:after="${Math.round(clampNumber(block.spaceAfter, 0, 96) * 20)}"`);
  if (spacing.length > 0) pPr.push(`<w:spacing ${spacing.join(" ")}/>`);
  if (block.indent && block.type !== "list") pPr.push(`<w:ind w:left="${Math.round(clampNumber(block.indent, 0, 8) * 720)}"/>`);
  const rPr = docxRunProperties(block);
  const lines = block.text.split("\n");
  const runs = lines
    .map((line, index) => `${index > 0 ? "<w:r><w:br/></w:r>" : ""}<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r>`)
    .join("");
  const pPrXml = pPr.length > 0 ? `<w:pPr>${pPr.join("")}</w:pPr>` : "";
  return `<w:p>${pPrXml}${runs}</w:p>`;
}

function docxTable(block: WriterBlock): string {
  const rows = block.rows ?? [];
  const width = Math.max(1, ...rows.map((row) => row.length));
  const colWidth = Math.max(600, Math.floor(9000 / width));
  const grid = Array.from({ length: width }, () => `<w:gridCol w:w="${colWidth}"/>`).join("");
  const borders =
    "<w:tblBorders>" +
    ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
      .join("") +
    "</w:tblBorders>";
  const body = rows
    .map((row, r) => {
      const cells = Array.from({ length: width }, (_, c) => {
        const text = row[c] ?? "";
        const bold = block.headerRow !== false && r === 0;
        const rPr = bold ? "<w:rPr><w:b/></w:rPr>" : "";
        const paragraphs = text
          .split("\n")
          .map((line) => `<w:p><w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`)
          .join("");
        return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/></w:tcPr>${paragraphs || "<w:p/>"}</w:tc>`;
      }).join("");
      return `<w:tr>${cells}</w:tr>`;
    })
    .join("");
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/>${borders}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
}

function docxBoolElement(node: XmlNode | undefined): boolean {
  if (!node) return false;
  const val = attrOf(node, "val");
  if (val === undefined) return true;
  const lower = val.trim().toLowerCase();
  return !(lower === "0" || lower === "false" || lower === "off");
}

function docxXmlPrefix(name: string): string {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(0, idx) : "";
}

function serializeXmlNodeForDocx(node: XmlNode): string {
  const attrs = Object.entries(node.attrs)
    .map(([key, value]) => ` ${key}="${xmlEscape(value, true)}"`)
    .join("");
  if (node.content.length === 0) return `<${node.name}${attrs}/>`;
  const inner = node.content
    .map((part) => (typeof part === "string" ? xmlEscape(part) : serializeXmlNodeForDocx(part)))
    .join("");
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}

function parseDocxXmlElement(xml: string): XmlNode | undefined {
  try {
    const wrapper = parseXml(`<tfo-root>${xml}</tfo-root>`);
    if (wrapper.children.length !== 1) return undefined;
    return wrapper.children[0];
  } catch {
    return undefined;
  }
}

function docxSafeFragment(xml: string, warnings?: FormatWarning[]): { local: string; xml: string; node: XmlNode } | undefined {
  const node = parseDocxXmlElement(xml);
  if (!node) {
    addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Malformed raw page fragment dropped on export");
    return undefined;
  }
  const prefix = docxXmlPrefix(node.name);
  if (prefix && prefix !== "w") {
    addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported namespace prefix on raw page fragment <${node.name}> dropped on export`);
    return undefined;
  }
  return { local: node.local, xml: serializeXmlNodeForDocx(node), node };
}

function docxHeaderFooterPartXml(kind: "header" | "footer", slot: HeaderFooterSlot): string {
  const root = kind === "header" ? "w:hdr" : "w:ftr";
  const paragraphs: HeaderFooterParagraph[] = slot.paragraphs;
  const body = paragraphs
    .map((paragraph) => {
      const align = paragraph.align === "center" ? "center" : paragraph.align === "right" ? "right" : paragraph.align === "justify" ? "both" : paragraph.align === "left" ? "left" : undefined;
      const pPr = align ? `<w:pPr><w:jc w:val="${align}"/></w:pPr>` : "";
      const runs = paragraph.runs
        .map((run) => {
          if (run.field !== undefined) {
            const cached = run.field === "DATE" ? "2027-01-01" : run.field === "TIME" ? "00:00" : "1";
            return `<w:fldSimple w:instr=" ${run.field} "><w:r><w:t>${cached}</w:t></w:r></w:fldSimple>`;
          }
          return `<w:r><w:t xml:space="preserve">${xmlEscape(run.text ?? "")}</w:t></w:r>`;
        })
        .join("");
      return `<w:p>${pPr}${runs}</w:p>`;
    })
    .join("");
  return `${XML_HEADER}<${root} xmlns:w="${W_NS}">${body}</${root}>`;
}

interface DocxSectionParts {
  headerRefs: string[];
  footerRefs: string[];
}

const SECTPR_CHILD_ORDER = [
  "headerReference",
  "footerReference",
  "footnotePr",
  "endnotePr",
  "type",
  "pgSz",
  "pgMar",
  "paperSrc",
  "pgBorders",
  "lnNumType",
  "pgNumType",
  "cols",
  "formProt",
  "vAlign",
  "noEndnote",
  "titlePg",
  "textDirection",
  "bidi",
  "rtlGutter",
  "docGrid",
  "printerSettings",
  "sectPrChange"
] as const;

const DOCX_MODELED_SECTPR_CHILDREN = new Set([
  "headerReference",
  "footerReference",
  "type",
  "pgSz",
  "pgMar",
  "pgBorders",
  "pgNumType",
  "cols",
  "titlePg",
  "rtlGutter"
]);

const DOCX_BORDER_STYLE_OUT: Record<WriterPageBorderPlaceholder["style"], string> = {
  single: "single",
  double: "double",
  dotted: "dotted",
  dashed: "dashed"
};

function docxSectPrXml(
  page: ResolvedPageSetup,
  sectionIndex: number,
  startType: WriterSectionStartType | undefined,
  refs: DocxSectionParts,
  warnings?: FormatWarning[]
): string {
  const children = new Map<string, string>();
  if (refs.headerRefs.length > 0) children.set("headerReference", refs.headerRefs.join(""));
  if (refs.footerRefs.length > 0) children.set("footerReference", refs.footerRefs.join(""));

  if (sectionIndex > 0) children.set("type", `<w:type w:val="${startType ?? "nextPage"}"/>`);

  let widthTwip = mmToTwip(page.widthMm);
  let heightTwip = mmToTwip(page.heightMm);
  if (widthTwip > 65500) {
    addWarning(warnings, PAGE_WARNING_CODES.clamped, "DOCX page width exceeds 65500 twips; clamped on export");
    widthTwip = 65500;
  }
  if (heightTwip > 65500) {
    addWarning(warnings, PAGE_WARNING_CODES.clamped, "DOCX page height exceeds 65500 twips; clamped on export");
    heightTwip = 65500;
  }
  const landscape = page.orientation === "landscape";
  children.set("pgSz", `<w:pgSz w:w="${Math.max(1, widthTwip)}" w:h="${Math.max(1, heightTwip)}"${landscape ? ' w:orient="landscape"' : ""}/>`);
  children.set(
    "pgMar",
    `<w:pgMar w:top="${mmToTwip(page.margins.top)}" w:right="${mmToTwip(page.margins.right)}" w:bottom="${mmToTwip(page.margins.bottom)}" w:left="${mmToTwip(page.margins.left)}" w:header="${mmToTwip(page.headerDistance)}" w:footer="${mmToTwip(page.footerDistance)}" w:gutter="${mmToTwip(page.gutter)}"/>`
  );

  if (page.pageBorder) {
    const border = page.pageBorder;
    const sz = Math.max(2, Math.round((border.widthMm / 25.4) * 72 * 8));
    const space = border.paddingMm !== undefined ? Math.max(0, Math.min(31, (border.paddingMm / 25.4) * 72)).toFixed(2).replace(/\.?0+$/, "") : "0";
    const color = border.color ? border.color.replace(/^#/, "").toUpperCase() : "auto";
    const sides = BORDER_SIDES.filter((side) => border.sides.includes(side))
      .map((side) => `<w:${side} w:val="${DOCX_BORDER_STYLE_OUT[border.style]}" w:sz="${sz}" w:space="${space}" w:color="${color}"/>`)
      .join("");
    const offset = border.offsetFrom ? ` w:offsetFrom="${border.offsetFrom}"` : "";
    children.set("pgBorders", `<w:pgBorders${offset}>${sides}</w:pgBorders>`);
  }

  if (page.pageNumbering.format !== "decimal" || page.pageNumbering.start !== undefined) {
    const start = page.pageNumbering.start !== undefined ? ` w:start="${page.pageNumbering.start}"` : "";
    const fmt = DOCX_NUMBER_FORMAT_OUT[page.pageNumbering.format];
    children.set("pgNumType", `<w:pgNumType w:fmt="${fmt}"${start}/>`);
  }

  const columns = page.columns;
  const defaultColumns = columns.count === 1 && columns.equalWidth && !columns.separator && columns.gapMm === COLUMN_GAP_DEFAULT_MM;
  if (!defaultColumns) {
    const sep = columns.separator ? ' w:sep="1"' : "";
    if (columns.equalWidth) {
      children.set("cols", `<w:cols w:num="${columns.count}" w:space="${mmToTwip(columns.gapMm)}" w:equalWidth="1"${sep}/>`);
    } else {
      const contentWidth = Math.max(10, page.widthMm - page.margins.left - page.margins.right - page.gutter);
      const widths = columns.relativeWidths && columns.relativeWidths.length === columns.count ? columns.relativeWidths : undefined;
      const colsXml = Array.from({ length: columns.count }, (_, index) => {
        const weight = widths ? widths[index] ?? 0 : 100 / columns.count;
        const colWidth = Math.max(1, Math.round((contentWidth * weight * 1440) / (25.4 * 100)));
        return `<w:col w:w="${colWidth}" w:space="${mmToTwip(columns.gapMm)}"/>`;
      }).join("");
      children.set("cols", `<w:cols w:num="${columns.count}" w:space="${mmToTwip(columns.gapMm)}" w:equalWidth="0"${sep}>${colsXml}</w:cols>`);
    }
  }

  if (page.differentFirstPage) children.set("titlePg", "<w:titlePg/>");
  if (page.gutterPosition === "right") children.set("rtlGutter", "<w:rtlGutter/>");

  const extraAttrs: string[] = [];
  const unknownExtras: string[] = [];
  const extraChildren = page.extras?.docx?.sectPrChildren ?? [];
  for (const entry of extraChildren) {
    if (!entry.name || entry.name.startsWith("@")) continue;
    if (entry.name === "background") continue;
    if (DOCX_MODELED_SECTPR_CHILDREN.has(entry.name) && children.has(entry.name)) {
      addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw DOCX ${entry.name} ignored because modeled page setup takes precedence on export`);
      continue;
    }
    const parsed = docxSafeFragment(entry.xml, warnings);
    if (!parsed) continue;
    if (parsed.local === "sectPrAttr" || entry.name === "sectPrAttr") {
      const attrName = attrOf(parsed.node, "name");
      const attrValue = attrOf(parsed.node, "value") ?? "";
      if (attrName && /^[A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*$/.test(attrName) && !attrName.startsWith("xmlns:")) {
        extraAttrs.push(` ${attrName}="${xmlEscape(attrValue, true)}"`);
      } else {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Unsafe raw sectPr attribute dropped on export");
      }
      continue;
    }
    if (DOCX_MODELED_SECTPR_CHILDREN.has(parsed.local)) {
      if (children.has(parsed.local)) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw DOCX ${parsed.local} ignored because modeled page setup takes precedence on export`);
        continue;
      }
      children.set(parsed.local, parsed.xml);
      continue;
    }
    if ((SECTPR_CHILD_ORDER as readonly string[]).includes(parsed.local)) {
      children.set(parsed.local, parsed.xml);
    } else {
      unknownExtras.push(parsed.xml);
    }
  }

  const ordered: string[] = [];
  for (const name of SECTPR_CHILD_ORDER) {
    if (name === "sectPrChange") continue;
    const value = children.get(name);
    if (value) ordered.push(value);
  }
  ordered.push(...unknownExtras);
  const sectPrChange = children.get("sectPrChange");
  if (sectPrChange) ordered.push(sectPrChange);
  return `<w:sectPr${extraAttrs.join("")}>${ordered.join("")}</w:sectPr>`;
}

function docxBackgroundXml(page: ResolvedPageSetup | undefined, warnings?: FormatWarning[]): { xml: string; present: boolean } {
  if (!page) return { xml: "", present: false };
  const background = page.pageBackground;
  if (background?.color) {
    return { xml: `<w:background w:color="${background.color.replace(/^#/, "").toUpperCase()}"/>`, present: true };
  }
  const rawBackground = page.extras?.docx?.sectPrChildren?.find((entry) => entry.name === "background");
  if (rawBackground) {
    const parsed = docxSafeFragment(rawBackground.xml, warnings);
    if (parsed && parsed.local === "background") return { xml: parsed.xml, present: true };
  }
  return { xml: "", present: false };
}

export function exportDocx(doc: DocData, warnings?: FormatWarning[]): Uint8Array {
  const title = doc.title || "Untitled";
  const firstPage = resolvePageSetup(doc.writer?.page ?? {}, warnings);
  const writerSections = doc.writer?.sections ?? [];
  const sectionPages: ResolvedPageSetup[] = [firstPage, ...writerSections.map((section) => resolvePageSetup(section.page, warnings))];
  const sectionStartTypes: Array<WriterSectionStartType | undefined> = [undefined, ...writerSections.map((section) => section.startType)];

  const oddEvenValues = sectionPages.map((page) => page.oddEven);
  const docOddEven = oddEvenValues.some(Boolean);
  if (docOddEven && oddEvenValues.some((value) => !value)) {
    addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "oddEven differs across sections; exported as document-wide setting");
  }
  const topGutterValues = sectionPages.map((page) => page.gutterPosition === "top");
  const docTopGutter = topGutterValues.some(Boolean);
  if (docTopGutter && topGutterValues.some((value) => !value)) {
    addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "gutterPosition top is document-wide; mixed section positions approximated on export");
  }
  const firstBackground = docxBackgroundXml(firstPage, warnings);
  const backgroundValues = sectionPages.map((page) => `${page.pageBackground?.color ?? ""}|${page.extras?.docx?.sectPrChildren?.some((entry) => entry.name === "background") ? "1" : "0"}`);
  if (backgroundValues.some((value) => value !== backgroundValues[0])) {
    addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "DOCX page background is document-wide; only the first section background is exported");
  }

  const bodyBlocks = doc.writer?.blocks ?? [];
  const docRels: string[] = [
    `<Relationship Id="rIdStyles" Type="${R_NS}/styles" Target="styles.xml"/>`,
    `<Relationship Id="rIdNumbering" Type="${R_NS}/numbering" Target="numbering.xml"/>`
  ];
  const overrides: string[] = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
  ];
  const files: { name: string; data: string | Uint8Array }[] = [];
  let hfCounter = 0;

  const addHeaderFooterPart = (
    kind: "header" | "footer",
    variant: "default" | "first" | "even",
    slot: HeaderFooterSlot
  ): string => {
    hfCounter++;
    const partKind = kind === "header" ? "header" : "footer";
    const partName = `${partKind}${hfCounter}.xml`;
    const relId = `rId${kind === "header" ? "H" : "F"}${hfCounter}`;
    docRels.push(`<Relationship Id="${relId}" Type="${R_NS}/${partKind}" Target="${partName}"/>`);
    overrides.push(`<Override PartName="/word/${partName}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${partKind}+xml"/>`);
    files.push({ name: `word/${partName}`, data: docxHeaderFooterPartXml(kind, slot) });
    return `<w:${kind}Reference w:type="${variant}" r:id="${relId}"/>`;
  };

  const sectionParts: DocxSectionParts[] = sectionPages.map((page) => {
    const headerRefs: string[] = [];
    const footerRefs: string[] = [];
    const variants: Array<"default" | "even" | "first"> = ["default", "even", "first"];
    for (const variant of variants) {
      const headerSlot = page.headers[variant];
      const footerSlot = page.footers[variant];
      const headerActive = headerSlot.enabled && (variant === "even" ? page.oddEven : variant === "first" ? page.differentFirstPage : true);
      const footerActive = footerSlot.enabled && (variant === "even" ? page.oddEven : variant === "first" ? page.differentFirstPage : true);
      if (headerActive) {
        headerRefs.push(addHeaderFooterPart("header", variant, headerSlot));
      } else if (headerSlot.paragraphs.length > 0) {
        addWarning(warnings, PAGE_WARNING_CODES.exportDegraded, `Suppressed or disabled ${variant} header content cannot be represented in DOCX and was dropped`);
      }
      if (footerActive) {
        footerRefs.push(addHeaderFooterPart("footer", variant, footerSlot));
      } else if (footerSlot.paragraphs.length > 0) {
        addWarning(warnings, PAGE_WARNING_CODES.exportDegraded, `Suppressed or disabled ${variant} footer content cannot be represented in DOCX and was dropped`);
      }
    }
    return { headerRefs, footerRefs };
  });

  const bodyParts: string[] = [];
  let sectionIndex = 0;
  for (const block of bodyBlocks) {
    if (block.type === "sectionBreak") {
      if (sectionIndex + 1 < sectionPages.length) {
        const page = sectionPages[sectionIndex]!;
        const refs = sectionParts[sectionIndex]!;
        bodyParts.push(`<w:p><w:pPr>${docxSectPrXml(page, sectionIndex, sectionStartTypes[sectionIndex], refs, warnings)}</w:pPr></w:p>`);
        sectionIndex++;
      } else {
        addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "Extra sectionBreak block ignored on DOCX export");
      }
      continue;
    }
    if (block.type === "pageBreak") {
      bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      continue;
    }
    bodyParts.push(block.type === "table" ? docxTable(block) : docxParagraph(block));
  }
  if (sectionIndex + 1 < sectionPages.length) {
    addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "Missing sectionBreak blocks; trailing sections dropped on DOCX export");
  }
  const bodyXml = bodyParts.length > 0 ? bodyParts.join("") : "<w:p/>";
  const finalSectionIndex = Math.min(sectionIndex, sectionPages.length - 1);
  const finalSectPr = docxSectPrXml(
    sectionPages[finalSectionIndex]!,
    finalSectionIndex,
    sectionStartTypes[finalSectionIndex],
    sectionParts[finalSectionIndex]!,
    warnings
  );

  const settingsFlags: string[] = [];
  for (const page of sectionPages) {
    for (const flag of page.extras?.docx?.settingsFlags ?? []) {
      if (!settingsFlags.includes(flag)) settingsFlags.push(flag);
    }
  }
  const settingsChildren: string[] = [];
  if (docOddEven) settingsChildren.push("<w:evenAndOddHeaders/>");
  if (docTopGutter) settingsChildren.push("<w:gutterAtTop/>");
  if (firstBackground.present) settingsChildren.push("<w:displayBackgroundShape/>");
  const modeledSettings = new Set(["evenAndOddHeaders", "gutterAtTop", "displayBackgroundShape"]);
  for (const rawFlag of settingsFlags) {
    const trimmed = rawFlag.trim();
    if (trimmed.startsWith("<")) {
      const parsed = docxSafeFragment(trimmed, warnings);
      if (!parsed) continue;
      if (modeledSettings.has(parsed.local)) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw DOCX setting <${parsed.node.name}> conflicts with modeled page setup and was ignored on export`);
        continue;
      }
      settingsChildren.push(parsed.xml);
    } else if (/^[A-Za-z_][\w.-]*$/.test(trimmed)) {
      if (modeledSettings.has(trimmed)) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw DOCX setting "${trimmed}" conflicts with modeled page setup and was ignored on export`);
        continue;
      }
      settingsChildren.push(`<w:${trimmed}/>`);
    } else {
      addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Malformed raw DOCX settings flag dropped on export");
    }
  }
  if (settingsChildren.length > 0) {
    docRels.push(`<Relationship Id="rIdSettings" Type="${R_NS}/settings" Target="settings.xml"/>`);
    overrides.push('<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>');
    files.push({
      name: "word/settings.xml",
      data: `${XML_HEADER}<w:settings xmlns:w="${W_NS}">${settingsChildren.join("")}</w:settings>`
    });
  }

  const documentXml = `${XML_HEADER}<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}">${firstBackground.xml}<w:body>${bodyXml}${finalSectPr}</w:body></w:document>`;
  const contentTypes = `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`;
  const stylesXml = `${XML_HEADER}<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${Array.from({ length: 6 }, (_, i) => `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.max(30, 44 - i * 4)}"/><w:szCs w:val="${Math.max(30, 44 - i * 4)}"/></w:rPr></w:style>`).join("")}<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join("")}</w:tblBorders></w:tblPr></w:style></w:styles>`;
  const levels = Array.from({ length: 9 }, (_, i) => i).map((lvl) => {
    const indent = (lvl + 1) * 720;
    const bullet = `<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:lvl>`;
    const number = `<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${lvl + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr></w:lvl>`;
    return { bullet, number };
  });
  const numberingXml = `${XML_HEADER}<w:numbering xmlns:w="${W_NS}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((l) => l.bullet).join("")}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((l) => l.number).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;

  return createZip([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRelsXml("word/document.xml") },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/numbering.xml", data: numberingXml },
    {
      name: "word/_rels/document.xml.rels",
      data: `${XML_HEADER}<Relationships xmlns="${REL_NS}">${docRels.join("")}</Relationships>`
    },
    { name: "docProps/core.xml", data: corePropsXml(title) },
    { name: "docProps/app.xml", data: appPropsXml() },
    ...files
  ]);
}

/* ========================================================================== */
/* DOCX -> Writer                                                              */
/* ========================================================================== */

interface DocxNumbering {
  /** numId -> abstractNumId */
  nums: Map<string, string>;
  /** abstractNumId -> level -> "bullet" | "number" */
  formats: Map<string, Map<string, "bullet" | "number">>;
}

function parseDocxNumbering(xml: string | undefined): DocxNumbering {
  const out: DocxNumbering = { nums: new Map(), formats: new Map() };
  if (!xml) return out;
  const root = parseXml(xml);
  for (const abstractNum of childrenOf(root, "abstractNum")) {
    const id = attrOf(abstractNum, "abstractNumId") ?? "";
    const map = new Map<string, "bullet" | "number">();
    for (const lvl of childrenOf(abstractNum, "lvl")) {
      const ilvl = attrOf(lvl, "ilvl") ?? "0";
      const fmt = attrOf(firstChild(lvl, "numFmt"), "val") ?? "bullet";
      map.set(ilvl, fmt === "decimal" || fmt === "lowerLetter" || fmt === "upperLetter" || fmt === "lowerRoman" || fmt === "upperRoman" ? "number" : "bullet");
    }
    out.formats.set(id, map);
  }
  for (const num of childrenOf(root, "num")) {
    const numId = attrOf(num, "numId") ?? "";
    const abs = attrOf(firstChild(num, "abstractNumId"), "val") ?? "";
    out.nums.set(numId, abs);
  }
  return out;
}

const DOCX_ALIGN: Record<string, TextAlign> = { left: "left", center: "center", right: "right", both: "justify", justify: "justify", distribute: "justify", end: "right", start: "left" };

function parseDocxRunProperties(rPr: XmlNode | undefined): Partial<WriterBlock> {
  const out: Partial<WriterBlock> = {};
  if (!rPr) return out;
  if (firstChild(rPr, "b")) out.bold = true;
  if (firstChild(rPr, "i")) out.italic = true;
  if (firstChild(rPr, "u")) out.underline = true;
  if (firstChild(rPr, "strike") || firstChild(rPr, "dstrike")) out.strike = true;
  const va = attrOf(firstChild(rPr, "vertAlign"), "val");
  if (va === "superscript") out.superscript = true;
  if (va === "subscript") out.subscript = true;
  const color = attrOf(firstChild(rPr, "color"), "val");
  const cleanColor = hex(color);
  if (cleanColor) out.color = `#${cleanColor.toLowerCase()}`;
  const fill = hex(attrOf(firstChild(rPr, "shd"), "fill"));
  if (fill) out.highlight = `#${fill.toLowerCase()}`;
  const sz = Number(attrOf(firstChild(rPr, "sz"), "val"));
  if (Number.isFinite(sz) && sz > 0) out.fontSize = sz / 2;
  const font = attrOf(firstChild(rPr, "rFonts"), "ascii") ?? attrOf(firstChild(rPr, "rFonts"), "hAnsi");
  if (font) out.fontFamily = font;
  return out;
}

function parseDocxParagraph(node: XmlNode, numbering: DocxNumbering, styles?: Map<string, Partial<WriterBlock>>): WriterBlock | null {
  const pPr = firstChild(node, "pPr");
  const textParts: string[] = [];
  for (const child of node.children) {
    const collect = (n: XmlNode) => {
      if (n.local === "t") textParts.push(n.text);
      else if (n.local === "tab") textParts.push("\t");
      else if (n.local === "br" || n.local === "cr") textParts.push("\n");
      else if (n.local === "noBreakHyphen") textParts.push("-");
      for (const c of n.children) collect(c);
    };
    if (child.local === "r" || child.local === "hyperlink" || child.local === "ins" || child.local === "smartTag") collect(child);
  }
  const text = textParts.join("");
  const styleName = attrOf(firstChild(pPr, "pStyle"), "val");
  const numPr = firstChild(pPr, "numPr");
  const styleFormat = styleName ? styles?.get(styleName) : undefined;
  const hasContent = text.length > 0 || Boolean(styleFormat?.bold) || Boolean(numPr) || Boolean(styleName);
  if (!hasContent && !pPr) return null;

  let blockType: WriterBlock["type"] = "paragraph";
  let level: number | undefined;
  const headingMatch = styleName ? /(?:heading|berschrift|titolo|t[ií]tulo|заголовок)\s*[-_]?\s*(\d)/i.exec(styleName) : null;
  if (headingMatch) {
    blockType = "heading";
    level = Math.max(1, Math.min(6, Number(headingMatch[1])));
  } else if (styleName && /^title$/i.test(styleName)) {
    blockType = "heading";
    level = 1;
  } else if (numPr) {
    blockType = "list";
  }

  const block: WriterBlock = { id: newId("b"), type: blockType, text };
  if (level !== undefined) block.level = level;
  if (blockType === "list") {
    const ilvl = Math.max(0, Math.min(8, Number(attrOf(firstChild(numPr, "ilvl"), "val") ?? 0) || 0));
    if (ilvl > 0) block.indent = ilvl;
    const numId = attrOf(firstChild(numPr, "numId"), "val") ?? "";
    const absId = numbering.nums.get(numId) ?? "";
    const fmt = numbering.formats.get(absId)?.get(String(ilvl)) ?? "bullet";
    block.listStyle = fmt;
  }
  if (styleFormat) Object.assign(block, styleFormat);

  const jc = DOCX_ALIGN[attrOf(firstChild(pPr, "jc"), "val") ?? ""];
  if (jc) block.align = jc;
  const spacing = firstChild(pPr, "spacing");
  if (spacing) {
    const line = Number(attrOf(spacing, "line"));
    if (Number.isFinite(line) && line > 0) block.lineSpacing = clampNumber(line / 240, 1, 3);
    const before = Number(attrOf(spacing, "before"));
    if (Number.isFinite(before) && before >= 0) block.spaceBefore = clampNumber(before / 20, 0, 96);
    const after = Number(attrOf(spacing, "after"));
    if (Number.isFinite(after) && after >= 0) block.spaceAfter = clampNumber(after / 20, 0, 96);
  }
  const indLeft = Number(attrOf(firstChild(pPr, "ind"), "left") ?? attrOf(firstChild(pPr, "ind"), "start"));
  if (blockType !== "list" && Number.isFinite(indLeft) && indLeft > 0) block.indent = clampNumber(indLeft / 720, 0, 8);
  const firstRun = descendants(node, "r")[0];
  const runProps = parseDocxRunProperties(firstChild(firstRun, "rPr"));
  for (const [key, value] of Object.entries(runProps)) {
    if (value !== undefined && (block as unknown as Record<string, unknown>)[key] === undefined) {
      (block as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return block;
}

function parseDocxTable(node: XmlNode): WriterBlock {
  const rows: string[][] = [];
  for (const tr of childrenOf(node, "tr")) {
    const row: string[] = [];
    for (const tc of childrenOf(tr, "tc")) {
      const paragraphs = childrenOf(tc, "p").map((p) => {
        const parts: string[] = [];
        for (const t of descendants(p, "t")) parts.push(t.text);
        return parts.join("");
      });
      row.push(paragraphs.join("\n").trim());
    }
    rows.push(row);
  }
  const width = Math.max(1, ...rows.map((r) => r.length));
  for (const row of rows) while (row.length < width) row.push("");
  return { id: newId("b"), type: "table", text: "", rows, headerRow: true };
}

function parseDocxStyles(xml: string | undefined): Map<string, Partial<WriterBlock>> {
  const styles = new Map<string, Partial<WriterBlock>>();
  if (!xml) return styles;
  try {
    const root = parseXml(xml);
    for (const style of childrenOf(root, "style")) {
      const id = attrOf(style, "styleId");
      if (!id) continue;
      const props = parseDocxRunProperties(firstChild(style, "rPr"));
      const pPr = firstChild(style, "pPr");
      if (pPr) {
        const jc = DOCX_ALIGN[attrOf(firstChild(pPr, "jc"), "val") ?? ""];
        if (jc) props.align = jc;
      }
      if (Object.keys(props).length > 0) styles.set(id, props);
    }
  } catch {
    // Style parsing is best-effort; corrupt styles must not block document import.
  }
  return styles;
}

function readRels(xml: string | undefined): Map<string, { target: string; type: string }> {
  const out = new Map<string, { target: string; type: string }>();
  if (!xml) return out;
  try {
    const root = parseXml(xml);
    for (const rel of childrenOf(root, "Relationship")) {
      const id = attrOf(rel, "Id");
      const target = attrOf(rel, "Target");
      if (id && target) out.set(id, { target, type: attrOf(rel, "Type") ?? "" });
    }
  } catch {
    /* ignore malformed rels */
  }
  return out;
}

function docxBoolAttr(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  const lower = value.trim().toLowerCase();
  if (lower === "0" || lower === "false" || lower === "off" || lower === "none") return false;
  if (lower === "1" || lower === "true" || lower === "on") return true;
  return true;
}

function docxTwipNumber(node: XmlNode | undefined, name: string, fallback: number | undefined, warnings: FormatWarning[], label: string): number | undefined {
  const raw = attrOf(node, name);
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    addWarning(warnings, PAGE_WARNING_CODES.clamped, `Invalid ${label}; using fallback`);
    return fallback;
  }
  return n;
}

function docxTwipToMmValue(node: XmlNode | undefined, name: string, fallbackMm: number | undefined, warnings: FormatWarning[], label: string): number | undefined {
  const twips = docxTwipNumber(node, name, undefined, warnings, label);
  if (twips === undefined) return fallbackMm;
  return twipToMm(twips);
}

const DOCX_NUMBER_FORMAT_MAP: Record<string, PageNumberFormat> = {
  decimal: "decimal",
  decimalZero: "decimalZero",
  upperRoman: "upperRoman",
  lowerRoman: "lowerRoman",
  upperLetter: "upperLetter",
  lowerLetter: "lowerLetter",
  chineseCounting: "chineseCounting",
  chineseCountingThousand: "chineseCounting",
  chineseLegal: "chineseLegal",
  chineseLegalSimplified: "chineseLegal"
};

const DOCX_NUMBER_FORMAT_OUT: Record<PageNumberFormat, string> = {
  decimal: "decimal",
  decimalZero: "decimalZero",
  upperRoman: "upperRoman",
  lowerRoman: "lowerRoman",
  upperLetter: "upperLetter",
  lowerLetter: "lowerLetter",
  chineseCounting: "chineseCounting",
  chineseLegal: "chineseLegalSimplified"
};

function docxFieldFromInstr(instr: string): HeaderFooterFieldName | undefined {
  const token = (instr.trim().split(/\s+/)[0] ?? "").toUpperCase();
  if (token === "PAGE" || token === "NUMPAGES" || token === "DATE" || token === "TIME") return token;
  return undefined;
}

function parseDocxHeaderFooterXml(xml: string, warnings: FormatWarning[], partPath: string): HeaderFooterSlot {
  const root = parseXml(xml);
  const paragraphs: HeaderFooterParagraph[] = [];
  for (const child of root.children) {
    if (child.local !== "p") {
      if (child.local === "tbl" || child.local === "sdt" || child.local === "altChunk") {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `DOCX header/footer <${child.name}> is not supported in P0; skipped`, partPath);
      }
    }
  }
  for (const p of childrenOf(root, "p")) {
    const pPr = firstChild(p, "pPr");
    const alignRaw = attrOf(firstChild(pPr, "jc"), "val");
    const align = alignRaw ? DOCX_ALIGN[alignRaw] : undefined;
    const runs: HeaderFooterRun[] = [];
    let inField = false;
    let inResult = false;
    let fieldInstr = "";
    let fieldResult = "";
    const pushText = (text: string): void => {
      if (!text) return;
      const last = runs[runs.length - 1];
      if (last && last.field === undefined) last.text = (last.text ?? "") + text;
      else runs.push({ text });
    };
    const finishField = (): void => {
      const field = docxFieldFromInstr(fieldInstr);
      if (field) runs.push({ field });
      else {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unknown DOCX header/footer field "${fieldInstr.trim().slice(0, 80)}" degraded to cached text`, partPath);
        if (fieldResult) pushText(fieldResult);
      }
      inField = false;
      inResult = false;
      fieldInstr = "";
      fieldResult = "";
    };
    const visit = (node: XmlNode): void => {
      for (const child of node.children) {
        if (child.local === "pPr") continue;
        if (child.local === "fldSimple") {
          const instr = attrOf(child, "instr") ?? childrenOf(child, "instrText").map((n) => n.text).join("");
          const field = docxFieldFromInstr(instr);
          if (field) {
            runs.push({ field });
          } else {
            addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unknown DOCX header/footer field "${instr.trim().slice(0, 80)}" degraded to cached text`, partPath);
            const cached = textOf(child);
            if (cached) pushText(cached);
          }
          continue;
        }
        if (child.local === "r") {
          for (const rc of child.children) {
            if (rc.local === "rPr") continue;
            if (rc.local === "t") {
              if (inField) {
                if (inResult) fieldResult += rc.text;
              } else {
                pushText(rc.text);
              }
            } else if (rc.local === "instrText") {
              if (inField && !inResult) fieldInstr += rc.text;
            } else if (rc.local === "fldChar") {
              const type = (attrOf(rc, "fldCharType") ?? attrOf(rc, "type") ?? "").toLowerCase();
              if (type === "begin") {
                if (inField) finishField();
                inField = true;
                inResult = false;
                fieldInstr = "";
                fieldResult = "";
              } else if (type === "separate") {
                if (inField) inResult = true;
              } else if (type === "end") {
                if (inField) finishField();
              }
            } else if (rc.local === "tab") {
              if (inField && inResult) fieldResult += "\t";
              else if (!inField) pushText("\t");
            } else if (rc.local === "br" || rc.local === "cr") {
              if (inField && inResult) fieldResult += "\n";
              else if (!inField) pushText("\n");
            } else if (rc.local === "noBreakHyphen") {
              if (inField && inResult) fieldResult += "-";
              else if (!inField) pushText("-");
            } else if (rc.local === "drawing" || rc.local === "pict" || rc.local === "object") {
              addWarning(warnings, PAGE_WARNING_CODES.unsupported, `DOCX header/footer ${rc.local} is not supported in P0; skipped`, partPath);
            }
          }
          continue;
        }
        if (child.local === "hyperlink" || child.local === "ins" || child.local === "smartTag" || child.local === "sdt" || child.local === "sdtContent") {
          visit(child);
        }
      }
    };
    visit(p);
    if (inField) finishField();
    const paragraph: HeaderFooterParagraph = { runs };
    if (align) paragraph.align = align;
    paragraphs.push(paragraph);
  }
  return { enabled: true, paragraphs };
}

function docxSectPlaceholder(paragraph: XmlNode, sectPr: XmlNode): boolean {
  const pPr = firstChild(paragraph, "pPr");
  if (!pPr) return false;
  for (const child of pPr.children) if (child !== sectPr) return false;
  for (const child of paragraph.children) if (child !== pPr) return false;
  return true;
}

function analyzeDocxParagraphBreaks(paragraph: XmlNode): { pageBreaks: number; hasContent: boolean } {
  let pageBreaks = 0;
  let hasContent = false;
  const visit = (node: XmlNode): void => {
    for (const child of node.children) {
      if (child.local === "pPr") continue;
      if (child.local === "r") {
        for (const rc of child.children) {
          if (rc.local === "rPr" || rc.local === "delText") continue;
          if (rc.local === "br") {
            if ((attrOf(rc, "type") ?? "").toLowerCase() === "page") pageBreaks++;
            else hasContent = true;
          } else if (rc.local === "t") {
            if (rc.text.length > 0) hasContent = true;
          } else if (rc.local === "tab" || rc.local === "cr" || rc.local === "noBreakHyphen" || rc.local === "sym" || rc.local === "fldChar" || rc.local === "instrText" || rc.local === "drawing" || rc.local === "pict" || rc.local === "object") {
            hasContent = true;
          }
        }
      } else if (child.local === "hyperlink" || child.local === "ins" || child.local === "smartTag" || child.local === "sdt" || child.local === "sdtContent" || child.local === "fldSimple") {
        if (child.local === "fldSimple" || textOf(child).length > 0) hasContent = true;
        visit(child);
      } else if (child.local === "bookmarkStart" || child.local === "bookmarkEnd" || child.local === "proofErr" || child.local === "permStart" || child.local === "permEnd" || child.local === "commentRangeStart" || child.local === "commentRangeEnd") {
        // Annotation markers do not count as visible paragraph content.
      } else if (child.local !== "pPr") {
        if (child.children.length > 0) visit(child);
        if (textOf(child).length > 0) hasContent = true;
      }
    }
  };
  visit(paragraph);
  return { pageBreaks, hasContent };
}

const DOCX_PAGE_BORDER_STYLE: Record<string, WriterPageBorderPlaceholder["style"]> = {
  single: "single",
  double: "double",
  dotted: "dotted",
  dashed: "dashed"
};

function parseDocxPageBorders(
  pgBorders: XmlNode,
  warnings: FormatWarning[]
): { border?: WriterPageBorderPlaceholder; rawXml?: string } {
  const rawXml = serializeXmlNodeForDocx(pgBorders);
  const complex = (): { rawXml: string } => {
    addWarning(warnings, PAGE_WARNING_CODES.decorRawOnly, "Complex DOCX page borders preserved as raw extras");
    return { rawXml };
  };
  for (const key of Object.keys(pgBorders.attrs)) {
    if (key === "xmlns" || key.startsWith("xmlns:")) continue;
    if (key !== "offsetFrom" && key !== "w:offsetFrom") return complex();
  }
  const offsetRaw = attrOf(pgBorders, "offsetFrom");
  let offsetFrom: WriterPageBorderPlaceholder["offsetFrom"];
  if (offsetRaw !== undefined) {
    if (offsetRaw === "text" || offsetRaw === "page") offsetFrom = offsetRaw;
    else return complex();
  }
  const sides: Array<"top" | "right" | "bottom" | "left"> = [];
  let style: WriterPageBorderPlaceholder["style"] | undefined;
  let widthMm: number | undefined;
  let color: string | undefined;
  let paddingMm: number | undefined;
  let sawSide = false;
  for (const side of BORDER_SIDES) {
    const node = firstChild(pgBorders, side);
    if (!node) continue;
    if (side !== "top" && side !== "right" && side !== "bottom" && side !== "left") continue;
    for (const key of Object.keys(node.attrs)) {
      if (key === "xmlns" || key.startsWith("xmlns:")) continue;
      if (key !== "val" && key !== "sz" && key !== "space" && key !== "color" && key !== "w:val" && key !== "w:sz" && key !== "w:space" && key !== "w:color") return complex();
    }
    const valRaw = attrOf(node, "val");
    if (valRaw === "nil" || valRaw === "none") continue;
    if (!valRaw) return complex();
    const parsedStyle = DOCX_PAGE_BORDER_STYLE[valRaw];
    if (parsedStyle === undefined) return complex();
    const szRaw = attrOf(node, "sz");
    const sz = szRaw === undefined ? 4 : Number(szRaw);
    if (!Number.isFinite(sz) || sz <= 0) return complex();
    const spaceRaw = attrOf(node, "space");
    const space = spaceRaw === undefined ? 0 : Number(spaceRaw);
    if (!Number.isFinite(space)) return complex();
    let sideColor: string | undefined;
    const colorRaw = attrOf(node, "color");
    if (colorRaw !== undefined && colorRaw !== "" && colorRaw.toLowerCase() !== "auto") {
      const clean = colorRaw.replace(/^#/, "");
      if (!/^[0-9a-fA-F]{6}$/.test(clean)) return complex();
      sideColor = `#${clean.toLowerCase()}`;
    }
    const sideWidth = quantizeMm((sz / 8) * 25.4 / 72);
    const sidePadding = quantizeMm(space * 25.4 / 72);
    if (!sawSide) {
      sawSide = true;
      style = parsedStyle;
      widthMm = sideWidth;
      color = sideColor;
      paddingMm = spaceRaw === undefined ? undefined : sidePadding;
    } else if (style !== parsedStyle || widthMm !== sideWidth || color !== sideColor || paddingMm !== (spaceRaw === undefined ? undefined : sidePadding)) {
      return complex();
    }
    sides.push(side);
  }
  if (!sawSide || !style || widthMm === undefined) return {};
  const border: WriterPageBorderPlaceholder = { sides, style, widthMm };
  if (color) border.color = color;
  if (offsetFrom) border.offsetFrom = offsetFrom;
  if (paddingMm !== undefined) border.paddingMm = paddingMm;
  return { border };
}

function parseDocxBackground(root: XmlNode, warnings: FormatWarning[]): { color?: string; rawXml?: string } {
  const background = firstChild(root, "background");
  if (!background) return {};
  const rawXml = serializeXmlNodeForDocx(background);
  const attrs = Object.keys(background.attrs).filter((key) => key !== "xmlns" && !key.startsWith("xmlns:"));
  if (attrs.length === 1 && (attrs[0] === "w:color" || attrs[0] === "color") && background.children.length === 0) {
    const colorRaw = attrOf(background, "color") ?? "";
    if (colorRaw.toLowerCase() === "auto") return {};
    const clean = colorRaw.replace(/^#/, "");
    if (/^[0-9a-fA-F]{6}$/.test(clean)) return { color: `#${clean.toLowerCase()}` };
  }
  addWarning(warnings, PAGE_WARNING_CODES.decorRawOnly, "Complex DOCX page background preserved as raw extras");
  return { rawXml };
}

function parseDocxCols(cols: XmlNode, warnings: FormatWarning[]): WriterColumns {
  const numRaw = attrOf(cols, "num");
  let count = 1;
  if (numRaw !== undefined && numRaw.trim() !== "") {
    const n = Number(numRaw);
    if (Number.isFinite(n)) count = Math.trunc(n);
    else addWarning(warnings, PAGE_WARNING_CODES.clamped, "Invalid w:cols@w:num; using 1");
  }
  const childCols = childrenOf(cols, "col");
  if (numRaw === undefined && childCols.length > 0) count = childCols.length;
  const equalRaw = attrOf(cols, "equalWidth");
  let equalWidth = equalRaw === undefined ? true : docxBoolAttr(equalRaw, true);
  const separator = docxBoolAttr(attrOf(cols, "sep"), false);
  const gapTw = docxTwipNumber(cols, "space", undefined, warnings, "w:cols@w:space");
  let gapMm = gapTw !== undefined ? twipToMm(gapTw) : COLUMN_GAP_DEFAULT_MM;
  let relativeWidths: number[] | undefined;
  let firstChildGap: number | undefined;
  if (!equalWidth && childCols.length > 0) {
    const widths: number[] = [];
    let sawWidth = false;
    for (const col of childCols) {
      const w = Number(attrOf(col, "w"));
      if (Number.isFinite(w) && w > 0) {
        widths.push(w);
        sawWidth = true;
      }
      const childGapTw = docxTwipNumber(col, "space", undefined, warnings, "w:col@w:space");
      if (childGapTw !== undefined) {
        if (firstChildGap === undefined) firstChildGap = childGapTw;
        else if (childGapTw !== firstChildGap) addWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "Different DOCX column gaps approximated with the first gap");
      }
    }
    if (gapTw === undefined && firstChildGap !== undefined) gapMm = twipToMm(firstChildGap);
    if (sawWidth && widths.length === childCols.length && widths.length === count) relativeWidths = widths;
    else equalWidth = true;
  }
  const out: WriterColumns = { count, equalWidth, gapMm, separator };
  if (relativeWidths) out.relativeWidths = relativeWidths;
  return out;
}

export async function importDocx(entries: Map<string, ZipEntry>, titleFallback: string, warnings?: FormatWarning[]): Promise<DocData> {
  const documentEntry = entries.get("word/document.xml") ?? [...entries.values()].find((e) => /\/document\.xml$/i.test(e.name));
  if (!documentEntry) throw new TfoError("E_IMPORT_FAILED", "DOCX package is missing word/document.xml");
  const root = parseXml(zipText(entries, documentEntry.name) ?? "");
  const body = firstDescendant(root, "body");
  if (!body) throw new TfoError("E_IMPORT_FAILED", "DOCX document has no body");
  const rels = readRels(zipText(entries, "word/_rels/document.xml.rels"));
  const numbering = parseDocxNumbering(zipText(entries, "word/numbering.xml"));
  const styleMap = parseDocxStyles(zipText(entries, "word/styles.xml"));

  let docOddEven = false;
  let docGutterAtTop = false;
  const settingsFlags: string[] = [];
  const settingsXml = zipText(entries, "word/settings.xml");
  if (settingsXml) {
    try {
      const settingsRoot = parseXml(settingsXml);
      for (const child of settingsRoot.children) {
        if (child.local === "evenAndOddHeaders") {
          docOddEven = docxBoolElement(child);
          continue;
        }
        if (child.local === "gutterAtTop") {
          docGutterAtTop = docxBoolElement(child);
          continue;
        }
        if (child.local === "displayBackgroundShape") {
          continue;
        }
        const raw = serializeXmlNodeForDocx(child);
        if (raw.length <= 4096) {
          settingsFlags.push(raw);
          addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported DOCX setting <${child.name}> preserved as raw extras`);
        } else {
          addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Oversized DOCX setting <${child.name}> dropped`);
        }
      }
    } catch {
      addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Malformed word/settings.xml ignored");
    }
  }

  const background = parseDocxBackground(root, warnings ?? []);
  const backgroundColor = background.color;
  const backgroundRawXml = background.rawXml;

  interface DocxSectionEvent {
    sectPr: XmlNode;
  }
  type DocxBodyItem = { kind: "block"; block: WriterBlock } | { kind: "marker"; eventIndex: number };
  const events: DocxSectionEvent[] = [];
  const items: DocxBodyItem[] = [];

  for (const child of body.children) {
    if (child.local === "sectPr") {
      events.push({ sectPr: child });
      continue;
    }
    if (child.local === "p") {
      const pPr = firstChild(child, "pPr");
      const sectPr = firstChild(pPr, "sectPr");
      if (sectPr) {
        const eventIndex = events.length;
        events.push({ sectPr });
        if (!docxSectPlaceholder(child, sectPr)) {
          const info = analyzeDocxParagraphBreaks(child);
          if (info.pageBreaks > 0 && !info.hasContent) {
            for (let i = 0; i < info.pageBreaks; i++) items.push({ kind: "block", block: { id: newId("b"), type: "pageBreak", text: "" } });
          } else {
            if (info.pageBreaks > 0) addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Inline DOCX page break degraded to a line break");
            const block = parseDocxParagraph(child, numbering, styleMap);
            if (block) items.push({ kind: "block", block });
          }
        }
        items.push({ kind: "marker", eventIndex });
        continue;
      }
      const info = analyzeDocxParagraphBreaks(child);
      const purePageBreak = info.pageBreaks > 0 && !info.hasContent;
      if (purePageBreak) {
        for (let i = 0; i < info.pageBreaks; i++) items.push({ kind: "block", block: { id: newId("b"), type: "pageBreak", text: "" } });
      } else {
        if (info.pageBreaks > 0) addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Inline DOCX page break degraded to a line break");
        const block = parseDocxParagraph(child, numbering, styleMap);
        if (block) items.push({ kind: "block", block });
      }
      continue;
    }
    if (child.local === "tbl") {
      items.push({ kind: "block", block: parseDocxTable(child) });
    }
  }

  const sectionsPages: ResolvedPageSetup[] = [];
  const sectionsStarts: Array<WriterSectionStartType | undefined> = [];
  let prevHeaders: HeaderFooterSet | undefined;
  let prevFooters: HeaderFooterSet | undefined;

  for (let eventIndex = 0; eventIndex < events.length; eventIndex++) {
    const sectPr = events[eventIndex]!.sectPr;
    const isFirst = eventIndex === 0;
    const extrasChildren: Array<{ name: string; xml: string }> = [];

    // Header/footer references.
    const parsedHeaders: HeaderFooterSet = createEmptyHeaderFooterSet();
    const parsedFooters: HeaderFooterSet = createEmptyHeaderFooterSet();
    const explicitVariants = { header: new Set<"default" | "first" | "even">(), footer: new Set<"default" | "first" | "even">() };
    const resolveSlotPart = (ref: XmlNode, kind: "header" | "footer"): HeaderFooterSlot | undefined => {
      const rid = attrOf(ref, "id");
      if (!rid) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `DOCX ${kind} reference has no relationship id`);
        return undefined;
      }
      const rel = rels.get(rid);
      if (!rel) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `DOCX ${kind} relationship ${rid} not found`);
        return undefined;
      }
      const path = resolveRelationshipTarget("word/document.xml", rel.target);
      const xml = zipText(entries, path);
      if (!xml) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `DOCX ${kind} part ${path} is missing`, path);
        return undefined;
      }
      try {
        return parseDocxHeaderFooterXml(xml, warnings ?? [], path);
      } catch {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Malformed DOCX ${kind} part ${path} ignored`, path);
        return { enabled: false, paragraphs: [] };
      }
    };
    const refsOf = (refs: XmlNode[], kind: "header" | "footer"): void => {
      for (const ref of refs) {
        const typeRaw = (attrOf(ref, "type") ?? "default").trim().toLowerCase();
        let variant: "default" | "first" | "even" = "default";
        if (typeRaw === "default") variant = "default";
        else if (typeRaw === "first") variant = "first";
        else if (typeRaw === "even") variant = "even";
        else if (typeRaw === "odd") {
          variant = "default";
          addWarning(warnings, PAGE_WARNING_CODES.unsupported, "Legacy DOCX header/footer reference type 'odd' mapped to default");
        } else {
          addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported DOCX ${kind} reference type "${typeRaw}" ignored`);
          continue;
        }
        const targetSet = kind === "header" ? parsedHeaders : parsedFooters;
        if (explicitVariants[kind].has(variant)) {
          addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Duplicate DOCX ${kind} reference for type "${variant}" ignored`);
          continue;
        }
        explicitVariants[kind].add(variant);
        const slot = resolveSlotPart(ref, kind);
        if (slot) targetSet[variant] = slot;
        else targetSet[variant] = { enabled: false, paragraphs: [] };
      }
    };
    refsOf(childrenOf(sectPr, "headerReference"), "header");
    refsOf(childrenOf(sectPr, "footerReference"), "footer");
    if (!isFirst && prevHeaders && prevFooters) {
      for (const variant of ["default", "first", "even"] as const) {
        if (!explicitVariants.header.has(variant)) parsedHeaders[variant] = cloneHeaderFooterSlot(prevHeaders[variant]);
        if (!explicitVariants.footer.has(variant)) parsedFooters[variant] = cloneHeaderFooterSlot(prevFooters[variant]);
      }
    }

    // Page geometry / margins.
    const pgSz = firstChild(sectPr, "pgSz");
    const widthMm = docxTwipToMmValue(pgSz, "w", 210, warnings ?? [], "w:pgSz@w:w");
    const heightMm = docxTwipToMmValue(pgSz, "h", 297, warnings ?? [], "w:pgSz@w:h");
    const orientRaw = attrOf(pgSz, "orient");
    let orientation: "portrait" | "landscape" | undefined;
    if (widthMm !== undefined && heightMm !== undefined && widthMm !== heightMm) {
      orientation = widthMm > heightMm ? "landscape" : "portrait";
      if (orientRaw !== undefined && orientRaw !== orientation) {
        addWarning(warnings, PAGE_WARNING_CODES.presetInferred, "DOCX page orientation attribute conflicts with page dimensions; dimensions take precedence");
      }
    } else if (orientRaw === "portrait" || orientRaw === "landscape") {
      orientation = orientRaw;
    }

    const pgMar = firstChild(sectPr, "pgMar");
    const marginTop = docxTwipToMmValue(pgMar, "top", 20, warnings ?? [], "w:pgMar@w:top") ?? 20;
    const marginRight = docxTwipToMmValue(pgMar, "right", 20, warnings ?? [], "w:pgMar@w:right") ?? 20;
    const marginBottom = docxTwipToMmValue(pgMar, "bottom", 20, warnings ?? [], "w:pgMar@w:bottom") ?? 20;
    const marginLeft = docxTwipToMmValue(pgMar, "left", 20, warnings ?? [], "w:pgMar@w:left") ?? 20;
    const headerDistance = docxTwipToMmValue(pgMar, "header", 12.7, warnings ?? [], "w:pgMar@w:header") ?? 12.7;
    const footerDistance = docxTwipToMmValue(pgMar, "footer", 12.7, warnings ?? [], "w:pgMar@w:footer") ?? 12.7;
    const gutter = docxTwipToMmValue(pgMar, "gutter", 0, warnings ?? [], "w:pgMar@w:gutter") ?? 0;

    const gutterPosition: "left" | "right" | "top" = docGutterAtTop ? "top" : firstChild(sectPr, "rtlGutter") ? "right" : "left";
    const differentFirstPage = docxBoolElement(firstChild(sectPr, "titlePg"));
    const oddEven = docOddEven;

    // Page numbering.
    const pgNumType = firstChild(sectPr, "pgNumType");
    let pageNumbering: { format: PageNumberFormat; start?: number } | undefined;
    if (pgNumType) {
      const fmtRaw = attrOf(pgNumType, "fmt");
      let format: PageNumberFormat = "decimal";
      if (fmtRaw !== undefined) {
        const mapped = DOCX_NUMBER_FORMAT_MAP[fmtRaw];
        if (mapped) format = mapped;
        else addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unknown DOCX page number format "${fmtRaw}" degraded to decimal`);
      }
      const startRaw = attrOf(pgNumType, "start");
      let start: number | undefined;
      if (startRaw !== undefined && startRaw.trim() !== "") {
        const n = Number(startRaw);
        if (Number.isFinite(n)) start = n;
        else addWarning(warnings, PAGE_WARNING_CODES.clamped, "Invalid DOCX page number start; ignored");
      }
      pageNumbering = { format, ...(start !== undefined ? { start } : {}) };
    }

    const colsNode = firstChild(sectPr, "cols");
    const columns = colsNode ? parseDocxCols(colsNode, warnings ?? []) : undefined;

    // Borders / background / extras.
    let pageBorder: WriterPageBorderPlaceholder | null = null;
    const pgBorders = firstChild(sectPr, "pgBorders");
    if (pgBorders) {
      const parsed = parseDocxPageBorders(pgBorders, warnings ?? []);
      if (parsed.border) pageBorder = parsed.border;
      if (parsed.rawXml) extrasChildren.push({ name: "pgBorders", xml: parsed.rawXml });
    }
    const pageBackground = backgroundColor ? { color: backgroundColor } : null;
    if (isFirst && backgroundRawXml) extrasChildren.push({ name: "background", xml: backgroundRawXml });

    const modeled = new Set(["headerReference", "footerReference", "type", "pgSz", "pgMar", "pgBorders", "pgNumType", "cols", "titlePg", "rtlGutter"]);
    for (const [key, value] of Object.entries(sectPr.attrs)) {
      if (key === "xmlns" || key.startsWith("xmlns:")) continue;
      const pseudo = `<w:sectPrAttr w:name="${xmlEscape(key, true)}" w:value="${xmlEscape(value, true)}"/>`;
      extrasChildren.push({ name: "sectPrAttr", xml: pseudo });
      const local = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
      if (!local.toLowerCase().startsWith("rsid")) {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported DOCX sectPr attribute ${key} preserved as raw extras`);
      }
    }
    for (const child of sectPr.children) {
      if (modeled.has(child.local)) continue;
      const raw = serializeXmlNodeForDocx(child);
      extrasChildren.push({ name: child.local, xml: raw });
      addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported DOCX section feature <${child.name}> preserved as raw extras`);
    }

    let startType: WriterSectionStartType | undefined;
    if (!isFirst) {
      const typeNode = firstChild(sectPr, "type");
      const typeRaw = attrOf(typeNode, "val");
      if (typeRaw === undefined) startType = "nextPage";
      else if (typeRaw === "continuous" || typeRaw === "nextPage" || typeRaw === "nextColumn" || typeRaw === "evenPage" || typeRaw === "oddPage") startType = typeRaw;
      else {
        addWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported DOCX section start type "${typeRaw}" degraded to nextPage`);
        startType = "nextPage";
      }
    }

    const extras: WriterPageExtras = {};
    if (extrasChildren.length > 0 || (isFirst && settingsFlags.length > 0)) {
      const docxExtras: NonNullable<WriterPageExtras["docx"]> = {};
      if (extrasChildren.length > 0) docxExtras.sectPrChildren = extrasChildren;
      if (isFirst && settingsFlags.length > 0) docxExtras.settingsFlags = settingsFlags;
      if (Object.keys(docxExtras).length > 0) {
        extras.sourceFormat = "docx";
        extras.docx = docxExtras;
      }
    }

    const rawPage: Partial<WriterPageSetup> = {
      orientation,
      widthMm,
      heightMm,
      margins: { top: marginTop, right: marginRight, bottom: marginBottom, left: marginLeft },
      gutter,
      gutterPosition,
      headerDistance,
      footerDistance,
      differentFirstPage,
      oddEven,
      headers: parsedHeaders,
      footers: parsedFooters,
      ...(pageNumbering ? { pageNumbering } : {}),
      ...(columns ? { columns } : {}),
      pageBorder,
      pageBackground,
      ...(Object.keys(extras).length > 0 ? { extras } : {})
    };
    const resolved = resolvePageSetup(rawPage, warnings ?? []);
    if (resolved.size === "custom" && !matchPaperPreset(resolved.widthMm, resolved.heightMm)) {
      addWarning(warnings, PAGE_WARNING_CODES.presetInferred, "DOCX page size does not match a known preset; using custom");
    }
    sectionsPages.push(resolved);
    sectionsStarts.push(startType);
    prevHeaders = resolved.headers;
    prevFooters = resolved.footers;
  }

  const blocks: WriterBlock[] = [];
  for (const item of items) {
    if (item.kind === "block") blocks.push(item.block);
    else if (item.eventIndex < events.length - 1) {
      blocks.push({ id: newId("b"), type: "sectionBreak", text: "", sectionId: `sec-${item.eventIndex + 1}` });
    }
  }
  if (blocks.length === 0) blocks.push({ id: newId("b"), type: "paragraph", text: "" });

  let page: ResolvedPageSetup = resolvePageSetup({}, warnings ?? []);
  const sections: Array<{ id: string; startType: WriterSectionStartType; page: ResolvedPageSetup }> = [];
  if (sectionsPages.length > 0) {
    page = sectionsPages[0]!;
    for (let i = 1; i < sectionsPages.length; i++) {
      sections.push({
        id: `sec-${i}`,
        startType: sectionsStarts[i] ?? "nextPage",
        page: sectionsPages[i]!
      });
    }
  }
  let title = titleFallback;
  const core = zipText(entries, "docProps/core.xml");
  if (core) {
    try {
      const t = firstDescendant(parseXml(core), "title");
      const text = textOf(t).trim();
      if (text) title = text;
    } catch {
      /* ignore */
    }
  }
  const writerData: NonNullable<DocData["writer"]> = { blocks, page };
  if (sections.length > 0) writerData.sections = sections;
  return { kind: "writer", title, writer: writerData };
}

/* ========================================================================== */
/* Calc -> XLSX                                                                */
/* ========================================================================== */

interface XlsxStyleTables {
  fonts: string[];
  fontIndex: Map<string, number>;
  fills: string[];
  fillIndex: Map<string, number>;
  xfs: string[];
  xfIndex: Map<string, number>;
  cellStyleXf: Map<string, number>;
}

function numberFormatCode(fmt: CalcNumberFormat | undefined): string | null {
  switch (fmt) {
    case "number":
      return "0.00";
    case "currency":
      return "#,##0.00";
    case "percent":
      return "0.0%";
    case "date":
      return "yyyy-mm-dd";
    case "text":
      return "@";
    default:
      return null;
  }
}

function parseNumberFormatCode(fmt: CalcNumberFormat | undefined): { id: number; custom: boolean } {
  switch (fmt) {
    case "number":
      return { id: 2, custom: false };
    case "currency":
      return { id: 164, custom: true };
    case "percent":
      return { id: 10, custom: false };
    case "date":
      return { id: 14, custom: false };
    case "text":
      return { id: 49, custom: false };
    default:
      return { id: 0, custom: false };
  }
}

function createXlsxStyles(sheet: CalcSheet): XlsxStyleTables {
  const tables: XlsxStyleTables = {
    fonts: ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'],
    fontIndex: new Map(),
    fills: ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'],
    fillIndex: new Map(),
    xfs: ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'],
    xfIndex: new Map(),
    cellStyleXf: new Map()
  };
  const internFont = (style: CalcCellStyle): number => {
    const key = JSON.stringify([Boolean(style.bold), Boolean(style.italic), Boolean(style.underline), hex(style.color) ?? "", style.fontSize ?? 11]);
    const existing = tables.fontIndex.get(key);
    if (existing !== undefined) return existing;
    const parts: string[] = [];
    if (style.bold) parts.push("<b/>");
    if (style.italic) parts.push("<i/>");
    if (style.underline) parts.push('<u/>');
    parts.push(`<sz val="${clampNumber(style.fontSize ?? 11, 6, 96)}"/>`);
    const color = hex(style.color);
    if (color) parts.push(`<color rgb="FF${color}"/>`);
    parts.push('<name val="Calibri"/>');
    const xml = `<font>${parts.join("")}</font>`;
    const index = tables.fonts.length;
    tables.fonts.push(xml);
    tables.fontIndex.set(key, index);
    return index;
  };
  const internFill = (background: string | undefined): number => {
    const color = hex(background);
    if (!color) return 0;
    const key = color;
    const existing = tables.fillIndex.get(key);
    if (existing !== undefined) return existing;
    const index = tables.fills.length;
    tables.fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`);
    tables.fillIndex.set(key, index);
    return index;
  };
  const internXf = (style: CalcCellStyle | undefined): number => {
    if (!style) return 0;
    const key = JSON.stringify(style);
    const existing = tables.xfIndex.get(key);
    if (existing !== undefined) return existing;
    const fontId = internFont(style);
    const fillId = internFill(style.background);
    const { id: numFmtId, custom } = parseNumberFormatCode(style.numberFormat);
    const align = style.align ? `<alignment horizontal="${style.align === "justify" ? "justify" : style.align}" vertical="center"/>` : "";
    const attrs = [
      `numFmtId="${numFmtId}"`,
      `fontId="${fontId}"`,
      `fillId="${fillId}"`,
      'borderId="0"',
      'xfId="0"',
      custom ? 'applyNumberFormat="1"' : "",
      fontId !== 0 ? 'applyFont="1"' : "",
      fillId !== 0 ? 'applyFill="1"' : "",
      align ? 'applyAlignment="1"' : ""
    ].filter(Boolean).join(" ");
    const xml = `<xf ${attrs}>${align}</xf>`;
    const index = tables.xfs.length;
    tables.xfs.push(xml);
    tables.xfIndex.set(key, index);
    return index;
  };
  // Intern cell styles in the current sheet so indexes are stable for export.
  for (const style of Object.values(sheet.styles ?? {})) internXf(style);
  return tables;
}

function styleXf(tables: XlsxStyleTables, style: CalcCellStyle | undefined): number {
  if (!style) return 0;
  const key = JSON.stringify(style);
  const existing = tables.xfIndex.get(key);
  if (existing !== undefined) return existing;
  // Normally pre-warmed in createXlsxStyles; fall back to default if absent.
  return 0;
}

function xlsxCellXml(row: number, col: number, raw: string, sheet: CalcSheet, tables: XlsxStyleTables): string {
  const style = sheet.styles?.[`${row},${col}`];
  const s = styleXf(tables, style);
  const sAttr = s > 0 ? ` s="${s}"` : "";
  const ref = cellRef(row, col);
  if (raw === "") return "";
  if (raw.startsWith("=")) {
    const formula = raw.slice(1);
    const value = evaluateCellValue(sheet, row, col);
    let typeAttr = "";
    let valueXml = "";
    if (value instanceof CalcError) {
      typeAttr = ' t="e"';
      valueXml = `<v>${xmlEscape(value.code)}</v>`;
    } else if (typeof value === "number") {
      valueXml = `<v>${String(Number.isFinite(value) ? value : 0)}</v>`;
    } else if (typeof value === "boolean") {
      typeAttr = ' t="b"';
      valueXml = `<v>${value ? 1 : 0}</v>`;
    } else {
      typeAttr = ' t="str"';
      valueXml = `<v>${xmlEscape(String(value))}</v>`;
    }
    return `<c r="${ref}"${sAttr}${typeAttr}><f>${xmlEscape(formula)}</f>${valueXml}</c>`;
  }
  if (raw === "TRUE" || raw === "FALSE") return `<c r="${ref}"${sAttr} t="b"><v>${raw === "TRUE" ? 1 : 0}</v></c>`;
  const numeric = raw.trim() !== "" && Number.isFinite(Number(raw)) && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw.trim());
  if (numeric) return `<c r="${ref}"${sAttr}><v>${raw.trim()}</v></c>`;
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(raw)}</t></is></c>`;
}

export function exportXlsx(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const sheet = doc.calc?.sheet ?? { name: "Sheet1", rows: 50, cols: 12, cells: {} };
  const tables = createXlsxStyles(sheet);
  const keys = Object.keys(sheet.cells).filter((k) => sheet.cells[k] !== undefined && sheet.cells[k] !== "");
  let maxRow = -1;
  let maxCol = -1;
  const parsedKeys = keys
    .map((key) => {
      const [r, c] = key.split(",").map(Number);
      return { key, row: r ?? -1, col: c ?? -1 };
    })
    .filter((item) => item.row >= 0 && item.col >= 0);
  for (const item of parsedKeys) {
    maxRow = Math.max(maxRow, item.row);
    maxCol = Math.max(maxCol, item.col);
  }
  const rowsXml: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cells: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const raw = sheet.cells[`${r},${c}`];
      if (raw !== undefined && raw !== "") {
        const xml = xlsxCellXml(r, c, raw, sheet, tables);
        if (xml) cells.push(xml);
      }
    }
    if (cells.length > 0) rowsXml.push(`<row r="${r + 1}">${cells.join("")}</row>`);
  }
  const dimension = maxRow >= 0 && maxCol >= 0 ? `A1:${cellRef(maxRow, maxCol)}` : "A1";
  const sheetXml = `${XML_HEADER}<worksheet xmlns="${X_NS}"><dimension ref="${dimension}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData>${rowsXml.join("")}</sheetData></worksheet>`;
  const stylesXml =
    `${XML_HEADER}<styleSheet xmlns="${X_NS}">` +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts>' +
    `<fonts count="${tables.fonts.length}">${tables.fonts.join("")}</fonts>` +
    `<fills count="${tables.fills.length}">${tables.fills.join("")}</fills>` +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${tables.xfs.length}">${tables.xfs.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>";
  const workbookXml = `${XML_HEADER}<workbook xmlns="${X_NS}" xmlns:r="${R_NS}"><sheets><sheet name="${xmlEscape(sheet.name || "Sheet1", true)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R_NS}/styles" Target="styles.xml"/></Relationships>`;
  const contentTypes = `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  return createZip([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRelsXml("xl/workbook.xml") },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
    { name: "xl/styles.xml", data: stylesXml },
    { name: "docProps/core.xml", data: corePropsXml(title) },
    { name: "docProps/app.xml", data: appPropsXml() }
  ]);
}

/* ========================================================================== */
/* XLSX -> Calc                                                                */
/* ========================================================================== */

function inferNumberFormatFromCode(code: string, numFmtId: number): CalcNumberFormat {
  if (numFmtId === 0) return "general";
  const clean = code.trim().toLowerCase();
  if (clean === "@") return "text";
  if (clean.includes("%")) return "percent";
  if (/[¥$€£₹₽₩]|\[\$/.test(clean)) return "currency";
  if (/[ymd]/.test(clean) && !/^[#0.,]+$/.test(clean)) return "date";
  if ([1, 2, 3, 4, 37, 38, 39, 40].includes(numFmtId)) return "number";
  if ((numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47)) return "date";
  if (numFmtId === 9 || numFmtId === 10) return "percent";
  if (numFmtId >= 5 && numFmtId <= 8) return "currency";
  if (numFmtId === 49) return "text";
  if (/0\.00|#,##0/.test(clean)) return "number";
  return "general";
}

function parseXlsxStyles(xml: string | undefined): CalcCellStyle[] {
  if (!xml) return [];
  try {
    const root = parseXml(xml);
    const numFmts = new Map<number, string>();
    for (const nf of descendants(root, "numFmt")) {
      const id = Number(attrOf(nf, "numFmtId"));
      const code = attrOf(nf, "formatCode") ?? "";
      if (Number.isFinite(id)) numFmts.set(id, code);
    }
    const fonts = childrenOf(firstChild(root, "fonts"), "font").map((font) => {
      const style: CalcCellStyle = {};
      if (firstChild(font, "b")) style.bold = true;
      if (firstChild(font, "i")) style.italic = true;
      if (firstChild(font, "u")) style.underline = true;
      const color = hex(attrOf(firstChild(font, "color"), "rgb")?.replace(/^FF/i, ""));
      if (color) style.color = `#${color.toLowerCase()}`;
      const sz = Number(attrOf(firstChild(font, "sz"), "val"));
      if (Number.isFinite(sz) && sz > 0) style.fontSize = sz;
      return style;
    });
    const fills = childrenOf(firstChild(root, "fills"), "fill").map((fill) => {
      const pattern = firstChild(fill, "patternFill");
      const fg = hex(attrOf(firstChild(pattern, "fgColor"), "rgb")?.replace(/^FF/i, ""));
      return fg ? `#${fg.toLowerCase()}` : undefined;
    });
    const cellXfs = childrenOf(firstChild(root, "cellXfs"), "xf");
    return cellXfs.map((xf) => {
      const style: CalcCellStyle = {};
      const fontId = Number(attrOf(xf, "fontId") ?? 0);
      const font = fonts[fontId];
      if (font) Object.assign(style, font);
      const fillId = Number(attrOf(xf, "fillId") ?? 0);
      const bg = fills[fillId];
      if (bg) style.background = bg;
      const numFmtId = Number(attrOf(xf, "numFmtId") ?? 0);
      if (Number.isFinite(numFmtId) && numFmtId !== 0) {
        const fmt = inferNumberFormatFromCode(numFmts.get(numFmtId) ?? "", numFmtId);
        if (fmt !== "general") style.numberFormat = fmt;
      }
      const alignment = firstChild(xf, "alignment");
      const horizontal = attrOf(alignment, "horizontal");
      if (horizontal && ["left", "center", "right", "justify"].includes(horizontal)) style.align = horizontal as TextAlign;
      return style;
    });
  } catch {
    return [];
  }
}

function normalizeXlsxFormulaText(raw: string): string {
  let text = raw.trim();
  if (text.startsWith("=")) text = text.slice(1);
  return text;
}

/** Shift relative A1 references in a shared formula by (rowDelta, colDelta). */
function translateXlsxFormula(formula: string, rowDelta: number, colDelta: number): string {
  if (rowDelta === 0 && colDelta === 0) return formula;
  const cellPattern = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/;
  const colRangePattern = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/;
  const rowRangePattern = /^(\$?)([0-9]+):(\$?)([0-9]+)/;
  const colIndex = (letters: string): number => {
    let col = 0;
    for (const letter of letters.toUpperCase()) col = col * 26 + (letter.charCodeAt(0) - 64);
    return col - 1;
  };
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }
    const prev = i > 0 ? formula[i - 1]! : "";
    const boundaryBefore = prev === "" || !/[A-Za-z0-9_.$]/.test(prev);
    if (boundaryBefore) {
      const colRange = colRangePattern.exec(formula.slice(i));
      if (colRange) {
        const end = i + colRange[0].length;
        const next = formula[end] ?? "";
        if (next === "" || !/[A-Za-z0-9_.]/.test(next)) {
          const c1 = colIndex(colRange[2]!) + (colRange[1] === "$" ? 0 : colDelta);
          const c2 = colIndex(colRange[4]!) + (colRange[3] === "$" ? 0 : colDelta);
          if (c1 < 0 || c1 > 16383 || c2 < 0 || c2 > 16383) out += "#REF!";
          else out += `${colRange[1]}${columnLabel(c1)}:${colRange[3]}${columnLabel(c2)}`;
          i = end;
          continue;
        }
      }
      const rowRange = rowRangePattern.exec(formula.slice(i));
      if (rowRange) {
        const end = i + rowRange[0].length;
        const next = formula[end] ?? "";
        if (next === "" || !/[A-Za-z0-9_.]/.test(next)) {
          const r1 = Number(rowRange[2]) - 1 + (rowRange[1] === "$" ? 0 : rowDelta);
          const r2 = Number(rowRange[4]) - 1 + (rowRange[3] === "$" ? 0 : rowDelta);
          if (!Number.isFinite(r1) || !Number.isFinite(r2) || r1 < 0 || r2 < 0 || r1 > 1048575 || r2 > 1048575) out += "#REF!";
          else out += `${rowRange[1]}${r1 + 1}:${rowRange[3]}${r2 + 1}`;
          i = end;
          continue;
        }
      }
      const m = cellPattern.exec(formula.slice(i));
      if (m) {
        const end = i + m[0].length;
        const next = formula[end] ?? "";
        const boundaryAfter = next === "" || !/[A-Za-z0-9_.(!]/.test(next);
        if (boundaryAfter) {
          const colAbs = m[1] === "$";
          const rowAbs = m[3] === "$";
          const col = colIndex(m[2]!);
          const row = Number(m[4]) - 1;
          const newCol = col + (colAbs ? 0 : colDelta);
          const newRow = row + (rowAbs ? 0 : rowDelta);
          if (!Number.isFinite(newCol) || !Number.isFinite(newRow) || newCol < 0 || newRow < 0 || newCol > 16383 || newRow > 1048575) {
            out += "#REF!";
          } else {
            out += `${colAbs ? "$" : ""}${columnLabel(newCol)}${rowAbs ? "$" : ""}${newRow + 1}`;
          }
          i = end;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

export async function importXlsx(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const workbookEntry = entries.get("xl/workbook.xml") ?? [...entries.values()].find((e) => /workbook\.xml$/i.test(e.name));
  if (!workbookEntry) throw new TfoError("E_IMPORT_FAILED", "XLSX package is missing xl/workbook.xml");
  const root = parseXml(zipText(entries, workbookEntry.name) ?? "");
  const sheetNode = firstDescendant(root, "sheet");
  const sheetName = attrOf(sheetNode, "name") ?? "Sheet1";
  const wbRels = readRels(zipText(entries, "xl/_rels/workbook.xml.rels"));
  const relId = attrOf(sheetNode, "id");
  const rel = relId ? wbRels.get(relId) : undefined;
  const sheetPath = rel ? resolveRelationshipTarget("xl/workbook.xml", rel.target) : "xl/worksheets/sheet1.xml";
  const sheetEntry = entries.get(sheetPath) ?? entries.get("xl/worksheets/sheet1.xml") ?? [...entries.values()].find((e) => /worksheets\/sheet\d*\.xml$/i.test(e.name));
  if (!sheetEntry) throw new TfoError("E_IMPORT_FAILED", "XLSX package has no worksheet");
  const sheetRoot = parseXml(zipText(entries, sheetEntry.name) ?? "");

  const shared: string[] = [];
  const sharedXml = zipText(entries, "xl/sharedStrings.xml");
  if (sharedXml) {
    try {
      for (const si of descendants(parseXml(sharedXml), "si")) shared.push(descendants(si, "t").map((t) => t.text).join(""));
    } catch {
      /* ignore malformed shared strings */
    }
  }
  const styles = parseXlsxStyles(zipText(entries, "xl/styles.xml"));
  const cells: Record<string, string> = {};
  const cellStyles: Record<string, CalcCellStyle> = {};
  let maxRow = 0;
  let maxCol = 0;
  let maxRowSeen = -1;
  let maxColSeen = -1;
  const sheetData = firstDescendant(sheetRoot, "sheetData");
  interface ParsedXlsxCell {
    cellRow: number;
    col: number;
    type: string;
    formulaNode: XmlNode | undefined;
    vText: string;
    inlineText: string;
    styleIndex: number;
  }
  const parsedCells: ParsedXlsxCell[] = [];
  let rowFallback = -1;
  for (const rowNode of childrenOf(sheetData, "row")) {
    const rAttr = Number(attrOf(rowNode, "r"));
    const row = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : rowFallback + 1;
    rowFallback = row;
    let colFallback = -1;
    for (const cellNode of childrenOf(rowNode, "c")) {
      const refAttr = attrOf(cellNode, "r");
      const parsed = refAttr ? parseCellRef(refAttr) : null;
      const col = parsed ? parsed.col : colFallback + 1;
      const cellRow = parsed ? parsed.row : row;
      colFallback = col;
      parsedCells.push({
        cellRow,
        col,
        type: attrOf(cellNode, "t") ?? "",
        formulaNode: firstChild(cellNode, "f"),
        vText: textOf(firstChild(cellNode, "v")),
        inlineText: descendants(firstChild(cellNode, "is"), "t").map((t) => t.text).join(""),
        styleIndex: Number(attrOf(cellNode, "s") ?? 0)
      });
    }
  }
  const sharedFormulas = new Map<string, { formula: string; row: number; col: number }>();
  for (const cell of parsedCells) {
    if (!cell.formulaNode || (attrOf(cell.formulaNode, "t") ?? "") !== "shared") continue;
    const si = attrOf(cell.formulaNode, "si");
    if (!si || sharedFormulas.has(si)) continue;
    const raw = normalizeXlsxFormulaText(textOf(cell.formulaNode));
    if (raw) sharedFormulas.set(si, { formula: raw, row: cell.cellRow, col: cell.col });
  }
  for (const cell of parsedCells) {
    const formulaNode = cell.formulaNode;
    let value = "";
    if (formulaNode) {
      const fType = attrOf(formulaNode, "t") ?? "";
      let fText = normalizeXlsxFormulaText(textOf(formulaNode));
      if (!fText && fType === "shared") {
        const si = attrOf(formulaNode, "si");
        const master = si ? sharedFormulas.get(si) : undefined;
        if (master) fText = translateXlsxFormula(master.formula, cell.cellRow - master.row, cell.col - master.col);
      }
      if (fText) value = `=${fText}`;
    }
    if (value === "") {
      const vText = cell.vText;
      if (cell.type === "s") value = shared[Number(vText)] ?? "";
      else if (cell.type === "inlineStr") value = cell.inlineText;
      else if (cell.type === "b") value = vText.trim() === "1" ? "TRUE" : "FALSE";
      else value = vText;
    }
    const style = styles[cell.styleIndex];
    if (value !== "") {
      cells[`${cell.cellRow},${cell.col}`] = value;
      maxRowSeen = Math.max(maxRowSeen, cell.cellRow);
      maxColSeen = Math.max(maxColSeen, cell.col);
    }
    if (style && Object.keys(style).length > 0) cellStyles[`${cell.cellRow},${cell.col}`] = { ...style };
  }
  maxRow = Math.max(0, maxRowSeen);
  maxCol = Math.max(0, maxColSeen);
  const sheet: CalcSheet = {
    name: sheetName || "Sheet1",
    rows: Math.max(50, maxRow + 1),
    cols: Math.max(12, maxCol + 1),
    cells,
    ...(Object.keys(cellStyles).length > 0 ? { styles: cellStyles } : {})
  };
  let title = titleFallback;
  const core = zipText(entries, "docProps/core.xml");
  if (core) {
    try {
      const text = textOf(firstDescendant(parseXml(core), "title")).trim();
      if (text) title = text;
    } catch {
      /* ignore */
    }
  }
  return { kind: "calc", title, calc: { sheet } };
}

/* ========================================================================== */
/* Impress -> PPTX                                                             */
/* ========================================================================== */

const PPTX_SLIDE_CX = 12192000;
const PPTX_SLIDE_CY = 6858000;

function pptxParagraphXml(text: string, bold = false, size?: number): string {
  const lines = text.split("\n");
  return lines
    .map((line) => {
      const rPrAttrs = [size ? `sz="${Math.round(size * 100)}"` : "", 'lang="en-US"', bold ? 'b="1"' : ""].filter(Boolean).join(" ");
      return `<a:p><a:r><a:rPr ${rPrAttrs}/><a:t>${xmlEscape(line)}</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>`;
    })
    .join("");
}

function pptxShapeXml(id: number, name: string, phType: string | undefined, x: number, y: number, cx: number, cy: number, text: string, bold = false, size?: number): string {
  const ph = phType ? `<p:ph type="${phType}"/>` : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name, true)}"/><p:cNvSpPr${phType ? "" : ' txBox="1"'}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${pptxParagraphXml(text, bold, size)}</p:txBody></p:sp>`;
}

function pptxGroupXml(): string {
  return '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
}

const PPTX_IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  emf: "image/x-emf",
  wmf: "image/x-wmf"
};

const PPTX_IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "image/tiff": "tiff",
  "image/x-emf": "emf",
  "image/x-wmf": "wmf"
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const maybeBtoa = (globalThis as unknown as { btoa?: (data: string) => string }).btoa;
  if (typeof maybeBtoa === "function") return maybeBtoa(binary);
  const bufferCtor = (globalThis as unknown as { Buffer?: { from: (data: Uint8Array | string, enc?: string) => { toString: (enc: string) => string } } }).Buffer;
  if (bufferCtor) return bufferCtor.from(bytes).toString("base64");
  return binary;
}

function base64ToBytes(data: string): Uint8Array | undefined {
  const clean = data.replace(/\s+/g, "");
  if (!clean) return undefined;
  const maybeAtob = (globalThis as unknown as { atob?: (value: string) => string }).atob;
  if (typeof maybeAtob === "function") {
    try {
      const binary = maybeAtob(clean);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
      return out;
    } catch {
      return undefined;
    }
  }
  const bufferCtor = (globalThis as unknown as { Buffer?: { from: (value: string, enc: string) => Uint8Array } }).Buffer;
  if (bufferCtor) return new Uint8Array(bufferCtor.from(clean, "base64"));
  return undefined;
}

function pptxImageExt(image: SlideImage | undefined): { ext: string; mime: string } {
  const mime = image?.mime?.toLowerCase();
  if (mime && PPTX_IMAGE_EXT_BY_MIME[mime]) return { ext: PPTX_IMAGE_EXT_BY_MIME[mime]!, mime };
  const source = image?.name ?? image?.href ?? "";
  const match = /\.([A-Za-z0-9]+)$/.exec(source);
  const ext = match?.[1]?.toLowerCase();
  if (ext && PPTX_IMAGE_MIME_BY_EXT[ext]) return { ext, mime: PPTX_IMAGE_MIME_BY_EXT[ext]! };
  return { ext: "png", mime: "image/png" };
}

interface PptxExportContext {
  slideIndex: number;
  rels: string[];
  nextRel: number;
  media: Array<{ name: string; data: Uint8Array; mime: string; ext: string }>;
}

function pptxPlaceholderType(shape: SlideShape, layout: SlideLayout): string | undefined {
  if (shape.placeholder === "title") return layout === "title" || layout === "section" ? "ctrTitle" : "title";
  if (shape.placeholder === "subtitle") return "subTitle";
  if (shape.placeholder === "body") return layout === "title" || layout === "section" ? "subTitle" : "body";
  if (shape.placeholder === "other") return "body";
  return undefined;
}

function pptxTextStyleXml(shape: SlideShape): string {
  const attrs: string[] = ['lang="en-US"'];
  if (shape.fontSize) attrs.push(`sz="${Math.round(shape.fontSize * 100)}"`);
  if (shape.bold) attrs.push('b="1"');
  if (shape.italic) attrs.push('i="1"');
  if (shape.underline) attrs.push('u="sng"');
  const color = hex(shape.color);
  const fill = color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : "";
  return `<a:rPr ${attrs.join(" ")}>${fill}</a:rPr>`;
}

function pptxShapeElementXml(shape: SlideShape, id: number, layout: SlideLayout, ctx: PptxExportContext): string {
  if (shape.kind === "unknown" && shape.rawXml) return shape.rawXml;
  const x = Math.round(shape.x * PPTX_SLIDE_CX);
  const y = Math.round(shape.y * PPTX_SLIDE_CY);
  const cx = Math.max(1, Math.round(shape.width * PPTX_SLIDE_CX));
  const cy = Math.max(1, Math.round(shape.height * PPTX_SLIDE_CY));
  const name = shape.name || shape.placeholder || (shape.kind === "image" ? "Picture" : "TextBox");
  const rot = shape.rotation ? ` rot="${Math.round(shape.rotation * 60000)}"` : "";
  const xfrm = `<a:xfrm${rot}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
  const geometry = `<a:prstGeom prst="${xmlEscape(shape.geometry || "rect", true)}"><a:avLst/></a:prstGeom>`;
  const lineAttrs = shape.strokeWidth !== undefined ? ` w="${Math.round(shape.strokeWidth * 12700)}"` : "";
  const lineInner = shape.stroke === "none" ? "<a:noFill/>" : shape.stroke ? `<a:solidFill><a:srgbClr val="${hex(shape.stroke) ?? "000000"}"/></a:solidFill>` : "";
  const line = lineInner ? `<a:ln${lineAttrs}>${lineInner}</a:ln>` : "";
  const fillXml = shape.fill === "none" ? "<a:noFill/>" : shape.fill ? `<a:solidFill><a:srgbClr val="${hex(shape.fill) ?? "000000"}"/></a:solidFill>` : "";
  if (shape.kind === "image" && shape.image?.dataBase64) {
    const bytes = base64ToBytes(shape.image.dataBase64);
    if (bytes) {
      const { ext, mime } = pptxImageExt(shape.image);
      const mediaName = `image${ctx.slideIndex}-${ctx.media.length + 1}.${ext}`;
      ctx.media.push({ name: mediaName, data: bytes, mime, ext });
      const rid = `rId${ctx.nextRel++}`;
      ctx.rels.push(`<Relationship Id="${rid}" Type="${R_NS}/image" Target="../media/${mediaName}"/>`);
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEscape(name, true)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm}${geometry}${line}</p:spPr></p:pic>`;
    }
  }
  if (shape.kind === "image" && shape.image?.href) {
    const rid = `rId${ctx.nextRel++}`;
    ctx.rels.push(`<Relationship Id="${rid}" Type="${R_NS}/image" Target="${xmlEscape(shape.image.href, true)}" TargetMode="External"/>`);
    return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEscape(name, true)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:link="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm}${geometry}${line}</p:spPr></p:pic>`;
  }
  const phType = pptxPlaceholderType(shape, layout);
  const ph = phType ? `<p:ph type="${phType}"/>` : "";
  const txBox = phType || shape.kind !== "text-box" ? "" : ' txBox="1"';
  const text = shape.text ?? "";
  const paragraphs = text
    .split("\n")
    .map((line) => {
      const pPrAlign =
        shape.align === "center" ? "ctr" : shape.align === "right" ? "r" : shape.align === "justify" ? "just" : "l";
      return `<a:p><a:pPr algn="${pPrAlign}"/><a:r>${pptxTextStyleXml(shape)}<a:t>${xmlEscape(line)}</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>`;
    })
    .join("");
  const anchor = shape.verticalAlign === "middle" ? ' anchor="ctr"' : shape.verticalAlign === "bottom" ? ' anchor="b"' : shape.verticalAlign === "top" ? ' anchor="t"' : "";
  const includeTextBody = Boolean(phType) || shape.kind === "text-box" || text.length > 0;
  const txBody = includeTextBody ? `<p:txBody><a:bodyPr wrap="square"${anchor}/><a:lstStyle/>${paragraphs || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody>` : "";
  const spPr = `<p:spPr>${xfrm}${geometry}${fillXml}${line}</p:spPr>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name, true)}"/><p:cNvSpPr${txBox}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>${spPr}${txBody}</p:sp>`;
}

function pptxSlideXml(slide: Slide, ctx?: PptxExportContext): string {
  const layout: SlideLayout = slide.layout ?? "title-content";
  const shapes: string[] = [];
  if (Array.isArray(slide.shapes) && ctx) {
    const usedIds = new Set<number>([1]);
    slide.shapes.forEach((shape, index) => {
      const match = /(?:^|-)(\d+)$/.exec(shape.id);
      let shapeId = match ? Number(match[1]) : index + 2;
      if (!Number.isInteger(shapeId) || shapeId < 2 || usedIds.has(shapeId)) {
        shapeId = index + 2;
        while (usedIds.has(shapeId)) shapeId++;
      }
      usedIds.add(shapeId);
      shapes.push(pptxShapeElementXml(shape, shapeId, layout, ctx));
    });
  } else {
    const titleY = layout === "title" || layout === "section" ? 2286000 : 457200;
    const bodyY = layout === "title" || layout === "section" ? 3810000 : 1905000;
    const titleH = layout === "title" || layout === "section" ? 1371600 : 1143000;
    const bodyH = PPTX_SLIDE_CY - bodyY - 457200;
    if (slide.title) shapes.push(pptxShapeXml(2, "Title", layout === "title" ? "ctrTitle" : "title", 685800, titleY, PPTX_SLIDE_CX - 1371600, titleH, slide.title, true, layout === "title" ? 40 : 32));
    if (slide.body) shapes.push(pptxShapeXml(3, "Body", layout === "title" ? "subTitle" : "body", 685800, bodyY, PPTX_SLIDE_CX - 1371600, Math.max(457200, bodyH), slide.body, false, 20));
    if (shapes.length === 0) shapes.push(pptxShapeXml(2, "Content", undefined, 685800, 914400, PPTX_SLIDE_CX - 1371600, PPTX_SLIDE_CY - 1828800, ""));
  }
  const bgColor = hex(slide.background);
  const bg = bgColor ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` : "";
  return `${XML_HEADER}<p:sld xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld>${bg}<p:spTree>${pptxGroupXml()}${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function pptxNotesXml(notes: string): string {
  return `${XML_HEADER}<p:notes xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree>${pptxGroupXml()}${pptxShapeXml(2, "Notes", "body", 685800, 685800, PPTX_SLIDE_CX - 1371600, PPTX_SLIDE_CY - 1371600, notes)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

function pptxThemeXml(): string {
  const accent = ["4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"];
  return `${XML_HEADER}<a:theme xmlns:a="${A_NS}" name="TheFreeOffice"><a:themeElements><a:clrScheme name="TheFreeOffice"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>${accent.map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join("")}<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="TheFreeOffice"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="TheFreeOffice"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="60000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="60000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function pptxMasterXml(): string {
  return `${XML_HEADER}<p:sldMaster xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${pptxGroupXml()}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
}

function pptxLayoutXml(): string {
  return `${XML_HEADER}<p:sldLayout xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${pptxGroupXml()}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function pptxNotesMasterXml(): string {
  return `${XML_HEADER}<p:notesMaster xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree>${pptxGroupXml()}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
}

export function exportPptx(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const slides = doc.impress?.slides?.length ? doc.impress.slides : [{ id: newId("s"), title, body: "", notes: "" } as Slide];
  const files: { name: string; data: string | Uint8Array }[] = [];
  const overrides: string[] = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>',
    '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>',
    '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
  ];
  const presRels: string[] = [
    `<Relationship Id="rId1" Type="${R_NS}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`
  ];
  const sldIds: string[] = [];
  let nextRel = 2;
  const hasNotes = slides.some((slide) => Boolean(slide.notes));
  const mediaDefaults = new Map<string, string>();
  const mediaFiles: Array<{ name: string; data: Uint8Array }> = [];
  slides.forEach((slide, index) => {
    const slideRelId = `rId${nextRel++}`;
    presRels.push(`<Relationship Id="${slideRelId}" Type="${R_NS}/slide" Target="slides/slide${index + 1}.xml"/>`);
    sldIds.push(`<p:sldId id="${256 + index}" r:id="${slideRelId}"/>`);
    overrides.push(`<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    const slideCtx: PptxExportContext = {
      slideIndex: index + 1,
      rels: [`<Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`],
      nextRel: 2,
      media: []
    };
    files.push({ name: `ppt/slides/slide${index + 1}.xml`, data: pptxSlideXml(slide, slideCtx) });
    if (slide.notes) {
      const notesRelId = `rId${slideCtx.nextRel++}`;
      slideCtx.rels.push(`<Relationship Id="${notesRelId}" Type="${R_NS}/notesSlide" Target="../notesSlides/notesSlide${index + 1}.xml"/>`);
      overrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`);
      files.push({ name: `ppt/notesSlides/notesSlide${index + 1}.xml`, data: pptxNotesXml(slide.notes) });
      files.push({
        name: `ppt/notesSlides/_rels/notesSlide${index + 1}.xml.rels`,
        data: `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/notesMaster" Target="../notesMasters/notesMaster1.xml"/><Relationship Id="rId2" Type="${R_NS}/slide" Target="../slides/slide${index + 1}.xml"/></Relationships>`
      });
    }
    for (const media of slideCtx.media) {
      mediaFiles.push({ name: `ppt/media/${media.name}`, data: media.data });
      mediaDefaults.set(media.ext, media.mime);
    }
    files.push({
      name: `ppt/slides/_rels/slide${index + 1}.xml.rels`,
      data: `${XML_HEADER}<Relationships xmlns="${REL_NS}">${slideCtx.rels.join("")}</Relationships>`
    });
  });
  if (hasNotes) {
    overrides.push('<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>');
    files.push({ name: "ppt/notesMasters/notesMaster1.xml", data: pptxNotesMasterXml() });
    files.push({
      name: "ppt/notesMasters/_rels/notesMaster1.xml.rels",
      data: `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/theme" Target="../theme/theme1.xml"/></Relationships>`
    });
    presRels.push(`<Relationship Id="rIdNotesMaster" Type="${R_NS}/notesMaster" Target="notesMasters/notesMaster1.xml"/>`);
  }
  presRels.push(`<Relationship Id="rIdPresProps" Type="${R_NS}/presProps" Target="presProps.xml"/>`);
  presRels.push(`<Relationship Id="rIdViewProps" Type="${R_NS}/viewProps" Target="viewProps.xml"/>`);
  presRels.push(`<Relationship Id="rIdTableStyles" Type="${R_NS}/tableStyles" Target="tableStyles.xml"/>`);

  const presentationXml = `${XML_HEADER}<p:presentation xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotesMaster"/></p:notesMasterIdLst>' : ""}<p:sldIdLst>${sldIds.join("")}</p:sldIdLst><p:sldSz cx="${PPTX_SLIDE_CX}" cy="${PPTX_SLIDE_CY}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  const contentTypes = `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...mediaDefaults.entries()].map(([ext, mime]) => `<Default Extension="${ext}" ContentType="${mime}"/>`).join("")}${overrides.join("")}</Types>`;
  files.push(...mediaFiles);
  files.push(
    { name: "ppt/presentation.xml", data: presentationXml },
    { name: "ppt/_rels/presentation.xml.rels", data: `${XML_HEADER}<Relationships xmlns="${REL_NS}">${presRels.join("")}</Relationships>` },
    { name: "ppt/slideMasters/slideMaster1.xml", data: pptxMasterXml() },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R_NS}/theme" Target="../theme/theme1.xml"/></Relationships>` },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: pptxLayoutXml() },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>` },
    { name: "ppt/theme/theme1.xml", data: pptxThemeXml() },
    { name: "ppt/presProps.xml", data: `${XML_HEADER}<p:presentationPr xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"/>` },
    { name: "ppt/viewProps.xml", data: `${XML_HEADER}<p:viewPr xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"/>` },
    { name: "ppt/tableStyles.xml", data: `${XML_HEADER}<a:tblStyleLst xmlns:a="${A_NS}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` },
    { name: "docProps/core.xml", data: corePropsXml(title) },
    { name: "docProps/app.xml", data: appPropsXml() }
  );
  return createZip([{ name: "[Content_Types].xml", data: contentTypes }, { name: "_rels/.rels", data: rootRelsXml("ppt/presentation.xml") }, ...files]);
}

/* ========================================================================== */
/* PPTX -> Impress                                                             */
/* ========================================================================== */

function pptxShapeText(shape: XmlNode): string {
  const txBody = firstChild(shape, "txBody");
  if (!txBody) return "";
  return childrenOf(txBody, "p")
    .map((p) => descendants(p, "t").map((t) => t.text).join(""))
    .join("\n");
}

interface PptxImportContext {
  slideCx: number;
  slideCy: number;
  entries: Map<string, ZipEntry>;
  slidePath: string;
  rels: Map<string, { target: string; type: string }>;
}

interface PptxImportTransform {
  ox: number;
  oy: number;
  sx: number;
  sy: number;
}

interface PptxEmuBox {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

interface PptxXfrmInfo {
  off?: { x: number; y: number };
  ext?: { cx: number; cy: number };
  chOff?: { x: number; y: number };
  chExt?: { cx: number; cy: number };
  rot?: number;
}

function pptxNum(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function pptxXfrm(node: XmlNode | undefined): PptxXfrmInfo | undefined {
  if (!node) return undefined;
  const offNode = firstChild(node, "off");
  const extNode = firstChild(node, "ext");
  const chOffNode = firstChild(node, "chOff");
  const chExtNode = firstChild(node, "chExt");
  const rotAttr = pptxNum(attrOf(node, "rot"));
  const info: PptxXfrmInfo = {};
  if (offNode) info.off = { x: pptxNum(attrOf(offNode, "x")) ?? 0, y: pptxNum(attrOf(offNode, "y")) ?? 0 };
  if (extNode) info.ext = { cx: pptxNum(attrOf(extNode, "cx")) ?? 0, cy: pptxNum(attrOf(extNode, "cy")) ?? 0 };
  if (chOffNode) info.chOff = { x: pptxNum(attrOf(chOffNode, "x")) ?? 0, y: pptxNum(attrOf(chOffNode, "y")) ?? 0 };
  if (chExtNode) info.chExt = { cx: pptxNum(attrOf(chExtNode, "cx")) ?? 0, cy: pptxNum(attrOf(chExtNode, "cy")) ?? 0 };
  if (rotAttr !== undefined) info.rot = rotAttr / 60000;
  return info;
}

function pptxXfrmOf(element: XmlNode): PptxXfrmInfo | undefined {
  const local = element.local;
  if (local === "graphicFrame") return pptxXfrm(firstChild(element, "xfrm"));
  if (local === "grpSp") return pptxXfrm(firstChild(firstChild(element, "grpSpPr"), "xfrm"));
  if (local === "pic") return pptxXfrm(firstChild(firstChild(element, "spPr"), "xfrm"));
  return pptxXfrm(firstChild(firstChild(element, "spPr"), "xfrm")) ?? pptxXfrm(firstChild(firstChild(element, "cxnSpPr"), "xfrm"));
}

function pptxShapeFill(container: XmlNode | undefined): string | undefined {
  if (!container) return undefined;
  if (firstChild(container, "noFill")) return "none";
  const solid = firstChild(container, "solidFill");
  if (!solid) return undefined;
  const srgb = firstDescendant(solid, "srgbClr");
  const value = hex(attrOf(srgb, "val"));
  return value ? `#${value.toLowerCase()}` : undefined;
}

function pptxPlaceholderOf(ph: XmlNode | undefined, name: string): SlidePlaceholder | undefined {
  const type = (attrOf(ph, "type") ?? "").toLowerCase();
  if (type === "title" || type === "ctrtitle") return "title";
  if (type === "subtitle") return "subtitle";
  if (type === "body" || type === "obj" || type === "tbl" || type === "chart" || type === "dgm" || type === "media" || type === "pic" || type === "clipArt") return "body";
  if (type) return "other";
  if (/^title$/i.test(name)) return "title";
  if (/^subtitle$/i.test(name)) return "subtitle";
  if (/^body$/i.test(name)) return "body";
  return undefined;
}

function pptxTextStyleOf(txBody: XmlNode | undefined): Pick<SlideShape, "fontSize" | "bold" | "italic" | "underline" | "color" | "align" | "verticalAlign"> {
  const style: Pick<SlideShape, "fontSize" | "bold" | "italic" | "underline" | "color" | "align" | "verticalAlign"> = {};
  if (!txBody) return style;
  const pPr = firstDescendant(txBody, "pPr");
  const algn = (attrOf(pPr, "algn") ?? "").toLowerCase();
  if (algn === "ctr" || algn === "r" || algn === "just" || algn === "dist") style.align = algn === "r" ? "right" : algn === "just" || algn === "dist" ? "justify" : "center";
  const bodyPr = firstChild(txBody, "bodyPr");
  const anchor = (attrOf(bodyPr, "anchor") ?? "").toLowerCase();
  if (anchor === "ctr") style.verticalAlign = "middle";
  else if (anchor === "b") style.verticalAlign = "bottom";
  else if (anchor === "t") style.verticalAlign = "top";
  const rPr = firstDescendant(txBody, "rPr") ?? firstDescendant(txBody, "defRPr");
  if (!rPr) return style;
  const sz = pptxNum(attrOf(rPr, "sz"));
  if (sz && sz >= 400) style.fontSize = Math.min(400, sz / 100);
  const bold = attrOf(rPr, "b");
  if (bold !== undefined) style.bold = docxBoolAttr(bold);
  const italic = attrOf(rPr, "i");
  if (italic !== undefined) style.italic = docxBoolAttr(italic);
  const underline = attrOf(rPr, "u");
  if (underline !== undefined) style.underline = underline.toLowerCase() !== "none";
  const color = pptxShapeFill(rPr);
  if (color && color !== "none") style.color = color;
  return style;
}

function pptxNormalizeBox(box: PptxEmuBox, ctx: PptxImportContext, fallback?: PptxEmuBox): { x: number; y: number; width: number; height: number } {
  const source = box.cx > 0 || box.cy > 0 ? box : (fallback ?? box);
  const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
  return {
    x: round(Math.max(0, Math.min(1, source.x / ctx.slideCx))),
    y: round(Math.max(0, Math.min(1, source.y / ctx.slideCy))),
    width: round(Math.max(0.005, Math.min(1, Math.abs(source.cx) / ctx.slideCx))),
    height: round(Math.max(0.005, Math.min(1, Math.abs(source.cy) / ctx.slideCy)))
  };
}

function pptxMapBox(box: PptxEmuBox, transform: PptxImportTransform): PptxEmuBox {
  return {
    x: transform.ox + box.x * transform.sx,
    y: transform.oy + box.y * transform.sy,
    cx: box.cx * transform.sx,
    cy: box.cy * transform.sy
  };
}

function pptxImageOf(element: XmlNode, ctx: PptxImportContext): SlideImage | undefined {
  const blip = firstDescendant(element, "blip");
  if (!blip) return undefined;
  const embed = attrOf(blip, "embed") ?? attrOf(blip, "link");
  const rel = embed ? ctx.rels.get(embed) : undefined;
  if (!rel) return undefined;
  const target = rel.target;
  const image: SlideImage = { href: target };
  if (/^https?:/i.test(target)) {
    image.href = target;
    return image;
  }
  const partPath = resolveRelationshipTarget(ctx.slidePath, target);
  const entry = ctx.entries.get(partPath);
  const baseName = partPath.split("/").pop();
  if (baseName) image.name = baseName;
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(baseName ?? target);
  const mime = extMatch ? PPTX_IMAGE_MIME_BY_EXT[extMatch[1]!.toLowerCase()] : undefined;
  if (mime) image.mime = mime;
  if (entry && entry.data.length > 0) image.dataBase64 = bytesToBase64(entry.data);
  return image;
}

function parsePptxSlide(xml: string, ctx: PptxImportContext): {
  title: string;
  body: string;
  background?: string;
  layout?: SlideLayout;
  shapes: SlideShape[];
} {
  const root = parseXml(xml);
  const rootNamespaces: Record<string, string> = {};
  for (const [key, value] of Object.entries(root.attrs)) {
    if (key === "xmlns" || key.startsWith("xmlns:")) rootNamespaces[key] = value;
  }
  const shapes: SlideShape[] = [];
  const usedIds = new Set<string>();
  const bgClr = firstDescendant(firstChild(firstChild(root, "cSld"), "bg"), "srgbClr");
  const backgroundHex = hex(attrOf(bgClr, "val"));
  const spTree = firstDescendant(root, "spTree");

  const collect = (container: XmlNode | undefined, transform: PptxImportTransform) => {
    if (!container) return;
    for (const element of container.children) {
      const local = element.local;
      if (local === "nvGrpSpPr" || local === "grpSpPr") continue;
      if (local === "grpSp") {
        const info = pptxXfrmOf(element);
        let next = transform;
        if (info?.off && info.ext) {
          const chOffX = info.chOff?.x ?? 0;
          const chOffY = info.chOff?.y ?? 0;
          const chCx = info.chExt?.cx ?? 0;
          const chCy = info.chExt?.cy ?? 0;
          const sx = chCx > 0 && info.ext.cx > 0 ? info.ext.cx / chCx : 1;
          const sy = chCy > 0 && info.ext.cy > 0 ? info.ext.cy / chCy : 1;
          next = {
            ox: transform.ox + transform.sx * info.off.x - transform.sx * sx * chOffX,
            oy: transform.oy + transform.sy * info.off.y - transform.sy * sy * chOffY,
            sx: transform.sx * sx,
            sy: transform.sy * sy
          };
        }
        collect(element, next);
        continue;
      }
      if (!["sp", "pic", "graphicFrame", "cxnSp"].includes(local)) {
        if (local === "extLst") continue;
        continue;
      }
      const nvLocal = local === "sp" ? "nvSpPr" : local === "pic" ? "nvPicPr" : local === "graphicFrame" ? "nvGraphicFramePr" : "nvCxnSpPr";
      const nv = firstChild(element, nvLocal);
      const cNvPr = firstDescendant(nv, "cNvPr");
      const name = attrOf(cNvPr, "name") ?? (local === "pic" ? "Picture" : local === "graphicFrame" ? "Object" : "Shape");
      const rawId = attrOf(cNvPr, "id");
      const baseId = rawId && /^\d+$/.test(rawId) ? `shape-${rawId}` : `shape-${shapes.length + 1}`;
      let shapeId = baseId;
      let dup = 2;
      while (usedIds.has(shapeId)) shapeId = `${baseId}-${dup++}`;
      usedIds.add(shapeId);
      const ph = firstDescendant(nv, "ph");
      const placeholder = pptxPlaceholderOf(ph, name);
      const xfrmInfo = pptxXfrmOf(element);
      let box: PptxEmuBox | undefined;
      if (xfrmInfo?.off && xfrmInfo.ext) {
        box = pptxMapBox({ x: xfrmInfo.off.x, y: xfrmInfo.off.y, cx: xfrmInfo.ext.cx, cy: xfrmInfo.ext.cy }, transform);
      }
      const layoutGuess = placeholder === "title" ? "title" : "title-content";
      const fallbackNorm = defaultShapeBox(layoutGuess, placeholder);
      const fallbackEmu: PptxEmuBox = {
        x: fallbackNorm.x * ctx.slideCx,
        y: fallbackNorm.y * ctx.slideCy,
        cx: fallbackNorm.width * ctx.slideCx,
        cy: fallbackNorm.height * ctx.slideCy
      };
      const normBox = box ? pptxNormalizeBox(box, ctx, fallbackEmu) : pptxNormalizeBox(fallbackEmu, ctx);
      const shape: SlideShape = {
        id: shapeId,
        kind: "unknown",
        name,
        ...(placeholder ? { placeholder } : {}),
        ...normBox
      };
      if (xfrmInfo?.rot) shape.rotation = Math.max(-360, Math.min(360, Math.round(xfrmInfo.rot * 1000) / 1000));

      if (local === "graphicFrame") {
        shape.kind = "unknown";
        // Carry namespace declarations with the fragment so rawXml remains
        // self-contained when re-exported under our fixed slide root prefixes.
        const serialized = serializeXml({ ...element, attrs: { ...rootNamespaces, ...element.attrs } });
        if (serialized.length <= 65_000) shape.rawXml = serialized;
        const tableText = descendants(element, "t").map((t) => t.text).join("");
        if (tableText) shape.text = tableText;
        shapes.push(shape);
        continue;
      }

      const spPr = firstChild(element, "spPr");
      if (local === "pic") {
        shape.kind = "image";
        const image = pptxImageOf(element, ctx);
        if (image) shape.image = image;
        const geometry = attrOf(firstDescendant(spPr, "prstGeom"), "prst");
        if (geometry) shape.geometry = geometry;
        shapes.push(shape);
        continue;
      }

      const prstGeom = attrOf(firstDescendant(spPr, "prstGeom"), "prst");
      if (prstGeom) shape.geometry = prstGeom.slice(0, 64);
      else if (firstDescendant(spPr, "custGeom")) shape.geometry = "custom";
      const fill = pptxShapeFill(spPr);
      if (fill !== undefined) shape.fill = fill;
      const ln = firstChild(spPr, "ln");
      if (ln) {
        const stroke = pptxShapeFill(ln);
        if (stroke !== undefined) shape.stroke = stroke;
        const widthEmu = pptxNum(attrOf(ln, "w"));
        if (widthEmu !== undefined && widthEmu >= 0) shape.strokeWidth = Math.min(100, widthEmu / 12700);
      }
      const txBody = firstChild(element, "txBody");
      const text = local === "sp" || local === "cxnSp" ? pptxShapeText(element) : "";
      if (text) shape.text = text.slice(0, 100_000);
      Object.assign(shape, pptxTextStyleOf(txBody));
      const txBoxAttr = attrOf(firstChild(nv, "cNvSpPr"), "txBox");
      const isTextBox = (txBoxAttr !== undefined && docxBoolAttr(txBoxAttr)) || placeholder === "title" || placeholder === "subtitle" || placeholder === "body";
      if (local === "cxnSp") shape.kind = "shape";
      else if (isTextBox) shape.kind = "text-box";
      else shape.kind = "shape";
      shapes.push(shape);
    }
  };

  collect(spTree, { ox: 0, oy: 0, sx: 1, sy: 1 });

  const titleShape = shapes.find((shape) => shape.placeholder === "title" && (shape.text ?? "").length > 0);
  const title = titleShape?.text ?? "";
  const body = shapes
    .filter((shape) => shape !== titleShape && (shape.text ?? "").length > 0)
    .map((shape) => shape.text ?? "")
    .join("\n");
  const background = backgroundHex ? `#${backgroundHex.toLowerCase()}` : undefined;
  const layout: SlideLayout = title && body ? "title-content" : title ? "title" : "blank";
  return { title, body, ...(background ? { background } : {}), layout, shapes };
}

export async function importPptx(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const presEntry = entries.get("ppt/presentation.xml") ?? [...entries.values()].find((e) => /presentation\.xml$/i.test(e.name));
  if (!presEntry) throw new TfoError("E_IMPORT_FAILED", "PPTX package is missing ppt/presentation.xml");
  const root = parseXml(zipText(entries, presEntry.name) ?? "");
  const relsPath = presEntry.name.replace(/presentation\.xml$/i, "_rels/presentation.xml.rels");
  const rels = readRels(zipText(entries, relsPath));
  const sldSz = descendants(root, "sldSz")[0];
  const slideCx = pptxNum(attrOf(sldSz, "cx")) || PPTX_SLIDE_CX;
  const slideCy = pptxNum(attrOf(sldSz, "cy")) || PPTX_SLIDE_CY;
  const slideIds = descendants(root, "sldId");
  const slides: Slide[] = [];
  for (const sld of slideIds) {
    const rid = sld.attrs["r:id"] ?? Object.entries(sld.attrs).find(([key]) => key.endsWith(":id"))?.[1];
    const rel = rid ? rels.get(rid) : undefined;
    if (!rel) continue;
    const slidePath = resolveRelationshipTarget(presEntry.name, rel.target);
    const slideXml = zipText(entries, slidePath);
    if (!slideXml) continue;
    const slideRelsPath = slidePath.replace(/([^/]+)$/, "_rels/$1.rels");
    const slideRels = readRels(zipText(entries, slideRelsPath));
    const parsed = parsePptxSlide(slideXml, {
      slideCx,
      slideCy,
      entries,
      slidePath,
      rels: slideRels
    });
    let notes = "";
    for (const [, srel] of slideRels) {
      if (!/notesSlide$/i.test(srel.type)) continue;
      const notesPath = resolveRelationshipTarget(slidePath, srel.target);
      const notesXml = zipText(entries, notesPath);
      if (!notesXml) continue;
      try {
        const notesRoot = parseXml(notesXml);
        const noteShapes = childrenOf(firstDescendant(notesRoot, "spTree"), "sp");
        const parts: string[] = [];
        for (const sp of noteShapes) {
          const ph = firstDescendant(firstChild(sp, "nvSpPr"), "ph");
          if (attrOf(ph, "type") === "body") parts.push(pptxShapeText(sp));
        }
        notes = parts.filter(Boolean).join("\n");
      } catch {
        /* ignore malformed notes */
      }
    }
    const slide: Slide = {
      id: newId("s"),
      title: parsed.title,
      body: parsed.body,
      ...(notes ? { notes } : {}),
      ...(parsed.layout ? { layout: parsed.layout } : {}),
      ...(parsed.background ? { background: parsed.background } : {}),
      ...(parsed.shapes.length > 0 ? { shapes: parsed.shapes } : {})
    };
    // Keep title/body projections identical to what syncSlideProjection derives.
    syncSlideProjection(slide);
    slides.push(slide);
  }
  if (slides.length === 0) slides.push({ id: newId("s"), title: titleFallback, body: "", notes: "" });
  let title = titleFallback;
  const core = zipText(entries, "docProps/core.xml");
  if (core) {
    try {
      const text = textOf(firstDescendant(parseXml(core), "title")).trim();
      if (text) title = text;
    } catch {
      /* ignore */
    }
  }
  return { kind: "impress", title, impress: { slides } };
}

/** Read a zipped Office package and dispatch by root/mimetype content. */
export async function importOoxmlPackage(entries: Map<string, ZipEntry>, fileName: string, warnings?: FormatWarning[]): Promise<DocData> {
  const lower = fileName.toLowerCase();
  const titleFallback = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Untitled";
  if (entries.has("word/document.xml") || lower.endsWith(".docx")) return importDocx(entries, titleFallback, warnings);
  if (entries.has("xl/workbook.xml") || lower.endsWith(".xlsx")) return importXlsx(entries, titleFallback);
  if (entries.has("ppt/presentation.xml") || lower.endsWith(".pptx")) return importPptx(entries, titleFallback);
  throw new TfoError("E_IMPORT_FAILED", "Unrecognized Office Open XML package");
}

// Re-exported for the public office-formats facade.
export async function readOfficeZip(data: Uint8Array): Promise<Map<string, ZipEntry>> {
  return readZip(data);
}
