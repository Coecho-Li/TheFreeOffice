/**
 * Clean-room minimal PDF export helper (ASCII Helvetica text layer).
 * Shared by the embedded server, Host local gateway and local engine.
 * No third-party or Node-only dependencies so it runs in browser/server/Host.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { DocData } from "./types.ts";
import { plainText } from "./document.ts";

const PDF_PAGE_WIDTH = 595;
const PDF_PAGE_HEIGHT = 842;
const MAX_LINES_PER_PAGE = 200;
const MAX_LINE_CHARS = 110;

function asciiLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\x20-\x7e\n]/g, "?")
    .split("\n")
    .slice(0, MAX_LINES_PER_PAGE);
}

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function pageContentStream(text: string): string {
  let stream = "BT /F1 11 Tf 50 780 Td 14 TL\n";
  for (const line of asciiLines(text)) stream += `(${escapePdfString(line.slice(0, MAX_LINE_CHARS))}) Tj T*\n`;
  stream += "ET";
  return stream;
}

function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

function pageTextsFor(doc: DocData): string[] {
  if (doc.kind === "pdf" && doc.pdf && doc.pdf.pages.length > 0) return doc.pdf.pages.map((page) => page.text);
  return [plainText(doc)];
}

export interface PdfExportFile {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

function safePdfBaseName(title: string): string {
  const cleaned = (title || "document").replace(/[\\/:*?"<>|]/g, "_").trim();
  return cleaned || "document";
}

/**
 * Serialize a document into a minimal valid PDF 1.4 with a text layer.
 * PDF-kind documents emit one PDF page per semantic page (preserving page count);
 * other kinds emit a single page containing their plain-text projection.
 */
export function exportPdfDocument(doc: DocData): Uint8Array {
  const pageStreams = pageTextsFor(doc).map(pageContentStream);
  const pageIds = pageStreams.map((_, index) => 4 + index * 2);
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageStreams.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  pageStreams.forEach((stream, index) => {
    const pageId = pageIds[index]!;
    const contentId = pageId + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_WIDTH} ${PDF_PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return latin1Bytes(pdf);
}

/** Downloadable PDF descriptor derived from the document title. */
export function exportPdfFile(doc: DocData): PdfExportFile {
  return {
    filename: `${safePdfBaseName(doc.title)}.pdf`,
    mime: "application/pdf",
    bytes: exportPdfDocument(doc)
  };
}
