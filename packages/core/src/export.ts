/**
 * Clean-room document export helpers (plain text, Markdown, HTML and CSV).
 * These produce portable snapshots from the semantic document model and are
 * shared by desktop, mobile and automated tests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcCellStyle, DocData, WriterBlock } from "./types.ts";
import { formatCellDisplay } from "./calc.ts";

export type ExportFormat = "txt" | "md" | "html" | "csv";

export interface ExportedDocument {
  filename: string;
  mime: string;
  content: string;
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

function renderMarkdown(doc: DocData, locale: string): string {
  const lines: string[] = [`# ${doc.title}`, ""];
  if (doc.kind === "writer") {
    const blocks = doc.writer?.blocks ?? [];
    let listIndex = 0;
    for (const block of blocks) {
      if (block.type !== "list") listIndex = 0;
      lines.push(writerBlockMarkdown(block, block.type === "list" ? listIndex++ : 0), "");
    }
    const page = doc.writer?.page;
    if (page?.header) lines.push(`<!-- header: ${page.header} -->`, "");
    if (page?.footer) lines.push(`<!-- footer: ${page.footer} -->`, "");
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

function renderHtml(doc: DocData, locale: string): string {
  let body = "";
  if (doc.kind === "writer") {
    const { margin, orientation, size, header, footer } = doc.writer?.page ?? { margin: 20, orientation: "portrait", size: "a4", header: "", footer: "" };
    body = combineListItemRuns((doc.writer?.blocks ?? []).map(writerBlockHtml));
    if (header) body = `<header>${escapeHtml(header)}</header>\n${body}`;
    if (footer) body = `${body}\n<footer>${escapeHtml(footer)}</footer>`;
    body = `<div class="page" data-size="${size}" data-orientation="${orientation}" style="padding:${margin}mm">${body}</div>`;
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
    "<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.55}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:.35rem .55rem}.slide{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}@media print{.slide{break-after:page}}</style>",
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

/** Render a document snapshot into a downloadable file descriptor. */
export function exportDocument(doc: DocData, format: ExportFormat = "txt", locale = "en"): ExportedDocument {
  const base = safeBaseName(doc.title);
  if (format === "md") return { filename: `${base}.md`, mime: "text/markdown;charset=utf-8", content: renderMarkdown(doc, locale) };
  if (format === "html") return { filename: `${base}.html`, mime: "text/html;charset=utf-8", content: renderHtml(doc, locale) };
  if (format === "csv") {
    if (doc.kind !== "calc") {
      return { filename: `${base}.csv`, mime: "text/csv;charset=utf-8", content: `${escapeCsv(doc.title)}\r\n` };
    }
    return { filename: `${base}.csv`, mime: "text/csv;charset=utf-8", content: renderCsv(doc, locale) };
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
          : (doc.writer?.blocks ?? [])
              .map((b) => (b.type === "table" ? (b.rows ?? []).map((row) => row.join("\t")).join("\n") : b.text))
              .join("\n");
  return { filename: `${base}.txt`, mime: "text/plain;charset=utf-8", content: text.endsWith("\n") ? text : `${text}\n` };
}
