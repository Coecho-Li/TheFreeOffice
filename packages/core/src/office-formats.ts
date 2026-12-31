/**
 * Standard office document formats facade (DOCX/XLSX/PPTX, ODT/ODS/ODP)
 * plus plain-text import (TXT, Markdown, CSV, HTML).
 * Clean-room, dependency-free and usable from browser, server and Host engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcSheet, DocData, DocKind, WriterBlock, WriterPageSetup } from "./types.ts";
import { TfoError } from "./types.ts";
import { newId } from "./document.ts";
import { exportDocx, exportPptx, exportXlsx, importOoxmlPackage } from "./ooxml.ts";
import { exportOdp, exportOds, exportOdt, importOdfPackage } from "./odf.ts";
import { readZip, zipText } from "./zip.ts";
import { decodeXmlEntities, xmlEscape } from "./xml.ts";

export type OfficeFormat = "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp";
export type TextImportFormat = "txt" | "md" | "csv" | "html";
export type StandardFormat = OfficeFormat | TextImportFormat | "pdf";

export interface OfficeFormatInfo {
  format: OfficeFormat;
  kind: DocKind;
  extension: string;
  mime: string;
  family: "ooxml" | "odf";
  label: string;
}

export const OFFICE_FORMAT_INFO: Record<OfficeFormat, OfficeFormatInfo> = {
  docx: {
    format: "docx",
    kind: "writer",
    extension: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    family: "ooxml",
    label: "Word (.docx)"
  },
  xlsx: {
    format: "xlsx",
    kind: "calc",
    extension: ".xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    family: "ooxml",
    label: "Excel (.xlsx)"
  },
  pptx: {
    format: "pptx",
    kind: "impress",
    extension: ".pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    family: "ooxml",
    label: "PowerPoint (.pptx)"
  },
  odt: {
    format: "odt",
    kind: "writer",
    extension: ".odt",
    mime: "application/vnd.oasis.opendocument.text",
    family: "odf",
    label: "OpenDocument Text (.odt)"
  },
  ods: {
    format: "ods",
    kind: "calc",
    extension: ".ods",
    mime: "application/vnd.oasis.opendocument.spreadsheet",
    family: "odf",
    label: "OpenDocument Spreadsheet (.ods)"
  },
  odp: {
    format: "odp",
    kind: "impress",
    extension: ".odp",
    mime: "application/vnd.oasis.opendocument.presentation",
    family: "odf",
    label: "OpenDocument Presentation (.odp)"
  }
};

const EXTENSION_FORMATS: Record<string, StandardFormat> = {
  ".docx": "docx",
  ".xlsx": "xlsx",
  ".pptx": "pptx",
  ".odt": "odt",
  ".ods": "ods",
  ".odp": "odp",
  ".txt": "txt",
  ".text": "txt",
  ".md": "md",
  ".markdown": "md",
  ".csv": "csv",
  ".html": "html",
  ".htm": "html",
  ".pdf": "pdf"
};

export const STANDARD_IMPORT_EXTENSIONS = [
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".txt",
  ".md",
  ".csv",
  ".html",
  ".htm"
];

export function isOfficeFormat(value: string): value is OfficeFormat {
  return value === "docx" || value === "xlsx" || value === "pptx" || value === "odt" || value === "ods" || value === "odp";
}

export function isStandardFormat(value: string): value is StandardFormat {
  return isOfficeFormat(value) || value === "txt" || value === "md" || value === "csv" || value === "html" || value === "pdf";
}

/** Office formats appropriate for a semantic document kind, in menu order. */
export function officeFormatsForKind(kind: DocKind): OfficeFormat[] {
  switch (kind) {
    case "writer":
      return ["docx", "odt"];
    case "calc":
      return ["xlsx", "ods"];
    case "impress":
      return ["pptx", "odp"];
    default:
      return [];
  }
}

export function officeFormatInfo(format: OfficeFormat): OfficeFormatInfo {
  return OFFICE_FORMAT_INFO[format];
}

function baseTitleFromFilename(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim();
  return base || "Untitled";
}

function safeBaseName(title: string): string {
  const cleaned = (title || "document").replace(/[\\/:*?"<>|]/g, "_").trim();
  return cleaned || "document";
}

/** Serialize a document into an OOXML or ODF package. */
export function exportOfficeDocument(doc: DocData, format: OfficeFormat): Uint8Array {
  const info = OFFICE_FORMAT_INFO[format];
  if (!info) throw new TfoError("E_INVALID_PAYLOAD", `Unsupported office format: ${format}`);
  if (info.kind !== doc.kind) {
    throw new TfoError("E_FORMAT_MISMATCH", `Cannot export a ${doc.kind} document as ${format} (${info.kind} format)`);
  }
  switch (format) {
    case "docx":
      return exportDocx(doc);
    case "xlsx":
      return exportXlsx(doc);
    case "pptx":
      return exportPptx(doc);
    case "odt":
      return exportOdt(doc);
    case "ods":
      return exportOds(doc);
    case "odp":
      return exportOdp(doc);
    default:
      throw new TfoError("E_INVALID_PAYLOAD", `Unsupported office format: ${String(format)}`);
  }
}

export interface StandardExportFile {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

/** Serialize a document into a downloadable binary descriptor. */
export function exportOfficeFile(doc: DocData, format: OfficeFormat): StandardExportFile {
  const info = OFFICE_FORMAT_INFO[format];
  return {
    filename: `${safeBaseName(doc.title)}${info.extension}`,
    mime: info.mime,
    bytes: exportOfficeDocument(doc, format)
  };
}

/* ========================================================================== */
/* Format detection                                                            */
/* ========================================================================== */

export function extensionOf(fileName: string): string {
  const match = /\.[^./\\]+$/.exec(fileName.trim().toLowerCase());
  return match ? match[0] : "";
}

export function formatFromExtension(fileName: string): StandardFormat | undefined {
  return EXTENSION_FORMATS[extensionOf(fileName)];
}

/** Detect the standard format of a file from its extension and/or magic bytes. */
export async function detectStandardFormat(fileName: string, data?: Uint8Array): Promise<StandardFormat | undefined> {
  const byExt = formatFromExtension(fileName);
  if (!data || data.length === 0) return byExt;
  // ZIP magic PK\x03\x04 (OOXML and ODF are ZIP containers).
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    if (byExt && isOfficeFormat(byExt) && byExt !== "docx" && byExt !== "xlsx" && byExt !== "pptx") return byExt;
    try {
      const entries = await readZip(data);
      if (entries.has("word/document.xml")) return "docx";
      if (entries.has("xl/workbook.xml")) return "xlsx";
      if (entries.has("ppt/presentation.xml")) return "pptx";
      const mimetype = zipText(entries, "mimetype")?.trim();
      if (mimetype === OFFICE_FORMAT_INFO.odt.mime) return "odt";
      if (mimetype === OFFICE_FORMAT_INFO.ods.mime) return "ods";
      if (mimetype === OFFICE_FORMAT_INFO.odp.mime) return "odp";
      if (entries.has("content.xml")) {
        if (byExt === "odt" || byExt === "ods" || byExt === "odp") return byExt;
        const content = zipText(entries, "content.xml") ?? "";
        if (/<office:spreadsheet\b/.test(content) || /<table:table\b/.test(content)) return "ods";
        if (/<office:presentation\b/.test(content) || /<draw:page\b/.test(content)) return "odp";
        return "odt";
      }
    } catch {
      // Fall back to extension-based routing; the importer will surface the ZIP error.
    }
    return byExt;
  }
  if (data.length >= 5 && data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46 && data[4] === 0x2d) {
    return "pdf";
  }
  return byExt ?? "txt";
}

/* ========================================================================== */
/* Text / Markdown / CSV / HTML import                                         */
/* ========================================================================== */

function blocksFromPlainText(text: string): WriterBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length === 0) return [{ id: newId("b"), type: "paragraph", text: "" }];
  return lines.map((line) => ({ id: newId("b"), type: "paragraph", text: line }) as WriterBlock);
}

function stripInlineMarkdown(raw: string): { text: string; bold?: boolean; italic?: boolean; strike?: boolean; underline?: boolean } {
  let text = raw.trim();
  const out: { text: string; bold?: boolean; italic?: boolean; strike?: boolean; underline?: boolean } = { text };
  if (/^<u>[\s\S]*<\/u>$/.test(text)) {
    out.underline = true;
    text = text.slice(3, -4);
  }
  if (/^~~[\s\S]*~~$/.test(text) && text.length >= 4) {
    out.strike = true;
    text = text.slice(2, -2);
  }
  if (/^\*\*[\s\S]*\*\*$/.test(text) && text.length >= 4) {
    out.bold = true;
    text = text.slice(2, -2);
  }
  if (/^\*[^*][\s\S]*\*$/.test(text) && text.length >= 2) {
    out.italic = true;
    text = text.slice(1, -1);
  }
  if (/^_[^_][\s\S]*_$/.test(text) && text.length >= 2) {
    out.italic = true;
    text = text.slice(1, -1);
  }
  out.text = text;
  return out;
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i++;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function importMarkdown(text: string, fallbackTitle: string): DocData {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: WriterBlock[] = [];
  const page: WriterPageSetup = { size: "a4", orientation: "portrait", margin: 20, header: "", footer: "" };
  let title = fallbackTitle;
  let titleSeen = false;
  let i = 0;
  const isTableSeparator = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === "") {
      i++;
      continue;
    }
    const commentHeader = /^<!--\s*header:\s*([\s\S]*?)\s*-->$/.exec(trimmed);
    if (commentHeader) {
      page.header = commentHeader[1]!;
      i++;
      continue;
    }
    const commentFooter = /^<!--\s*footer:\s*([\s\S]*?)\s*-->$/.exec(trimmed);
    if (commentFooter) {
      page.footer = commentFooter[1]!;
      i++;
      continue;
    }
    if (/^<!--[\s\S]*-->$/.test(trimmed)) {
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1]!.length;
      const content = stripInlineMarkdown(heading[2]!);
      if (!titleSeen && level === 1) {
        title = content.text || fallbackTitle;
        titleSeen = true;
      }
      blocks.push({ id: newId("b"), type: "heading", level, ...content });
      i++;
      continue;
    }
    if (trimmed.startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const rows: string[][] = [splitMarkdownRow(trimmed)];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        rows.push(splitMarkdownRow(lines[i]!));
        i++;
      }
      const width = Math.max(1, ...rows.map((row) => row.length));
      for (const row of rows) while (row.length < width) row.push("");
      blocks.push({ id: newId("b"), type: "table", text: "", rows, headerRow: true });
      continue;
    }
    const list = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (list) {
      const indentSpaces = list[1]!.replace(/\t/g, "  ").length;
      const ordered = /\d/.test(list[2]!);
      const content = stripInlineMarkdown(list[3]!);
      blocks.push({
        id: newId("b"),
        type: "list",
        listStyle: ordered ? "number" : "bullet",
        ...(indentSpaces > 0 ? { indent: Math.max(0, Math.min(8, Math.floor(indentSpaces / 2))) } : {}),
        ...content
      });
      i++;
      continue;
    }
    const content = stripInlineMarkdown(trimmed);
    blocks.push({ id: newId("b"), type: "paragraph", ...content });
    i++;
  }
  if (blocks.length === 0) blocks.push({ id: newId("b"), type: "paragraph", text: "" });
  return { kind: "writer", title, writer: { blocks, page } };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function importCsv(text: string, fallbackTitle: string): DocData {
  const rows = parseCsvRows(text);
  const cells: Record<string, string> = {};
  let maxCol = 0;
  let maxRow = -1;
  rows.forEach((row, r) => {
    row.forEach((value, c) => {
      if (value !== "") {
        cells[`${r},${c}`] = value;
        maxRow = Math.max(maxRow, r);
        maxCol = Math.max(maxCol, c);
      }
    });
  });
  const sheet: CalcSheet = {
    name: fallbackTitle.slice(0, 31) || "Sheet1",
    rows: Math.max(50, maxRow + 1),
    cols: Math.max(12, maxCol + 1),
    cells
  };
  return { kind: "calc", title: fallbackTitle, calc: { sheet } };
}

function htmlToText(fragment: string): string {
  return decodeXmlEntities(
    fragment
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  ).replace(/\u00a0/g, " ");
}

function stripOuterHtml(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(out);
  if (body) out = body[1]!;
  return out;
}

function importHtml(html: string, fallbackTitle: string): DocData {
  const body = stripOuterHtml(html);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? htmlToText(titleMatch[1]!).trim() || fallbackTitle : fallbackTitle;
  const blocks: WriterBlock[] = [];
  let page: WriterPageSetup | undefined;
  const header = /<header\b[^>]*>([\s\S]*?)<\/header>/i.exec(body);
  const footer = /<footer\b[^>]*>([\s\S]*?)<\/footer>/i.exec(body);
  if (header) page = { ...(page ?? { size: "a4", orientation: "portrait", margin: 20, header: "", footer: "" }), header: htmlToText(header[1]!).trim() };
  if (footer) page = { ...(page ?? { size: "a4", orientation: "portrait", margin: 20, header: "", footer: "" }), footer: htmlToText(footer[1]!).trim() };
  const blockRe = /<(h[1-6]|p|li|table)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  let match: RegExpExecArray | null;
  const listStack: number[] = [];
  while ((match = blockRe.exec(body))) {
    const tag = match[1]!.toLowerCase();
    const inner = match[2]!;
    if (tag === "table") {
      const rows: string[][] = [];
      const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
      let rowMatch: RegExpExecArray | null;
      while ((rowMatch = rowRe.exec(inner))) {
        const cells: string[] = [];
        const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi;
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRe.exec(rowMatch[1]!))) cells.push(htmlToText(cellMatch[1]!).trim());
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) {
        const width = Math.max(1, ...rows.map((row) => row.length));
        for (const row of rows) while (row.length < width) row.push("");
        blocks.push({ id: newId("b"), type: "table", text: "", rows, headerRow: true });
      }
      continue;
    }
    const text = htmlToText(inner).trim();
    if (tag.startsWith("h")) {
      blocks.push({ id: newId("b"), type: "heading", level: Math.max(1, Math.min(6, Number(tag[1]))), text });
    } else if (tag === "li") {
      void listStack;
      blocks.push({ id: newId("b"), type: "list", text, listStyle: "bullet" });
    } else if (text || tag === "p") {
      blocks.push({ id: newId("b"), type: "paragraph", text });
    }
  }
  if (blocks.length === 0) {
    const plain = htmlToText(body).trim();
    if (plain) blocks.push(...blocksFromPlainText(plain));
    else blocks.push({ id: newId("b"), type: "paragraph", text: "" });
  }
  return { kind: "writer", title, writer: { blocks, ...(page ? { page } : {}) } };
}

/** Import a plain-text-family file (TXT, Markdown, CSV or HTML). */
export function importTextDocument(fileName: string, text: string): DocData {
  const title = baseTitleFromFilename(fileName);
  const format = formatFromExtension(fileName) ?? "txt";
  if (format === "md") return importMarkdown(text, title);
  if (format === "csv") return importCsv(text, title);
  if (format === "html") return importHtml(text, title);
  const blocks = blocksFromPlainText(text);
  return { kind: "writer", title, writer: { blocks } };
}

/* ========================================================================== */
/* Unified import                                                              */
/* ========================================================================== */

/** Import any supported standard file into the semantic document model. */
export async function importDocumentFile(
  fileName: string,
  data: Uint8Array | ArrayBuffer | string,
  titleOverride?: string
): Promise<DocData> {
  const name = fileName || "Untitled";
  const ext = extensionOf(name);
  if (ext === ".doc" || ext === ".xls" || ext === ".ppt") {
    throw new TfoError("E_IMPORT_UNSUPPORTED", `Legacy binary format ${ext} is not supported; please save the file as OOXML or OpenDocument first`);
  }
  if (typeof data === "string") {
    if (ext === ".pdf") throw new TfoError("E_IMPORT_UNSUPPORTED", "PDF import is not supported; PDF export is available");
    const doc = importTextDocument(name, data);
    if (titleOverride) doc.title = titleOverride;
    return doc;
  }
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length === 0) throw new TfoError("E_IMPORT_FAILED", "File is empty");
  if (bytes.length > 64 * 1024 * 1024) throw new TfoError("E_IMPORT_TOO_LARGE", "File is too large (max 64 MB)");
  const format = await detectStandardFormat(name, bytes);
  if (!format) throw new TfoError("E_IMPORT_UNSUPPORTED", `Unsupported file type: ${ext || "unknown"}`);
  if (format === "pdf") throw new TfoError("E_IMPORT_UNSUPPORTED", "PDF import is not supported; PDF export is available");
  let doc: DocData;
  if (isOfficeFormat(format)) {
    const entries = await readZip(bytes);
    const isOdf = format === "odt" || format === "ods" || format === "odp";
    doc = isOdf ? await importOdfPackage(entries, `${baseTitleFromFilename(name)}${OFFICE_FORMAT_INFO[format].extension}`) : await importOoxmlPackage(entries, name);
  } else {
    const text = new TextDecoder("utf-8").decode(bytes);
    doc = importTextDocument(name, text);
  }
  if (titleOverride && titleOverride.trim()) doc.title = titleOverride.trim().slice(0, 200);
  return doc;
}

/** Alias kept intentionally descriptive for server / host callers. */
export const importDocument = importDocumentFile;

/** Minimal XML escape re-export used by server-side wrappers building import responses. */
export { xmlEscape };
