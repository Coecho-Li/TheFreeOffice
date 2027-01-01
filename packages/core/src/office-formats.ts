/**
 * Standard office document formats facade (DOCX/XLSX/PPTX, ODT/ODS/ODP)
 * plus plain-text import (TXT, Markdown, CSV, HTML).
 * Clean-room, dependency-free and usable from browser, server and Host engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type {
  CalcSheet,
  DocData,
  DocKind,
  PageMargins,
  WriterBlock,
  WriterColumns,
  WriterPageSetup
} from "./types.ts";
import { TfoError } from "./types.ts";
import { newId } from "./document.ts";
import { exportDocx, exportPptx, exportXlsx, importOoxmlPackage } from "./ooxml.ts";
import type { FormatWarning } from "./ooxml.ts";
import { exportOdp, exportOds, exportOdt, importOdfPackage } from "./odf.ts";
import { readZip, zipText } from "./zip.ts";
import { decodeXmlEntities, xmlEscape } from "./xml.ts";
import { COLUMN_GAP_DEFAULT_MM, PAGE_WARNING_CODES, resolvePageSetup } from "./page-setup.ts";
import { exportDocument } from "./export.ts";
import { exportPdfFile } from "./pdf-export.ts";

export type { FormatWarning };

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

export interface StandardFormatDescriptor {
  format: StandardFormat;
  kind: DocKind;
  extension: string;
  mime: string;
  family: "ooxml" | "odf" | "pdf" | "text";
}

/** Descriptor metadata for every export/import/persistence format. */
export const STANDARD_FORMAT_INFO: Record<StandardFormat, StandardFormatDescriptor> = {
  docx: { format: "docx", kind: "writer", extension: ".docx", mime: OFFICE_FORMAT_INFO.docx.mime, family: "ooxml" },
  xlsx: { format: "xlsx", kind: "calc", extension: ".xlsx", mime: OFFICE_FORMAT_INFO.xlsx.mime, family: "ooxml" },
  pptx: { format: "pptx", kind: "impress", extension: ".pptx", mime: OFFICE_FORMAT_INFO.pptx.mime, family: "ooxml" },
  odt: { format: "odt", kind: "writer", extension: ".odt", mime: OFFICE_FORMAT_INFO.odt.mime, family: "odf" },
  ods: { format: "ods", kind: "calc", extension: ".ods", mime: OFFICE_FORMAT_INFO.ods.mime, family: "odf" },
  odp: { format: "odp", kind: "impress", extension: ".odp", mime: OFFICE_FORMAT_INFO.odp.mime, family: "odf" },
  txt: { format: "txt", kind: "writer", extension: ".txt", mime: "text/plain;charset=utf-8", family: "text" },
  md: { format: "md", kind: "writer", extension: ".md", mime: "text/markdown;charset=utf-8", family: "text" },
  csv: { format: "csv", kind: "calc", extension: ".csv", mime: "text/csv;charset=utf-8", family: "text" },
  html: { format: "html", kind: "writer", extension: ".html", mime: "text/html;charset=utf-8", family: "text" },
  pdf: { format: "pdf", kind: "pdf", extension: ".pdf", mime: "application/pdf", family: "pdf" }
};

/** Primary standard persistence format for each document kind. */
export const DEFAULT_STANDARD_FORMATS: Record<DocKind, StandardFormat> = {
  writer: "docx",
  calc: "xlsx",
  impress: "pptx",
  pdf: "pdf"
};

export function defaultStandardFormatForKind(kind: DocKind): StandardFormat {
  return DEFAULT_STANDARD_FORMATS[kind];
}

export function defaultStandardExtensionForKind(kind: DocKind): string {
  return STANDARD_FORMAT_INFO[DEFAULT_STANDARD_FORMATS[kind]].extension;
}

export function standardFormatExtension(format: StandardFormat): string {
  return STANDARD_FORMAT_INFO[format].extension;
}

export function standardFormatMime(format: StandardFormat): string {
  return STANDARD_FORMAT_INFO[format].mime;
}

/** Whether a format is a valid semantic target for a document kind. */
export function isStandardFormatForKind(format: StandardFormat, kind: DocKind): boolean {
  return STANDARD_FORMAT_INFO[format]?.kind === kind;
}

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
export function exportOfficeDocument(doc: DocData, format: OfficeFormat, warnings?: FormatWarning[]): Uint8Array {
  const info = OFFICE_FORMAT_INFO[format];
  if (!info) throw new TfoError("E_INVALID_PAYLOAD", `Unsupported office format: ${format}`);
  if (info.kind !== doc.kind) {
    throw new TfoError("E_FORMAT_MISMATCH", `Cannot export a ${doc.kind} document as ${format} (${info.kind} format)`);
  }
  switch (format) {
    case "docx":
      return exportDocx(doc, warnings);
    case "xlsx":
      return exportXlsx(doc);
    case "pptx":
      return exportPptx(doc);
    case "odt":
      return exportOdt(doc, warnings);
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

export interface StandardExportFileReport extends StandardExportFile {
  warnings: FormatWarning[];
}

export interface StandardExportDocumentReport {
  bytes: Uint8Array;
  warnings: FormatWarning[];
}

/** Report form of the office document serializer (exposes page-format warnings). */
export function exportOfficeDocumentReport(doc: DocData, format: OfficeFormat): StandardExportDocumentReport {
  const warnings: FormatWarning[] = [];
  const bytes = exportOfficeDocument(doc, format, warnings);
  return { bytes, warnings };
}

/** Serialize a document into a downloadable binary descriptor. */
export function exportOfficeFile(doc: DocData, format: OfficeFormat, warnings?: FormatWarning[]): StandardExportFile {
  const info = OFFICE_FORMAT_INFO[format];
  return {
    filename: `${safeBaseName(doc.title)}${info.extension}`,
    mime: info.mime,
    bytes: exportOfficeDocument(doc, format, warnings)
  };
}

/** Report form of exportOfficeFile with structured page-format warnings. */
export function exportOfficeFileReport(doc: DocData, format: OfficeFormat): StandardExportFileReport {
  const warnings: FormatWarning[] = [];
  const file = exportOfficeFile(doc, format, warnings);
  return { ...file, warnings };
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

/**
 * Resolve the standard persistence format for a file extension and document kind.
 * Rejects missing/unknown extensions and legacy `.tfo` targets (which are read-only).
 */
export function resolveStandardPersistenceFormat(kind: DocKind, fileName: string): StandardFormat {
  const ext = extensionOf(fileName);
  if (ext === ".tfo") {
    throw new TfoError("E_FORMAT_UNSUPPORTED", "Legacy .tfo workspace files are read-only; save the document with a standard extension such as .docx, .odt, .xlsx, .ods, .pptx, .odp or .pdf");
  }
  if (!ext) throw new TfoError("E_FORMAT_UNSUPPORTED", "A standard file extension is required to save this document");
  const format = formatFromExtension(fileName);
  if (!format) throw new TfoError("E_FORMAT_UNSUPPORTED", `Unsupported file extension: ${ext}`);
  if (!isStandardFormatForKind(format, kind)) {
    throw new TfoError("E_FORMAT_MISMATCH", `Cannot save a ${kind} document as ${ext} (${format})`);
  }
  return format;
}

/** Serialize a document in any supported standard/text format. */
export function exportStandardDocument(doc: DocData, format: StandardFormat, locale = "en"): Uint8Array {
  if (isOfficeFormat(format)) return exportOfficeDocument(doc, format);
  if (format === "pdf") return exportPdfFile(doc).bytes;
  const exported = exportDocument(doc, format, locale);
  return new TextEncoder().encode(exported.content);
}

/** Detect the standard format of a file from its extension and/or magic bytes. */
export async function detectStandardFormat(fileName: string, data?: Uint8Array): Promise<StandardFormat | undefined> {
  const byExt = formatFromExtension(fileName);
  if (!data || data.length === 0) return byExt;
  // ZIP magic PK\x03\x04 (OOXML and ODF are ZIP containers).
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    if (byExt === "odt" || byExt === "ods" || byExt === "odp") return byExt;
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
  if (/<u>[\s\S]*<\/u>/.test(text)) {
    out.underline = true;
    text = text.replace(/<\/?u>/gi, "");
  }
  if (/~~[\s\S]*?~~/.test(text)) {
    out.strike = true;
    text = text.replace(/~~([\s\S]*?)~~/g, "$1");
  }
  if (/\*\*[\s\S]*?\*\*/.test(text)) {
    out.bold = true;
    text = text.replace(/\*\*([\s\S]*?)\*\*/g, "$1");
  }
  if (/(^|[^*])\*[^*\n]+\*/.test(text)) {
    out.italic = true;
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2");
  }
  if (/(^|[^_])_[^_\n]+_/.test(text)) {
    out.italic = true;
    text = text.replace(/(^|[^_])_([^_\n]+)_/g, "$1$2");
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

function importMarkdown(text: string, fallbackTitle: string, warnings: FormatWarning[] = []): DocData {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: WriterBlock[] = [];
  let headerText = "";
  let footerText = "";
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
      headerText = commentHeader[1]!.trim();
      i++;
      continue;
    }
    const commentFooter = /^<!--\s*footer:\s*([\s\S]*?)\s*-->$/.exec(trimmed);
    if (commentFooter) {
      footerText = commentFooter[1]!.trim();
      i++;
      continue;
    }
    if (/^<!--[\s\S]*-->$/.test(trimmed)) {
      if (/(tfo|page|margin|size|column|section)/i.test(trimmed)) {
        warnings.push({ code: PAGE_WARNING_CODES.unsupported, message: "Markdown comment page-format extension is ignored; page settings degraded to defaults" });
      }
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
  const page = resolvePageSetup(
    { size: "a4", orientation: "portrait", margin: 20, header: headerText, footer: footerText },
    warnings
  );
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

function htmlTagAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tag))) {
    attrs[m[1]!.toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

function htmlLengthMm(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const m = /^(-?(?:\d+(?:\.\d*)?|\.\d+))\s*([A-Za-z%]*)$/.exec(trimmed);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (m[2] ?? "").toLowerCase();
  switch (unit) {
    case "":
    case "mm":
      return n;
    case "cm":
      return n * 10;
    case "in":
      return n * 25.4;
    case "pt":
      return (n * 25.4) / 72;
    case "pc":
      return (n * 25.4) / 6;
    case "px":
      return (n * 25.4) / 96;
    default:
      return undefined;
  }
}

function parseHtmlColumns(raw: string, warnings: FormatWarning[]): WriterColumns | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const finish = (out: Partial<WriterColumns>): WriterColumns => ({
    count: out.count ?? 1,
    equalWidth: out.equalWidth ?? true,
    gapMm: out.gapMm ?? COLUMN_GAP_DEFAULT_MM,
    separator: out.separator ?? false,
    ...(out.relativeWidths ? { relativeWidths: out.relativeWidths } : {})
  });
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed !== "object" || parsed === null) throw new Error("not object");
      const out: Partial<WriterColumns> = {};
      if (typeof parsed.count === "number" && Number.isFinite(parsed.count)) out.count = parsed.count;
      if (typeof parsed.gapMm === "number" && Number.isFinite(parsed.gapMm)) out.gapMm = parsed.gapMm;
      if (typeof parsed.separator === "boolean") out.separator = parsed.separator;
      if (typeof parsed.equalWidth === "boolean") out.equalWidth = parsed.equalWidth;
      if (Array.isArray(parsed.relativeWidths)) {
        const widths = parsed.relativeWidths.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
        if (widths.length > 0) {
          out.equalWidth = false;
          out.relativeWidths = widths;
        }
      }
      if (out.count !== undefined || out.gapMm !== undefined || out.separator !== undefined || out.relativeWidths) return finish(out);
    } catch {
      warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-columns JSON; using default single column" });
      return undefined;
    }
  }
  const parts = trimmed.split(/[;,]/).map((part) => part.trim());
  const first = parts[0] ?? "";
  const count = Number(first);
  if (!Number.isFinite(count)) {
    warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-columns attribute; using default single column" });
    return undefined;
  }
  const out: Partial<WriterColumns> = { count: Math.trunc(count) };
  let gapSeen = false;
  let sepSeen = false;
  let weightsPart: string | undefined;
  for (let idx = 1; idx < parts.length; idx++) {
    const part = parts[idx]!;
    const kv = /^([A-Za-z-]+)=(.*)$/.exec(part);
    if (kv) {
      const key = kv[1]!.toLowerCase();
      const value = kv[2]!.trim();
      if (key === "gap" || key === "gapmm") {
        const gap = htmlLengthMm(value);
        if (gap !== undefined) {
          out.gapMm = gap;
          gapSeen = true;
        } else warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-columns gap; using default gap" });
      } else if (key === "sep" || key === "separator") {
        out.separator = value === "1" || value.toLowerCase() === "true";
        sepSeen = true;
      } else if (key === "widths" || key === "weights") {
        weightsPart = value;
      }
      continue;
    }
    if (!gapSeen && htmlLengthMm(part) !== undefined) {
      out.gapMm = htmlLengthMm(part);
      gapSeen = true;
      continue;
    }
    if (!sepSeen && (part === "0" || part === "1" || part.toLowerCase() === "true" || part.toLowerCase() === "false")) {
      out.separator = part === "1" || part.toLowerCase() === "true";
      sepSeen = true;
      continue;
    }
    if (weightsPart === undefined && /^[\d.]+(?::[\d.]+)+$/.test(part)) {
      weightsPart = part;
    }
  }
  if (weightsPart) {
    const widths = weightsPart.split(":").map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (widths.length > 1) {
      out.equalWidth = false;
      out.relativeWidths = widths;
    }
  }
  return finish(out);
}

function importHtml(html: string, fallbackTitle: string, warnings: FormatWarning[] = []): DocData {
  const body = stripOuterHtml(html);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? htmlToText(titleMatch[1]!).trim() || fallbackTitle : fallbackTitle;
  const blocks: WriterBlock[] = [];

  if (/data-tfo-field\s*=/i.test(html)) {
    warnings.push({ code: PAGE_WARNING_CODES.unsupported, message: "HTML field spans are degraded to literal text on import" });
  }
  if (/data-tfo-break-before\s*=/i.test(body)) {
    warnings.push({ code: PAGE_WARNING_CODES.unsupported, message: "HTML section break metadata is ignored on import; single section used" });
  }
  if (/data-tfo-variant\s*=/i.test(body)) {
    warnings.push({ code: PAGE_WARNING_CODES.unsupported, message: "HTML header/footer variant metadata is degraded to default slots on import" });
  }

  const rawPage: Partial<WriterPageSetup> = {};

  let pageTag: string | undefined;
  const divRe = /<div\b[^>]*>/gi;
  let divMatch: RegExpExecArray | null;
  while ((divMatch = divRe.exec(body))) {
    const attrs = htmlTagAttrs(divMatch[0]);
    const cls = (attrs.class ?? "").split(/\s+/);
    if (cls.includes("page")) {
      pageTag = divMatch[0];
      break;
    }
  }
  if (pageTag) {
    const attrs = htmlTagAttrs(pageTag);
    const widthRaw = attrs["data-width-mm"];
    const heightRaw = attrs["data-height-mm"];
    const widthMm = widthRaw !== undefined ? htmlLengthMm(widthRaw) : undefined;
    const heightMm = heightRaw !== undefined ? htmlLengthMm(heightRaw) : undefined;
    if (widthRaw !== undefined && widthMm === undefined) {
      warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-width-mm; using default paper size" });
    }
    if (heightRaw !== undefined && heightMm === undefined) {
      warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-height-mm; using default paper size" });
    }
    if (widthMm !== undefined) rawPage.widthMm = widthMm;
    if (heightMm !== undefined) rawPage.heightMm = heightMm;
    const sizeRaw = attrs["data-size"];
    if (sizeRaw !== undefined) {
      const sizeLower = sizeRaw.trim().toLowerCase();
      if (["a3", "a4", "a5", "b5", "16k", "32k", "letter", "custom"].includes(sizeLower)) {
        rawPage.size = sizeLower as WriterPageSetup["size"];
      } else {
        warnings.push({ code: PAGE_WARNING_CODES.presetInferred, message: `Unknown HTML data-size "${sizeRaw.slice(0, 40)}"; using custom/default dimensions` });
      }
    }
    const orientationRaw = attrs["data-orientation"];
    if (orientationRaw !== undefined) {
      const orient = orientationRaw.trim().toLowerCase();
      if (orient === "portrait" || orient === "landscape") rawPage.orientation = orient;
      else warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-orientation; deriving from page dimensions" });
    }
    const marginsRaw = attrs["data-margins"];
    if (marginsRaw !== undefined) {
      const tokens = marginsRaw.split(/[,\s]+/).map((v) => v.trim()).filter(Boolean);
      if (tokens.length === 1 || tokens.length === 4) {
        const values = tokens.map(htmlLengthMm);
        if (values.every((v) => v !== undefined)) {
          const nums = values as number[];
          const top = nums[0]!;
          const right = nums.length === 1 ? top : nums[1]!;
          const bottom = nums.length === 1 ? top : nums[2]!;
          const left = nums.length === 1 ? top : nums[3]!;
          rawPage.margins = { top, right, bottom, left };
        } else {
          warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-margins; using style padding/default margins" });
        }
      } else {
        warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML data-margins; using style padding/default margins" });
      }
    }
    const styleRaw = attrs.style;
    if (styleRaw) {
      const decls = styleRaw.split(";");
      const cssMargins: Partial<PageMargins> = {};
      for (const decl of decls) {
        const idx = decl.indexOf(":");
        if (idx < 0) continue;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        const value = decl.slice(idx + 1).trim();
        if (prop === "padding") {
          const tokens = value.split(/\s+/).filter(Boolean);
          if (tokens.length >= 1 && tokens.length <= 4) {
            const nums = tokens.map(htmlLengthMm);
            if (nums.every((v) => v !== undefined)) {
              const n = nums as number[];
              const top = n[0]!;
              const right = n.length === 1 ? top : n[1]!;
              const bottom = n.length === 1 ? top : n.length < 3 ? top : n[2]!;
              const left = n.length === 1 ? top : n.length === 2 ? n[1]! : n.length === 3 ? n[1]! : n[3]!;
              cssMargins.top = top;
              cssMargins.right = right;
              cssMargins.bottom = bottom;
              cssMargins.left = left;
            } else {
              warnings.push({ code: PAGE_WARNING_CODES.clamped, message: "Invalid HTML .page padding; using default margins" });
            }
          }
        } else if (prop === "padding-top" || prop === "padding-right" || prop === "padding-bottom" || prop === "padding-left") {
          const mm = htmlLengthMm(value);
          if (mm !== undefined) cssMargins[prop.slice("padding-".length) as keyof PageMargins] = mm;
        }
      }
      if (Object.keys(cssMargins).length > 0 && !rawPage.margins) {
        rawPage.margins = {
          top: cssMargins.top ?? 20,
          right: cssMargins.right ?? 20,
          bottom: cssMargins.bottom ?? 20,
          left: cssMargins.left ?? 20
        };
      }
    }
    const colsRaw = attrs["data-columns"];
    if (colsRaw !== undefined) {
      const columns = parseHtmlColumns(colsRaw, warnings);
      if (columns) rawPage.columns = columns;
    }
  }

  const headerMatch = /<header\b([^>]*)>([\s\S]*?)<\/header\s*>/i.exec(body);
  const footerMatch = /<footer\b([^>]*)>([\s\S]*?)<\/footer\s*>/i.exec(body);
  if (headerMatch) {
    rawPage.header = htmlToText(headerMatch[2]!).trim();
  }
  if (footerMatch) {
    rawPage.footer = htmlToText(footerMatch[2]!).trim();
  }

  const blockRe = /<(h[1-6]|p|li|table)\b[^>]*>([\s\S]*?)<\/\1\s*>|<hr\b[^>]*class\s*=\s*["'][^"']*\btfo-page-break\b[^"']*["'][^>]*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(body))) {
    if (!match[1]) {
      blocks.push({ id: newId("b"), type: "pageBreak", text: "" });
      continue;
    }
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
  const page = resolvePageSetup(rawPage, warnings);
  return { kind: "writer", title, writer: { blocks, page } };
}

/** Import a plain-text-family file (TXT, Markdown, CSV or HTML). */
export function importTextDocument(fileName: string, text: string, warnings?: FormatWarning[]): DocData {
  const title = baseTitleFromFilename(fileName);
  const format = formatFromExtension(fileName) ?? "txt";
  const warningList: FormatWarning[] = warnings ?? [];
  if (format === "md") return importMarkdown(text, title, warningList);
  if (format === "csv") return importCsv(text, title);
  if (format === "html") return importHtml(text, title, warningList);
  const blocks = blocksFromPlainText(text);
  const page = resolvePageSetup({}, warningList);
  return { kind: "writer", title, writer: { blocks, page } };
}

/* ========================================================================== */
/* Unified import                                                              */
/* ========================================================================== */

export interface ImportResultError {
  code: string;
  message: string;
}

export interface DocumentImportReport {
  doc: DocData;
  warnings: FormatWarning[];
  errors: ImportResultError[];
  format?: StandardFormat;
  kind?: DocKind;
  title?: string;
}

/** Import any supported standard file, exposing structured page-format warnings. */
export async function importDocumentFileReport(
  fileName: string,
  data: Uint8Array | ArrayBuffer | string,
  titleOverride?: string
): Promise<DocumentImportReport> {
  const name = fileName || "Untitled";
  const ext = extensionOf(name);
  if (ext === ".doc" || ext === ".xls" || ext === ".ppt") {
    throw new TfoError("E_IMPORT_UNSUPPORTED", `Legacy binary format ${ext} is not supported; please save the file as OOXML or OpenDocument first`);
  }
  const warnings: FormatWarning[] = [];
  let doc: DocData;
  let format: StandardFormat | undefined;
  if (typeof data === "string") {
    if (ext === ".pdf") throw new TfoError("E_IMPORT_UNSUPPORTED", "PDF import is not supported; PDF export is available");
    format = formatFromExtension(name) ?? "txt";
    doc = importTextDocument(name, data, warnings);
  } else {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length === 0) throw new TfoError("E_IMPORT_FAILED", "File is empty");
    if (bytes.length > 64 * 1024 * 1024) throw new TfoError("E_IMPORT_TOO_LARGE", "File is too large (max 64 MB)");
    format = await detectStandardFormat(name, bytes);
    if (!format) throw new TfoError("E_IMPORT_UNSUPPORTED", `Unsupported file type: ${ext || "unknown"}`);
    if (format === "pdf") throw new TfoError("E_IMPORT_UNSUPPORTED", "PDF import is not supported; PDF export is available");
    if (isOfficeFormat(format)) {
      const entries = await readZip(bytes);
      const isOdf = format === "odt" || format === "ods" || format === "odp";
      doc = isOdf
        ? await importOdfPackage(entries, `${baseTitleFromFilename(name)}${OFFICE_FORMAT_INFO[format].extension}`, warnings)
        : await importOoxmlPackage(entries, name, warnings);
    } else {
      const text = new TextDecoder("utf-8").decode(bytes);
      doc = importTextDocument(name, text, warnings);
    }
  }
  if (titleOverride && titleOverride.trim()) doc.title = titleOverride.trim().slice(0, 200);
  return {
    doc,
    warnings,
    errors: [],
    ...(format ? { format } : {}),
    kind: doc.kind,
    title: doc.title
  };
}

/** Import any supported standard file into the semantic document model. */
export async function importDocumentFile(
  fileName: string,
  data: Uint8Array | ArrayBuffer | string,
  titleOverride?: string
): Promise<DocData> {
  const report = await importDocumentFileReport(fileName, data, titleOverride);
  return report.doc;
}

/** Import any supported standard file and return the full report envelope. */
export const importDocumentFileWithReport = importDocumentFileReport;

/** Alias kept intentionally descriptive for server / host callers. */
export const importDocument = importDocumentFile;

/** Minimal XML escape re-export used by server-side wrappers building import responses. */
export { xmlEscape };
