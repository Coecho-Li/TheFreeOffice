/**
 * Clean-room OpenDocument (ODT / ODS / ODP) export and import.
 * Maps the semantic document model to ODF 1.2 XML packages and back.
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
import { CalcError, evaluateCellValue } from "./calc.ts";
import { createZip, readZip, zipText, type ZipEntry } from "./zip.ts";
import { attrOf, childrenOf, descendants, firstChild, firstDescendant, parseXml, textOf, xmlEscape, type XmlNode } from "./xml.ts";

const NS_OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const NS_STYLE = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
const NS_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const NS_TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const NS_DRAW = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const NS_FO = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
const NS_XLINK = "http://www.w3.org/1999/xlink";
const NS_DC = "http://purl.org/dc/elements/1.1/";
const NS_META = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const NS_NUMBER = "urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0";
const NS_SVG = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0";
const NS_PRESENTATION = "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0";
const NS_MANIFEST = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0";
const NS_TFO = "https://thefreeoffice.org/ns/0.1";

const ODF_NAMESPACES =
  `xmlns:office="${NS_OFFICE}" xmlns:style="${NS_STYLE}" xmlns:text="${NS_TEXT}" xmlns:table="${NS_TABLE}" xmlns:draw="${NS_DRAW}" xmlns:fo="${NS_FO}" xmlns:xlink="${NS_XLINK}" xmlns:dc="${NS_DC}" xmlns:meta="${NS_META}" xmlns:number="${NS_NUMBER}" xmlns:svg="${NS_SVG}" xmlns:presentation="${NS_PRESENTATION}" xmlns:tfo="${NS_TFO}"`;

const MIME = {
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation"
} as const;

function hex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const clean = value.replace(/^#/, "").trim();
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : undefined;
}

function odfLengthCm(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /(-?\d+(?:\.\d+)?)\s*(cm|mm|in|pt|pc|px)?/i.exec(value.trim());
  if (!match) return undefined;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (match[2] ?? "cm").toLowerCase();
  switch (unit) {
    case "mm":
      return n / 10;
    case "in":
      return n * 2.54;
    case "pt":
      return (n * 2.54) / 72;
    case "pc":
      return (n * 2.54) / 6;
    case "px":
      return (n * 2.54) / 96;
    default:
      return n;
  }
}

function manifestXml(mimetype: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="${NS_MANIFEST}" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
}

function metaXml(title: string, now = new Date()): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `<?xml version="1.0" encoding="UTF-8"?><office:document-meta ${ODF_NAMESPACES} office:version="1.2"><office:meta><dc:title>${xmlEscape(title)}</dc:title><dc:creator>TheFreeOffice</dc:creator><meta:initial-creator>TheFreeOffice</meta:initial-creator><meta:creation-date>${iso}</meta:creation-date><dc:date>${iso}</dc:date><meta:generator>TheFreeOffice</meta:generator></office:meta></office:document-meta>`;
}

function odfPackage(mimetype: string, title: string, contentXml: string, stylesXml: string): Uint8Array {
  return createZip([
    { name: "mimetype", data: mimetype },
    { name: "META-INF/manifest.xml", data: manifestXml(mimetype) },
    { name: "content.xml", data: contentXml },
    { name: "styles.xml", data: stylesXml },
    { name: "meta.xml", data: metaXml(title) }
  ]);
}

function textXmlContent(text: string): string {
  return text.split("\n").map((line) => xmlEscape(line)).join("<text:line-break/>");
}

/* ========================================================================== */
/* Writer -> ODT / ODT -> Writer                                               */
/* ========================================================================== */

function odtTextProps(block: WriterBlock, fonts: Map<string, string>): string {
  const props: string[] = [];
  if (block.bold) props.push('fo:font-weight="bold"');
  if (block.italic) props.push('fo:font-style="italic"');
  if (block.underline) props.push('style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"');
  if (block.strike) props.push('style:text-line-through-style="solid"');
  if (block.superscript) props.push('style:text-position="super 58%"');
  if (block.subscript) props.push('style:text-position="sub 58%"');
  const color = hex(block.color);
  if (color) props.push(`fo:color="#${color}"`);
  const highlight = hex(block.highlight);
  if (highlight) props.push(`fo:background-color="#${highlight}"`);
  if (block.fontSize) props.push(`fo:font-size="${Math.max(8, Math.min(96, block.fontSize))}pt"`);
  if (block.fontFamily) {
    let name = fonts.get(block.fontFamily);
    if (!name) {
      name = `TF${fonts.size + 1}`;
      fonts.set(block.fontFamily, name);
    }
    props.push(`style:font-name="${name}"`);
  }
  return props.length > 0 ? `<style:text-properties ${props.join(" ")}/>` : "";
}

function odtParagraphStyle(block: WriterBlock, fonts: Map<string, string>): string {
  const pProps: string[] = [];
  if (block.align) pProps.push(`fo:text-align="${block.align === "justify" ? "justify" : block.align}"`);
  if (block.lineSpacing) pProps.push(`style:line-height="${Math.round(Math.max(1, Math.min(3, block.lineSpacing)) * 100)}%"`);
  if (block.spaceBefore !== undefined) pProps.push(`fo:margin-top="${block.spaceBefore}pt"`);
  if (block.spaceAfter !== undefined) pProps.push(`fo:margin-bottom="${block.spaceAfter}pt"`);
  if (block.indent) pProps.push(`fo:margin-left="${(block.indent * 0.5).toFixed(2)}cm"`);
  const pXml = pProps.length > 0 ? `<style:paragraph-properties ${pProps.join(" ")}/>` : "";
  const tXml = odtTextProps(block, fonts);
  return `${pXml}${tXml}`;
}

function odfListStyles(): string {
  const levels = Array.from({ length: 9 }, (_, index) => index + 1);
  const bullet = levels
    .map((level) => `<text:list-level-style-bullet text:level="${level}" text:bullet-char="•"/>`)
    .join("");
  const number = levels
    .map((level) => `<text:list-level-style-number text:level="${level}" style:num-suffix="." style:num-format="1"/>`)
    .join("");
  return `<text:list-style style:name="Lbullet">${bullet}</text:list-style><text:list-style style:name="Lnumber">${number}</text:list-style>`;
}

export function exportOdt(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const page: WriterPageSetup = doc.writer?.page ?? { size: "a4", orientation: "portrait", margin: 20, header: "", footer: "" };
  const blocks = doc.writer?.blocks ?? [];
  const fonts = new Map<string, string>();
  const autoStyles: string[] = [];
  let styleCounter = 0;
  const styleFor = (block: WriterBlock): string => {
    styleCounter++;
    const name = `P${styleCounter}`;
    autoStyles.push(`<style:style style:name="${name}" style:family="paragraph">${odtParagraphStyle(block, fonts)}</style:style>`);
    return name;
  };

  const bodyParts: string[] = [];
  let tableIndex = 0;
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i]!;
    if (block.type === "table") {
      tableIndex++;
      const rows = block.rows ?? [];
      const width = Math.max(1, ...rows.map((row) => row.length));
      const cellStyle = styleFor({ ...block, type: "paragraph" });
      const rowXml = rows
        .map((row) => {
          const cells = Array.from({ length: width }, (_, c) => {
            const text = row[c] ?? "";
            const content = text.split("\n").map((line) => `<text:p text:style-name="${cellStyle}">${xmlEscape(line)}</text:p>`).join("") || `<text:p text:style-name="${cellStyle}"/>`;
            return `<table:table-cell office:value-type="string">${content}</table:table-cell>`;
          }).join("");
          return `<table:table-row>${cells}</table:table-row>`;
        })
        .join("");
      bodyParts.push(`<table:table table:name="Table${tableIndex}"><table:table-column table:number-columns-repeated="${width}"/>${rowXml}</table:table>`);
      i++;
      continue;
    }
    if (block.type === "list") {
      const listStyle = block.listStyle === "number" ? "Lnumber" : "Lbullet";
      const items: string[] = [];
      while (i < blocks.length && blocks[i]!.type === "list" && (blocks[i]!.listStyle === "number" ? "Lnumber" : "Lbullet") === listStyle) {
        const item = blocks[i]!;
        const styleName = styleFor(item);
        items.push(`<text:list-item><text:p text:style-name="${styleName}">${textXmlContent(item.text)}</text:p></text:list-item>`);
        i++;
      }
      bodyParts.push(`<text:list text:style-name="${listStyle}">${items.join("")}</text:list>`);
      continue;
    }
    const styleName = styleFor(block);
    if (block.type === "heading") {
      const level = Math.max(1, Math.min(6, block.level ?? 1));
      bodyParts.push(`<text:h text:style-name="${styleName}" text:outline-level="${level}">${textXmlContent(block.text)}</text:h>`);
    } else {
      bodyParts.push(`<text:p text:style-name="${styleName}">${textXmlContent(block.text)}</text:p>`);
    }
    i++;
  }
  if (bodyParts.length === 0) bodyParts.push("<text:p/>");

  const fontFaceDecls = fonts.size
    ? `<office:font-face-decls>${[...fonts.entries()].map(([family, name]) => `<style:font-face style:name="${name}" svg:font-family="${xmlEscape(family, true)}"/>`).join("")}</office:font-face-decls>`
    : "";
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NAMESPACES} office:version="1.2">${fontFaceDecls}<office:automatic-styles>${odfListStyles()}${autoStyles.join("")}</office:automatic-styles><office:body><office:text>${bodyParts.join("")}</office:text></office:body></office:document-content>`;

  const landscape = page.orientation === "landscape";
  const widthCm = (page.size === "letter" ? 21.59 : 21) * (landscape ? 1 : 1);
  const heightCm = (page.size === "letter" ? 27.94 : 29.7) * (landscape ? 1 : 1);
  const pageW = landscape ? heightCm : widthCm;
  const pageH = landscape ? widthCm : heightCm;
  const marginCm = Math.max(0.5, Math.min(4, page.margin / 10)).toFixed(2);
  const headerXml = page.header ? `<style:header><text:p>${xmlEscape(page.header)}</text:p></style:header>` : "";
  const footerXml = page.footer ? `<style:footer><text:p>${xmlEscape(page.footer)}</text:p></style:footer>` : "";
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NAMESPACES} office:version="1.2">${fonts.size ? `<office:font-face-decls>${[...fonts.entries()].map(([family, name]) => `<style:font-face style:name="${name}" svg:font-family="${xmlEscape(family, true)}"/>`).join("")}</office:font-face-decls>` : ""}<office:styles/><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="${pageW}cm" fo:page-height="${pageH}cm" style:print-orientation="${landscape ? "landscape" : "portrait"}" fo:margin-top="${marginCm}cm" fo:margin-bottom="${marginCm}cm" fo:margin-left="${marginCm}cm" fo:margin-right="${marginCm}cm"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${headerXml}${footerXml}</style:master-page></office:master-styles></office:document-styles>`;
  return odfPackage(MIME.odt, title, contentXml, stylesXml);
}

interface OdtStyleInfo {
  block: Partial<WriterBlock>;
  listStyle?: "bullet" | "number";
  alignment?: TextAlign;
}

function parseOdtStyles(contentRoot: XmlNode, stylesRoot?: XmlNode): Map<string, OdtStyleInfo> {
  const map = new Map<string, OdtStyleInfo>();
  const collect = (root: XmlNode | undefined) => {
    if (!root) return;
    const auto = firstDescendant(root, "automatic-styles");
    if (!auto) return;
    for (const style of childrenOf(auto, "style")) {
      const name = attrOf(style, "name");
      if (!name) continue;
      const info: OdtStyleInfo = { block: {} };
      const family = attrOf(style, "family");
      if (family === "text" && (name === "Lbullet" || name === "Lnumber")) continue;
      const pProps = firstChild(style, "paragraph-properties");
      if (pProps) {
        const align = attrOf(pProps, "text-align");
        if (align && ["left", "center", "right", "justify", "start", "end"].includes(align)) {
          info.block.align = align === "start" ? "left" : align === "end" ? "right" : (align as TextAlign);
        }
        const marginLeft = odfLengthCm(attrOf(pProps, "margin-left"));
        if (marginLeft !== undefined && marginLeft > 0) info.block.indent = Math.max(0, Math.min(8, Math.round(marginLeft / 0.5)));
        const lineHeight = attrOf(pProps, "line-height");
        if (lineHeight) {
          const pct = Number(lineHeight.replace("%", ""));
          if (Number.isFinite(pct) && pct > 0) info.block.lineSpacing = Math.max(1, Math.min(3, pct / 100));
        }
        const marginTop = odfLengthCm(attrOf(pProps, "margin-top"));
        if (marginTop !== undefined) info.block.spaceBefore = Math.max(0, Math.min(96, Math.round((marginTop * 72) / 2.54)));
        const marginBottom = odfLengthCm(attrOf(pProps, "margin-bottom"));
        if (marginBottom !== undefined) info.block.spaceAfter = Math.max(0, Math.min(96, Math.round((marginBottom * 72) / 2.54)));
      }
      const tProps = firstChild(style, "text-properties");
      if (tProps) {
        if (attrOf(tProps, "font-weight") === "bold" || Number(attrOf(tProps, "font-weight")) >= 600) info.block.bold = true;
        if (attrOf(tProps, "font-style") === "italic") info.block.italic = true;
        const underline = attrOf(tProps, "text-underline-style");
        if (underline && underline !== "none") info.block.underline = true;
        const strike = attrOf(tProps, "text-line-through-style");
        if (strike && strike !== "none") info.block.strike = true;
        const position = attrOf(tProps, "text-position") ?? "";
        if (position.startsWith("super")) info.block.superscript = true;
        if (position.startsWith("sub")) info.block.subscript = true;
        const color = attrOf(tProps, "color");
        const cleanColor = color?.startsWith("#") ? hex(color) : undefined;
        if (cleanColor) info.block.color = `#${cleanColor.toLowerCase()}`;
        const bg = attrOf(tProps, "background-color");
        const cleanBg = bg?.startsWith("#") ? hex(bg) : undefined;
        if (cleanBg) info.block.highlight = `#${cleanBg.toLowerCase()}`;
        const fontSize = attrOf(tProps, "font-size");
        if (fontSize) {
          const pt = /^([\d.]+)pt$/i.exec(fontSize);
          if (pt) info.block.fontSize = Number(pt[1]);
        }
        const fontName = attrOf(tProps, "font-name");
        if (fontName) info.block.fontFamily = fontName;
      }
      map.set(name, info);
    }
    const autoText = firstDescendant(root, "automatic-styles");
    if (autoText) {
      for (const listStyle of childrenOf(autoText, "list-style")) {
        const name = attrOf(listStyle, "name");
        if (!name) continue;
        const isNumber = Boolean(firstDescendant(listStyle, "list-level-style-number"));
        map.set(name, { block: {}, listStyle: isNumber ? "number" : "bullet" });
      }
    }
  };
  collect(contentRoot);
  collect(stylesRoot);
  return map;
}

function parseOdtPage(stylesRoot: XmlNode | undefined): WriterPageSetup | undefined {
  if (!stylesRoot) return undefined;
  const props = firstDescendant(stylesRoot, "page-layout-properties");
  if (!props) return undefined;
  const width = odfLengthCm(attrOf(props, "page-width")) ?? 21;
  const height = odfLengthCm(attrOf(props, "page-height")) ?? 29.7;
  const orientation = attrOf(props, "print-orientation");
  const landscape = orientation === "landscape" || width > height;
  const size: WriterPageSetup["size"] = Math.abs(Math.max(width, height) - 27.94) < 0.3 ? "letter" : "a4";
  const marginCm = odfLengthCm(attrOf(props, "margin-top")) ?? 2;
  const header = firstDescendant(stylesRoot, "header");
  const footer = firstDescendant(stylesRoot, "footer");
  return {
    size,
    orientation: landscape ? "landscape" : "portrait",
    margin: Math.max(5, Math.min(40, Math.round(marginCm * 10))),
    header: textOf(header).trim(),
    footer: textOf(footer).trim()
  };
}

function parseOdtBlockFormat(styleName: string | undefined, styles: Map<string, OdtStyleInfo>): Partial<WriterBlock> {
  if (!styleName) return {};
  return { ...(styles.get(styleName)?.block ?? {}) };
}

function parseOdtContent(contentRoot: XmlNode, styles: Map<string, OdtStyleInfo>): { blocks: WriterBlock[]; page?: WriterPageSetup } {
  const body = firstDescendant(contentRoot, "body");
  const textRoot = firstChild(body, "text");
  if (!textRoot) throw new TfoError("E_IMPORT_FAILED", "ODT content has no office:text body");
  const blocks: WriterBlock[] = [];
  const elementText = (node: XmlNode): string => {
    let out = "";
    for (const part of node.content) {
      if (typeof part === "string") out += part;
      else if (part.local === "line-break") out += "\n";
      else if (part.local === "tab") out += "\t";
      else if (part.local === "s") out += " ".repeat(Math.max(1, Number(attrOf(part, "c") ?? 1) || 1));
      else out += elementText(part);
    }
    return out;
  };
  const walkList = (list: XmlNode) => {
    const listStyleName = attrOf(list, "style-name");
    const listInfo = listStyleName ? styles.get(listStyleName) : undefined;
    for (const item of childrenOf(list, "list-item")) {
      for (const child of item.children) {
        if (child.local === "p") {
          const styleName = attrOf(child, "style-name");
          const block: WriterBlock = {
            id: newId("b"),
            type: "list",
            text: elementText(child),
            listStyle: listInfo?.listStyle ?? "bullet",
            ...parseOdtBlockFormat(styleName, styles)
          };
          blocks.push(block);
        } else if (child.local === "list") {
          walkList(child);
        }
      }
    }
  };
  for (const child of textRoot.children) {
    if (child.local === "h" || child.local === "p") {
      const styleName = attrOf(child, "style-name");
      if (child.local === "h") {
        const level = Math.max(1, Math.min(6, Number(attrOf(child, "outline-level") ?? 1) || 1));
        blocks.push({ id: newId("b"), type: "heading", level, text: elementText(child), ...parseOdtBlockFormat(styleName, styles) });
      } else {
        blocks.push({ id: newId("b"), type: "paragraph", text: elementText(child), ...parseOdtBlockFormat(styleName, styles) });
      }
    } else if (child.local === "list") {
      walkList(child);
    } else if (child.local === "table") {
      const rows: string[][] = [];
      const processRow = (rowNode: XmlNode) => {
        const repeatRows = Math.max(1, Math.min(200, Number(attrOf(rowNode, "number-rows-repeated") ?? 1) || 1));
        const cells: string[] = [];
        for (const cell of rowNode.children) {
          if (cell.local !== "table-cell" && cell.local !== "covered-table-cell") continue;
          const repeat = Math.max(1, Math.min(100, Number(attrOf(cell, "number-columns-repeated") ?? 1) || 1));
          const paragraphs = childrenOf(cell, "p").map((p) => elementText(p));
          const value = paragraphs.join("\n");
          for (let k = 0; k < repeat; k++) cells.push(cell.local === "covered-table-cell" ? "" : value);
          if (cells.length > 200) break;
        }
        if (cells.length > 0) {
          for (let k = 0; k < repeatRows && rows.length < 200; k++) rows.push([...cells]);
        }
      };
      for (const rowChild of child.children) {
        if (rowChild.local === "table-row") processRow(rowChild);
        else if (rowChild.local === "table-header-rows") {
          for (const row of childrenOf(rowChild, "table-row")) processRow(row);
        }
      }
      const width = Math.max(1, ...rows.map((row) => row.length));
      for (const row of rows) while (row.length < width) row.push("");
      blocks.push({ id: newId("b"), type: "table", text: "", rows, headerRow: true });
    }
  }
  return { blocks };
}

export async function importOdt(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const contentXml = zipText(entries, "content.xml");
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "ODT package is missing content.xml");
  const contentRoot = parseXml(contentXml);
  const stylesXml = zipText(entries, "styles.xml");
  const stylesRoot = stylesXml ? parseXml(stylesXml) : undefined;
  const styles = parseOdtStyles(contentRoot, stylesRoot);
  const parsed = parseOdtContent(contentRoot, styles);
  const blocks: WriterBlock[] = parsed.blocks.length > 0 ? parsed.blocks : [{ id: newId("b"), type: "paragraph", text: "" }];
  const page = parseOdtPage(stylesRoot);
  let title = titleFallback;
  const meta = zipText(entries, "meta.xml");
  if (meta) {
    try {
      const t = textOf(firstDescendant(parseXml(meta), "title")).trim();
      if (t) title = t;
    } catch {
      /* ignore */
    }
  }
  return { kind: "writer", title, writer: { blocks, ...(page ? { page } : {}) } };
}

/* ========================================================================== */
/* Calc -> ODS / ODS -> Calc                                                   */
/* ========================================================================== */

function toOdfFormula(formula: string): string {
  const converted = formula.replace(
    /(^|[^A-Za-z0-9_.])(\$?[A-Za-z]{1,3}\$?[0-9]+)(?::(\$?[A-Za-z]{1,3}\$?[0-9]+))?(?![A-Za-z0-9_]|\()/g,
    (_whole, prefix: string, first: string, second: string | undefined) => {
      const a = first.replace(/\$/g, "");
      if (second) return `${prefix}[.${a}:.${second.replace(/\$/g, "")}]`;
      return `${prefix}[.${a}]`;
    }
  );
  return `of:=${converted}`;
}

function fromOdfFormula(formula: string): string {
  let f = formula.trim().replace(/^of:=/i, "").replace(/^=/, "");
  f = f.replace(/\[\.\$?([A-Za-z]{1,3})\$?(\d+)(?::\.\$?([A-Za-z]{1,3})\$?(\d+))?\]/g, (_whole, c1: string, r1: string, c2?: string, r2?: string) =>
    c2 ? `${c1}${r1}:${c2}${r2}` : `${c1}${r1}`
  );
  f = f.replace(/;/g, ",");
  return `=${f}`;
}

function odsNumberStyleName(fmt: CalcNumberFormat | undefined): string | undefined {
  switch (fmt) {
    case "number":
      return "Nnumber";
    case "currency":
      return "Ncurrency";
    case "percent":
      return "Npercent";
    case "date":
      return "Ndate";
    case "text":
      return "Ntext";
    default:
      return undefined;
  }
}

function odsDataStyles(): string {
  return (
    '<number:number-style style:name="Nnumber"><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>' +
    '<number:currency-style style:name="Ncurrency"><number:currency-symbol>$</number:currency-symbol><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:currency-style>' +
    '<number:percentage-style style:name="Npercent"><number:number number:decimal-places="1" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>' +
    '<number:date-style style:name="Ndate"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>' +
    '<number:text-style style:name="Ntext"><number:text-content/></number:text-style>'
  );
}

function odsCellStyleXml(name: string, style: CalcCellStyle): string {
  const dataStyle = odsNumberStyleName(style.numberFormat);
  const cellProps: string[] = [];
  const bg = hex(style.background);
  if (bg) cellProps.push(`fo:background-color="#${bg}"`);
  const pProps: string[] = [];
  if (style.align) pProps.push(`fo:text-align="${style.align === "justify" ? "justify" : style.align}"`);
  const tProps: string[] = [];
  if (style.bold) tProps.push('fo:font-weight="bold"');
  if (style.italic) tProps.push('fo:font-style="italic"');
  if (style.underline) tProps.push('style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"');
  const color = hex(style.color);
  if (color) tProps.push(`fo:color="#${color}"`);
  if (style.fontSize) tProps.push(`fo:font-size="${Math.max(6, Math.min(96, style.fontSize))}pt"`);
  return `<style:style style:name="${name}" style:family="table-cell"${dataStyle ? ` style:data-style-name="${dataStyle}"` : ""}>${cellProps.length ? `<style:table-cell-properties ${cellProps.join(" ")}/>` : ""}${pProps.length ? `<style:paragraph-properties ${pProps.join(" ")}/>` : ""}${tProps.length ? `<style:text-properties ${tProps.join(" ")}/>` : ""}</style:style>`;
}

export function exportOds(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const sheet: CalcSheet = doc.calc?.sheet ?? { name: "Sheet1", rows: 50, cols: 12, cells: {} };
  const usedKeys = new Set<string>([...Object.keys(sheet.cells), ...Object.keys(sheet.styles ?? {})]);
  let maxRow = 0;
  let maxCol = 0;
  for (const key of usedKeys) {
    const [r, c] = key.split(",").map(Number);
    if (r !== undefined && c !== undefined && Number.isFinite(r) && Number.isFinite(c)) {
      maxRow = Math.max(maxRow, r);
      maxCol = Math.max(maxCol, c);
    }
  }
  maxRow = Math.min(maxRow, Math.max(0, sheet.rows - 1));
  maxCol = Math.min(maxCol, Math.max(0, sheet.cols - 1));
  const styleNames = new Map<string, string>();
  const styleXml: string[] = [];
  let styleCounter = 0;
  const styleNameFor = (style: CalcCellStyle | undefined): string | undefined => {
    if (!style || Object.keys(style).length === 0) return undefined;
    const key = JSON.stringify(style);
    const existing = styleNames.get(key);
    if (existing) return existing;
    styleCounter++;
    const name = `ce${styleCounter}`;
    styleNames.set(key, name);
    styleXml.push(odsCellStyleXml(name, style));
    return name;
  };
  for (const style of Object.values(sheet.styles ?? {})) styleNameFor(style);

  const rowsXml: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cells: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const key = `${r},${c}`;
      const raw = sheet.cells[key] ?? "";
      const style = sheet.styles?.[key];
      const styleName = styleNameFor(style);
      const styleAttr = styleName ? ` table:style-name="${styleName}"` : "";
      if (raw === "") {
        cells.push(`<table:table-cell${styleAttr}/>`);
        continue;
      }
      if (raw.startsWith("=")) {
        const value = evaluateCellValue(sheet, r, c);
        const formulaAttr = ` table:formula="${xmlEscape(toOdfFormula(raw.slice(1)), true)}"`;
        if (value instanceof CalcError) {
          cells.push(`<table:table-cell${styleAttr}${formulaAttr} office:value-type="string" office:string-value="${xmlEscape(value.code, true)}"><text:p>${xmlEscape(value.code)}</text:p></table:table-cell>`);
        } else if (typeof value === "number") {
          cells.push(`<table:table-cell${styleAttr}${formulaAttr} office:value-type="float" office:value="${value}"><text:p>${xmlEscape(String(value))}</text:p></table:table-cell>`);
        } else if (typeof value === "boolean") {
          cells.push(`<table:table-cell${styleAttr}${formulaAttr} office:value-type="boolean" office:boolean-value="${value ? "true" : "false"}"><text:p>${value ? "TRUE" : "FALSE"}</text:p></table:table-cell>`);
        } else {
          cells.push(`<table:table-cell${styleAttr}${formulaAttr} office:value-type="string" office:string-value="${xmlEscape(String(value), true)}"><text:p>${xmlEscape(String(value))}</text:p></table:table-cell>`);
        }
        continue;
      }
      if (raw === "TRUE" || raw === "FALSE") {
        cells.push(`<table:table-cell${styleAttr} office:value-type="boolean" office:boolean-value="${raw === "TRUE" ? "true" : "false"}"><text:p>${raw}</text:p></table:table-cell>`);
        continue;
      }
      if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw.trim())) {
        cells.push(`<table:table-cell${styleAttr} office:value-type="float" office:value="${raw.trim()}"><text:p>${xmlEscape(raw.trim())}</text:p></table:table-cell>`);
        continue;
      }
      const paragraphs = raw.split("\n").map((line) => `<text:p>${xmlEscape(line)}</text:p>`).join("");
      cells.push(`<table:table-cell${styleAttr} office:value-type="string" office:string-value="${xmlEscape(raw, true)}">${paragraphs}</table:table-cell>`);
    }
    rowsXml.push(`<table:table-row>${cells.join("")}</table:table-row>`);
  }
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NAMESPACES} office:version="1.2"><office:automatic-styles>${odsDataStyles()}${styleXml.join("")}</office:automatic-styles><office:body><office:spreadsheet><table:table table:name="${xmlEscape(sheet.name || "Sheet1", true)}"><table:table-column table:number-columns-repeated="${maxCol + 1}"/>${rowsXml.join("")}</table:table></office:spreadsheet></office:body></office:document-content>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NAMESPACES} office:version="1.2"><office:styles/><office:automatic-styles/><office:master-styles/></office:document-styles>`;
  return odfPackage(MIME.ods, title, contentXml, stylesXml);
}

function parseOdsStyles(contentRoot: XmlNode): { cellStyles: Map<string, CalcCellStyle>; numberFormats: Map<string, CalcNumberFormat> } {
  const cellStyles = new Map<string, CalcCellStyle>();
  const numberFormats = new Map<string, CalcNumberFormat>();
  const auto = firstDescendant(contentRoot, "automatic-styles");
  if (!auto) return { cellStyles, numberFormats };
  for (const child of auto.children) {
    if (child.local === "number-style") {
      const name = attrOf(child, "name");
      if (name) numberFormats.set(name, "number");
    } else if (child.local === "currency-style") {
      const name = attrOf(child, "name");
      if (name) numberFormats.set(name, "currency");
    } else if (child.local === "percentage-style") {
      const name = attrOf(child, "name");
      if (name) numberFormats.set(name, "percent");
    } else if (child.local === "date-style") {
      const name = attrOf(child, "name");
      if (name) numberFormats.set(name, "date");
    } else if (child.local === "text-style") {
      const name = attrOf(child, "name");
      if (name) numberFormats.set(name, "text");
    } else if (child.local === "style" && attrOf(child, "family") === "table-cell") {
      const name = attrOf(child, "name");
      if (!name) continue;
      const style: CalcCellStyle = {};
      const cellProps = firstChild(child, "table-cell-properties");
      const bg = cellProps ? attrOf(cellProps, "background-color") : undefined;
      const cleanBg = bg?.startsWith("#") ? hex(bg) : undefined;
      if (cleanBg) style.background = `#${cleanBg.toLowerCase()}`;
      const pProps = firstChild(child, "paragraph-properties");
      const align = pProps ? attrOf(pProps, "text-align") : undefined;
      if (align && ["left", "center", "right", "justify", "start", "end"].includes(align)) {
        style.align = align === "start" ? "left" : align === "end" ? "right" : (align as TextAlign);
      }
      const tProps = firstChild(child, "text-properties");
      if (tProps) {
        if (attrOf(tProps, "font-weight") === "bold" || Number(attrOf(tProps, "font-weight")) >= 600) style.bold = true;
        if (attrOf(tProps, "font-style") === "italic") style.italic = true;
        const underline = attrOf(tProps, "text-underline-style");
        if (underline && underline !== "none") style.underline = true;
        const color = attrOf(tProps, "color");
        const cleanColor = color?.startsWith("#") ? hex(color) : undefined;
        if (cleanColor) style.color = `#${cleanColor.toLowerCase()}`;
        const fontSize = attrOf(tProps, "font-size");
        const pt = fontSize ? /^([\d.]+)pt$/i.exec(fontSize) : null;
        if (pt) style.fontSize = Number(pt[1]);
      }
      const dataStyle = attrOf(child, "data-style-name");
      if (dataStyle) {
        const fmt = numberFormats.get(dataStyle);
        if (fmt) style.numberFormat = fmt;
      }
      if (Object.keys(style).length > 0) cellStyles.set(name, style);
    }
  }
  return { cellStyles, numberFormats };
}

export async function importOds(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const contentXml = zipText(entries, "content.xml");
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "ODS package is missing content.xml");
  const root = parseXml(contentXml);
  const { cellStyles } = parseOdsStyles(root);
  const body = firstDescendant(root, "body");
  const spreadsheet = firstChild(body, "spreadsheet");
  const table = firstDescendant(spreadsheet, "table");
  if (!table) throw new TfoError("E_IMPORT_FAILED", "ODS spreadsheet has no table");
  const sheetName = attrOf(table, "name") ?? "Sheet1";
  const cells: Record<string, string> = {};
  const styles: Record<string, CalcCellStyle> = {};
  let maxRow = 0;
  let maxCol = 0;
  const processRow = (rowNode: XmlNode, rowIndex: number, rowRepeat: number) => {
    let col = 0;
    const pending: { col: number; value: string; styleName?: string }[] = [];
    for (const cell of rowNode.children) {
      if (cell.local !== "table-cell" && cell.local !== "covered-table-cell") continue;
      const repeat = Math.max(1, Math.min(200, Number(attrOf(cell, "number-columns-repeated") ?? 1) || 1));
      let value = "";
      if (cell.local !== "covered-table-cell") {
        const formula = attrOf(cell, "formula");
        const valueType = attrOf(cell, "value-type") ?? "";
        if (formula) value = fromOdfFormula(formula);
        else if (valueType === "float" || valueType === "percentage" || valueType === "currency") value = attrOf(cell, "value") ?? "";
        else if (valueType === "boolean") value = attrOf(cell, "boolean-value") === "true" ? "TRUE" : "FALSE";
        else if (valueType === "date") value = attrOf(cell, "date-value") ?? "";
        else if (valueType === "string") value = attrOf(cell, "string-value") ?? childrenOf(cell, "p").map((p) => textOf(p)).join("\n");
        else value = childrenOf(cell, "p").map((p) => textOf(p)).join("\n");
      }
      const styleName = attrOf(cell, "style-name");
      if (value !== "" || styleName) {
        for (let k = 0; k < repeat; k++) pending.push({ col: col + k, value, ...(styleName ? { styleName } : {}) });
      }
      col += repeat;
      if (col > 2000) break;
    }
    const hasContent = pending.some((item) => item.value !== "");
    if (!hasContent && rowRepeat > 1000) return;
    for (let r = 0; r < Math.min(rowRepeat, 1000); r++) {
      const rr = rowIndex + r;
      for (const item of pending) {
        if (item.value !== "" || item.styleName) {
          if (item.value !== "") cells[`${rr},${item.col}`] = item.value;
          const style = item.styleName ? cellStyles.get(item.styleName) : undefined;
          if (style) styles[`${rr},${item.col}`] = { ...style };
          if (item.value !== "") {
            maxRow = Math.max(maxRow, rr);
            maxCol = Math.max(maxCol, item.col);
          }
        }
      }
    }
  };
  let rowIndex = 0;
  let rowElementIndex = 0;
  for (const child of table.children) {
    if (child.local === "table-row") {
      const repeat = Math.max(1, Math.min(1000, Number(attrOf(child, "number-rows-repeated") ?? 1) || 1));
      processRow(child, rowIndex, repeat);
      rowIndex += repeat;
      rowElementIndex++;
      if (rowElementIndex > 2000) break;
    } else if (child.local === "table-header-rows") {
      for (const row of childrenOf(child, "table-row")) {
        const repeat = Math.max(1, Math.min(1000, Number(attrOf(row, "number-rows-repeated") ?? 1) || 1));
        processRow(row, rowIndex, repeat);
        rowIndex += repeat;
      }
    }
  }
  const sheet: CalcSheet = {
    name: sheetName || "Sheet1",
    rows: Math.max(50, maxRow + 1),
    cols: Math.max(12, maxCol + 1),
    cells,
    ...(Object.keys(styles).length > 0 ? { styles } : {})
  };
  let title = titleFallback;
  const meta = zipText(entries, "meta.xml");
  if (meta) {
    try {
      const text = textOf(firstDescendant(parseXml(meta), "title")).trim();
      if (text) title = text;
    } catch {
      /* ignore */
    }
  }
  return { kind: "calc", title, calc: { sheet } };
}

/* ========================================================================== */
/* Impress -> ODP / ODP -> Impress                                             */
/* ========================================================================== */

export function exportOdp(doc: DocData): Uint8Array {
  const title = doc.title || "Untitled";
  const slides: Slide[] = doc.impress?.slides?.length ? doc.impress.slides : [{ id: newId("s"), title, body: "", notes: "" }];
  const autoStyles: string[] = [
    '<style:style style:name="gr1" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none" fo:padding="0cm"/></style:style>',
    '<style:style style:name="Ptitle" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/><style:text-properties fo:font-size="28pt" fo:font-weight="bold"/></style:style>',
    '<style:style style:name="Pbody" style:family="paragraph"><style:paragraph-properties fo:text-align="left"/><style:text-properties fo:font-size="18pt"/></style:style>',
    '<style:style style:name="Pnotes" style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:style>'
  ];
  const bgStyles = new Map<string, string>();
  let bgCounter = 0;
  const pageStyleFor = (background: string | undefined): string | undefined => {
    const color = hex(background);
    if (!color) return undefined;
    const existing = bgStyles.get(color);
    if (existing) return existing;
    bgCounter++;
    const name = `dp${bgCounter}`;
    bgStyles.set(color, name);
    autoStyles.push(`<style:style style:name="${name}" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#${color}"/></style:style>`);
    return name;
  };
  const textParagraphs = (text: string, style: string): string => text.split("\n").map((line) => `<text:p text:style-name="${style}">${xmlEscape(line)}</text:p>`).join("");
  const pages = slides
    .map((slide, index) => {
      const layout: SlideLayout = slide.layout ?? "title-content";
      const styleName = pageStyleFor(slide.background);
      const styleAttr = styleName ? ` draw:style-name="${styleName}"` : "";
      const frames: string[] = [];
      if (slide.title) {
        frames.push(`<draw:frame draw:style-name="gr1" draw:layer="layout" svg:width="25cm" svg:height="2.8cm" svg:x="1.5cm" svg:y="0.9cm" presentation:class="title"><draw:text-box>${textParagraphs(slide.title, "Ptitle")}</draw:text-box></draw:frame>`);
      }
      if (slide.body) {
        const bodyClass = layout === "title" ? "subtitle" : "outline";
        frames.push(`<draw:frame draw:style-name="gr1" draw:layer="layout" svg:width="25cm" svg:height="10.4cm" svg:x="1.5cm" svg:y="4.1cm" presentation:class="${bodyClass}"><draw:text-box>${textParagraphs(slide.body, "Pbody")}</draw:text-box></draw:frame>`);
      }
      const notes = slide.notes
        ? `<presentation:notes><draw:page draw:name="Notes ${index + 1}"><draw:frame draw:style-name="gr1" draw:layer="layout" svg:width="20cm" svg:height="10cm" svg:x="1cm" svg:y="1cm" presentation:class="notes"><draw:text-box>${textParagraphs(slide.notes, "Pnotes")}</draw:text-box></draw:frame></draw:page></presentation:notes>`
        : "";
      return `<draw:page draw:name="Slide${index + 1}"${styleAttr} draw:master-page-name="Default" tfo:layout="${layout}">${frames.join("")}${notes}</draw:page>`;
    })
    .join("");
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NAMESPACES} office:version="1.2"><office:automatic-styles>${autoStyles.join("")}</office:automatic-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NAMESPACES} office:version="1.2"><office:styles/><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`;
  return odfPackage(MIME.odp, title, contentXml, stylesXml);
}

function parseOdpPageText(frame: XmlNode): string {
  const textBox = firstChild(frame, "text-box");
  if (!textBox) return "";
  return childrenOf(textBox, "p").map((p) => textOf(p)).join("\n");
}

export async function importOdp(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const contentXml = zipText(entries, "content.xml");
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "ODP package is missing content.xml");
  const root = parseXml(contentXml);
  const pageStyles = new Map<string, string>();
  const auto = firstDescendant(root, "automatic-styles");
  if (auto) {
    for (const style of childrenOf(auto, "style")) {
      if (attrOf(style, "family") !== "drawing-page") continue;
      const name = attrOf(style, "name");
      const props = firstChild(style, "drawing-page-properties");
      const color = props ? hex(attrOf(props, "fill-color")) : undefined;
      if (name && color) pageStyles.set(name, `#${color.toLowerCase()}`);
    }
  }
  const presentation = firstDescendant(root, "presentation");
  if (!presentation) throw new TfoError("E_IMPORT_FAILED", "ODP content has no office:presentation body");
  const slides: Slide[] = [];
  for (const page of childrenOf(presentation, "page")) {
    let title = "";
    const bodies: string[] = [];
    for (const frame of childrenOf(page, "frame")) {
      const cls = attrOf(frame, "class") ?? "";
      const text = parseOdpPageText(frame);
      if (!text) continue;
      if (cls === "title") {
        if (!title) title = text;
        else bodies.push(text);
      } else {
        bodies.push(text);
      }
    }
    let notes = "";
    const notesNode = firstChild(page, "notes");
    if (notesNode) {
      const frames = descendants(notesNode, "frame");
      const parts = frames.map((f) => parseOdpPageText(f)).filter(Boolean);
      notes = parts.join("\n");
    }
    const styleName = attrOf(page, "style-name");
    const background = styleName ? pageStyles.get(styleName) : undefined;
    const explicitLayout = attrOf(page, "layout");
    const layout: SlideLayout =
      explicitLayout === "title" || explicitLayout === "title-content" || explicitLayout === "section" || explicitLayout === "blank"
        ? explicitLayout
        : title && bodies.length > 0
          ? "title-content"
          : title
            ? "title"
            : "blank";
    slides.push({
      id: newId("s"),
      title,
      body: bodies.join("\n"),
      ...(notes ? { notes } : {}),
      layout,
      ...(background ? { background } : {})
    });
  }
  if (slides.length === 0) slides.push({ id: newId("s"), title: titleFallback, body: "", notes: "" });
  let title = titleFallback;
  const meta = zipText(entries, "meta.xml");
  if (meta) {
    try {
      const text = textOf(firstDescendant(parseXml(meta), "title")).trim();
      if (text) title = text;
    } catch {
      /* ignore */
    }
  }
  return { kind: "impress", title, impress: { slides } };
}

export async function importOdfPackage(entries: Map<string, ZipEntry>, fileName: string): Promise<DocData> {
  const lower = fileName.toLowerCase();
  const mimetype = zipText(entries, "mimetype")?.trim();
  const contentXml = zipText(entries, "content.xml");
  const titleFallback = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Untitled";
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "OpenDocument package is missing content.xml");
  if (mimetype === MIME.odt || lower.endsWith(".odt")) return importOdt(entries, titleFallback);
  if (mimetype === MIME.ods || lower.endsWith(".ods")) return importOds(entries, titleFallback);
  if (mimetype === MIME.odp || lower.endsWith(".odp")) return importOdp(entries, titleFallback);
  try {
    const root = parseXml(contentXml);
    const body = firstDescendant(root, "body");
    if (firstChild(body, "text")) return importOdt(entries, titleFallback);
    if (firstChild(body, "spreadsheet")) return importOds(entries, titleFallback);
    if (firstChild(body, "presentation")) return importOdp(entries, titleFallback);
  } catch {
    /* handled below */
  }
  throw new TfoError("E_IMPORT_FAILED", "Unrecognized OpenDocument package");
}

export async function readOdfZip(data: Uint8Array): Promise<Map<string, ZipEntry>> {
  return readZip(data);
}
