/**
 * Clean-room document export helpers (plain text, Markdown, HTML and CSV).
 * These produce portable snapshots from the semantic document model and are
 * shared by desktop, mobile and automated tests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type {
  CalcCellStyle,
  DocData,
  HeaderFooterSlot,
  WriterBlock,
  WriterColumns
} from "./types.ts";
import { formatCellDisplay } from "./calc.ts";
import {
  COLUMN_GAP_DEFAULT_MM,
  FOOTER_DISTANCE_DEFAULT_MM,
  HEADER_DISTANCE_DEFAULT_MM,
  PAGE_WARNING_CODES,
  resolvePageSetup
} from "./page-setup.ts";
import type { FormatWarning } from "./ooxml.ts";

export type ExportFormat = "txt" | "md" | "html" | "csv";

export interface ExportedDocument {
  filename: string;
  mime: string;
  content: string;
}

export interface ExportedDocumentReport extends ExportedDocument {
  warnings: FormatWarning[];
}

function warn(warnings: FormatWarning[], code: string, message: string): void {
  warnings.push({ code, message });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function safeBaseName(title: string): string {
  const cleaned = (title || "document").replace(/[\\/:*?"<>|]/g, "_").trim();
  return cleaned || "document";
}

function slotHasContent(slot: HeaderFooterSlot | undefined): boolean {
  if (!slot) return false;
  return slot.paragraphs.some((p) =>
    p.runs.some((r) => r.field !== undefined || ((r.text ?? "").length > 0))
  );
}

function slotHasVisibleContent(slot: HeaderFooterSlot | undefined): boolean {
  return Boolean(slot?.enabled && slotHasContent(slot));
}

function mdFlatText(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, " ").replace(/[ \t]+/g, " ").trim();
}

function htmlSlotContent(slot: HeaderFooterSlot | undefined, legacy: string): string {
  if (slot && slot.enabled && slotHasContent(slot)) {
    return slot.paragraphs
      .map((p) =>
        p.runs
          .map((r) => {
            if (r.field) return `<span class="tfo-field" data-tfo-field="${r.field}">{${r.field}}</span>`;
            return escapeHtml(r.text ?? "");
          })
          .join("")
      )
      .join("<br>");
  }
  return escapeHtml(legacy);
}

function writerBlockMarkdown(block: WriterBlock, index: number): string {
  if (block.type === "table") {
    const rows = block.rows ?? [];
    if (rows.length === 0) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
    const header = line(rows[0] ?? []);
    const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
    return [header, separator, ...rows.slice(1).map(line)].join("\n");
  }
  let prefix = "";
  if (block.type === "heading") prefix = `${"#".repeat(Math.max(1, Math.min(6, block.level ?? 1)))} `;
  else if (block.type === "list") {
    const pad = "  ".repeat(Math.max(0, Math.min(8, block.indent ?? 0)));
    prefix = block.listStyle === "number" ? `${pad}${index + 1}. ` : `${pad}- `;
  }
  let text = block.text;
  if (text && (block.bold || block.italic || block.strike || block.underline)) {
    text = block.italic ? `*${text}*` : text;
    if (block.bold) text = `**${text}**`;
    if (block.strike) text = `~~${text}~~`;
    if (block.underline) text = `<u>${text}</u>`;
  }
  return `${prefix}${text}`;
}

function writerBlockHtml(block: WriterBlock): string {
  if (block.type === "table") {
    const rows = block.rows ?? [];
    const body = rows
      .map((row, r) => {
        const tag = block.headerRow !== false && r === 0 ? "th" : "td";
        return `<tr>${row.map((cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`).join("")}</tr>`;
      })
      .join("");
    return `<table>${body}</table>`;
  }
  const styles: string[] = [];
  if (block.bold) styles.push("font-weight:700");
  if (block.italic) styles.push("font-style:italic");
  const deco = [block.underline ? "underline" : "", block.strike ? "line-through" : ""].filter(Boolean).join(" ");
  if (deco) styles.push(`text-decoration:${deco}`);
  if (block.align) styles.push(`text-align:${block.align}`);
  if (block.fontSize) styles.push(`font-size:${block.fontSize}px`);
  if (block.fontFamily) styles.push(`font-family:${escapeHtml(block.fontFamily)}`);
  if (block.color) styles.push(`color:${escapeHtml(block.color)}`);
  if (block.highlight) styles.push(`background:${escapeHtml(block.highlight)}`);
  if (block.lineSpacing) styles.push(`line-height:${block.lineSpacing}`);
  if (block.indent) styles.push(`margin-inline-start:${block.indent * 2}em`);
  const attr = styles.length ? ` style="${styles.join(";")}"` : "";
  const content = escapeHtml(block.text).replace(/\n/g, "<br>");
  if (block.type === "heading") {
    const level = Math.max(1, Math.min(6, block.level ?? 1));
    return `<h${level}${attr}>${content}</h${level}>`;
  }
  if (block.type === "list") return `<li${attr}>${content}</li>`;
  return `<p${attr}>${content}</p>`;
}

function combineListItemRuns(htmlBlocks: string[]): string {
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length > 0) {
      out.push(`<ul>${list.join("")}</ul>`);
      list = [];
    }
  };
  for (const item of htmlBlocks) {
    if (item.startsWith("<li")) list.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out.join("\n");
}

function calcBounds(doc: DocData): { maxRow: number; maxCol: number } {
  const sheet = doc.calc?.sheet;
  if (!sheet) return { maxRow: 0, maxCol: 0 };
  let maxRow = 0;
  let maxCol = 0;
  for (const key of Object.keys(sheet.cells)) {
    const [r, c] = key.split(",").map(Number);
    if (r === undefined || c === undefined) continue;
    if (Number.isFinite(r) && Number.isFinite(c)) {
      maxRow = Math.max(maxRow, r);
      maxCol = Math.max(maxCol, c);
    }
  }
  return { maxRow, maxCol };
}

function calcDisplay(doc: DocData, row: number, col: number, locale: string): string {
  const sheet = doc.calc!.sheet;
  const style: CalcCellStyle | undefined = sheet.styles?.[`${row},${col}`];
  return formatCellDisplay(sheet, row, col, style, locale);
}

function columnsNonDefault(columns: WriterColumns | undefined): boolean {
  if (!columns) return false;
  return !(
    columns.count === 1 &&
    columns.equalWidth &&
    !columns.separator &&
    columns.gapMm === COLUMN_GAP_DEFAULT_MM &&
    columns.relativeWidths === undefined
  );
}

function marginsNonDefault(page: { margins: { top: number; right: number; bottom: number; left: number } }): boolean {
  return page.margins.top !== 20 || page.margins.right !== 20 || page.margins.bottom !== 20 || page.margins.left !== 20;
}

function pageGeometryNonDefault(page: ReturnType<typeof resolvePageSetup>): boolean {
  return (
    page.size !== "a4" ||
    page.orientation !== "portrait" ||
    marginsNonDefault(page) ||
    page.gutter !== 0 ||
    page.gutterPosition !== "left" ||
    page.headerDistance !== HEADER_DISTANCE_DEFAULT_MM ||
    page.footerDistance !== FOOTER_DISTANCE_DEFAULT_MM
  );
}

function pageNumberingNonDefault(page: ReturnType<typeof resolvePageSetup>): boolean {
  return page.pageNumbering.format !== "decimal" || page.pageNumbering.start !== undefined;
}

function pageDecorNonDefault(page: ReturnType<typeof resolvePageSetup>): boolean {
  return Boolean(page.pageBorder || page.pageBackground || page.extras);
}

function legacyProjectionText(slot: HeaderFooterSlot | undefined, legacy: string): string {
  if (slot && slot.enabled && slotHasContent(slot)) {
    const text = slot.paragraphs
      .map((p) =>
        p.runs
          .map((r) => (r.field ? `{${r.field}}` : (r.text ?? "")))
          .join("")
      )
      .join("\n");
    return text.slice(0, 200);
  }
  return legacy;
}

function renderMarkdown(doc: DocData, locale: string, warnings: FormatWarning[]): string {
  const lines: string[] = [`# ${doc.title}`, ""];
  if (doc.kind === "writer") {
    const page = resolvePageSetup(doc.writer?.page ?? {}, warnings);
    const blocks = doc.writer?.blocks ?? [];
    let listIndex = 0;
    for (const block of blocks) {
      if (block.type === "pageBreak" || block.type === "sectionBreak") continue;
      if (block.type !== "list") listIndex = 0;
      lines.push(writerBlockMarkdown(block, block.type === "list" ? listIndex++ : 0), "");
    }
    const headerText = mdFlatText(legacyProjectionText(page.headers.default, page.header));
    const footerText = mdFlatText(legacyProjectionText(page.footers.default, page.footer));
    if (headerText) lines.push(`<!-- header: ${headerText} -->`, "");
    if (footerText) lines.push(`<!-- footer: ${footerText} -->`, "");

    if (pageGeometryNonDefault(page)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent non-default page size/margins/header-footer distances; degraded");
    }
    if (slotHasContent(page.headers.first) || slotHasContent(page.footers.first)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent first-page header/footer slots; dropped");
    }
    if (slotHasContent(page.headers.even) || slotHasContent(page.footers.even)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent even-page header/footer slots; dropped");
    }
    if (page.differentFirstPage) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent differentFirstPage; degraded");
    }
    if (page.oddEven) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent oddEven; degraded");
    }
    if (columnsNonDefault(page.columns)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent columns; degraded");
    }
    if ((doc.writer?.sections?.length ?? 0) > 0 || blocks.some((b) => b.type === "sectionBreak")) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent multiple sections; degraded");
    }
    if (pageNumberingNonDefault(page)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent page numbering; degraded");
    }
    if (page.pageBorder) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent page borders; dropped");
    }
    if (page.pageBackground) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent page background; dropped");
    }
    if (pageDecorNonDefault(page) && !page.pageBorder && !page.pageBackground) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Markdown cannot represent raw page decorations; dropped");
    }
  } else if (doc.kind === "calc") {
    const { maxRow, maxCol } = calcBounds(doc);
    const rows: string[][] = [];
    for (let r = 0; r <= maxRow; r++) {
      const row: string[] = [];
      for (let c = 0; c <= maxCol; c++) row.push(calcDisplay(doc, r, c, locale).replace(/\|/g, "\\|").replace(/\n/g, " "));
      rows.push(row);
    }
    const header = `| ${rows[0]?.map((_, i) => `C${i + 1}`).join(" | ") ?? ""} |`;
    const sep = `| ${Array.from({ length: maxCol + 1 }, () => "---").join(" | ")} |`;
    lines.push(header, sep, ...rows.map((row) => `| ${row.join(" | ")} |`));
  } else if (doc.kind === "impress") {
    (doc.impress?.slides ?? []).forEach((slide, i) => {
      lines.push(`## ${i + 1}. ${slide.title || "Slide"}`, "", slide.body, "");
      if (slide.notes) lines.push(`> Notes: ${slide.notes}`, "");
    });
  } else {
    (doc.pdf?.pages ?? []).forEach((page, i) => {
      lines.push(`## Page ${i + 1}`, "", page.text, "");
    });
  }
  return lines.join("\n").trimEnd() + "\n";
}

function fmtNum(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

function columnsDataAttr(columns: WriterColumns): string {
  const base = `${columns.count}`;
  const needsExtra = columns.gapMm !== COLUMN_GAP_DEFAULT_MM || columns.separator || !columns.equalWidth || columns.relativeWidths !== undefined;
  if (!needsExtra) return base;
  const weights = !columns.equalWidth && columns.relativeWidths ? `,${columns.relativeWidths.map((w) => fmtNum(w)).join(":")}` : "";
  return `${base},${fmtNum(columns.gapMm)},${columns.separator ? "1" : "0"}${weights}`;
}

function htmlPageTagStyle(page: ReturnType<typeof resolvePageSetup>, warnings: FormatWarning[]): string {
  const pad = `${fmtNum(page.margins.top)}mm ${fmtNum(page.margins.right)}mm ${fmtNum(page.margins.bottom)}mm ${fmtNum(page.margins.left)}mm`;
  const uniform = page.margins.top === page.margins.right && page.margins.top === page.margins.bottom && page.margins.top === page.margins.left;
  const css: string[] = [`padding:${uniform ? `${fmtNum(page.margins.top)}mm` : pad}`];
  if (columnsNonDefault(page.columns)) {
    css.push(`column-count:${page.columns.count}`);
    css.push(`column-gap:${fmtNum(page.columns.gapMm)}mm`);
    if (page.columns.separator) css.push("column-rule:1px solid #000");
    if (!page.columns.equalWidth) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "HTML CSS columns cannot represent unequal column widths; approximated as equal");
    }
  }
  if (page.pageBackground?.color) css.push(`background-color:${escapeHtml(page.pageBackground.color)}`);
  if (page.pageBorder) {
    const border = page.pageBorder;
    const color = border.color ?? "#000000";
    const cssStyle = border.style === "single" ? "solid" : border.style;
    const all = border.sides.length === 4;
    if (all) {
      css.push(`border:${fmtNum(border.widthMm)}mm ${cssStyle} ${escapeHtml(color)}`);
    } else {
      for (const side of border.sides) css.push(`border-${side}:${fmtNum(border.widthMm)}mm ${cssStyle} ${escapeHtml(color)}`);
    }
    if (border.paddingMm !== undefined || border.offsetFrom === "text") {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "HTML cannot fully represent page border padding/offset; approximated");
    }
  } else if (page.extras?.docx?.sectPrChildren?.some((c) => c.name === "pgBorders") || page.extras?.odt?.pageLayoutAttrs) {
    const rawDecor = page.extras?.docx?.sectPrChildren?.some((c) => c.name === "pgBorders") || Object.keys(page.extras?.odt?.pageLayoutAttrs ?? {}).some((k) => /shadow|border|background-image/.test(k));
    if (rawDecor) warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Complex page borders/decorations cannot be represented in HTML; dropped");
  }
  if (page.extras?.docx?.sectPrChildren?.some((c) => c.name === "background")) {
    warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Complex page background cannot be represented in HTML; dropped");
  }
  return css.join(";");
}

function htmlHeaderFooter(sectionPage: ReturnType<typeof resolvePageSetup>, warnings: FormatWarning[]): string {
  const parts: string[] = [];
  const hidden = (slot: HeaderFooterSlot | undefined, label: string): void => {
    if (slot && !slot.enabled && slotHasContent(slot)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, `Hidden ${label} content was dropped in HTML export`);
    }
  };
  hidden(sectionPage.headers.default, "header default");
  hidden(sectionPage.footers.default, "footer default");
  const defaultHeader = legacyProjectionText(sectionPage.headers.default, sectionPage.header);
  const defaultFooter = legacyProjectionText(sectionPage.footers.default, sectionPage.footer);
  if (slotHasVisibleContent(sectionPage.headers.default) || defaultHeader) {
    parts.push(`<header>${htmlSlotContent(sectionPage.headers.default, defaultHeader)}</header>`);
  }
  if (slotHasVisibleContent(sectionPage.footers.default) || defaultFooter) {
    parts.push(`<footer>${htmlSlotContent(sectionPage.footers.default, defaultFooter)}</footer>`);
  }
  if (sectionPage.differentFirstPage) {
    hidden(sectionPage.headers.first, "header first");
    hidden(sectionPage.footers.first, "footer first");
    if (slotHasVisibleContent(sectionPage.headers.first)) {
      parts.push(`<header class="tfo-header tfo-first" data-tfo-variant="first">${htmlSlotContent(sectionPage.headers.first, "")}</header>`);
    }
    if (slotHasVisibleContent(sectionPage.footers.first)) {
      parts.push(`<footer class="tfo-footer tfo-first" data-tfo-variant="first">${htmlSlotContent(sectionPage.footers.first, "")}</footer>`);
    }
  } else if (slotHasContent(sectionPage.headers.first) || slotHasContent(sectionPage.footers.first)) {
    warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Hidden first-page header/footer content was dropped in HTML export");
  }
  if (sectionPage.oddEven) {
    hidden(sectionPage.headers.even, "header even");
    hidden(sectionPage.footers.even, "footer even");
    if (slotHasVisibleContent(sectionPage.headers.even)) {
      parts.push(`<header class="tfo-header tfo-even" data-tfo-variant="even">${htmlSlotContent(sectionPage.headers.even, "")}</header>`);
    }
    if (slotHasVisibleContent(sectionPage.footers.even)) {
      parts.push(`<footer class="tfo-footer tfo-even" data-tfo-variant="even">${htmlSlotContent(sectionPage.footers.even, "")}</footer>`);
    }
  } else if (slotHasContent(sectionPage.headers.even) || slotHasContent(sectionPage.footers.even)) {
    warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Hidden even-page header/footer content was dropped in HTML export");
  }
  return parts.join("\n");
}

function renderPageBlocksHtml(blocks: WriterBlock[]): string {
  const htmlBlocks: string[] = [];
  for (const block of blocks) {
    if (block.type === "pageBreak") htmlBlocks.push('<hr class="tfo-page-break"/>');
    else if (block.type === "sectionBreak") continue;
    else htmlBlocks.push(writerBlockHtml(block));
  }
  return combineListItemRuns(htmlBlocks);
}

function renderHtml(doc: DocData, locale: string, warnings: FormatWarning[]): string {
  let body = "";
  let printCss = "";
  if (doc.kind === "writer") {
    const firstPage = resolvePageSetup(doc.writer?.page ?? {}, warnings);
    const rawSections = doc.writer?.sections ?? [];
    const page = firstPage;
    const blocks = doc.writer?.blocks ?? [];
    const sectionPages: Array<{ page: ReturnType<typeof resolvePageSetup>; startType?: string }> = [
      { page: firstPage }
    ];
    for (const section of rawSections) {
      sectionPages.push({ page: resolvePageSetup(section.page, warnings), startType: section.startType });
    }
    if (rawSections.length > 0 && !blocks.some((b) => b.type === "sectionBreak")) {
      warn(warnings, PAGE_WARNING_CODES.sectionApproximated, "HTML export has sections without matching section breaks; approximated");
    }
    const buckets: WriterBlock[][] = [[]];
    let bucketIndex = 0;
    for (const block of blocks) {
      if (block.type === "sectionBreak") {
        bucketIndex++;
        if (!buckets[bucketIndex]) buckets[bucketIndex] = [];
        continue;
      }
      (buckets[bucketIndex] ??= []).push(block);
    }
    const multiSection = rawSections.length > 0 || bucketIndex > 0;
    const sectionsHtml: string[] = [];
    const bucketCount = Math.max(buckets.length, 1);
    for (let i = 0; i < bucketCount; i++) {
      const secPage = sectionPages[Math.min(i, sectionPages.length - 1)]?.page ?? firstPage;
      const secStart = i === 0 ? "continuous" : (sectionPages[i]?.startType ?? "nextPage");
      const innerParts: string[] = [];
      const hf = htmlHeaderFooter(secPage, warnings);
      if (hf) innerParts.push(hf);
      const blocksHtml = renderPageBlocksHtml(buckets[i] ?? []);
      if (blocksHtml) innerParts.push(blocksHtml);
      const inner = innerParts.join("\n");
      if (multiSection) {
        sectionsHtml.push(`<section class="tfo-section" data-tfo-break-before="${escapeHtml(secStart)}">${inner}</section>`);
      } else {
        sectionsHtml.push(inner);
      }
    }
    body = sectionsHtml.join("\n");
    const pageStyle = htmlPageTagStyle(page, warnings);
    body = `<div class="page" data-size="${escapeHtml(page.size)}" data-orientation="${page.orientation}" data-width-mm="${fmtNum(page.widthMm)}" data-height-mm="${fmtNum(page.heightMm)}" data-margins="${fmtNum(page.margins.top)},${fmtNum(page.margins.right)},${fmtNum(page.margins.bottom)},${fmtNum(page.margins.left)}" data-columns="${escapeHtml(columnsDataAttr(page.columns))}" style="${pageStyle}">${body}</div>`;
    printCss = `@page{size:${fmtNum(page.widthMm)}mm ${fmtNum(page.heightMm)}mm;margin:${fmtNum(page.margins.top)}mm ${fmtNum(page.margins.right)}mm ${fmtNum(page.margins.bottom)}mm ${fmtNum(page.margins.left)}mm}.tfo-page-break{break-after:page;border:0;border-top:1px dashed #999;margin:1rem 0}`;
    if (page.extras?.docx?.sectPrChildren?.length || page.extras?.docx?.settingsFlags?.length || page.extras?.odt?.rawXml?.length) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Some raw page features cannot be represented in HTML and were dropped");
    }
  } else if (doc.kind === "calc") {
    const { maxRow, maxCol } = calcBounds(doc);
    const rows: string[] = [];
    for (let r = 0; r <= maxRow; r++) {
      const cells: string[] = [];
      for (let c = 0; c <= maxCol; c++) {
        const style = doc.calc?.sheet.styles?.[`${r},${c}`];
        const css: string[] = [];
        if (style?.bold) css.push("font-weight:700");
        if (style?.italic) css.push("font-style:italic");
        if (style?.align) css.push(`text-align:${style.align}`);
        if (style?.color) css.push(`color:${escapeHtml(style.color)}`);
        if (style?.background) css.push(`background:${escapeHtml(style.background)}`);
        const attr = css.length ? ` style="${css.join(";")}"` : "";
        cells.push(`<td${attr}>${escapeHtml(calcDisplay(doc, r, c, locale))}</td>`);
      }
      rows.push(`<tr>${cells.join("")}</tr>`);
    }
    body = `<table class="grid"><tbody>${rows.join("")}</tbody></table>`;
  } else if (doc.kind === "impress") {
    body = (doc.impress?.slides ?? [])
      .map(
        (slide, i) =>
          `<section class="slide" data-layout="${escapeHtml(slide.layout ?? "title-content")}"${slide.background ? ` style="background:${escapeHtml(slide.background)}"` : ""}><h2>${i + 1}. ${escapeHtml(slide.title)}</h2><p>${escapeHtml(slide.body).replace(/\n/g, "<br>")}</p>${slide.notes ? `<aside>${escapeHtml(slide.notes)}</aside>` : ""}</section>`
      )
      .join("\n");
  } else {
    body = (doc.pdf?.pages ?? [])
      .map((page, i) => `<section class="pdf-page"><h2>Page ${i + 1}</h2><p>${escapeHtml(page.text).replace(/\n/g, "<br>")}</p></section>`)
      .join("\n");
  }
  return [
    "<!doctype html>",
    '<html lang="' + escapeHtml(locale) + '">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(doc.title)}</title>`,
    `<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.55}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:.35rem .55rem}.slide{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}@media print{.slide{break-after:page}}${printCss}</style>`,
    "</head>",
    `<body>${body}</body>`,
    "</html>",
    ""
  ].join("\n");
}

function renderCsv(doc: DocData, locale: string): string {
  const { maxRow, maxCol } = calcBounds(doc);
  const lines: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const row: string[] = [];
    for (let c = 0; c <= maxCol; c++) row.push(escapeCsv(calcDisplay(doc, r, c, locale)));
    lines.push(row.join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

function writerPlainText(doc: DocData): string {
  return (doc.writer?.blocks ?? [])
    .filter((b) => b.type !== "pageBreak" && b.type !== "sectionBreak")
    .map((b) => (b.type === "table" ? (b.rows ?? []).map((row) => row.join("\t")).join("\n") : b.text))
    .join("\n");
}

function txtHasPageDegradation(doc: DocData): boolean {
  if (!doc.writer) return false;
  const page = resolvePageSetup(doc.writer.page ?? {});
  if (pageGeometryNonDefault(page)) return true;
  if (columnsNonDefault(page.columns)) return true;
  if (pageNumberingNonDefault(page)) return true;
  if (page.differentFirstPage || page.oddEven) return true;
  if (slotHasContent(page.headers.default) || slotHasContent(page.footers.default) || page.header || page.footer) return true;
  if (slotHasContent(page.headers.first) || slotHasContent(page.footers.first)) return true;
  if (slotHasContent(page.headers.even) || slotHasContent(page.footers.even)) return true;
  if (page.pageBorder || page.pageBackground || page.extras) return true;
  if ((doc.writer.sections?.length ?? 0) > 0) return true;
  return false;
}

/** Render a document snapshot and return warnings alongside the legacy shape. */
export function exportDocumentReport(doc: DocData, format: ExportFormat = "txt", locale = "en"): ExportedDocumentReport {
  const base = safeBaseName(doc.title);
  const warnings: FormatWarning[] = [];
  let result: ExportedDocument;
  if (format === "md") {
    result = { filename: `${base}.md`, mime: "text/markdown;charset=utf-8", content: renderMarkdown(doc, locale, warnings) };
  } else if (format === "html") {
    result = { filename: `${base}.html`, mime: "text/html;charset=utf-8", content: renderHtml(doc, locale, warnings) };
  } else if (format === "csv") {
    if (doc.kind !== "calc") {
      result = { filename: `${base}.csv`, mime: "text/csv;charset=utf-8", content: `${escapeCsv(doc.title)}\r\n` };
    } else {
      result = { filename: `${base}.csv`, mime: "text/csv;charset=utf-8", content: renderCsv(doc, locale) };
    }
  } else {
    if (doc.kind === "writer" && txtHasPageDegradation(doc)) {
      warn(warnings, PAGE_WARNING_CODES.exportDegraded, "Plain text cannot represent page setup, headers/footers, columns or sections; degraded");
    }
    const text =
      doc.kind === "calc"
        ? Array.from({ length: calcBounds(doc).maxRow + 1 }, (_, r) =>
            Array.from({ length: calcBounds(doc).maxCol + 1 }, (_, c) => calcDisplay(doc, r, c, locale)).join("\t")
          ).join("\n") + "\n"
        : doc.kind === "impress"
          ? (doc.impress?.slides ?? []).map((s) => `${s.title}\n${s.body}${s.notes ? `\n\n${s.notes}` : ""}`).join("\n\n")
          : doc.kind === "pdf"
            ? (doc.pdf?.pages ?? []).map((p) => p.text).join("\n\n")
            : writerPlainText(doc);
    result = { filename: `${base}.txt`, mime: "text/plain;charset=utf-8", content: text.endsWith("\n") ? text : `${text}\n` };
  }
  return { ...result, warnings };
}

/** Render a document snapshot into a downloadable file descriptor. */
export function exportDocument(doc: DocData, format: ExportFormat = "txt", locale = "en"): ExportedDocument {
  const report = exportDocumentReport(doc, format, locale);
  return { filename: report.filename, mime: report.mime, content: report.content };
}
