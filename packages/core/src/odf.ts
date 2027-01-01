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
  HeaderFooterFieldName,
  HeaderFooterParagraph,
  HeaderFooterRun,
  HeaderFooterSlot,
  PageMargins,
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
  FOOTER_DISTANCE_DEFAULT_MM,
  HEADER_DISTANCE_DEFAULT_MM,
  PAGE_WARNING_CODES,
  createEmptyHeaderFooterSet,
  matchPaperPreset,
  mmToCm,
  mmToPt,
  quantizeMm,
  resolvePageSetup,
  type ResolvedPageSetup
} from "./page-setup.ts";
import type { FormatWarning } from "./ooxml.ts";
import { CalcError, evaluateCellValue } from "./calc.ts";
import { createZip, readZip, zipText, type ZipEntry } from "./zip.ts";
import { attrOf, childrenOf, descendants, firstChild, firstDescendant, parseXml, serializeXml, textOf, xmlEscape, type XmlNode } from "./xml.ts";
import { defaultShapeBox, effectiveSlideShapes, syncSlideProjection } from "./impress.ts";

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
const NS_LOEXT = "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0";

const ODF_NAMESPACES =
  `xmlns:office="${NS_OFFICE}" xmlns:style="${NS_STYLE}" xmlns:text="${NS_TEXT}" xmlns:table="${NS_TABLE}" xmlns:draw="${NS_DRAW}" xmlns:fo="${NS_FO}" xmlns:xlink="${NS_XLINK}" xmlns:dc="${NS_DC}" xmlns:meta="${NS_META}" xmlns:number="${NS_NUMBER}" xmlns:svg="${NS_SVG}" xmlns:presentation="${NS_PRESENTATION}" xmlns:tfo="${NS_TFO}" xmlns:loext="${NS_LOEXT}"`;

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

function odfLengthMm(
  value: string | undefined,
  warnings?: FormatWarning[],
  field?: string
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const match = /^(-?(?:\d+(?:\.\d*)?|\.\d+))\s*([A-Za-z%]*)$/.exec(trimmed);
  if (!match) {
    if (warnings) warnings.push({ code: PAGE_WARNING_CODES.clamped, message: `Invalid ODF length${field ? ` for ${field}` : ""}: "${trimmed.slice(0, 40)}"` });
    return undefined;
  }
  const n = Number(match[1]);
  if (!Number.isFinite(n)) {
    if (warnings) warnings.push({ code: PAGE_WARNING_CODES.clamped, message: `Invalid ODF length${field ? ` for ${field}` : ""}` });
    return undefined;
  }
  const unit = (match[2] ?? "cm").toLowerCase();
  let mm: number;
  switch (unit) {
    case "mm":
      mm = n;
      break;
    case "cm":
      mm = n * 10;
      break;
    case "in":
      mm = n * 25.4;
      break;
    case "pt":
      mm = (n * 25.4) / 72;
      break;
    case "pc":
      mm = (n * 25.4) / 6;
      break;
    case "px":
      mm = (n * 25.4) / 96;
      break;
    default:
      if (warnings) warnings.push({ code: PAGE_WARNING_CODES.unsupported, message: `Unknown ODF length unit "${match[2]}"${field ? ` for ${field}` : ""}; using cm` });
      mm = n * 10;
      break;
  }
  return quantizeMm(mm);
}

function odfLengthCm(value: string | undefined): number | undefined {
  const mm = odfLengthMm(value);
  return mm === undefined ? undefined : mm / 10;
}

function odfCm(mm: number): string {
  return `${mmToCm(mm).toFixed(4)}cm`;
}

function addOdfWarning(warnings: FormatWarning[] | undefined, code: string, message: string, path?: string): void {
  if (!warnings) return;
  if (path) warnings.push({ code, message, path });
  else warnings.push({ code, message });
}

function manifestXml(
  mimetype: string,
  extra: Array<{ name: string; mediaType: string }> = []
): string {
  return `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="${NS_MANIFEST}" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>${extra.map((entry) => `<manifest:file-entry manifest:full-path="${xmlEscape(entry.name, true)}" manifest:media-type="${xmlEscape(entry.mediaType, true)}"/>`).join("")}</manifest:manifest>`;
}

function metaXml(title: string, now = new Date()): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `<?xml version="1.0" encoding="UTF-8"?><office:document-meta ${ODF_NAMESPACES} office:version="1.2"><office:meta><dc:title>${xmlEscape(title)}</dc:title><dc:creator>TheFreeOffice</dc:creator><meta:initial-creator>TheFreeOffice</meta:initial-creator><meta:creation-date>${iso}</meta:creation-date><dc:date>${iso}</dc:date><meta:generator>TheFreeOffice</meta:generator></office:meta></office:document-meta>`;
}

function odfPackage(
  mimetype: string,
  title: string,
  contentXml: string,
  stylesXml: string,
  extraFiles: Array<{ name: string; data: Uint8Array | string; mediaType: string }> = []
): Uint8Array {
  return createZip([
    { name: "mimetype", data: mimetype },
    { name: "META-INF/manifest.xml", data: manifestXml(mimetype, extraFiles.map((f) => ({ name: f.name, mediaType: f.mediaType }))) },
    { name: "content.xml", data: contentXml },
    { name: "styles.xml", data: stylesXml },
    { name: "meta.xml", data: metaXml(title) },
    ...extraFiles.map((f) => ({ name: f.name, data: f.data }))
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

function odtFieldElement(field: HeaderFooterFieldName): string {
  switch (field) {
    case "PAGE":
      return "<text:page-number/>";
    case "NUMPAGES":
      return "<text:page-count/>";
    case "DATE":
      return "<text:date/>";
    case "TIME":
      return "<text:time/>";
  }
}

function odtSlotHasContent(slot: HeaderFooterSlot): boolean {
  return slot.paragraphs.some((p) => p.runs.length > 0 && p.runs.some((r) => (r.field !== undefined) || ((r.text ?? "").length > 0)));
}

function odtSlotXml(slot: HeaderFooterSlot, tag: string, autoStyles: string[]): string {
  if (!slot.enabled) return "";
  if (slot.paragraphs.length === 0) return `<${tag}/>`;
  const paragraphs: string[] = [];
  for (const paragraph of slot.paragraphs) {
    let styleName: string | undefined;
    if (paragraph.align) {
      styleName = `HFAlign${autoStyles.length + 1}`;
      const align = paragraph.align === "left" ? "start" : paragraph.align === "right" ? "end" : paragraph.align;
      autoStyles.push(`<style:style style:name="${styleName}" style:family="paragraph"><style:paragraph-properties fo:text-align="${align}"/></style:style>`);
    }
    let inner = "";
    for (const run of paragraph.runs) {
      if (run.field) inner += odtFieldElement(run.field);
      else if (run.text) inner += xmlEscape(run.text);
    }
    const styleAttr = styleName ? ` text:style-name="${styleName}"` : "";
    if (inner) paragraphs.push(`<text:p${styleAttr}>${inner}</text:p>`);
    else paragraphs.push(`<text:p${styleAttr}/>`);
  }
  return `<${tag}>${paragraphs.join("")}</${tag}>`;
}

const ODT_NUM_FORMAT_OUT: Record<PageNumberFormat, string> = {
  decimal: "1",
  decimalZero: "01",
  upperRoman: "I",
  lowerRoman: "i",
  upperLetter: "A",
  lowerLetter: "a",
  chineseCounting: "一",
  chineseLegal: "壹"
};

const ODT_NUM_FORMAT_IN: Record<string, PageNumberFormat> = {
  "1": "decimal",
  "01": "decimalZero",
  "I": "upperRoman",
  "i": "lowerRoman",
  "A": "upperLetter",
  "a": "lowerLetter",
  "一": "chineseCounting",
  "壹": "chineseLegal"
};

const ODT_COLORS_DEFAULT = "#000000";

function odtColorHex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const clean = value.trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : undefined;
}

function odtLengthAttrValid(key: string): boolean {
  return /^(style|fo|loext|svg|draw|table|number):[A-Za-z][A-Za-z0-9-]*$/.test(key);
}

function odtSafeExtraAttr(key: string): boolean {
  if (!odtLengthAttrValid(key)) return false;
  const local = key.slice(key.indexOf(":") + 1);
  return /^[A-Za-z][A-Za-z0-9-]*$/.test(local);
}

function odtPageLayoutXml(
  name: string,
  page: ResolvedPageSetup,
  pageUsage: "left" | "right" | undefined,
  warnings: FormatWarning[]
): string {
  const attrs: string[] = [];
  attrs.push(`fo:page-width="${odfCm(page.widthMm)}"`);
  attrs.push(`fo:page-height="${odfCm(page.heightMm)}"`);
  attrs.push(`style:print-orientation="${page.orientation}"`);
  attrs.push(`fo:margin-top="${odfCm(page.margins.top)}"`);
  attrs.push(`fo:margin-right="${odfCm(page.margins.right)}"`);
  attrs.push(`fo:margin-bottom="${odfCm(page.margins.bottom)}"`);
  attrs.push(`fo:margin-left="${odfCm(page.margins.left)}"`);
  if (page.gutter > 0) {
    attrs.push(`loext:margin-gutter="${odfCm(page.gutter)}"`);
    if (page.gutterPosition !== "left") {
      addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, `ODT cannot express gutter position "${page.gutterPosition}"; approximated with left gutter`);
    }
  }
  if (pageUsage) attrs.push(`style:page-usage="${pageUsage}"`);
  if (page.pageBackground?.color) {
    const color = odtColorHex(page.pageBackground.color);
    if (color) attrs.push(`fo:background-color="${color}"`);
  }
  if (page.pageBorder) {
    const border = page.pageBorder;
    const widthPt = Math.max(0.25, mmToPt(border.widthMm)).toFixed(2).replace(/\.?0+$/, "");
    const color = odtColorHex(border.color) ?? ODT_COLORS_DEFAULT;
    const borderStyle = border.style === "single" ? "solid" : border.style;
    const borderValue = `${widthPt}pt ${borderStyle} ${color}`;
    for (const side of border.sides) attrs.push(`fo:border-${side}="${borderValue}"`);
    if (border.paddingMm !== undefined) attrs.push(`fo:padding="${odfCm(border.paddingMm)}"`);
  }
  if (page.pageNumbering.format !== "decimal") {
    attrs.push(`style:num-format="${xmlEscape(ODT_NUM_FORMAT_OUT[page.pageNumbering.format], true)}"`);
  }
  if (page.pageNumbering.start !== undefined) {
    attrs.push(`style:first-page-number="${page.pageNumbering.start}"`);
  }
  const columns = page.columns;
  let columnsXml = "";
  const defaultColumns = columns.count === 1 && columns.equalWidth && !columns.separator && columns.gapMm === COLUMN_GAP_DEFAULT_MM;
  if (!defaultColumns) {
    const colAttrs = [`fo:column-count="${columns.count}"`, `fo:column-gap="${odfCm(columns.gapMm)}"`];
    let inner = "";
    if (columns.separator) {
      inner += '<style:column-sep style:style="solid" style:width="0.5pt" style:color="#000000" style:height="100%" style:vertical-align="middle"/>';
    }
    if (!columns.equalWidth && columns.relativeWidths && columns.relativeWidths.length === columns.count) {
      const sum = columns.relativeWidths.reduce((a, b) => a + b, 0);
      for (const weight of columns.relativeWidths) {
        const pct = sum > 0 ? (weight / sum) * 100 : 100 / columns.count;
        inner += `<style:column style:rel-width="${pct.toFixed(4).replace(/\.?0+$/, "")}%"/>`;
      }
    }
    columnsXml = `<style:columns ${colAttrs.join(" ")}>${inner}</style:columns>`;
  }

  // Merge bounded raw attributes from extras (modeled values take precedence).
  const modeledAttrs = new Set([
    "fo:page-width",
    "fo:page-height",
    "style:print-orientation",
    "fo:margin-top",
    "fo:margin-right",
    "fo:margin-bottom",
    "fo:margin-left",
    "loext:margin-gutter",
    "style:page-usage",
    "fo:background-color",
    "fo:border-top",
    "fo:border-right",
    "fo:border-bottom",
    "fo:border-left",
    "fo:padding",
    "style:num-format",
    "style:first-page-number"
  ]);
  for (const side of BORDER_SIDES) modeledAttrs.add(`fo:border-${side}`);
  const extras = page.extras?.odt?.pageLayoutAttrs;
  if (extras) {
    for (const [key, value] of Object.entries(extras)) {
      if (!odtSafeExtraAttr(key)) {
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsafe ODT page-layout attribute "${key}" dropped`);
        continue;
      }
      if (modeledAttrs.has(key)) {
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw ODT page-layout attribute "${key}" conflicts with modeled value and was ignored`);
        continue;
      }
      attrs.push(`${key}="${xmlEscape(value, true)}"`);
    }
  }
  const propsXml = `<style:page-layout-properties ${attrs.join(" ")}>${columnsXml}</style:page-layout-properties>`;

  let headerStyleXml = "";
  const headerNeedsStyle = page.headerDistance !== HEADER_DISTANCE_DEFAULT_MM || page.headerDistance > page.margins.top;
  if (headerNeedsStyle) {
    const gap = Math.max(0, page.margins.top - page.headerDistance);
    if (page.headerDistance > page.margins.top) {
      addOdfWarning(warnings, PAGE_WARNING_CODES.exportDegraded, "ODT header distance exceeds top margin; header distance approximated as 0");
    }
    headerStyleXml = `<style:header-style><style:header-footer-properties fo:margin-bottom="${odfCm(gap)}"/></style:header-style>`;
  }
  let footerStyleXml = "";
  const footerNeedsStyle = page.footerDistance !== FOOTER_DISTANCE_DEFAULT_MM || page.footerDistance > page.margins.bottom;
  if (footerNeedsStyle) {
    const gap = Math.max(0, page.margins.bottom - page.footerDistance);
    if (page.footerDistance > page.margins.bottom) {
      addOdfWarning(warnings, PAGE_WARNING_CODES.exportDegraded, "ODT footer distance exceeds bottom margin; footer distance approximated as 0");
    }
    footerStyleXml = `<style:footer-style><style:header-footer-properties fo:margin-top="${odfCm(gap)}"/></style:footer-style>`;
  }
  return `<style:page-layout style:name="${name}">${propsXml}${headerStyleXml}${footerStyleXml}</style:page-layout>`;
}

function odtMasterPageXml(
  masterName: string,
  layoutName: string,
  page: ResolvedPageSetup,
  hfAutoStyles: string[],
  warnings: FormatWarning[]
): string {
  const attrs: string[] = [`style:name="${masterName}"`, `style:page-layout-name="${layoutName}"`];
  const extras = page.extras?.odt?.masterPageAttrs;
  const modeled = new Set(["style:name", "style:page-layout-name", "name", "page-layout-name"]);
  if (extras) {
    for (const [key, value] of Object.entries(extras)) {
      if (!odtSafeExtraAttr(key)) {
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsafe ODT master-page attribute "${key}" dropped`);
        continue;
      }
      if (modeled.has(key)) {
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Raw ODT master-page attribute "${key}" conflicts with modeled value and was ignored`);
        continue;
      }
      attrs.push(`${key}="${xmlEscape(value, true)}"`);
    }
  }
  const parts: string[] = [];
  const hiddenWarn = (label: string) => addOdfWarning(warnings, PAGE_WARNING_CODES.exportDegraded, `Hidden ODT ${label} slot content cannot be represented and was dropped`);
  for (const kind of ["header", "footer"] as const) {
    const set = kind === "header" ? page.headers : page.footers;
    const defaultSlot = set.default;
    if (!defaultSlot.enabled && odtSlotHasContent(defaultSlot)) hiddenWarn(`${kind} default`);
    if (defaultSlot.enabled) parts.push(odtSlotXml(defaultSlot, `style:${kind}`, hfAutoStyles));
    const evenSlot = set.even;
    if ((!page.oddEven || !evenSlot.enabled) && odtSlotHasContent(evenSlot)) hiddenWarn(`${kind} even`);
    if (page.oddEven && evenSlot.enabled) parts.push(odtSlotXml(evenSlot, `style:${kind}-left`, hfAutoStyles));
    const firstSlot = set.first;
    if ((!page.differentFirstPage || !firstSlot.enabled) && odtSlotHasContent(firstSlot)) hiddenWarn(`${kind} first`);
    if (page.differentFirstPage && firstSlot.enabled) parts.push(odtSlotXml(firstSlot, `loext:${kind}-first`, hfAutoStyles));
  }
  return `<style:master-page ${attrs.join(" ")}>${parts.join("")}</style:master-page>`;
}

export function exportOdt(doc: DocData, warnings: FormatWarning[] = []): Uint8Array {
  const title = doc.title || "Untitled";
  const rawSections = doc.writer?.sections ?? [];
  const firstPage = resolvePageSetup(doc.writer?.page ?? {}, warnings);
  const sectionPages: ResolvedPageSetup[] = [firstPage];
  const sectionStartTypes: Array<WriterSectionStartType | undefined> = [undefined];
  for (const section of rawSections) {
    sectionPages.push(resolvePageSetup(section.page, warnings));
    sectionStartTypes.push(section.startType);
  }
  const blocks = doc.writer?.blocks ?? [];
  const fonts = new Map<string, string>();
  const contentAutoStyles: string[] = [];
  const hfAutoStyles: string[] = [];
  let styleCounter = 0;
  const styleFor = (block: WriterBlock): string => {
    styleCounter++;
    const name = `P${styleCounter}`;
    contentAutoStyles.push(`<style:style style:name="${name}" style:family="paragraph">${odtParagraphStyle(block, fonts)}</style:style>`);
    return name;
  };

  const sectionBreakCount = blocks.filter((b) => b.type === "sectionBreak").length;
  if (sectionBreakCount !== rawSections.length) {
    addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, `ODT export saw ${sectionBreakCount} section breaks for ${rawSections.length} sections; sections approximated`);
  }
  const emittedSectionStyles = new Set<number>();
  const ensureSectionStyle = (n: number): string => {
    const styleName = `TfoSect${n}`;
    if (!emittedSectionStyles.has(n)) {
      emittedSectionStyles.add(n);
      const startType = sectionStartTypes[n - 1] ?? "nextPage";
      const breakBefore = startType === "nextColumn" ? "column" : startType === "continuous" ? "auto" : "page";
      contentAutoStyles.push(`<style:style style:name="${styleName}" style:family="paragraph" style:master-page-name="TfoSection${n}"><style:paragraph-properties fo:break-before="${breakBefore}"/></style:style>`);
    }
    return styleName;
  };
  let pageBreakStyleAdded = false;
  const pageBreakPara = (): string => {
    if (!pageBreakStyleAdded) {
      pageBreakStyleAdded = true;
      contentAutoStyles.push('<style:style style:name="TfoPageBreak" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>');
    }
    return '<text:p text:style-name="TfoPageBreak"/>';
  };

  const bodyParts: string[] = [];
  let tableIndex = 0;
  let sectionOrdinal = 0;
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i]!;
    if (block.type === "sectionBreak") {
      sectionOrdinal++;
      if (sectionOrdinal <= rawSections.length) {
        const styleName = ensureSectionStyle(sectionOrdinal + 1);
        bodyParts.push(`<text:p text:style-name="${styleName}"/>`);
      } else {
        addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "Extra ODT section break without matching section configuration was dropped");
      }
      i++;
      continue;
    }
    if (block.type === "pageBreak") {
      bodyParts.push(pageBreakPara());
      i++;
      continue;
    }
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
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NAMESPACES} office:version="1.2">${fontFaceDecls}<office:automatic-styles>${odfListStyles()}${contentAutoStyles.join("")}</office:automatic-styles><office:body><office:text>${bodyParts.join("")}</office:text></office:body></office:document-content>`;

  const layoutsXml: string[] = [];
  const mastersXml: string[] = [];
  let rawExtrasWarned = false;
  for (let idx = 0; idx < sectionPages.length; idx++) {
    const page = sectionPages[idx]!;
    if (!rawExtrasWarned && (page.extras?.odt?.rawXml?.length ?? 0) > 0) {
      rawExtrasWarned = true;
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, "Raw ODT page-layout XML from extras is not re-emitted on export; edited page setup takes precedence");
    }
    const layoutName = `pm${idx + 1}`;
    const masterName = idx === 0 ? "Standard" : `TfoSection${idx + 1}`;
    const startType = idx === 0 ? undefined : sectionStartTypes[idx];
    let pageUsage: "left" | "right" | undefined;
    if (startType === "evenPage") {
      pageUsage = "left";
      addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT approximates evenPage section start with page-usage left");
    } else if (startType === "oddPage") {
      pageUsage = "right";
      addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT approximates oddPage section start with page-usage right");
    }
    layoutsXml.push(odtPageLayoutXml(layoutName, page, pageUsage, warnings));
    mastersXml.push(odtMasterPageXml(masterName, layoutName, page, hfAutoStyles, warnings));
  }
  const stylesFonts = fonts.size
    ? `<office:font-face-decls>${[...fonts.entries()].map(([family, name]) => `<style:font-face style:name="${name}" svg:font-family="${xmlEscape(family, true)}"/>`).join("")}</office:font-face-decls>`
    : "";
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NAMESPACES} office:version="1.2">${stylesFonts}<office:styles/><office:automatic-styles>${hfAutoStyles.join("")}${layoutsXml.join("")}</office:automatic-styles><office:master-styles>${mastersXml.join("")}</office:master-styles></office:document-styles>`;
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

interface OdtPageStyleInfo {
  align?: TextAlign;
  parent?: string;
  masterPageName?: string;
  breakBefore?: string;
}

function parseOdtPageStyles(roots: Array<XmlNode | undefined>): Map<string, OdtPageStyleInfo> {
  const map = new Map<string, OdtPageStyleInfo>();
  for (const root of roots) {
    if (!root) continue;
    for (const style of descendants(root, "style")) {
      const family = attrOf(style, "family");
      if (family && family !== "paragraph") continue;
      const name = attrOf(style, "name");
      if (!name) continue;
      const info: OdtPageStyleInfo = map.get(name) ?? {};
      const align = attrOf(style, "text-align");
      if (align && ["left", "center", "right", "justify", "start", "end"].includes(align)) {
        info.align = align === "start" ? "left" : align === "end" ? "right" : (align as TextAlign);
      }
      const parent = attrOf(style, "parent-style-name");
      if (parent) info.parent = parent;
      const master = attrOf(style, "master-page-name");
      if (master) info.masterPageName = master;
      const pProps = firstChild(style, "paragraph-properties");
      if (pProps) {
        const pAlign = attrOf(pProps, "text-align");
        if (pAlign && ["left", "center", "right", "justify", "start", "end"].includes(pAlign)) {
          info.align = pAlign === "start" ? "left" : pAlign === "end" ? "right" : (pAlign as TextAlign);
        }
        const br = attrOf(pProps, "break-before");
        if (br) info.breakBefore = br;
      }
      map.set(name, info);
    }
  }
  return map;
}

function odtResolveAlign(styleName: string | undefined, pageStyles: Map<string, OdtPageStyleInfo>): TextAlign | undefined {
  let current = styleName;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const info = pageStyles.get(current);
    if (!info) return undefined;
    if (info.align) return info.align;
    current = info.parent;
  }
  return undefined;
}

function odtResolvePageStyle(styleName: string | undefined, pageStyles: Map<string, OdtPageStyleInfo>): OdtPageStyleInfo {
  const out: OdtPageStyleInfo = {};
  let current = styleName;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const info = pageStyles.get(current);
    if (!info) break;
    if (!out.align && info.align) out.align = info.align;
    if (!out.masterPageName && info.masterPageName) out.masterPageName = info.masterPageName;
    if (!out.breakBefore && info.breakBefore) out.breakBefore = info.breakBefore;
    current = info.parent;
  }
  return out;
}

function odfSerializeNode(node: XmlNode): string {
  const attrs = Object.entries(node.attrs)
    .map(([key, value]) => ` ${key}="${xmlEscape(value, true)}"`)
    .join("");
  if (node.children.length === 0 && node.content.length === 0) return `<${node.name}${attrs}/>`;
  let inner = "";
  for (const part of node.content) {
    inner += typeof part === "string" ? xmlEscape(part) : odfSerializeNode(part);
  }
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}

function odfLocal(key: string): string {
  const idx = key.indexOf(":");
  return idx >= 0 ? key.slice(idx + 1) : key;
}

interface OdtMasterInfo {
  name: string;
  page: ResolvedPageSetup;
  pageUsage?: string;
}

function parseOdtHeaderFooterSlot(
  node: XmlNode,
  pageStyles: Map<string, OdtPageStyleInfo>,
  rawXml: string[],
  warnings: FormatWarning[],
  partPath: string
): HeaderFooterSlot {
  const display = attrOf(node, "display");
  const enabled = display === undefined || (display.trim().toLowerCase() !== "false" && display.trim().toLowerCase() !== "none");
  const paragraphs: HeaderFooterParagraph[] = [];
  const parseParagraph = (p: XmlNode): HeaderFooterParagraph => {
    const styleName = attrOf(p, "style-name");
    const align = odtResolveAlign(styleName, pageStyles);
    const runs: HeaderFooterRun[] = [];
    const pushText = (text: string): void => {
      if (!text) return;
      const last = runs[runs.length - 1];
      if (last && last.field === undefined) last.text = (last.text ?? "") + text;
      else runs.push({ text });
    };
    const pushField = (field: HeaderFooterFieldName): void => {
      runs.push({ field });
    };
    const visit = (parent: XmlNode): void => {
      for (const part of parent.content) {
        if (typeof part === "string") {
          pushText(part);
          continue;
        }
        switch (part.local) {
          case "page-number":
            pushField("PAGE");
            break;
          case "page-count":
            pushField("NUMPAGES");
            break;
          case "date":
            pushField("DATE");
            break;
          case "time":
            pushField("TIME");
            break;
          case "line-break":
            pushText("\n");
            break;
          case "tab":
            pushText("\t");
            break;
          case "s":
            pushText(" ".repeat(Math.max(1, Number(attrOf(part, "c") ?? 1) || 1)));
            break;
          case "span":
          case "a":
          case "meta":
          case "note-citation":
            visit(part);
            break;
          default: {
            addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT header/footer element <${part.name}> degraded to text`, partPath);
            rawXml.push(odfSerializeNode(part));
            const text = textOf(part);
            if (text) pushText(text);
            break;
          }
        }
      }
    };
    visit(p);
    const paragraph: HeaderFooterParagraph = { runs };
    if (align) paragraph.align = align;
    return paragraph;
  };
  for (const child of node.children) {
    if (child.local === "p") {
      paragraphs.push(parseParagraph(child));
    } else if (child.local === "h") {
      paragraphs.push(parseParagraph(child));
    } else {
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT header/footer block <${child.name}> degraded to text`, partPath);
      rawXml.push(odfSerializeNode(child));
      const text = textOf(child).trim();
      if (text) paragraphs.push({ runs: [{ text }] });
    }
  }
  return { enabled, paragraphs };
}

const ODT_MODELED_PLP_ATTRS = new Set([
  "page-width",
  "page-height",
  "print-orientation",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin",
  "background-color",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "padding",
  "margin-gutter",
  "num-format",
  "first-page-number",
  "page-usage"
]);

function parseOdtBorder(
  props: XmlNode,
  warnings: FormatWarning[]
): { border?: WriterPageBorderPlaceholder; rawAttrs: Record<string, string> } {
  const rawAttrs: Record<string, string> = {};
  const specs: Array<{ side: "top" | "right" | "bottom" | "left"; widthMm: number; style: WriterPageBorderPlaceholder["style"]; color: string }> = [];
  let complex = false;
  for (const side of BORDER_SIDES) {
    const raw = attrOf(props, `border-${side}`);
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed.toLowerCase() === "none" || trimmed.toLowerCase() === "hidden") continue;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 3) {
      complex = true;
      rawAttrs[`fo:border-${side}`] = raw;
      continue;
    }
    const widthToken = tokens[0]!;
    const styleToken = tokens[1]!.toLowerCase();
    const colorToken = tokens[2]!;
    const widthMm = odfLengthMm(widthToken, warnings, `fo:border-${side}`);
    const style = styleToken === "solid" || styleToken === "single" ? "single" : styleToken === "double" ? "double" : styleToken === "dotted" ? "dotted" : styleToken === "dashed" ? "dashed" : undefined;
    const color = odtColorHex(colorToken);
    if (widthMm === undefined || style === undefined || color === undefined) {
      complex = true;
      rawAttrs[`fo:border-${side}`] = raw;
      continue;
    }
    specs.push({ side, widthMm, style, color });
  }
  if (specs.length === 0) return { rawAttrs };
  const first = specs[0]!;
  const uniform = specs.every((s) => s.widthMm === first.widthMm && s.style === first.style && s.color === first.color);
  if (!uniform || complex) {
    for (const side of BORDER_SIDES) {
      const raw = attrOf(props, `border-${side}`);
      if (raw !== undefined) rawAttrs[`fo:border-${side}`] = raw;
    }
    addOdfWarning(warnings, PAGE_WARNING_CODES.decorRawOnly, "Complex/differing ODT page borders preserved as raw extras");
    return { rawAttrs };
  }
  const border: WriterPageBorderPlaceholder = {
    sides: specs.map((s) => s.side),
    style: first.style,
    widthMm: first.widthMm,
    color: first.color
  };
  const paddingRaw = attrOf(props, "padding");
  if (paddingRaw !== undefined) {
    const paddingMm = odfLengthMm(paddingRaw, warnings, "fo:padding");
    if (paddingMm !== undefined) border.paddingMm = paddingMm;
  }
  return { border, rawAttrs };
}

function parseOdtColumns(columnsNode: XmlNode, warnings: FormatWarning[]): WriterColumns {
  const countRaw = attrOf(columnsNode, "column-count");
  let count = 1;
  if (countRaw !== undefined) {
    const n = Number(countRaw);
    if (Number.isFinite(n)) count = Math.trunc(n);
    else addOdfWarning(warnings, PAGE_WARNING_CODES.clamped, "Invalid ODT fo:column-count; using 1");
  }
  let gapMm = COLUMN_GAP_DEFAULT_MM;
  const gapRaw = attrOf(columnsNode, "column-gap");
  if (gapRaw !== undefined) {
    const parsedGap = odfLengthMm(gapRaw, warnings, "fo:column-gap");
    if (parsedGap !== undefined) gapMm = parsedGap;
  }
  const sep = firstChild(columnsNode, "column-sep");
  const separator = Boolean(sep);
  if (sep) {
    const sepStyle = attrOf(sep, "style");
    const sepWidth = attrOf(sep, "width");
    const sepColor = attrOf(sep, "color");
    const sepHeight = attrOf(sep, "height");
    const sepVAlign = attrOf(sep, "vertical-align");
    const isDefault = (sepStyle ?? "solid") === "solid" && (sepWidth ?? "0.5pt") === "0.5pt" && (sepColor ?? "#000000").toLowerCase() === "#000000" && (sepHeight ?? "100%") === "100%" && (sepVAlign ?? "middle") === "middle";
    if (!isDefault) {
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, "ODT column separator styling details preserved as raw extras");
    }
  }
  let equalWidth = true;
  let relativeWidths: number[] | undefined;
  const colNodes = childrenOf(columnsNode, "column");
  if (colNodes.length > 0) {
    const widths: number[] = [];
    let sawRel = false;
    for (const col of colNodes) {
      const raw = attrOf(col, "rel-width");
      if (raw === undefined) continue;
      const n = Number(raw.replace("%", ""));
      if (Number.isFinite(n) && n > 0) {
        widths.push(n);
        sawRel = true;
      } else {
        addOdfWarning(warnings, PAGE_WARNING_CODES.clamped, "Invalid ODT column relative width; ignoring");
      }
    }
    if (sawRel && widths.length === colNodes.length) {
      equalWidth = false;
      relativeWidths = widths;
      if (countRaw === undefined) count = widths.length;
    }
  }
  const out: WriterColumns = { count, equalWidth, gapMm, separator };
  if (relativeWidths) out.relativeWidths = relativeWidths;
  return out;
}

function parseOdtMasterPage(
  master: XmlNode,
  layoutNode: XmlNode | undefined,
  pageStyles: Map<string, OdtPageStyleInfo>,
  warnings: FormatWarning[]
): OdtMasterInfo {
  const masterName = attrOf(master, "name") ?? "Standard";
  const rawXml: string[] = [];
  const pageLayoutAttrs: Record<string, string> = {};
  const masterPageAttrs: Record<string, string> = {};
  const rawPage: Partial<WriterPageSetup> = {};

  if (!layoutNode) {
    addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `ODT master-page "${masterName}" references a missing page-layout; using A4 defaults`);
  }

  let widthMm = 210;
  let heightMm = 297;
  let orientationRaw: string | undefined;
  let pageUsage: string | undefined;

  const modeledMasterAttrs = new Set(["name", "page-layout-name"]);
  for (const [key, value] of Object.entries(master.attrs)) {
    if (key === "xmlns" || key.startsWith("xmlns:")) continue;
    const local = odfLocal(key);
    if (modeledMasterAttrs.has(local)) continue;
    masterPageAttrs[key] = value;
    addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT master-page attribute "${key}" preserved as raw extras`, "styles.xml");
  }

  const headers = createEmptyHeaderFooterSet();
  const footers = createEmptyHeaderFooterSet();
  let sawLeft = false;
  let sawFirst = false;
  for (const child of master.children) {
    const local = child.local;
    if (local === "header" || local === "footer" || local === "header-left" || local === "footer-left" || local === "header-first" || local === "footer-first") {
      const kind: "header" | "footer" = local.startsWith("header") ? "header" : "footer";
      const variant: "default" | "first" | "even" = local.endsWith("-left") ? "even" : local.endsWith("-first") ? "first" : "default";
      if (variant === "even") sawLeft = true;
      if (variant === "first") sawFirst = true;
      const slot = parseOdtHeaderFooterSlot(child, pageStyles, rawXml, warnings, "styles.xml");
      if (kind === "header") headers[variant] = slot;
      else footers[variant] = slot;
    } else {
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT master-page element <${child.name}> preserved as raw extras`, "styles.xml");
      rawXml.push(odfSerializeNode(child));
    }
  }
  rawPage.headers = headers;
  rawPage.footers = footers;
  rawPage.differentFirstPage = sawFirst;
  rawPage.oddEven = sawLeft;

  if (layoutNode) {
    for (const [key, value] of Object.entries(layoutNode.attrs)) {
      if (key === "xmlns" || key.startsWith("xmlns:")) continue;
      if (odfLocal(key) === "name") continue;
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT page-layout attribute "${key}" preserved as raw extras`, "styles.xml");
      rawXml.push(`<style:page-layout ${key}="${xmlEscape(value, true)}"/>`);
    }
    const props = firstChild(layoutNode, "page-layout-properties");
    if (props) {
      let sawSideMargin = false;
      const margins = { top: 20, right: 20, bottom: 20, left: 20 };
      const readMarginSide = (side: keyof PageMargins): number | undefined => {
        const v = attrOf(props, `margin-${side}`);
        return v === undefined ? undefined : odfLengthMm(v, warnings, `fo:margin-${side}`);
      };
      const sideValues: Record<string, number | undefined> = {
        top: readMarginSide("top"),
        right: readMarginSide("right"),
        bottom: readMarginSide("bottom"),
        left: readMarginSide("left")
      };
      for (const side of BORDER_SIDES) {
        const v = sideValues[side];
        if (v !== undefined) {
          sawSideMargin = true;
          margins[side] = v;
        }
      }
      if (!sawSideMargin) {
        const shorthand = attrOf(props, "margin");
        if (shorthand !== undefined) {
          const v = odfLengthMm(shorthand, warnings, "fo:margin");
          if (v !== undefined) {
            margins.top = v;
            margins.right = v;
            margins.bottom = v;
            margins.left = v;
          }
        }
      }
      rawPage.margins = margins;

      const widthRaw = attrOf(props, "page-width");
      const heightRaw = attrOf(props, "page-height");
      if (widthRaw !== undefined) {
        const v = odfLengthMm(widthRaw, warnings, "fo:page-width");
        if (v !== undefined) widthMm = v;
      }
      if (heightRaw !== undefined) {
        const v = odfLengthMm(heightRaw, warnings, "fo:page-height");
        if (v !== undefined) heightMm = v;
      }
      orientationRaw = attrOf(props, "print-orientation");
      let orientation: "portrait" | "landscape" | undefined;
      if (widthMm !== heightMm) {
        orientation = widthMm > heightMm ? "landscape" : "portrait";
        if (orientationRaw !== undefined && orientationRaw !== orientation) {
          addOdfWarning(warnings, PAGE_WARNING_CODES.clamped, "ODT print-orientation conflicts with page dimensions; dimensions take precedence");
        }
      } else if (orientationRaw === "portrait" || orientationRaw === "landscape") {
        orientation = orientationRaw;
      }
      rawPage.widthMm = widthMm;
      rawPage.heightMm = heightMm;
      rawPage.orientation = orientation;

      const matched = matchPaperPreset(widthMm, heightMm);
      if (matched) rawPage.size = matched;
      else {
        rawPage.size = "custom";
        addOdfWarning(warnings, PAGE_WARNING_CODES.presetInferred, "ODT page size does not match a known preset; using custom");
      }

      const gutterRaw = attrOf(props, "margin-gutter");
      if (gutterRaw !== undefined) {
        const gutter = odfLengthMm(gutterRaw, warnings, "loext:margin-gutter");
        if (gutter !== undefined) {
          rawPage.gutter = gutter;
          rawPage.gutterPosition = "left";
          if (gutter > 0) {
            addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT gutter position cannot be represented; approximated as left gutter");
          }
        }
      }

      // Background / borders.
      const bgRaw = attrOf(props, "background-color");
      if (bgRaw !== undefined) {
        const lower = bgRaw.trim().toLowerCase();
        if (lower === "transparent" || lower === "none" || lower === "") {
          rawPage.pageBackground = null;
        } else {
          const color = odtColorHex(bgRaw);
          if (color) rawPage.pageBackground = { color };
          else {
            addOdfWarning(warnings, PAGE_WARNING_CODES.decorRawOnly, "Complex ODT page background preserved as raw extras");
            pageLayoutAttrs["fo:background-color"] = bgRaw;
          }
        }
      }
      const borderParsed = parseOdtBorder(props, warnings);
      if (borderParsed.border) rawPage.pageBorder = borderParsed.border;
      for (const [key, value] of Object.entries(borderParsed.rawAttrs)) pageLayoutAttrs[key] = value;

      // Page numbering.
      const numFormatRaw = attrOf(props, "num-format");
      let numberFormat: PageNumberFormat = "decimal";
      if (numFormatRaw !== undefined) {
        const mapped = ODT_NUM_FORMAT_IN[numFormatRaw.trim()];
        if (mapped) numberFormat = mapped;
        else addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unknown ODT page number format "${numFormatRaw.slice(0, 40)}" degraded to decimal`);
      }
      let numberStart: number | undefined;
      const startRaw = attrOf(props, "first-page-number");
      if (startRaw !== undefined && startRaw.trim() !== "") {
        const n = Number(startRaw);
        if (Number.isFinite(n)) numberStart = n;
        else addOdfWarning(warnings, PAGE_WARNING_CODES.clamped, "Invalid ODT style:first-page-number; ignored");
      }
      if (numFormatRaw !== undefined || numberStart !== undefined) {
        rawPage.pageNumbering = { format: numberFormat, ...(numberStart !== undefined ? { start: numberStart } : {}) };
      }

      // Columns.
      const columnsNode = firstChild(props, "columns");
      if (columnsNode) {
        rawPage.columns = parseOdtColumns(columnsNode, warnings);
        const sep = firstChild(columnsNode, "column-sep");
        if (sep) {
          const sepStyle = attrOf(sep, "style") ?? "solid";
          const sepWidth = attrOf(sep, "width") ?? "0.5pt";
          const sepColor = attrOf(sep, "color") ?? "#000000";
          const sepHeight = attrOf(sep, "height") ?? "100%";
          const sepVAlign = attrOf(sep, "vertical-align") ?? "middle";
          const isDefault = sepStyle === "solid" && sepWidth === "0.5pt" && sepColor.toLowerCase() === "#000000" && sepHeight === "100%" && sepVAlign === "middle";
          if (!isDefault) rawXml.push(odfSerializeNode(sep));
        }
      }

      // Attributes on page-layout-properties.
      for (const [key, value] of Object.entries(props.attrs)) {
        if (key === "xmlns" || key.startsWith("xmlns:")) continue;
        const local = odfLocal(key);
        const prefix = key.includes(":") ? key.slice(0, key.indexOf(":")) : "";
        if (!["fo", "style", "loext", "svg", "draw", "table", "number"].includes(prefix)) {
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsafe ODT page-layout attribute "${key}" dropped`, "styles.xml");
          continue;
        }
        if (ODT_MODELED_PLP_ATTRS.has(local)) {
          if (local === "page-usage") pageUsage = value;
          continue;
        }
        const isDecor = local.startsWith("border-line-width") || local === "shadow" || local.includes("background-image");
        if (local.startsWith("layout-grid-") || local === "dynamic-spacing") {
          pageLayoutAttrs[key] = value;
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT page-layout feature "${key}" preserved as raw extras`, "styles.xml");
        } else if (isDecor) {
          pageLayoutAttrs[key] = value;
          addOdfWarning(warnings, PAGE_WARNING_CODES.decorRawOnly, `Unsupported ODT page decoration "${key}" preserved as raw extras`, "styles.xml");
        } else {
          pageLayoutAttrs[key] = value;
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT page-layout attribute "${key}" preserved as raw extras`, "styles.xml");
        }
      }
      for (const child of props.children) {
        if (child.local === "columns") continue;
        rawXml.push(odfSerializeNode(child));
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT page-layout element <${child.name}> preserved as raw extras`, "styles.xml");
      }
    }
    // Header/footer distance styles.
    const headerStyle = firstChild(layoutNode, "header-style");
    if (headerStyle) {
      const hfp = firstDescendant(headerStyle, "header-footer-properties");
      if (hfp) {
        const mb = attrOf(hfp, "margin-bottom");
        if (mb !== undefined) {
          const mbMm = odfLengthMm(mb, warnings, "fo:margin-bottom");
          if (mbMm !== undefined) rawPage.headerDistance = Math.max(0, (rawPage.margins?.top ?? 20) - mbMm);
        }
        for (const child of hfp.children) {
          rawXml.push(odfSerializeNode(child));
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT header-footer property <${child.name}> preserved as raw extras`, "styles.xml");
        }
        for (const [key, value] of Object.entries(hfp.attrs)) {
          if (key === "xmlns" || key.startsWith("xmlns:")) continue;
          if (odfLocal(key) === "margin-bottom") continue;
          rawXml.push(`<style:header-footer-properties ${key}="${xmlEscape(value, true)}"/>`);
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT header-footer property "${key}" preserved as raw extras`, "styles.xml");
        }
      }
      for (const child of headerStyle.children) {
        if (child.local !== "header-footer-properties") {
          rawXml.push(odfSerializeNode(child));
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT header-style element <${child.name}> preserved as raw extras`, "styles.xml");
        }
      }
    }
    const footerStyle = firstChild(layoutNode, "footer-style");
    if (footerStyle) {
      const hfp = firstDescendant(footerStyle, "header-footer-properties");
      if (hfp) {
        const mt = attrOf(hfp, "margin-top");
        if (mt !== undefined) {
          const mtMm = odfLengthMm(mt, warnings, "fo:margin-top");
          if (mtMm !== undefined) rawPage.footerDistance = Math.max(0, (rawPage.margins?.bottom ?? 20) - mtMm);
        }
        for (const child of hfp.children) {
          rawXml.push(odfSerializeNode(child));
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT footer property <${child.name}> preserved as raw extras`, "styles.xml");
        }
        for (const [key, value] of Object.entries(hfp.attrs)) {
          if (key === "xmlns" || key.startsWith("xmlns:")) continue;
          if (odfLocal(key) === "margin-top") continue;
          rawXml.push(`<style:header-footer-properties ${key}="${xmlEscape(value, true)}"/>`);
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT footer property "${key}" preserved as raw extras`, "styles.xml");
        }
      }
      for (const child of footerStyle.children) {
        if (child.local !== "header-footer-properties") {
          rawXml.push(odfSerializeNode(child));
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT footer-style element <${child.name}> preserved as raw extras`, "styles.xml");
        }
      }
    }
    for (const child of layoutNode.children) {
      if (child.local === "page-layout-properties" || child.local === "header-style" || child.local === "footer-style") continue;
      rawXml.push(odfSerializeNode(child));
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT page-layout element <${child.name}> preserved as raw extras`, "styles.xml");
    }
  }

  const extrasOdt: NonNullable<WriterPageExtras["odt"]> = {};
  if (Object.keys(pageLayoutAttrs).length > 0) extrasOdt.pageLayoutAttrs = pageLayoutAttrs;
  if (Object.keys(masterPageAttrs).length > 0) extrasOdt.masterPageAttrs = masterPageAttrs;
  if (rawXml.length > 0) extrasOdt.rawXml = rawXml;
  if (Object.keys(extrasOdt).length > 0) {
    rawPage.extras = { sourceFormat: "odt", odt: extrasOdt };
  }
  const page = resolvePageSetup(rawPage, warnings);
  return { name: masterName, page, ...(pageUsage ? { pageUsage } : {}) };
}

interface OdtPagesResult {
  masters: Map<string, OdtMasterInfo>;
  masterOrder: string[];
  defaultMasterName?: string;
  pageStyles: Map<string, OdtPageStyleInfo>;
}

function parseOdtPages(stylesRoot: XmlNode | undefined, contentRoot: XmlNode, warnings: FormatWarning[]): OdtPagesResult {
  const pageStyles = parseOdtPageStyles([stylesRoot, contentRoot]);
  const layouts = new Map<string, XmlNode>();
  for (const root of [stylesRoot, contentRoot]) {
    if (!root) continue;
    for (const layout of descendants(root, "page-layout")) {
      const name = attrOf(layout, "name");
      if (name && !layouts.has(name)) layouts.set(name, layout);
    }
  }
  const masterNodes: XmlNode[] = [];
  for (const root of [stylesRoot, contentRoot]) {
    if (!root) continue;
    for (const masterStyles of descendants(root, "master-styles")) {
      for (const child of masterStyles.children) {
        if (child.local === "master-page") masterNodes.push(child);
      }
    }
  }
  const masters = new Map<string, OdtMasterInfo>();
  const masterOrder: string[] = [];
  for (const master of masterNodes) {
    const name = attrOf(master, "name") ?? `Master${masterOrder.length + 1}`;
    if (masters.has(name)) continue;
    const layoutName = attrOf(master, "page-layout-name");
    const layoutNode = layoutName ? layouts.get(layoutName) : [...layouts.values()][0];
    const info = parseOdtMasterPage(master, layoutNode, pageStyles, warnings);
    masters.set(name, info);
    masterOrder.push(name);
  }
  const defaultMasterName = masters.has("Standard") ? "Standard" : masterOrder[0];
  return { masters, masterOrder, defaultMasterName, pageStyles };
}

function parseOdtBlockFormat(styleName: string | undefined, styles: Map<string, OdtStyleInfo>): Partial<WriterBlock> {
  if (!styleName) return {};
  return { ...(styles.get(styleName)?.block ?? {}) };
}

function parseOdtContent(
  contentRoot: XmlNode,
  styles: Map<string, OdtStyleInfo>,
  pages: OdtPagesResult,
  warnings: FormatWarning[]
): { blocks: WriterBlock[]; sectionPages: ResolvedPageSetup[]; sectionStarts: WriterSectionStartType[] } {
  const body = firstDescendant(contentRoot, "body");
  const textRoot = firstChild(body, "text");
  if (!textRoot) throw new TfoError("E_IMPORT_FAILED", "ODT content has no office:text body");
  const blocks: WriterBlock[] = [];
  const sectionPages: ResolvedPageSetup[] = [];
  const sectionStarts: WriterSectionStartType[] = [];
  let currentMasterName: string | undefined = pages.defaultMasterName;
  const initialMasterInfo = currentMasterName ? pages.masters.get(currentMasterName) : undefined;
  if (initialMasterInfo) sectionPages.push(initialMasterInfo.page);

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

  const switchSection = (masterName: string, breakBefore: string | undefined, sourceStyle: string): boolean => {
    if (masterName === currentMasterName) return false;
    const info = pages.masters.get(masterName);
    if (!info) {
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `ODT style "${sourceStyle}" references unknown master-page "${masterName}"`);
      return false;
    }
    let startType: WriterSectionStartType;
    const br = (breakBefore ?? "").toLowerCase();
    if (br === "column") startType = "nextColumn";
    else if (br === "auto" || br === "") {
      startType = br === "auto" ? "continuous" : "nextPage";
      if (br === "") addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT section start type missing; approximated as nextPage");
    } else if (br === "page" || br === "always" || br === "left" || br === "right") {
      if (info.pageUsage === "left") {
        startType = "evenPage";
        addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT page-usage left approximated as evenPage section start");
      } else if (info.pageUsage === "right") {
        startType = "oddPage";
        addOdfWarning(warnings, PAGE_WARNING_CODES.sectionApproximated, "ODT page-usage right approximated as oddPage section start");
      } else if (br === "left") startType = "evenPage";
      else if (br === "right") startType = "oddPage";
      else startType = "nextPage";
    } else {
      addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `Unsupported ODT break-before "${br}" degraded to nextPage`);
      startType = "nextPage";
    }
    currentMasterName = masterName;
    const newIndex = sectionPages.length;
    sectionPages.push(info.page);
    sectionStarts.push(startType);
    blocks.push({ id: newId("b"), type: "sectionBreak", text: "", sectionId: `sec-${newIndex}` });
    return true;
  };

  const processParagraph = (child: XmlNode, heading: boolean): void => {
    const styleName = attrOf(child, "style-name");
    const pageStyle = odtResolvePageStyle(styleName, pages.pageStyles);
    const breakBefore = pageStyle.breakBefore;
    const text = elementText(child);
    let switched = false;
    if (pageStyle.masterPageName && pageStyle.masterPageName !== currentMasterName) {
      switched = switchSection(pageStyle.masterPageName, breakBefore, styleName ?? "");
    }
    const br = (breakBefore ?? "").toLowerCase();
    if (br && br !== "auto") {
      if (switched) {
        // Section start handled by the sectionBreak block.
      } else if (br === "page" || br === "always") {
        blocks.push({ id: newId("b"), type: "pageBreak", text: "" });
      } else if (br === "column" || br === "left" || br === "right" || br === "even" || br === "odd") {
        addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `ODT break-before "${br}" approximated as normal text flow`);
      }
    }
    if (switched && text.length === 0) return;
    if (heading) {
      const level = Math.max(1, Math.min(6, Number(attrOf(child, "outline-level") ?? 1) || 1));
      blocks.push({ id: newId("b"), type: "heading", level, text, ...parseOdtBlockFormat(styleName, styles) });
    } else {
      blocks.push({ id: newId("b"), type: "paragraph", text, ...parseOdtBlockFormat(styleName, styles) });
    }
  };

  const processNodes = (nodes: XmlNode[]): void => {
    for (const child of nodes) {
      if (child.local === "h" || child.local === "p") {
        processParagraph(child, child.local === "h");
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
      } else if (child.local === "section") {
        const extraAttrs = Object.keys(child.attrs).filter((key) => key !== "xmlns" && !key.startsWith("xmlns:") && odfLocal(key) !== "name");
        if (extraAttrs.length > 0) {
          addOdfWarning(warnings, PAGE_WARNING_CODES.unsupported, `ODT text:section attributes (${extraAttrs.join(", ")}) are not modeled; section content flattened`);
        }
        processNodes(child.children);
      }
    }
  };
  processNodes(textRoot.children);
  return { blocks, sectionPages, sectionStarts };
}

export async function importOdt(entries: Map<string, ZipEntry>, titleFallback: string, warnings?: FormatWarning[]): Promise<DocData> {
  const contentXml = zipText(entries, "content.xml");
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "ODT package is missing content.xml");
  const contentRoot = parseXml(contentXml);
  const stylesXml = zipText(entries, "styles.xml");
  const stylesRoot = stylesXml ? parseXml(stylesXml) : undefined;
  const warningList: FormatWarning[] = warnings ?? [];
  const styles = parseOdtStyles(contentRoot, stylesRoot);
  const pages = parseOdtPages(stylesRoot, contentRoot, warningList);
  const parsed = parseOdtContent(contentRoot, styles, pages, warningList);
  const blocks: WriterBlock[] = parsed.blocks.length > 0 ? parsed.blocks : [{ id: newId("b"), type: "paragraph", text: "" }];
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
  const writerData: NonNullable<DocData["writer"]> = {
    blocks,
    page: parsed.sectionPages[0] ?? resolvePageSetup({}, warningList)
  };
  if (parsed.sectionPages.length > 1) {
    const sections: Array<{ id: string; startType: WriterSectionStartType; page: ResolvedPageSetup }> = [];
    for (let i = 1; i < parsed.sectionPages.length; i++) {
      sections.push({
        id: `sec-${i}`,
        startType: parsed.sectionStarts[i - 1] ?? "nextPage",
        page: parsed.sectionPages[i]!
      });
    }
    writerData.sections = sections;
  }
  return { kind: "writer", title, writer: writerData };
}

/* ========================================================================== */
/* Calc -> ODS / ODS -> Calc                                                   */
/* ========================================================================== */

interface ParsedA1Ref {
  colAbs: boolean;
  col: string;
  rowAbs: boolean;
  row: number;
  end: number;
}

function parseA1At(src: string, at: number): ParsedA1Ref | null {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/.exec(src.slice(at));
  if (!m) return null;
  const end = at + m[0].length;
  const next = src[end] ?? "";
  if (next && /[A-Za-z0-9_.(!]/.test(next)) return null;
  const row = Number(m[4]);
  if (!Number.isFinite(row) || row < 1) return null;
  return { colAbs: m[1] === "$", col: m[2]!.toUpperCase(), rowAbs: m[3] === "$", row, end };
}

function parseColumnRangeAt(src: string, at: number): { c1Abs: boolean; c1: string; c2Abs: boolean; c2: string; end: number } | null {
  const m = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/.exec(src.slice(at));
  if (!m) return null;
  const end = at + m[0].length;
  const next = src[end] ?? "";
  if (next && /[A-Za-z0-9_.(]/.test(next)) return null;
  return { c1Abs: m[1] === "$", c1: m[2]!.toUpperCase(), c2Abs: m[3] === "$", c2: m[4]!.toUpperCase(), end };
}

function parseInternalSheetPrefix(src: string, at: number): { sheet: string; end: number } | null {
  if (src[at] === "'") {
    let j = at + 1;
    let name = "";
    let closed = false;
    while (j < src.length) {
      if (src[j] === "'") {
        if (src[j + 1] === "'") {
          name += "'";
          j += 2;
          continue;
        }
        closed = true;
        j++;
        break;
      }
      name += src[j]!;
      j++;
    }
    if (!closed || src[j] !== "!") return null;
    return { sheet: name, end: j + 1 };
  }
  const m = /^[A-Za-z0-9_.\u0080-\uFFFF]+/.exec(src.slice(at));
  if (!m) return null;
  const end = at + m[0].length;
  if (src[end] !== "!") return null;
  return { sheet: m[0], end: end + 1 };
}

function odfSheetName(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
}

function formatOdfAddress(colAbs: boolean, col: string, rowAbs: boolean, row: number): string {
  return `${colAbs ? "$" : ""}${col.toUpperCase()}${rowAbs ? "$" : ""}${row}`;
}

function toOdfFormula(formula: string): string {
  if (/^of:=/i.test(formula)) return formula;
  let out = "";
  let i = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  const parseRefAt = (start: number): { text: string; end: number } | null => {
    let pos = start;
    let sheet = "";
    const sheetPrefix = parseInternalSheetPrefix(formula, pos);
    if (sheetPrefix) {
      sheet = sheetPrefix.sheet;
      pos = sheetPrefix.end;
    }
    const loc = sheet ? `$${odfSheetName(sheet)}.` : ".";
    const colRange = parseColumnRangeAt(formula, pos);
    if (colRange) {
      return {
        text: `[${loc}${colRange.c1Abs ? "$" : ""}${colRange.c1}:.${colRange.c2Abs ? "$" : ""}${colRange.c2}]`,
        end: colRange.end
      };
    }
    const first = parseA1At(formula, pos);
    if (!first) return null;
    const firstAddr = formatOdfAddress(first.colAbs, first.col, first.rowAbs, first.row);
    if (formula[first.end] === ":") {
      let pos2 = first.end + 1;
      const sheet2 = parseInternalSheetPrefix(formula, pos2);
      if (sheet2) pos2 = sheet2.end;
      const second = parseA1At(formula, pos2);
      if (second) {
        const secondLoc = sheet2 && sheet2.sheet !== sheet ? `$${odfSheetName(sheet2.sheet)}.` : ".";
        return {
          text: `[${loc}${firstAddr}:${secondLoc}${formatOdfAddress(second.colAbs, second.col, second.rowAbs, second.row)}]`,
          end: second.end
        };
      }
    }
    return { text: `[${loc}${firstAddr}]`, end: first.end };
  };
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
    if (ch === "[") {
      bracketDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      out += ch;
      i++;
      continue;
    }
    if (bracketDepth === 0) {
      if (ch === "{") {
        braceDepth++;
        out += ch;
        i++;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        out += ch;
        i++;
        continue;
      }
      if (braceDepth > 0) {
        if (ch === ",") {
          out += ";";
          i++;
          continue;
        }
        if (ch === ";") {
          out += "|";
          i++;
          continue;
        }
      } else {
        const prev = i > 0 ? formula[i - 1]! : "";
        if (prev === "" || !/[A-Za-z0-9_.\]]/.test(prev)) {
          const ref = parseRefAt(i);
          if (ref && ref.end > i) {
            out += ref.text;
            i = ref.end;
            continue;
          }
        }
        if (ch === ",") {
          out += ";";
          i++;
          continue;
        }
      }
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
    out += ch;
    i++;
  }
  return `of:=${out}`;
}

function splitOdfRangeAddress(content: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inQuote = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (ch === "'") {
      if (inQuote && content[i + 1] === "'") {
        i++;
        continue;
      }
      inQuote = !inQuote;
    } else if (ch === ":" && !inQuote) {
      parts.push(content.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(content.slice(start));
  return parts;
}

function isValidOdfAddress(address: string): boolean {
  return /^\$?[A-Za-z]{1,3}(?:\$?[1-9][0-9]*)?$/.test(address) || /^\$?[1-9][0-9]*$/.test(address);
}

function parseOdfRefPart(part: string): { sheet: string | null; address: string } | null {
  const s = part.trim();
  if (!s) return null;
  let i = 0;
  if (s[0] === "$" && s[1] === "'") i = 1;
  if (s[i] === "'") {
    const startQuote = i;
    let j = startQuote + 1;
    let name = "";
    let closed = false;
    while (j < s.length) {
      if (s[j] === "'") {
        if (s[j + 1] === "'") {
          name += "'";
          j += 2;
          continue;
        }
        closed = true;
        j++;
        break;
      }
      name += s[j]!;
      j++;
    }
    if (!closed || s[j] !== ".") return null;
    const address = s.slice(j + 1);
    if (!isValidOdfAddress(address)) return null;
    return { sheet: name, address };
  }
  if (s[0] === ".") {
    const address = s.slice(1);
    if (!isValidOdfAddress(address)) return null;
    return { sheet: null, address };
  }
  const dot = s.indexOf(".");
  if (dot < 0) return null;
  let sheet = s.slice(0, dot);
  if (sheet.startsWith("$")) sheet = sheet.slice(1);
  if (!sheet) return null;
  const address = s.slice(dot + 1);
  if (!isValidOdfAddress(address)) return null;
  return { sheet, address };
}

function formatInternalSheetName(sheet: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet)) return sheet;
  return `'${sheet.replace(/'/g, "''")}'`;
}

function uppercaseAddress(address: string): string {
  return address.replace(/[A-Za-z]{1,3}/g, (letters) => letters.toUpperCase());
}

function fromOdfBracket(content: string): string {
  const trimmed = content.trim();
  if (/^#REF!$/i.test(trimmed)) return "#REF!";
  const parts = splitOdfRangeAddress(content);
  if (parts.length < 1 || parts.length > 2) return `[${content}]`;
  const first = parseOdfRefPart(parts[0]!);
  if (!first) return `[${content}]`;
  const firstText = first.sheet ? `${formatInternalSheetName(first.sheet)}!${uppercaseAddress(first.address)}` : uppercaseAddress(first.address);
  if (parts.length === 1) return firstText;
  const second = parseOdfRefPart(parts[1]!);
  if (!second) return `[${content}]`;
  const secondAddr = uppercaseAddress(second.address);
  if (!second.sheet || second.sheet === first.sheet) return `${firstText}:${secondAddr}`;
  return `${firstText}:${formatInternalSheetName(second.sheet)}!${secondAddr}`;
}

function fromOdfFormula(formula: string): string {
  const f = formula.trim().replace(/^of:=/i, "").replace(/^=/, "");
  let out = "";
  let i = 0;
  let braceDepth = 0;
  while (i < f.length) {
    const ch = f[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < f.length) {
        if (f[j] === '"') {
          if (f[j + 1] === '"') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out += f.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "[") {
      let j = i + 1;
      let closed = -1;
      while (j < f.length) {
        if (f[j] === "'") {
          j++;
          while (j < f.length) {
            if (f[j] === "'") {
              if (f[j + 1] === "'") {
                j += 2;
                continue;
              }
              j++;
              break;
            }
            j++;
          }
          continue;
        }
        if (f[j] === "]") {
          closed = j;
          break;
        }
        j++;
      }
      if (closed > i) {
        out += fromOdfBracket(f.slice(i + 1, closed));
        i = closed + 1;
        continue;
      }
    }
    if (ch === "{") {
      braceDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      out += ch;
      i++;
      continue;
    }
    if (braceDepth > 0) {
      if (ch === ";") {
        out += ",";
        i++;
        continue;
      }
      if (ch === "|") {
        out += ";";
        i++;
        continue;
      }
    } else if (ch === ";") {
      out += ",";
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return `=${out}`;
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

const ODP_PAGE_W_MM = 280;
const ODP_PAGE_H_MM = 157.5;

const ODP_IMAGE_MIME_BY_EXT: Record<string, string> = {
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

const ODP_IMAGE_EXT_BY_MIME: Record<string, string> = {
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

function odfBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  const maybeBtoa = (globalThis as unknown as { btoa?: (data: string) => string }).btoa;
  if (typeof maybeBtoa === "function") return maybeBtoa(binary);
  const bufferCtor = (globalThis as unknown as { Buffer?: { from: (data: Uint8Array | string, enc?: string) => { toString: (enc: string) => string } } }).Buffer;
  if (bufferCtor) return bufferCtor.from(bytes).toString("base64");
  return binary;
}

function odfBase64ToBytes(data: string): Uint8Array | undefined {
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

function odpImageFormat(image: SlideImage | undefined): { ext: string; mime: string } {
  const mime = image?.mime?.toLowerCase();
  if (mime && ODP_IMAGE_EXT_BY_MIME[mime]) return { ext: ODP_IMAGE_EXT_BY_MIME[mime]!, mime };
  const source = image?.name ?? image?.href ?? "";
  const match = /\.([A-Za-z0-9]+)$/.exec(source);
  const ext = match?.[1]?.toLowerCase();
  if (ext && ODP_IMAGE_MIME_BY_EXT[ext]) return { ext, mime: ODP_IMAGE_MIME_BY_EXT[ext]! };
  return { ext: "png", mime: "image/png" };
}

function odpClassFor(shape: SlideShape, layout: SlideLayout): string | undefined {
  if (shape.placeholder === "title") return "title";
  if (shape.placeholder === "subtitle") return "subtitle";
  if (shape.placeholder === "body") return layout === "title" || layout === "section" ? "subtitle" : "outline";
  if (shape.placeholder === "other") return "text";
  if (shape.kind === "text-box") return "text";
  return undefined;
}

function odpShapeTag(shape: SlideShape): "rect" | "ellipse" {
  const geometry = (shape.geometry ?? "").toLowerCase();
  return geometry === "ellipse" || geometry === "circle" || geometry === "oval" ? "ellipse" : "rect";
}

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
  let graphicCounter = 0;
  let paragraphCounter = 0;
  const mediaFiles: Array<{ name: string; data: Uint8Array; mediaType: string }> = [];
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
  const textParagraphs = (text: string, style: string): string =>
    text.split("\n").map((line) => `<text:p text:style-name="${style}">${xmlEscape(line)}</text:p>`).join("");
  const lenAttr = (mm: number): string => `${(mm / 10).toFixed(4)}cm`;
  const pages = slides
    .map((slide, index) => {
      const layout: SlideLayout = slide.layout ?? "title-content";
      const styleName = pageStyleFor(slide.background);
      const styleAttr = styleName ? ` draw:style-name="${styleName}"` : "";
      const parts: string[] = [];
      const shapes = effectiveSlideShapes(slide);
      for (const [shapeIndex, shape] of shapes.entries()) {
        const x = Math.max(0, Math.min(1, shape.x));
        const y = Math.max(0, Math.min(1, shape.y));
        const w = Math.max(0.005, Math.min(1, shape.width));
        const h = Math.max(0.005, Math.min(1, shape.height));
        const gName = `gr${++graphicCounter}`;
        const pName = `Psh${++paragraphCounter}`;
        const gProps: string[] = [];
        const fill = shape.fill === "none" ? "none" : hex(shape.fill);
        if (fill === "none") gProps.push('draw:fill="none"');
        else if (fill) gProps.push('draw:fill="solid"', `draw:fill-color="#${fill.toLowerCase()}"`);
        else gProps.push('draw:fill="none"');
        const stroke = shape.stroke === "none" ? "none" : hex(shape.stroke);
        if (stroke === "none") gProps.push('draw:stroke="none"');
        else if (stroke) {
          gProps.push('draw:stroke="solid"', `svg:stroke-color="#${stroke.toLowerCase()}"`);
          if (shape.strokeWidth !== undefined) gProps.push(`svg:stroke-width="${Math.max(0, Math.min(100, shape.strokeWidth)).toFixed(2)}pt"`);
        } else gProps.push('draw:stroke="none"');
        if (shape.rotation) gProps.push(`style:rotation-angle="${shape.rotation}"`);
        if (shape.verticalAlign) gProps.push(`draw:textarea-vertical-align="${shape.verticalAlign}"`);
        gProps.push('fo:padding="0cm"');
        autoStyles.push(`<style:style style:name="${gName}" style:family="graphic"><style:graphic-properties ${gProps.join(" ")}/></style:style>`);
        const pProps: string[] = [];
        if (shape.align) pProps.push(`fo:text-align="${shape.align === "left" ? "start" : shape.align === "right" ? "end" : shape.align === "justify" ? "justify" : "center"}"`);
        autoStyles.push(`<style:style style:name="${pName}" style:family="paragraph">${pProps.length ? `<style:paragraph-properties ${pProps.join(" ")}/>` : ""}<style:text-properties fo:font-size="${Math.max(4, Math.min(400, shape.fontSize ?? 18))}pt"${shape.bold ? ' fo:font-weight="bold"' : ""}${shape.italic ? ' fo:font-style="italic"' : ""}${shape.underline ? ' style:text-underline-style="solid"' : ""}${shape.color && hex(shape.color) ? ` fo:color="#${hex(shape.color)!.toLowerCase()}"` : ""}/></style:style>`);
        const idAttr = xmlEscape(shape.id, true);
        const nameAttr = shape.name ? ` draw:name="${xmlEscape(shape.name, true)}"` : "";
        const geometryAttr = shape.geometry ? ` tfo:geometry="${xmlEscape(shape.geometry, true)}"` : "";
        const commonAttrs = `draw:style-name="${gName}" draw:layer="layout" draw:id="${idAttr}"${nameAttr} svg:x="${lenAttr(x * ODP_PAGE_W_MM)}" svg:y="${lenAttr(y * ODP_PAGE_H_MM)}" svg:width="${lenAttr(w * ODP_PAGE_W_MM)}" svg:height="${lenAttr(h * ODP_PAGE_H_MM)}"${geometryAttr}`;
        if (shape.kind === "unknown" && shape.rawXml) {
          parts.push(shape.rawXml);
          continue;
        }
        if (shape.kind === "image" && shape.image?.dataBase64) {
          const bytes = odfBase64ToBytes(shape.image.dataBase64);
          if (bytes) {
            const { ext, mime } = odpImageFormat(shape.image);
            const mediaName = `Pictures/image${index + 1}-${mediaFiles.length + 1}.${ext}`;
            mediaFiles.push({ name: mediaName, data: bytes, mediaType: mime });
            parts.push(`<draw:frame ${commonAttrs}><draw:image xlink:href="${xmlEscape(mediaName, true)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`);
            continue;
          }
        }
        if (shape.kind === "image" && shape.image?.href) {
          parts.push(`<draw:frame ${commonAttrs}><draw:image xlink:href="${xmlEscape(shape.image.href, true)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`);
          continue;
        }
        const text = shape.text ?? "";
        const isGeometric = shape.kind === "shape";
        const className = odpClassFor(shape, layout);
        const classAttr = className ? ` presentation:class="${className}"` : "";
        if (isGeometric) {
          const tag = odpShapeTag(shape);
          const paragraphs = text ? textParagraphs(text, pName) : "";
          parts.push(`<draw:${tag} ${commonAttrs}${classAttr}>${paragraphs}</draw:${tag}>`);
        } else {
          parts.push(`<draw:frame ${commonAttrs}${classAttr}><draw:text-box>${text ? textParagraphs(text, pName) : `<text:p text:style-name="${pName}"/>`}</draw:text-box></draw:frame>`);
        }
      }
      const notes = slide.notes
        ? `<presentation:notes><draw:page draw:name="Notes ${index + 1}"><draw:frame draw:style-name="gr1" draw:layer="layout" svg:width="20cm" svg:height="10cm" svg:x="1cm" svg:y="1cm" presentation:class="notes"><draw:text-box>${textParagraphs(slide.notes, "Pnotes")}</draw:text-box></draw:frame></draw:page></presentation:notes>`
        : "";
      return `<draw:page draw:name="Slide${index + 1}"${styleAttr} draw:master-page-name="Default" tfo:layout="${layout}">${parts.join("")}${notes}</draw:page>`;
    })
    .join("");
  const contentXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NAMESPACES} office:version="1.2"><office:automatic-styles>${autoStyles.join("")}</office:automatic-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ODF_NAMESPACES} office:version="1.2"><office:styles/><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`;
  return odfPackage(MIME.odp, title, contentXml, stylesXml, mediaFiles);
}

function odpInlineText(node: XmlNode): string {
  let out = "";
  for (const part of node.content) {
    if (typeof part === "string") out += part;
    else if (part.local === "s") {
      const count = Math.max(1, Math.min(1000, Number(attrOf(part, "c") ?? "1") || 1));
      out += " ".repeat(count);
    } else if (part.local === "line-break") out += "\n";
    else if (part.local === "tab") out += "\t";
    else out += odpInlineText(part);
  }
  return out;
}

function parseOdpPageText(frame: XmlNode): string {
  const textBox = firstChild(frame, "text-box");
  if (textBox) return childrenOf(textBox, "p").map((p) => odpInlineText(p)).join("\n");
  return childrenOf(frame, "p").map((p) => odpInlineText(p)).join("\n");
}

interface OdpImportStyle {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  rotation?: number;
  verticalAlign?: "top" | "middle" | "bottom";
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: TextAlign;
  color?: string;
}

function odpPointSize(value: string | undefined): number | undefined {
  const mm = odfLengthMm(value);
  if (mm === undefined) return undefined;
  const pt = (mm * 72) / 25.4;
  return pt > 0 ? Math.max(4, Math.min(400, Math.round(pt * 100) / 100)) : undefined;
}

function parseOdpGraphicStyle(style: XmlNode): OdpImportStyle {
  const result: OdpImportStyle = {};
  const props = firstChild(style, "graphic-properties");
  if (!props) return result;
  const fillKind = (attrOf(props, "fill") ?? "").toLowerCase();
  if (fillKind === "none") result.fill = "none";
  else if (fillKind === "solid") {
    const color = hex(attrOf(props, "fill-color"));
    if (color) result.fill = `#${color.toLowerCase()}`;
  }
  const strokeKind = (attrOf(props, "stroke") ?? "").toLowerCase();
  if (strokeKind === "none") result.stroke = "none";
  else if (strokeKind === "solid") {
    const color = hex(attrOf(props, "stroke-color"));
    if (color) result.stroke = `#${color.toLowerCase()}`;
    const widthMm = odfLengthMm(attrOf(props, "stroke-width"));
    if (widthMm !== undefined) result.strokeWidth = Math.max(0, Math.min(100, (widthMm * 72) / 25.4));
  }
  const rotation = Number(attrOf(props, "rotation-angle"));
  if (Number.isFinite(rotation)) result.rotation = Math.max(-360, Math.min(360, rotation));
  const verticalAlign = (attrOf(props, "textarea-vertical-align") ?? "").toLowerCase();
  if (verticalAlign === "top" || verticalAlign === "middle" || verticalAlign === "bottom") result.verticalAlign = verticalAlign;
  return result;
}

function parseOdpTextStyle(style: XmlNode): OdpImportStyle {
  const result: OdpImportStyle = {};
  const pProps = firstChild(style, "paragraph-properties");
  const tProps = firstChild(style, "text-properties");
  const align = (attrOf(pProps, "text-align") ?? "").toLowerCase();
  if (align === "center") result.align = "center";
  else if (align === "end" || align === "right") result.align = "right";
  else if (align === "justify") result.align = "justify";
  else if (align === "start" || align === "left") result.align = "left";
  if (tProps) {
    const size = odpPointSize(attrOf(tProps, "font-size"));
    if (size !== undefined) result.fontSize = size;
    const weight = (attrOf(tProps, "font-weight") ?? "").toLowerCase();
    if (weight) result.bold = weight === "bold" || Number(weight) >= 600;
    const fontStyle = (attrOf(tProps, "font-style") ?? "").toLowerCase();
    if (fontStyle) result.italic = fontStyle === "italic" || fontStyle === "oblique";
    const underline = (attrOf(tProps, "text-underline-style") ?? "").toLowerCase();
    if (underline) result.underline = underline !== "none";
    const color = hex(attrOf(tProps, "color"));
    if (color) result.color = `#${color.toLowerCase()}`;
  }
  return result;
}

export async function importOdp(entries: Map<string, ZipEntry>, titleFallback: string): Promise<DocData> {
  const contentXml = zipText(entries, "content.xml");
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "ODP package is missing content.xml");
  const root = parseXml(contentXml);
  const rootNamespaces: Record<string, string> = {};
  for (const [key, value] of Object.entries(root.attrs)) {
    if (key === "xmlns" || key.startsWith("xmlns:")) rootNamespaces[key] = value;
  }
  const pageStyles = new Map<string, string>();
  const graphicStyles = new Map<string, OdpImportStyle>();
  const textStyles = new Map<string, OdpImportStyle>();
  const readStyles = (auto: XmlNode | undefined) => {
    if (!auto) return;
    for (const style of childrenOf(auto, "style")) {
      const name = attrOf(style, "name");
      const family = attrOf(style, "family");
      if (!name) continue;
      if (family === "drawing-page") {
        const props = firstChild(style, "drawing-page-properties");
        const color = props ? hex(attrOf(props, "fill-color")) : undefined;
        if (color) pageStyles.set(name, `#${color.toLowerCase()}`);
      } else if (family === "graphic") {
        graphicStyles.set(name, parseOdpGraphicStyle(style));
      } else if (family === "paragraph") {
        textStyles.set(name, parseOdpTextStyle(style));
      }
    }
  };
  readStyles(firstDescendant(root, "automatic-styles"));
  const stylesXml = zipText(entries, "styles.xml");
  if (stylesXml) {
    try {
      const styleRoot = parseXml(stylesXml);
      readStyles(firstDescendant(styleRoot, "automatic-styles"));
      readStyles(firstDescendant(styleRoot, "styles"));
    } catch {
      /* ignore malformed styles */
    }
  }
  const presentation = firstDescendant(root, "presentation");
  if (!presentation) throw new TfoError("E_IMPORT_FAILED", "ODP content has no office:presentation body");
  const slides: Slide[] = [];
  for (const page of childrenOf(presentation, "page")) {
    const shapes: SlideShape[] = [];
    const usedIds = new Set<string>();
    const shapeTags = new Set([
      "frame", "rect", "ellipse", "circle", "custom-shape", "path", "line", "polyline", "polygon", "connector", "caption", "measure"
    ]);
    const collect = (container: XmlNode) => {
      for (const child of container.children) {
        const local = child.local;
        if (local === "g") {
          collect(child);
          continue;
        }
        if (local === "notes") continue;
        if (!shapeTags.has(local)) continue;
        const cls = (attrOf(child, "class") ?? "").toLowerCase();
        if (cls === "notes") continue;
        let placeholder: SlidePlaceholder | undefined;
        if (cls === "title") placeholder = "title";
        else if (cls === "subtitle") placeholder = "subtitle";
        else if (cls === "outline" || cls === "body") placeholder = "body";
        else if (cls === "text") placeholder = undefined;
        else if (cls) placeholder = "other";
        const rawId = attrOf(child, "id");
        const baseId = rawId || `shape-${shapes.length + 1}`;
        let shapeId = baseId;
        let dup = 2;
        while (usedIds.has(shapeId)) shapeId = `${baseId}-${dup++}`;
        usedIds.add(shapeId);
        const name = attrOf(child, "name");
        const styleName = attrOf(child, "style-name");
        const graphic = styleName ? graphicStyles.get(styleName) : undefined;
        const xMm = odfLengthMm(attrOf(child, "x"));
        const yMm = odfLengthMm(attrOf(child, "y"));
        const wMm = odfLengthMm(attrOf(child, "width"));
        const hMm = odfLengthMm(attrOf(child, "height"));
        const fallback = defaultShapeBox("title-content", placeholder);
        const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
        const x = xMm !== undefined ? round(Math.max(0, Math.min(1, xMm / ODP_PAGE_W_MM))) : fallback.x;
        const y = yMm !== undefined ? round(Math.max(0, Math.min(1, yMm / ODP_PAGE_H_MM))) : fallback.y;
        const width = wMm !== undefined ? round(Math.max(0.005, Math.min(1, wMm / ODP_PAGE_W_MM))) : fallback.width;
        const height = hMm !== undefined ? round(Math.max(0.005, Math.min(1, hMm / ODP_PAGE_H_MM))) : fallback.height;
        const geoAttr = attrOf(child, "geometry");
        let geometry: string | undefined = geoAttr;
        if (!geometry) {
          if (local === "ellipse" || local === "circle") geometry = "ellipse";
          else if (local === "rect") geometry = "rect";
          else if (local === "custom-shape") geometry = "custom";
          else if (local === "path" || local === "line" || local === "polyline" || local === "polygon" || local === "connector") geometry = "path";
        }
        const imageNode = local === "frame" ? firstDescendant(child, "image") : undefined;
        const textBox = firstChild(child, "text-box");
        const directText = childrenOf(child, "p");
        let text = "";
        if (textBox) text = parseOdpPageText(child);
        else if (directText.length > 0) text = childrenOf(child, "p").map((p) => odpInlineText(p)).join("\n");
        let image: SlideImage | undefined;
        if (imageNode) {
          const href = attrOf(imageNode, "href");
          if (href) {
            image = { href };
            if (/^https?:/i.test(href)) {
              // external image reference only
            } else {
              const partPath = href.replace(/^\.?\//, "");
              const entry = entries.get(partPath) ?? entries.get(href);
              const baseName = partPath.split("/").pop();
              if (baseName) image.name = baseName;
              const extMatch = /\.([A-Za-z0-9]+)$/.exec(baseName ?? href);
              const mime = extMatch ? ODP_IMAGE_MIME_BY_EXT[extMatch[1]!.toLowerCase()] : undefined;
              if (mime) image.mime = mime;
              if (entry && entry.data.length > 0) image.dataBase64 = odfBytesToBase64(entry.data);
            }
          }
        }
        let kind: SlideShape["kind"] = "unknown";
        let rawXml: string | undefined;
        if (image) kind = "image";
        else if (local === "frame") {
          if (textBox || placeholder || text) kind = "text-box";
          else {
            const serialized = serializeXml({ ...child, attrs: { ...rootNamespaces, ...child.attrs } });
            if (serialized.length <= 65_000) rawXml = serialized;
            kind = "unknown";
            if (!geometry) geometry = undefined;
          }
        } else kind = "shape";
        const shape: SlideShape = {
          id: shapeId,
          kind,
          ...(name ? { name } : {}),
          ...(placeholder ? { placeholder } : {}),
          x,
          y,
          width,
          height,
          ...(geometry ? { geometry } : {}),
          ...(text ? { text: text.slice(0, 100_000) } : {}),
          ...(image ? { image } : {}),
          ...(rawXml ? { rawXml } : {})
        };
        if (graphic) {
          if (graphic.fill !== undefined) shape.fill = graphic.fill;
          if (graphic.stroke !== undefined) shape.stroke = graphic.stroke;
          if (graphic.strokeWidth !== undefined) shape.strokeWidth = graphic.strokeWidth;
          if (graphic.rotation !== undefined) shape.rotation = graphic.rotation;
          if (graphic.verticalAlign !== undefined) shape.verticalAlign = graphic.verticalAlign;
        }
        const firstParagraph = textBox ? firstChild(textBox, "p") : directText[0];
        const pStyleName = attrOf(firstParagraph, "style-name");
        const textStyle = pStyleName ? textStyles.get(pStyleName) : undefined;
        if (textStyle) {
          if (textStyle.fontSize !== undefined) shape.fontSize = textStyle.fontSize;
          if (textStyle.bold !== undefined) shape.bold = textStyle.bold;
          if (textStyle.italic !== undefined) shape.italic = textStyle.italic;
          if (textStyle.underline !== undefined) shape.underline = textStyle.underline;
          if (textStyle.align !== undefined) shape.align = textStyle.align;
          if (textStyle.color !== undefined) shape.color = textStyle.color;
        }
        shapes.push(shape);
      }
    };
    collect(page);
    const titleShape = shapes.find((shape) => shape.placeholder === "title" && (shape.text ?? "").length > 0);
    const title = titleShape?.text ?? "";
    const body = shapes
      .filter((shape) => shape !== titleShape && (shape.text ?? "").length > 0)
      .map((shape) => shape.text ?? "")
      .join("\n");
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
        : title && body
          ? "title-content"
          : title
            ? "title"
            : "blank";
    const slide: Slide = {
      id: newId("s"),
      title,
      body,
      ...(notes ? { notes } : {}),
      layout,
      ...(background ? { background } : {}),
      ...(shapes.length > 0 ? { shapes } : {})
    };
    syncSlideProjection(slide);
    slides.push(slide);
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

export async function importOdfPackage(entries: Map<string, ZipEntry>, fileName: string, warnings?: FormatWarning[]): Promise<DocData> {
  const lower = fileName.toLowerCase();
  const mimetype = zipText(entries, "mimetype")?.trim();
  const contentXml = zipText(entries, "content.xml");
  const titleFallback = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Untitled";
  if (!contentXml) throw new TfoError("E_IMPORT_FAILED", "OpenDocument package is missing content.xml");
  if (mimetype === MIME.odt || lower.endsWith(".odt")) return importOdt(entries, titleFallback, warnings);
  if (mimetype === MIME.ods || lower.endsWith(".ods")) return importOds(entries, titleFallback);
  if (mimetype === MIME.odp || lower.endsWith(".odp")) return importOdp(entries, titleFallback);
  try {
    const root = parseXml(contentXml);
    const body = firstDescendant(root, "body");
    if (firstChild(body, "text")) return importOdt(entries, titleFallback, warnings);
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
