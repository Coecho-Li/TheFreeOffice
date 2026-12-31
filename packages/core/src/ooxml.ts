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
  Slide,
  SlideLayout,
  TextAlign,
  WriterBlock,
  WriterPageSetup
} from "./types.ts";
import { TfoError } from "./types.ts";
import { newId } from "./document.ts";
import { CalcError, cellRef, evaluateCellValue, parseCellRef } from "./calc.ts";
import { createZip, readZip, resolveRelationshipTarget, zipText, type ZipEntry } from "./zip.ts";
import { attrOf, childrenOf, descendants, firstChild, firstDescendant, parseXml, textOf, xmlEscape, type XmlNode } from "./xml.ts";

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

function docxPageXml(page: WriterPageSetup, hasHeader: boolean, hasFooter: boolean): string {
  const baseW = page.size === "letter" ? 12240 : 11906;
  const baseH = page.size === "letter" ? 15840 : 16838;
  const landscape = page.orientation === "landscape";
  const w = landscape ? baseH : baseW;
  const h = landscape ? baseW : baseH;
  const margin = Math.round(clampNumber(page.margin, 5, 40) * 56.6929);
  const headerRef = hasHeader ? '<w:headerReference w:type="default" r:id="rIdHeader1"/>' : "";
  const footerRef = hasFooter ? '<w:footerReference w:type="default" r:id="rIdFooter1"/>' : "";
  return `<w:sectPr>${headerRef}${footerRef}<w:pgSz w:w="${w}" w:h="${h}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
}

export function exportDocx(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const page: WriterPageSetup = doc.writer?.page ?? { size: "a4", orientation: "portrait", margin: 20, header: "", footer: "" };
  const blocks = doc.writer?.blocks ?? [];
  const bodyXml = blocks.length > 0 ? blocks.map((b) => (b.type === "table" ? docxTable(b) : docxParagraph(b))).join("") : "<w:p/>";
  const hasHeader = Boolean(page.header);
  const hasFooter = Boolean(page.footer);
  const documentXml =
    `${XML_HEADER}<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${bodyXml}${docxPageXml(page, hasHeader, hasFooter)}</w:body></w:document>`;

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
  if (hasHeader) {
    docRels.push(`<Relationship Id="rIdHeader1" Type="${R_NS}/header" Target="header1.xml"/>`);
    overrides.push('<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
    files.push({
      name: "word/header1.xml",
      data: `${XML_HEADER}<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t xml:space="preserve">${xmlEscape(page.header)}</w:t></w:r></w:p></w:hdr>`
    });
  }
  if (hasFooter) {
    docRels.push(`<Relationship Id="rIdFooter1" Type="${R_NS}/footer" Target="footer1.xml"/>`);
    overrides.push('<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
    files.push({
      name: "word/footer1.xml",
      data: `${XML_HEADER}<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t xml:space="preserve">${xmlEscape(page.footer)}</w:t></w:r></w:p></w:ftr>`
    });
  }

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

function parseDocxPage(body: XmlNode): WriterPageSetup | undefined {
  const sectPr = firstDescendant(body, "sectPr");
  if (!sectPr) return undefined;
  const pgSz = firstChild(sectPr, "pgSz");
  if (!pgSz) return undefined;
  const w = Number(attrOf(pgSz, "w") ?? 11906);
  const h = Number(attrOf(pgSz, "h") ?? 16838);
  const orient = attrOf(pgSz, "orient");
  const landscape = orient === "landscape" || w > h;
  const longSide = Math.max(w, h);
  const size: WriterPageSetup["size"] = Math.abs(longSide - 15840) < 200 ? "letter" : "a4";
  const pgMar = firstChild(sectPr, "pgMar");
  const top = Number(attrOf(pgMar, "top") ?? 1134);
  const margin = clampNumber(Math.round((Number.isFinite(top) && top > 0 ? top : 1134) / 56.6929), 5, 40);
  return { size, orientation: landscape ? "landscape" : "portrait", margin, header: "", footer: "" };
}

export async function importDocx(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const documentEntry = entries.get("word/document.xml") ?? [...entries.values()].find((e) => /\/document\.xml$/i.test(e.name));
  if (!documentEntry) throw new TfoError("E_IMPORT_FAILED", "DOCX package is missing word/document.xml");
  const root = parseXml(zipText(entries, documentEntry.name) ?? "");
  const body = firstDescendant(root, "body");
  if (!body) throw new TfoError("E_IMPORT_FAILED", "DOCX document has no body");
  const rels = readRels(zipText(entries, "word/_rels/document.xml.rels"));
  const numbering = parseDocxNumbering(zipText(entries, "word/numbering.xml"));
  const styleMap = parseDocxStyles(zipText(entries, "word/styles.xml"));
  const blocks: WriterBlock[] = [];
  for (const child of body.children) {
    if (child.local === "p") {
      const block = parseDocxParagraph(child, numbering, styleMap);
      if (block) blocks.push(block);
    } else if (child.local === "tbl") {
      blocks.push(parseDocxTable(child));
    }
  }
  if (blocks.length === 0) blocks.push({ id: newId("b"), type: "paragraph", text: "" });

  const page = parseDocxPage(body);
  if (page) {
    const sectPr = firstDescendant(body, "sectPr");
    const headerRef = firstChild(sectPr, "headerReference");
    const footerRef = firstChild(sectPr, "footerReference");
    const resolveRef = (ref: XmlNode | undefined): string => {
      const rid = attrOf(ref, "id");
      if (!rid) return "";
      const rel = rels.get(rid);
      if (!rel) return "";
      const path = resolveRelationshipTarget("word/document.xml", rel.target);
      const xml = zipText(entries, path);
      if (!xml) return "";
      try {
        const p = parseXml(xml);
        return descendants(p, "t").map((t) => t.text).join("");
      } catch {
        return "";
      }
    };
    page.header = resolveRef(headerRef);
    page.footer = resolveRef(footerRef);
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
  return { kind: "writer", title, writer: { blocks, ...(page ? { page } : {}) } };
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
      const type = attrOf(cellNode, "t") ?? "";
      const formula = firstChild(cellNode, "f");
      let value = "";
      if (formula) {
        const fText = textOf(formula).trim();
        if (fText) value = `=${fText}`;
      }
      if (!formula || value === "") {
        const vText = textOf(firstChild(cellNode, "v"));
        if (type === "s") value = shared[Number(vText)] ?? "";
        else if (type === "inlineStr") value = descendants(firstChild(cellNode, "is"), "t").map((t) => t.text).join("");
        else if (type === "b") value = vText.trim() === "1" ? "TRUE" : "FALSE";
        else value = vText;
      }
      const styleIndex = Number(attrOf(cellNode, "s") ?? 0);
      const style = styles[styleIndex];
      if (value !== "") {
        cells[`${cellRow},${col}`] = value;
        maxRowSeen = Math.max(maxRowSeen, cellRow);
        maxColSeen = Math.max(maxColSeen, col);
      }
      if (style && Object.keys(style).length > 0) cellStyles[`${cellRow},${col}`] = { ...style };
    }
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

function pptxSlideXml(slide: Slide): string {
  const layout: SlideLayout = slide.layout ?? "title-content";
  const shapes: string[] = [];
  const titleY = layout === "title" || layout === "section" ? 2286000 : 457200;
  const bodyY = layout === "title" || layout === "section" ? 3810000 : 1905000;
  const titleH = layout === "title" || layout === "section" ? 1371600 : 1143000;
  const bodyH = PPTX_SLIDE_CY - bodyY - 457200;
  if (slide.title) shapes.push(pptxShapeXml(2, "Title", layout === "title" ? "ctrTitle" : "title", 685800, titleY, PPTX_SLIDE_CX - 1371600, titleH, slide.title, true, layout === "title" ? 40 : 32));
  if (slide.body) shapes.push(pptxShapeXml(3, "Body", layout === "title" ? "subTitle" : "body", 685800, bodyY, PPTX_SLIDE_CX - 1371600, Math.max(457200, bodyH), slide.body, false, 20));
  if (shapes.length === 0) shapes.push(pptxShapeXml(2, "Content", undefined, 685800, 914400, PPTX_SLIDE_CX - 1371600, PPTX_SLIDE_CY - 1828800, ""));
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
  slides.forEach((slide, index) => {
    const slideRelId = `rId${nextRel++}`;
    presRels.push(`<Relationship Id="${slideRelId}" Type="${R_NS}/slide" Target="slides/slide${index + 1}.xml"/>`);
    sldIds.push(`<p:sldId id="${256 + index}" r:id="${slideRelId}"/>`);
    overrides.push(`<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    files.push({ name: `ppt/slides/slide${index + 1}.xml`, data: pptxSlideXml(slide) });
    const slideRels = [
      `<Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
    ];
    if (slide.notes) {
      const notesRelId = `rId2`;
      slideRels.push(`<Relationship Id="${notesRelId}" Type="${R_NS}/notesSlide" Target="../notesSlides/notesSlide${index + 1}.xml"/>`);
      overrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`);
      files.push({ name: `ppt/notesSlides/notesSlide${index + 1}.xml`, data: pptxNotesXml(slide.notes) });
      files.push({
        name: `ppt/notesSlides/_rels/notesSlide${index + 1}.xml.rels`,
        data: `${XML_HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/notesMaster" Target="../notesMasters/notesMaster1.xml"/><Relationship Id="rId2" Type="${R_NS}/slide" Target="../slides/slide${index + 1}.xml"/></Relationships>`
      });
    }
    files.push({
      name: `ppt/slides/_rels/slide${index + 1}.xml.rels`,
      data: `${XML_HEADER}<Relationships xmlns="${REL_NS}">${slideRels.join("")}</Relationships>`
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
  const contentTypes = `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`;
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

function parsePptxSlide(xml: string): { title: string; body: string; background?: string; layout?: SlideLayout } {
  const root = parseXml(xml);
  let title = "";
  const bodies: string[] = [];
  const bgClr = firstDescendant(firstChild(firstChild(root, "cSld"), "bg"), "srgbClr");
  const backgroundHex = hex(attrOf(bgClr, "val"));
  const spTree = firstDescendant(root, "spTree");
  for (const sp of childrenOf(spTree, "sp")) {
    const nv = firstChild(sp, "nvSpPr");
    const ph = firstDescendant(nv, "ph");
    const phType = attrOf(ph, "type") ?? "";
    const name = attrOf(firstDescendant(nv, "cNvPr"), "name") ?? "";
    const text = pptxShapeText(sp);
    if (!text) continue;
    const isTitle = phType === "title" || phType === "ctrTitle" || /^title$/i.test(name);
    if (isTitle && !title) title = text;
    else bodies.push(text);
  }
  const background = backgroundHex ? `#${backgroundHex.toLowerCase()}` : undefined;
  const layout: SlideLayout = title && bodies.length > 0 ? "title-content" : title ? "title" : "blank";
  return { title, body: bodies.join("\n"), ...(background ? { background } : {}), layout };
}

export async function importPptx(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const presEntry = entries.get("ppt/presentation.xml") ?? [...entries.values()].find((e) => /presentation\.xml$/i.test(e.name));
  if (!presEntry) throw new TfoError("E_IMPORT_FAILED", "PPTX package is missing ppt/presentation.xml");
  const root = parseXml(zipText(entries, presEntry.name) ?? "");
  const relsPath = presEntry.name.replace(/presentation\.xml$/i, "_rels/presentation.xml.rels");
  const rels = readRels(zipText(entries, relsPath));
  const slideIds = descendants(root, "sldId");
  const slides: Slide[] = [];
  for (const sld of slideIds) {
    const rid = sld.attrs["r:id"] ?? Object.entries(sld.attrs).find(([key]) => key.endsWith(":id"))?.[1];
    const rel = rid ? rels.get(rid) : undefined;
    if (!rel) continue;
    const slidePath = resolveRelationshipTarget(presEntry.name, rel.target);
    const slideXml = zipText(entries, slidePath);
    if (!slideXml) continue;
    const parsed = parsePptxSlide(slideXml);
    let notes = "";
    const slideRelsPath = slidePath.replace(/([^/]+)$/, "_rels/$1.rels");
    const slideRels = readRels(zipText(entries, slideRelsPath));
    for (const [, srel] of slideRels) {
      if (!/notesSlide$/i.test(srel.type)) continue;
      const notesPath = resolveRelationshipTarget(slidePath, srel.target);
      const notesXml = zipText(entries, notesPath);
      if (!notesXml) continue;
      try {
        const notesRoot = parseXml(notesXml);
        const shapes = childrenOf(firstDescendant(notesRoot, "spTree"), "sp");
        const parts: string[] = [];
        for (const sp of shapes) {
          const ph = firstDescendant(firstChild(sp, "nvSpPr"), "ph");
          if (attrOf(ph, "type") === "body") parts.push(pptxShapeText(sp));
        }
        notes = parts.filter(Boolean).join("\n");
      } catch {
        /* ignore malformed notes */
      }
    }
    slides.push({
      id: newId("s"),
      title: parsed.title,
      body: parsed.body,
      ...(notes ? { notes } : {}),
      ...(parsed.layout ? { layout: parsed.layout } : {}),
      ...(parsed.background ? { background: parsed.background } : {})
    });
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
export async function importOoxmlPackage(entries: Map<string, ZipEntry>, fileName: string): Promise<DocData> {
  const lower = fileName.toLowerCase();
  const titleFallback = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Untitled";
  if (entries.has("word/document.xml") || lower.endsWith(".docx")) return importDocx(entries, titleFallback);
  if (entries.has("xl/workbook.xml") || lower.endsWith(".xlsx")) return importXlsx(entries, titleFallback);
  if (entries.has("ppt/presentation.xml") || lower.endsWith(".pptx")) return importPptx(entries, titleFallback);
  throw new TfoError("E_IMPORT_FAILED", "Unrecognized Office Open XML package");
}

// Re-exported for the public office-formats facade.
export async function readOfficeZip(data: Uint8Array): Promise<Map<string, ZipEntry>> {
  return readZip(data);
}
