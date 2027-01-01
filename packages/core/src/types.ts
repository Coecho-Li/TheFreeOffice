/**
 * TheFreeOffice core domain types.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type DocKind = "writer" | "calc" | "impress" | "pdf";
export type Permission = "owner" | "editor" | "viewer";
/** Content attribution for AI-assisted edits; "ai" uses the pseudo identity `${username}_AI`. */
export type AiAttribution = "user" | "ai";

export type TextAlign = "left" | "center" | "right" | "justify";
export type WriterBlockType = "paragraph" | "heading" | "list" | "table" | "pageBreak" | "sectionBreak";
export type ListStyle = "bullet" | "number";

export interface WriterBlock {
  id: string;
  type: WriterBlockType;
  text: string;
  level?: number;
  /** Only used by type === "sectionBreak": id of the section that starts right after this break. */
  sectionId?: string;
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
export type SlideShapeKind = "text-box" | "shape" | "image" | "unknown";
export type SlidePlaceholder = "title" | "subtitle" | "body" | "other";

export interface SlideImage {
  /** Image MIME type when known (for example image/png). */
  mime?: string;
  /** Base64-encoded image bytes preserved for roundtrip. */
  dataBase64?: string;
  /** Original package part or file name (informational). */
  name?: string;
  /** Original relationship/href (informational). */
  href?: string;
}

/**
 * One real slide shape in paint order (array order = z-order).
 * Coordinates are normalized fractions of the slide width/height (0..1).
 * Optional fields are omitted when unset.
 */
export interface SlideShape {
  id: string;
  kind: SlideShapeKind;
  name?: string;
  placeholder?: SlidePlaceholder;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation in degrees (-360..360). */
  rotation?: number;
  /** Preset geometry name (for example rect, ellipse, roundRect). */
  geometry?: string;
  /** Solid fill color (#rrggbb) or "none". */
  fill?: string;
  /** Line color (#rrggbb) or "none". */
  stroke?: string;
  /** Line width in points (0..100). */
  strokeWidth?: number;
  text?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: TextAlign;
  color?: string;
  verticalAlign?: "top" | "middle" | "bottom";
  image?: SlideImage;
  /** Bounded raw XML fragment for unmodelled / roundtrip-only shapes. */
  rawXml?: string;
}

export interface Slide {
  id: string;
  title: string;
  body: string;
  notes?: string;
  layout?: SlideLayout;
  /** Optional slide background color (#rrggbb). */
  background?: string;
  /**
   * Real shape tree in paint order. When omitted, legacy title/body strings act
   * as a compatibility projection; shape commands materialize them on demand.
   * Title/body remain derived projections when present and are kept in sync.
   */
  shapes?: SlideShape[];
}

export type PaperPreset = "a3" | "a4" | "a5" | "b5" | "16k" | "32k" | "letter" | "custom";
export type PageOrientation = "portrait" | "landscape";

export interface PageMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type GutterPosition = "left" | "right" | "top";

export type PageNumberFormat =
  | "decimal"
  | "decimalZero"
  | "upperRoman"
  | "lowerRoman"
  | "upperLetter"
  | "lowerLetter"
  | "chineseCounting"
  | "chineseLegal";

export interface WriterPageNumbering {
  format: PageNumberFormat;
  start?: number;
}

export type HeaderFooterFieldName = "PAGE" | "NUMPAGES" | "DATE" | "TIME";
/** Minimal inline unit: exactly one of text or field. */
export interface HeaderFooterRun {
  text?: string;
  field?: HeaderFooterFieldName;
}
export interface HeaderFooterParagraph {
  align?: TextAlign;
  runs: HeaderFooterRun[];
}
export interface HeaderFooterSlot {
  enabled: boolean;
  paragraphs: HeaderFooterParagraph[];
}
export interface HeaderFooterSet {
  default: HeaderFooterSlot;
  first: HeaderFooterSlot;
  even: HeaderFooterSlot;
}

export interface WriterColumns {
  /** 1..12 */
  count: number;
  /** When true relativeWidths is ignored. */
  equalWidth: boolean;
  /** 0..50 mm */
  gapMm: number;
  /** P0 boolean switch only. */
  separator: boolean;
  /** Required when equalWidth=false; normalized so the weights sum to 100 and length === count. */
  relativeWidths?: number[];
}

/** P0 placeholder for simple page borders; complex values are preserved in extras. */
export interface WriterPageBorderPlaceholder {
  sides: Array<"top" | "right" | "bottom" | "left">;
  style: "single" | "double" | "dotted" | "dashed";
  /** 0.25..10 mm */
  widthMm: number;
  /** #rrggbb */
  color?: string;
  offsetFrom?: "text" | "page";
  /** 0..50 mm */
  paddingMm?: number;
}
export interface WriterPageBackgroundPlaceholder {
  /** #rrggbb */
  color?: string;
}

/** Bounded raw fragments for unmodelled page features (<=64 KiB each, <=256 KiB total). */
export interface WriterPageExtras {
  sourceFormat?: "docx" | "odt";
  docx?: { sectPrChildren?: Array<{ name: string; xml: string }>; settingsFlags?: string[] };
  odt?: { pageLayoutAttrs?: Record<string, string>; masterPageAttrs?: Record<string, string>; rawXml?: string[] };
}

/**
 * Legacy v0 fields stay required for source compatibility; new fields are optional
 * and must be filled through resolvePageSetup()/normalizePageSetup().
 */
export interface WriterPageSetup {
  size: PaperPreset;
  orientation: PageOrientation;
  /** Legacy single-value margin in mm; compatibility projection = clamp(margins.top, 5, 40). */
  margin: number;
  /** Legacy default header plain-text projection, max 200 chars. */
  header: string;
  /** Legacy default footer plain-text projection, max 200 chars. */
  footer: string;
  /** Physical width including orientation. */
  widthMm?: number;
  /** Physical height including orientation. */
  heightMm?: number;
  margins?: PageMargins;
  gutter?: number;
  gutterPosition?: GutterPosition;
  headerDistance?: number;
  footerDistance?: number;
  differentFirstPage?: boolean;
  oddEven?: boolean;
  /** default/first/even; default means odd pages when oddEven=true. */
  headers?: HeaderFooterSet;
  footers?: HeaderFooterSet;
  columns?: WriterColumns;
  pageNumbering?: WriterPageNumbering;
  pageBorder?: WriterPageBorderPlaceholder | null;
  pageBackground?: WriterPageBackgroundPlaceholder | null;
  extras?: WriterPageExtras;
}

export type WriterSectionStartType = "continuous" | "nextPage" | "nextColumn" | "evenPage" | "oddPage";

export interface WriterSection {
  /** Unique 1..128 chars; may not be "sec-0". */
  id: string;
  startType: WriterSectionStartType;
  page: WriterPageSetup;
}

export interface PdfPage {
  id: string;
  text: string;
}

export interface DocData {
  kind: DocKind;
  title: string;
  writer?: { blocks: WriterBlock[]; page?: WriterPageSetup; sections?: WriterSection[] };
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
  "writer.setHeaderFooter",
  "writer.insertPageBreak",
  "writer.addSectionBreak",
  "writer.updateSection",
  "writer.deleteSectionBreak",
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
  "impress.addShape",
  "impress.updateShape",
  "impress.deleteShape",
  "pdf.addPage",
  "pdf.insertPage",
  "pdf.deletePage",
  "pdf.movePage",
  "doc.setTitle",
  "doc.find",
  "doc.replace",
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

export interface FindCommandPayload {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  /** Maximum number of matches returned in `matches` (1..5000, default 1000). */
  limit?: number;
  /** Zero-based desired active match; defaults to 0. */
  matchIndex?: number;
  /** Navigation hint used when resolving the active match index; defaults to "next". */
  direction?: "next" | "previous";
}

export interface ReplaceCommandPayload extends FindCommandPayload {
  replacement?: string;
  /** Replace all occurrences in one atomic transaction; defaults to false. */
  all?: boolean;
}

export interface ChangedRange {
  targetId?: string;
  offset?: number;
  length?: number;
}

export type FindMatchField = "text" | "title" | "body" | "notes" | "shape";

/** Stable location of one semantic find match (UTF-16 offset/length inside the target text field). */
export interface FindMatchLocation {
  /** Writer block id, Calc cell key `${row},${col}`, Impress slide id or PDF page id. */
  targetId: string;
  /** Text field inside the target; defaults to "text" for Writer/Calc/PDF and table cells. */
  field?: FindMatchField;
  /** Impress shape id when field is "shape". */
  shapeId?: string;
  /** Table cell row (Writer table blocks) or Calc cell row. */
  row?: number;
  /** Table cell column (Writer table blocks) or Calc cell column. */
  col?: number;
  offset: number;
  length: number;
}

export interface FindMatch extends FindMatchLocation {
  text: string;
}

export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
}

/** Engine guarantees for the find/replace options actually applied to a result. */
export interface FindCapabilities {
  regex: boolean;
  wholeWord: boolean;
  caseSensitive: boolean;
}

export interface FindResult {
  kind: "find";
  query: string;
  matches: FindMatch[];
  /** Total number of matches in the document before `limit` truncation. */
  match_count: number;
  /** Active match index into `matches`, resolved from `matchIndex`/`direction`. */
  active_index: number;
  truncated: boolean;
  options: FindOptions;
  capabilities: FindCapabilities;
  rev: number;
}

export interface ReplaceResult {
  kind: "replace";
  query: string;
  replacement: string;
  /** Number of occurrences actually replaced by this transaction. */
  replaced: number;
  /** Total number of matches found before replacement. */
  match_count: number;
  /** Replaced match locations (pre-replacement offsets), capped by `limit`. */
  matches: FindMatch[];
  truncated: boolean;
  options: FindOptions;
  capabilities: FindCapabilities;
  rev: number;
}

export type DocumentCommandResult = FindResult | ReplaceResult;

export interface AckMessage {
  type: "ack";
  txn_id: string;
  status: "ok" | "rejected";
  rev?: number;
  seq?: number;
  /** Additive v0 minor 1 result payload for doc.find and doc.replace. */
  result?: DocumentCommandResult;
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
