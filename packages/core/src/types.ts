/**
 * TheFreeOffice core domain types.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type DocKind = "writer" | "calc" | "impress" | "pdf";
export type Permission = "owner" | "editor" | "viewer";
/** Content attribution for AI-assisted edits; "ai" uses the pseudo identity `${username}_AI`. */
export type AiAttribution = "user" | "ai";

export type TextAlign = "left" | "center" | "right" | "justify";

export interface WriterBlock {
  id: string;
  type: "paragraph" | "heading" | "list";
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
}

export interface CalcSheet {
  name: string;
  rows: number;
  cols: number;
  /** key is `${row},${col}`, zero-based */
  cells: Record<string, string>;
}

export interface Slide {
  id: string;
  title: string;
  body: string;
  notes?: string;
}

export interface PdfPage {
  id: string;
  text: string;
}

export interface DocData {
  kind: DocKind;
  title: string;
  writer?: { blocks: WriterBlock[] };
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

export type InputKind =
  | "text.insert"
  | "text.delete"
  | "format.block"
  | "writer.addBlock"
  | "writer.deleteBlock"
  | "writer.insertBlock"
  | "calc.set"
  | "slide.update"
  | "impress.addSlide"
  | "impress.deleteSlide"
  | "impress.insertSlide"
  | "doc.setTitle"
  | "undo"
  | "redo";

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
