/**
 * TheFreeOffice core domain types.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type DocKind = "writer" | "calc" | "impress" | "pdf";
export type Permission = "owner" | "editor" | "viewer";
/** Content attribution for AI-assisted edits; "ai" uses the pseudo identity `${username}_AI`. */
export type AiAttribution = "user" | "ai";

export type TextAlign = "left" | "center" | "right" | "justify";
export type WriterBlockType = "paragraph" | "heading" | "list" | "table";
export type ListStyle = "bullet" | "number";

export interface WriterBlock {
  id: string;
  type: WriterBlockType;
  text: string;
  level?: number;
  /** Optional whole-block character/paragraph formatting (v0 synthetic engine). */
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: TextAlign;
  fontSize?: number;
  fontFamily?: string;
  color?: string;
  highlight?: string;
  superscript?: boolean;
  subscript?: boolean;
  /** Paragraph indent in levels, 0..8. */
  indent?: number;
  /** Line spacing multiplier, 1..3. */
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  listStyle?: ListStyle;
  /** Table block payload (type === "table"): rows of plain-text cells. */
  rows?: string[][];
  headerRow?: boolean;
}

export type CalcNumberFormat = "general" | "number" | "currency" | "percent" | "date" | "text";

export interface CalcCellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: TextAlign;
  color?: string;
  background?: string;
  fontSize?: number;
  numberFormat?: CalcNumberFormat;
}

export interface CalcSheet {
  name: string;
  rows: number;
  cols: number;
  /** key is `${row},${col}`, zero-based */
  cells: Record<string, string>;
  /** Optional per-cell formatting keyed like cells. */
  styles?: Record<string, CalcCellStyle>;
}

export type SlideLayout = "title" | "title-content" | "section" | "blank";

export interface Slide {
  id: string;
  title: string;
  body: string;
  notes?: string;
  layout?: SlideLayout;
  /** Optional slide background color (#rrggbb). */
  background?: string;
}

export interface WriterPageSetup {
  size: "a4" | "letter";
  orientation: "portrait" | "landscape";
  /** Page margin in millimetres, 5..40. */
  margin: number;
  header: string;
  footer: string;
}

export interface PdfPage {
  id: string;
  text: string;
}

export interface DocData {
  kind: DocKind;
  title: string;
  writer?: { blocks: WriterBlock[]; page?: WriterPageSetup };
  calc?: { sheet: CalcSheet };
  impress?: { slides: Slide[] };
  pdf?: { pages: PdfPage[] };
}

export interface DocMeta {
  id: string;
  ownerId: string;
  title: string;
  kind: DocKind;
  rev: number;
  createdAt: number;
  updatedAt: number;
  etag: string;
  mtimeMs: number;
  deleted?: boolean;
}

export interface StoredSnapshot {
  rev: number;
  parentRev: number | null;
  hash: string;
  ts: number;
  author: string;
  attribution?: AiAttribution;
  data: DocData;
}

/**
 * Complete semantic document command catalog. This single source of truth is
 * shared by the View API, AI allowlist, schema docs and tests so user edits
 * and AI edits can never drift apart.
 */
export const DOCUMENT_COMMAND_KINDS = [
  "text.insert",
  "text.delete",
  "format.block",
  "writer.addBlock",
  "writer.deleteBlock",
  "writer.insertBlock",
  "writer.moveBlock",
  "writer.insertTable",
  "writer.setPageSetup",
  "table.setCell",
  "table.addRow",
  "table.deleteRow",
  "table.addColumn",
  "table.deleteColumn",
  "calc.set",
  "calc.format",
  "calc.insertRows",
  "calc.deleteRows",
  "calc.insertCols",
  "calc.deleteCols",
  "slide.update",
  "impress.addSlide",
  "impress.deleteSlide",
  "impress.insertSlide",
  "impress.moveSlide",
  "impress.duplicateSlide",
  "pdf.addPage",
  "pdf.insertPage",
  "pdf.deletePage",
  "pdf.movePage",
  "doc.setTitle",
  "undo",
  "redo"
] as const;

export type InputKind = (typeof DOCUMENT_COMMAND_KINDS)[number];

export interface InputCommand {
  view_id: string;
  txn_id: string;
  seq: number;
  kind: InputKind | string;
  payload: Record<string, unknown>;
  /** Optional content attribution metadata; server derives the actual author from the authenticated user. */
  attribution?: AiAttribution;
}

export interface ChangedRange {
  targetId?: string;
  offset?: number;
  length?: number;
}

export interface AckMessage {
  type: "ack";
  txn_id: string;
  status: "ok" | "rejected";
  rev?: number;
  seq?: number;
  error?: ProtocolError;
}

export interface ProtocolError {
  code: string;
  message: string;
  retryable?: boolean;
  retry_after_ms?: number;
  request_id?: string;
}

export class TfoError extends Error {
  code: string;
  retryable: boolean;
  retryAfterMs?: number;
  constructor(code: string, message: string, retryable = false, retryAfterMs?: number) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
  toJSON(): ProtocolError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.retryAfterMs !== undefined ? { retry_after_ms: this.retryAfterMs } : {})
    };
  }
}
