/**
 * Document model + deterministic semantic command application.
 * The same code drives server authoritative state and the local engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TfoError, type AiAttribution, type CalcCellStyle, type CalcNumberFormat, type ChangedRange, type DocData, type DocKind, type DocumentCommandResult, type FindCapabilities, type FindMatch, type FindOptions, type FindResult, type InputCommand, type InputKind, type ReplaceResult, type Slide, type SlideLayout, type StoredSnapshot, type TextAlign, type WriterBlock, type WriterBlockType, type WriterSection, type WriterSectionStartType } from "./types.ts";
import {
  applySlideShapePatch,
  effectiveSlideShapes,
  ensureSlideShapes,
  fullShapePatch,
  sanitizeSlideShape,
  sanitizeSlideShapes,
  syncSlideProjection,
  upsertPlaceholderShape
} from "./impress.ts";
import { evaluatedCellText } from "./calc.ts";
import { aiIdentityUsername } from "./identity.ts";
import {
  FIRST_SECTION_ID,
  MAX_SECTION_ID_LENGTH,
  MAX_WRITER_SECTIONS,
  applyPageSetupPatch,
  cloneHeaderFooterSlot,
  createDefaultPageSetup,
  isPlainObject,
  isWriterSectionStartType,
  mergeHeaderFooterSlot,
  normalizePageSetup,
  resolvePageSetup,
  validateSectionId,
  type ResolvedPageSetup
} from "./page-setup.ts";

let idCounter = 0;
export function newId(prefix = "id"): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDocData(kind: DocKind, title = "Untitled"): DocData {
  switch (kind) {
    case "writer":
      return { kind, title, writer: { blocks: [{ id: newId("b"), type: "heading", level: 1, text: title }, { id: newId("b"), type: "paragraph", text: "" }] } };
    case "calc":
      return { kind, title, calc: { sheet: { name: "Sheet1", rows: 50, cols: 12, cells: { "0,0": "A1", "0,1": "B1" } } } };
    case "impress":
      return { kind, title, impress: { slides: [{ id: newId("s"), title, body: "", notes: "" }] } };
    case "pdf":
      return { kind, title, pdf: { pages: [{ id: newId("p"), text: `${title}\n\nPDF page 1` }] } };
  }
}

export function cloneDoc(doc: DocData): DocData {
  return structuredClone(doc);
}

export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function docHash(doc: DocData): string {
  return fnv1a(JSON.stringify(doc));
}

function findTextTarget(doc: DocData, targetId: string): { get: () => string; set: (v: string) => void; id: string } {
  if (doc.kind === "writer" && doc.writer) {
    const b = doc.writer.blocks.find((x) => x.id === targetId);
    if (!b) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
    if (b.type === "pageBreak" || b.type === "sectionBreak") {
      throw new TfoError("E_TARGET_NOT_FOUND", `Writer block is a break node: ${targetId}`);
    }
    return { id: b.id, get: () => b.text, set: (v) => (b.text = v) };
  }
  if (doc.kind === "pdf" && doc.pdf) {
    const p = doc.pdf.pages.find((x) => x.id === targetId);
    if (!p) throw new TfoError("E_TARGET_NOT_FOUND", `PDF page not found: ${targetId}`);
    return { id: p.id, get: () => p.text, set: (v) => (p.text = v) };
  }
  throw new TfoError("E_TARGET_NOT_FOUND", `Text target not supported for ${doc.kind}`);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Number.isFinite(n) ? Math.trunc(n) : 0));
}

export interface ApplyResult {
  doc: DocData;
  /** `doc.restore` is an internal inverse used for atomic whole-document replacements. */
  inverse: InputKind | "doc.restore";
  inversePayload: Record<string, unknown>;
  changed: ChangedRange;
  /** Additive result payload for doc.find / doc.replace. */
  result?: DocumentCommandResult;
  /** Multiple changed ranges (for multi-match replace); takes precedence over `changed` in committed events. */
  changedRanges?: ChangedRange[];
  /** True for read-only queries and no-match replacements that must not advance rev or undo history. */
  noop?: boolean;
}

interface ScopedTextField {
  targetId: string;
  field: "text" | "title" | "body" | "notes" | "shape";
  shapeId?: string;
  row?: number;
  col?: number;
  get: () => string;
  set: (value: string) => void;
}

interface ParsedFindPayload {
  query: string;
  replacement?: string;
  all?: boolean;
  options: FindOptions;
  capabilities: FindCapabilities;
  limit: number;
  matchIndex?: number;
  direction: "next" | "previous";
}

const FIND_LIMIT_DEFAULT = 1000;
const FIND_LIMIT_MAX = 5000;
const FIND_QUERY_MAX_LENGTH = 4096;
const FIND_PATTERN_MAX_LENGTH = 1024;
const FIND_REPLACEMENT_MAX_LENGTH = 100_000;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const FIND_CAPABILITIES: FindCapabilities = { regex: true, wholeWord: true, caseSensitive: true };

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function regexFlags(caseSensitive: boolean): string {
  // Fixed, safe flags only: both global and Unicode (code point) matching.
  return caseSensitive ? "gu" : "giu";
}

function codePointBefore(text: string, index: number): string {
  if (index <= 0 || index > text.length) return "";
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1]!;
}

function codePointAfter(text: string, index: number): string {
  if (index < 0 || index >= text.length) return "";
  const cp = text.codePointAt(index);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

function isWordCodePoint(char: string): boolean {
  return char !== "" && WORD_CHAR_RE.test(char);
}

function isWholeWordMatch(text: string, start: number, end: number): boolean {
  return !isWordCodePoint(codePointBefore(text, start)) && !isWordCodePoint(codePointAfter(text, end));
}

/**
 * Reject regex features that can trigger catastrophic backtracking or reference
 * unbounded captures: oversized patterns, backreferences and nested quantifiers
 * such as `(a+)+`. This is a deliberately conservative safe-regex subset so the
 * synchronous reference engine always finishes in bounded time.
 */
function validateSafeRegex(pattern: string): void {
  if (pattern.length > FIND_PATTERN_MAX_LENGTH) {
    throw new TfoError("E_INVALID_PATTERN", `Regular expression exceeds ${FIND_PATTERN_MAX_LENGTH} characters`);
  }
  interface GroupState {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }
  const groups: GroupState[] = [{ hasQuantifier: false, hasAlternation: false }];
  let lastClosedGroup: GroupState | null = null;
  const quantifierAt = (s: string, index: number): number => {
    const ch = s[index];
    if (ch === "*" || ch === "+" || ch === "?") return index + 1;
    if (ch === "{") {
      const rest = s.slice(index);
      const match = /^\{\d+(?:,\d*)?\}/.exec(rest);
      if (match) return index + match[0].length;
    }
    return 0;
  };
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next !== undefined && ((next >= "1" && next <= "9") || (next === "k" && pattern[i + 2] === "<"))) {
        throw new TfoError("E_INVALID_PATTERN", "Regular expression backreferences are not supported");
      }
      i += 2;
      lastClosedGroup = null;
      continue;
    }
    if (ch === "[") {
      i += 1;
      if (pattern[i] === "^") i += 1;
      while (i < pattern.length) {
        if (pattern[i] === "\\") i += 2;
        else if (pattern[i] === "]") {
          i += 1;
          break;
        } else i += 1;
      }
      lastClosedGroup = null;
      continue;
    }
    if (ch === "(") {
      groups.push({ hasQuantifier: false, hasAlternation: false });
      i += 1;
      if (pattern[i] === "?") {
        i += 1;
        const kind = pattern[i];
        if (kind === ":" || kind === "=" || kind === "!") i += 1;
        else if (kind === "<") {
          i += 1;
          const lookbehind = pattern[i];
          if (lookbehind === "=" || lookbehind === "!") i += 1;
          else {
            while (i < pattern.length && pattern[i] !== ">") i += 1;
            if (pattern[i] === ">") i += 1;
          }
        }
      }
      lastClosedGroup = null;
      continue;
    }
    if (ch === "|") {
      groups[groups.length - 1]!.hasAlternation = true;
      lastClosedGroup = null;
      i += 1;
      continue;
    }
    if (ch === ")") {
      const closed = groups.length > 1 ? groups.pop()! : groups[0]!;
      const parent = groups[groups.length - 1]!;
      if (closed.hasQuantifier) parent.hasQuantifier = true;
      if (closed.hasAlternation) parent.hasAlternation = true;
      lastClosedGroup = { ...closed };
      i += 1;
      continue;
    }
    const qEnd = quantifierAt(pattern, i);
    if (qEnd > 0) {
      if (lastClosedGroup?.hasQuantifier) {
        throw new TfoError("E_INVALID_PATTERN", "Nested quantifiers are not supported in regular expressions");
      }
      if (lastClosedGroup?.hasAlternation) {
        throw new TfoError("E_INVALID_PATTERN", "Quantified alternation groups are not supported in regular expressions");
      }
      groups[groups.length - 1]!.hasQuantifier = true;
      i = qEnd;
      if (pattern[i] === "?") i += 1; // lazy suffix
      lastClosedGroup = null;
      continue;
    }
    lastClosedGroup = null;
    i += 1;
  }
}

function resolveMatchIndex(parsed: ParsedFindPayload, total: number): number {
  if (total <= 0) return 0;
  const requested = parsed.matchIndex ?? (parsed.direction === "previous" ? total - 1 : 0);
  return ((requested % total) + total) % total;
}

function parseFindPayload(payload: Record<string, unknown>, command: string): ParsedFindPayload {
  if (typeof payload.query !== "string") throw new TfoError("E_INVALID_PAYLOAD", `${command}: query must be a string`);
  for (const key of ["caseSensitive", "wholeWord", "useRegex"] as const) {
    if (payload[key] !== undefined && typeof payload[key] !== "boolean") {
      throw new TfoError("E_INVALID_PAYLOAD", `${command}: ${key} must be a boolean`);
    }
  }
  const options: FindOptions = {
    caseSensitive: payload.caseSensitive === true,
    wholeWord: payload.wholeWord === true,
    useRegex: payload.useRegex === true
  };
  if (payload.query.length > FIND_QUERY_MAX_LENGTH) {
    throw new TfoError("E_INVALID_PAYLOAD", `${command}: query exceeds ${FIND_QUERY_MAX_LENGTH} characters`);
  }
  if (options.useRegex) validateSafeRegex(payload.query);
  // Validate/compile the pattern eagerly so invalid regex never silently falls back to a literal search.
  const source = options.useRegex ? payload.query : escapeRegex(payload.query);
  try {
    new RegExp(source, regexFlags(options.caseSensitive));
  } catch (err) {
    throw new TfoError("E_INVALID_PATTERN", `Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`);
  }
  let limit = FIND_LIMIT_DEFAULT;
  if (payload.limit !== undefined) {
    if (typeof payload.limit !== "number" || !Number.isFinite(payload.limit) || !Number.isInteger(payload.limit) || payload.limit < 1 || payload.limit > FIND_LIMIT_MAX) {
      throw new TfoError("E_INVALID_PAYLOAD", `${command}: limit must be an integer between 1 and ${FIND_LIMIT_MAX}`);
    }
    limit = payload.limit;
  }
  let matchIndex: number | undefined;
  if (payload.matchIndex !== undefined) {
    if (typeof payload.matchIndex !== "number" || !Number.isSafeInteger(payload.matchIndex) || payload.matchIndex < 0) {
      throw new TfoError("E_INVALID_PAYLOAD", `${command}: matchIndex must be a non-negative integer`);
    }
    matchIndex = payload.matchIndex;
  }
  let direction: "next" | "previous" = "next";
  if (payload.direction !== undefined) {
    if (payload.direction !== "next" && payload.direction !== "previous") {
      throw new TfoError("E_INVALID_PAYLOAD", `${command}: direction must be "next" or "previous"`);
    }
    direction = payload.direction;
  }
  const parsed: ParsedFindPayload = {
    query: payload.query,
    options,
    capabilities: { ...FIND_CAPABILITIES },
    limit,
    direction,
    ...(matchIndex !== undefined ? { matchIndex } : {})
  };
  if (command === "doc.replace") {
    if (payload.replacement !== undefined && typeof payload.replacement !== "string") {
      throw new TfoError("E_INVALID_PAYLOAD", "doc.replace: replacement must be a string");
    }
    if (typeof payload.replacement === "string" && payload.replacement.length > FIND_REPLACEMENT_MAX_LENGTH) {
      throw new TfoError("E_INVALID_PAYLOAD", `doc.replace: replacement exceeds ${FIND_REPLACEMENT_MAX_LENGTH} characters`);
    }
    if (payload.all !== undefined && typeof payload.all !== "boolean") {
      throw new TfoError("E_INVALID_PAYLOAD", "doc.replace: all must be a boolean");
    }
    parsed.replacement = typeof payload.replacement === "string" ? payload.replacement : "";
    parsed.all = payload.all === true;
  }
  return parsed;
}

function listSearchFields(doc: DocData): ScopedTextField[] {
  const fields: ScopedTextField[] = [];
  if (doc.kind === "writer" && doc.writer) {
    for (const block of doc.writer.blocks) {
      if (block.type === "pageBreak" || block.type === "sectionBreak") continue;
      if (block.type === "table" && Array.isArray(block.rows)) {
        for (let r = 0; r < block.rows.length; r++) {
          const row = block.rows[r]!;
          for (let c = 0; c < row.length; c++) {
            const targetId = block.id;
            const rr = r;
            const cc = c;
            fields.push({
              targetId,
              field: "text",
              row: rr,
              col: cc,
              get: () => block.rows?.[rr]?.[cc] ?? "",
              set: (value) => {
                if (!block.rows?.[rr]) return;
                block.rows[rr]![cc] = value;
              }
            });
          }
        }
        continue;
      }
      fields.push({
        targetId: block.id,
        field: "text",
        get: () => block.text,
        set: (value) => {
          block.text = value;
        }
      });
    }
    return fields;
  }
  if (doc.kind === "calc" && doc.calc) {
    const sheet = doc.calc.sheet;
    const keys = Object.keys(sheet.cells).sort((a, b) => {
      const [ar, ac] = a.split(",").map(Number);
      const [br, bc] = b.split(",").map(Number);
      if ((ar ?? 0) !== (br ?? 0)) return (ar ?? 0) - (br ?? 0);
      return (ac ?? 0) - (bc ?? 0);
    });
    for (const key of keys) {
      const [r, c] = key.split(",").map(Number);
      if (r === undefined || c === undefined || !Number.isFinite(r) || !Number.isFinite(c)) continue;
      fields.push({
        targetId: key,
        field: "text",
        row: r,
        col: c,
        get: () => sheet.cells[key] ?? "",
        set: (value) => {
          if (value === "") delete sheet.cells[key];
          else sheet.cells[key] = value;
        }
      });
    }
    return fields;
  }
  if (doc.kind === "impress" && doc.impress) {
    for (const slide of doc.impress.slides) {
      if (Array.isArray(slide.shapes)) {
        // Shape-based slides expose real shape text (stable per-shape IDs) so
        // find/replace and UI highlighting never double-report projections.
        for (const shape of slide.shapes) {
          if (typeof shape.text !== "string") continue;
          fields.push({
            targetId: slide.id,
            field: "shape",
            shapeId: shape.id,
            get: () => shape.text ?? "",
            set: (value) => {
              shape.text = value;
              syncSlideProjection(slide);
            }
          });
        }
      } else {
        fields.push({
          targetId: slide.id,
          field: "title",
          get: () => slide.title,
          set: (value) => {
            slide.title = value;
          }
        });
        fields.push({
          targetId: slide.id,
          field: "body",
          get: () => slide.body,
          set: (value) => {
            slide.body = value;
          }
        });
      }
      fields.push({
        targetId: slide.id,
        field: "notes",
        get: () => slide.notes ?? "",
        set: (value) => {
          slide.notes = value;
        }
      });
    }
    return fields;
  }
  if (doc.kind === "pdf" && doc.pdf) {
    for (const page of doc.pdf.pages) {
      fields.push({
        targetId: page.id,
        field: "text",
        get: () => page.text,
        set: (value) => {
          page.text = value;
        }
      });
    }
  }
  return fields;
}

function locationKey(targetId: string, field: string | undefined, row?: number, col?: number, shapeId?: string): string {
  return `${targetId}\u0000${field ?? "text"}\u0000${row ?? ""}\u0000${col ?? ""}\u0000${shapeId ?? ""}`;
}

function collectMatches(doc: DocData, parsed: ParsedFindPayload): FindMatch[] {
  if (parsed.query.length === 0) return [];
  const source = parsed.options.useRegex ? parsed.query : escapeRegex(parsed.query);
  const regex = new RegExp(source, regexFlags(parsed.options.caseSensitive));
  const matches: FindMatch[] = [];
  for (const field of listSearchFields(doc)) {
    const text = field.get();
    if (!text) continue;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const matched = match[0];
      const start = match.index;
      if (matched.length === 0) {
        // Skip zero-length matches, advancing by one Unicode code point.
        if (regex.lastIndex >= text.length) break;
        const cp = text.codePointAt(regex.lastIndex);
        regex.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1;
        continue;
      }
      if (parsed.options.wholeWord && !isWholeWordMatch(text, start, start + matched.length)) continue;
      matches.push({
        targetId: field.targetId,
        ...(field.field !== "text" ? { field: field.field } : {}),
        ...(field.shapeId !== undefined ? { shapeId: field.shapeId } : {}),
        ...(field.row !== undefined ? { row: field.row } : {}),
        ...(field.col !== undefined ? { col: field.col } : {}),
        offset: start,
        length: matched.length,
        text: matched
      });
      if (regex.lastIndex <= start) regex.lastIndex = start + matched.length;
    }
  }
  return matches;
}

/** Read-only semantic find across Writer blocks/tables, Calc cells, Impress slide fields and PDF pages. */
export function findDocument(doc: DocData, payload: Record<string, unknown>): FindResult {
  const parsed = parseFindPayload(payload, "doc.find");
  const all = collectMatches(doc, parsed);
  const total = all.length;
  const matches = all.slice(0, parsed.limit);
  let active = 0;
  if (total > 0) {
    active = resolveMatchIndex(parsed, total);
    // `active_index` always indexes the returned `matches`; when truncation hides the
    // requested match beyond `limit`, clamp to the last returned match.
    if (active >= matches.length) active = Math.max(0, matches.length - 1);
  }
  return {
    kind: "find",
    query: parsed.query,
    matches,
    match_count: total,
    active_index: active,
    truncated: total > matches.length,
    options: parsed.options,
    capabilities: parsed.capabilities,
    rev: 0
  };
}

const WRITER_BLOCK_TYPES: WriterBlockType[] = ["paragraph", "heading", "list", "table", "pageBreak", "sectionBreak"];
const ALIGN_VALUES: TextAlign[] = ["left", "center", "right", "justify"];
const CALC_NUMBER_FORMATS: CalcNumberFormat[] = ["general", "number", "currency", "percent", "date", "text"];
const SLIDE_LAYOUTS: SlideLayout[] = ["title", "title-content", "section", "blank"];
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

function validColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

function defaultPageSetupResolved(): ResolvedPageSetup {
  return createDefaultPageSetup();
}

export function defaultPageSetup(): ResolvedPageSetup {
  return defaultPageSetupResolved();
}

function normalizeTableRows(raw: unknown): { rows: string[][]; headerRow: boolean } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) throw new TfoError("E_INVALID_PAYLOAD", "rows must be a non-empty array (max 100)");
  const rows: string[][] = [];
  let width = 0;
  for (const row of raw.slice(0, 100)) {
    if (!Array.isArray(row)) throw new TfoError("E_INVALID_PAYLOAD", "Each table row must be an array");
    const cells = row.slice(0, 30).map((cell) => String(cell ?? "").slice(0, 2000));
    width = Math.max(width, cells.length);
    rows.push(cells);
  }
  if (width === 0 || width > 30) throw new TfoError("E_INVALID_PAYLOAD", "Table must have 1..30 columns");
  for (const row of rows) {
    while (row.length < width) row.push("");
  }
  return { rows, headerRow: true };
}

function findTableBlock(doc: DocData, targetId: string): WriterBlock {
  if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "Table commands require writer");
  const block = doc.writer.blocks.find((b) => b.id === targetId);
  if (!block) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
  if (block.type !== "table" || !Array.isArray(block.rows)) throw new TfoError("E_INVALID_PAYLOAD", "Target block is not a table");
  return block;
}

function sanitizeWriterBlock(raw: Record<string, unknown>): WriterBlock {
  const rawType = String(raw.type ?? "paragraph");
  if (!WRITER_BLOCK_TYPES.includes(rawType as WriterBlockType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
  const type = rawType as WriterBlockType;
  if (typeof raw.id !== "string" || !raw.id) throw new TfoError("E_INVALID_PAYLOAD", "block id required");
  if (raw.id.length > 128) throw new TfoError("E_INVALID_PAYLOAD", "block id too long");
  const block: WriterBlock = { id: raw.id, type, text: String(raw.text ?? "").slice(0, 100_000) };
  if (type === "pageBreak") {
    return { id: raw.id, type: "pageBreak", text: "" };
  }
  if (type === "sectionBreak") {
    const breakBlock: WriterBlock = { id: raw.id, type: "sectionBreak", text: "" };
    if (raw.sectionId !== undefined) {
      if (typeof raw.sectionId !== "string" || !raw.sectionId || raw.sectionId.length > 128) {
        throw new TfoError("E_INVALID_PAYLOAD", "Invalid sectionId");
      }
      breakBlock.sectionId = raw.sectionId;
    }
    return breakBlock;
  }
  if (type === "heading") block.level = clamp(Number(raw.level ?? 1), 1, 6);
  if (type === "list") block.listStyle = raw.listStyle === "number" ? "number" : "bullet";
  if (type === "table") {
    const table = normalizeTableRows(raw.rows);
    block.rows = table.rows;
    block.headerRow = raw.headerRow === false ? false : table.headerRow;
    block.text = "";
    return block;
  }
  for (const key of ["bold", "italic", "underline", "strike", "superscript", "subscript"] as const) {
    if (typeof raw[key] === "boolean") block[key] = raw[key] as boolean;
  }
  if (raw.align !== undefined && ALIGN_VALUES.includes(raw.align as TextAlign)) block.align = raw.align as TextAlign;
  if (raw.fontSize !== undefined && Number.isFinite(Number(raw.fontSize))) block.fontSize = clamp(Number(raw.fontSize), 8, 96);
  if (typeof raw.fontFamily === "string" && raw.fontFamily) block.fontFamily = raw.fontFamily.slice(0, 80);
  if (validColor(raw.color)) block.color = raw.color;
  if (validColor(raw.highlight)) block.highlight = raw.highlight;
  if (raw.indent !== undefined) block.indent = clamp(Number(raw.indent), 0, 8);
  if (raw.lineSpacing !== undefined) block.lineSpacing = Math.max(1, Math.min(3, Number(raw.lineSpacing) || 1));
  if (raw.spaceBefore !== undefined) block.spaceBefore = clamp(Number(raw.spaceBefore), 0, 96);
  if (raw.spaceAfter !== undefined) block.spaceAfter = clamp(Number(raw.spaceAfter), 0, 96);
  return block;
}

function requireWriter(doc: DocData, command: string): NonNullable<DocData["writer"]> {
  if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", `${command} requires writer`);
  return doc.writer;
}

function parseExplicitSectionId(payload: Record<string, unknown>): { sectionId: string; explicit: boolean } {
  if (payload.sectionId === undefined) return { sectionId: FIRST_SECTION_ID, explicit: false };
  if (typeof payload.sectionId !== "string" || !payload.sectionId || payload.sectionId.length > MAX_SECTION_ID_LENGTH) {
    throw new TfoError("E_INVALID_PAYLOAD", "Invalid sectionId");
  }
  return { sectionId: payload.sectionId, explicit: true };
}

interface PageTarget {
  isFirst: boolean;
  previous: ResolvedPageSetup;
  section?: WriterSection;
  set: (page: ResolvedPageSetup) => void;
}

function findPageTarget(doc: DocData, sectionId: string, command: string): PageTarget {
  const writer = requireWriter(doc, command);
  if (sectionId === FIRST_SECTION_ID) {
    const previous = resolvePageSetup(writer.page ?? createDefaultPageSetup());
    return {
      isFirst: true,
      previous,
      set: (page) => {
        writer.page = page;
      }
    };
  }
  const section = (writer.sections ?? []).find((item) => item.id === sectionId);
  if (!section) throw new TfoError("E_TARGET_NOT_FOUND", `Writer section not found: ${sectionId}`);
  const previous = resolvePageSetup(section.page);
  return {
    isFirst: false,
    previous,
    section,
    set: (page) => {
      section.page = page;
    }
  };
}

function resolveBreakInsertPosition(
  writer: NonNullable<DocData["writer"]>,
  payload: Record<string, unknown>,
  rejectBreakTarget: boolean
): number {
  const afterIdRaw = payload.afterId;
  if (afterIdRaw !== undefined && afterIdRaw !== null) {
    if (typeof afterIdRaw !== "string") throw new TfoError("E_INVALID_PAYLOAD", "afterId must be a string");
    const afterIndex = writer.blocks.findIndex((block) => block.id === afterIdRaw);
    if (afterIndex < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${afterIdRaw}`);
    const afterBlock = writer.blocks[afterIndex]!;
    if (rejectBreakTarget && (afterBlock.type === "pageBreak" || afterBlock.type === "sectionBreak")) {
      throw new TfoError("E_TARGET_NOT_FOUND", `Cannot insert after break block: ${afterIdRaw}`);
    }
    return afterIndex + 1;
  }
  if (payload.index !== undefined) {
    const n = Number(payload.index);
    if (!Number.isFinite(n)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid index");
    return clamp(n, 0, writer.blocks.length);
  }
  return writer.blocks.length;
}

function validateNewBlockId(value: unknown, blocks: WriterBlock[]): string {
  if (typeof value !== "string" || !value) throw new TfoError("E_INVALID_PAYLOAD", "Invalid block id");
  if (value.length > 128) throw new TfoError("E_INVALID_PAYLOAD", "block id too long");
  if (blocks.some((block) => block.id === value)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
  return value;
}

function sanitizeSlide(raw: Record<string, unknown>, fallbackId?: string): Slide {
  const id = typeof raw.id === "string" && raw.id ? raw.id : fallbackId;
  if (!id) throw new TfoError("E_INVALID_PAYLOAD", "slide id required");
  if (id.length > 128) throw new TfoError("E_INVALID_PAYLOAD", "slide id too long");
  const slide: Slide = { id, title: String(raw.title ?? "").slice(0, 2000), body: String(raw.body ?? "").slice(0, 100_000), notes: String(raw.notes ?? "").slice(0, 100_000) };
  if (typeof raw.layout === "string" && SLIDE_LAYOUTS.includes(raw.layout as SlideLayout)) slide.layout = raw.layout as SlideLayout;
  if (validColor(raw.background)) slide.background = raw.background;
  if (raw.shapes !== undefined) {
    slide.shapes = sanitizeSlideShapes(raw.shapes);
    // Shape slides always keep title/body as derived compatibility projections.
    syncSlideProjection(slide);
  }
  return slide;
}

function calcStyleFromPayload(payload: Record<string, unknown>, current: CalcCellStyle | undefined): CalcCellStyle {
  const style: CalcCellStyle = { ...(current ?? {}) };
  for (const key of ["bold", "italic", "underline"] as const) {
    if (payload[key] === null) delete style[key];
    else if (typeof payload[key] === "boolean") style[key] = payload[key] as boolean;
  }
  if (payload.align === null || payload.align === "") delete style.align;
  else if (payload.align !== undefined) {
    if (!ALIGN_VALUES.includes(payload.align as TextAlign)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid align");
    style.align = payload.align as TextAlign;
  }
  for (const key of ["color", "background"] as const) {
    if (payload[key] === null || payload[key] === "") delete style[key];
    else if (payload[key] !== undefined) {
      if (!validColor(payload[key])) throw new TfoError("E_INVALID_PAYLOAD", `Invalid ${key}`);
      style[key] = payload[key] as string;
    }
  }
  if (payload.fontSize === null) delete style.fontSize;
  else if (payload.fontSize !== undefined) {
    const size = Number(payload.fontSize);
    if (!Number.isFinite(size)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid fontSize");
    style.fontSize = clamp(size, 6, 72);
  }
  if (payload.numberFormat === null || payload.numberFormat === "") delete style.numberFormat;
  else if (payload.numberFormat !== undefined) {
    if (!CALC_NUMBER_FORMATS.includes(payload.numberFormat as CalcNumberFormat)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid numberFormat");
    style.numberFormat = payload.numberFormat as CalcNumberFormat;
  }
  return style;
}

function inverseCalcStylePayload(row: number, col: number, previous: CalcCellStyle | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { row, col };
  for (const key of ["bold", "italic", "underline", "align", "color", "background", "fontSize", "numberFormat"] as const) {
    out[key] = previous?.[key] ?? null;
  }
  return out;
}

function calcCellMap(src: Record<string, string>): Record<string, string> {
  return { ...src };
}

function calcStyleMap(src: Record<string, CalcCellStyle> | undefined): Record<string, CalcCellStyle> {
  return { ...(src ?? {}) };
}

function rebuildCalcRows(
  sheet: { rows: number; cols: number; cells: Record<string, string>; styles?: Record<string, CalcCellStyle> },
  index: number,
  count: number,
  mode: "insert" | "delete",
  insertCells?: Record<string, string>,
  insertStyles?: Record<string, CalcCellStyle>
): { cells: Record<string, string>; styles: Record<string, CalcCellStyle> } {
  const cells: Record<string, string> = {};
  const styles: Record<string, CalcCellStyle> = {};
  for (const [key, value] of Object.entries(sheet.cells)) {
    const [rs, cs] = key.split(",");
    const r = Number(rs);
    const c = Number(cs);
    if (!Number.isFinite(r) || !Number.isFinite(c)) continue;
    if (mode === "insert") {
      const nr = r >= index ? r + count : r;
      if (nr < sheet.rows) cells[`${nr},${c}`] = value;
    } else if (r < index) {
      cells[key] = value;
    } else if (r >= index + count) {
      const nr = r - count;
      if (nr >= 0) cells[`${nr},${c}`] = value;
    }
  }
  for (const [key, style] of Object.entries(sheet.styles ?? {})) {
    const [rs, cs] = key.split(",");
    const r = Number(rs);
    const c = Number(cs);
    if (!Number.isFinite(r) || !Number.isFinite(c)) continue;
    if (mode === "insert") {
      const nr = r >= index ? r + count : r;
      if (nr < sheet.rows) styles[`${nr},${c}`] = { ...style };
    } else if (r < index) {
      styles[key] = { ...style };
    } else if (r >= index + count) {
      const nr = r - count;
      if (nr >= 0) styles[`${nr},${c}`] = { ...style };
    }
  }
  if (mode === "insert") {
    for (const [key, value] of Object.entries(insertCells ?? {})) {
      const [rs, cs] = key.split(",");
      const rel = Number(rs);
      const c = Number(cs);
      if (!Number.isFinite(rel) || !Number.isFinite(c) || rel < 0 || rel >= count || c < 0 || c >= sheet.cols) continue;
      cells[`${index + rel},${c}`] = String(value).slice(0, 32767);
    }
    for (const [key, style] of Object.entries(insertStyles ?? {})) {
      const [rs, cs] = key.split(",");
      const rel = Number(rs);
      const c = Number(cs);
      if (!Number.isFinite(rel) || !Number.isFinite(c) || rel < 0 || rel >= count || c < 0 || c >= sheet.cols) continue;
      styles[`${index + rel},${c}`] = { ...style };
    }
  }
  return { cells, styles };
}

function rebuildCalcCols(
  sheet: { rows: number; cols: number; cells: Record<string, string>; styles?: Record<string, CalcCellStyle> },
  index: number,
  count: number,
  mode: "insert" | "delete",
  insertCells?: Record<string, string>,
  insertStyles?: Record<string, CalcCellStyle>
): { cells: Record<string, string>; styles: Record<string, CalcCellStyle> } {
  const cells: Record<string, string> = {};
  const styles: Record<string, CalcCellStyle> = {};
  for (const [key, value] of Object.entries(sheet.cells)) {
    const [rs, cs] = key.split(",");
    const r = Number(rs);
    const c = Number(cs);
    if (!Number.isFinite(r) || !Number.isFinite(c)) continue;
    if (mode === "insert") {
      const nc = c >= index ? c + count : c;
      if (nc < sheet.cols) cells[`${r},${nc}`] = value;
    } else if (c < index) {
      cells[key] = value;
    } else if (c >= index + count) {
      const nc = c - count;
      if (nc >= 0) cells[`${r},${nc}`] = value;
    }
  }
  for (const [key, style] of Object.entries(sheet.styles ?? {})) {
    const [rs, cs] = key.split(",");
    const r = Number(rs);
    const c = Number(cs);
    if (!Number.isFinite(r) || !Number.isFinite(c)) continue;
    if (mode === "insert") {
      const nc = c >= index ? c + count : c;
      if (nc < sheet.cols) styles[`${r},${nc}`] = { ...style };
    } else if (c < index) {
      styles[key] = { ...style };
    } else if (c >= index + count) {
      const nc = c - count;
      if (nc >= 0) styles[`${r},${nc}`] = { ...style };
    }
  }
  if (mode === "insert") {
    for (const [key, value] of Object.entries(insertCells ?? {})) {
      const [rs, cs] = key.split(",");
      const r = Number(rs);
      const rel = Number(cs);
      if (!Number.isFinite(r) || !Number.isFinite(rel) || rel < 0 || rel >= count || r < 0 || r >= sheet.rows) continue;
      cells[`${r},${index + rel}`] = String(value).slice(0, 32767);
    }
    for (const [key, style] of Object.entries(insertStyles ?? {})) {
      const [rs, cs] = key.split(",");
      const r = Number(rs);
      const rel = Number(cs);
      if (!Number.isFinite(r) || !Number.isFinite(rel) || rel < 0 || rel >= count || r < 0 || r >= sheet.rows) continue;
      styles[`${r},${index + rel}`] = { ...style };
    }
  }
  return { cells, styles };
}

export function applyCommand(input: DocData, kind: InputKind | string, payload: Record<string, unknown>): ApplyResult {
  const doc = cloneDoc(input);
  switch (kind) {
    case "text.insert": {
      const targetId = String(payload.targetId ?? "");
      const target = findTextTarget(doc, targetId);
      const text = String(payload.text ?? "");
      if (text.length > 100_000) throw new TfoError("E_PAYLOAD_TOO_LARGE", "Inserted text exceeds limit");
      const old = target.get();
      const offset = clamp(Number(payload.offset ?? old.length), 0, old.length);
      target.set(old.slice(0, offset) + text + old.slice(offset));
      return { doc, inverse: "text.delete", inversePayload: { targetId, offset, length: text.length }, changed: { targetId, offset, length: text.length } };
    }
    case "text.delete": {
      const targetId = String(payload.targetId ?? "");
      const target = findTextTarget(doc, targetId);
      const old = target.get();
      const offset = clamp(Number(payload.offset ?? 0), 0, old.length);
      const length = clamp(Number(payload.length ?? 0), 0, old.length - offset);
      const removed = old.slice(offset, offset + length);
      target.set(old.slice(0, offset) + old.slice(offset + length));
      return { doc, inverse: "text.insert", inversePayload: { targetId, offset, text: removed }, changed: { targetId, offset, length } };
    }
    case "format.block": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "format.block requires writer");
      const targetId = String(payload.targetId ?? "");
      const block = doc.writer.blocks.find((b) => b.id === targetId);
      if (!block) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      if (block.type === "pageBreak" || block.type === "sectionBreak") {
        throw new TfoError("E_TARGET_NOT_FOUND", `Writer block is a break node: ${targetId}`);
      }
      if (block.type === "table") throw new TfoError("E_INVALID_PAYLOAD", "Table blocks use table.* commands");
      const previous: WriterBlock = { ...block };
      if (payload.blockType !== undefined) {
        const type = String(payload.blockType) as WriterBlockType;
        if (!["paragraph", "heading", "list"].includes(type)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
        block.type = type;
        block.level = type === "heading" ? clamp(Number(payload.level ?? block.level ?? 1), 1, 6) : undefined;
        if (type === "list" && !block.listStyle) block.listStyle = "bullet";
      } else if (payload.level !== undefined && block.type === "heading") {
        block.level = clamp(Number(payload.level), 1, 6);
      }
      for (const key of ["bold", "italic", "underline", "strike", "superscript", "subscript"] as const) {
        if (payload[key] === null) delete block[key];
        else if (typeof payload[key] === "boolean") {
          block[key] = payload[key] as boolean;
          if (key === "superscript" && payload[key]) block.subscript = false;
          if (key === "subscript" && payload[key]) block.superscript = false;
        }
      }
      if (payload.align === null) delete block.align;
      else if (payload.align !== undefined) {
        const align = String(payload.align) as TextAlign;
        if (!ALIGN_VALUES.includes(align)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid align");
        block.align = align;
      }
      if (payload.fontSize === null) delete block.fontSize;
      else if (payload.fontSize !== undefined) {
        const size = Number(payload.fontSize);
        if (!Number.isFinite(size)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid fontSize");
        block.fontSize = clamp(size, 8, 96);
      }
      for (const key of ["fontFamily", "color", "highlight"] as const) {
        if (payload[key] === null || payload[key] === "") delete block[key];
        else if (payload[key] !== undefined) {
          const value = String(payload[key]).slice(0, key === "fontFamily" ? 80 : 32);
          if (key !== "fontFamily" && !validColor(value)) throw new TfoError("E_INVALID_PAYLOAD", `Invalid ${key}`);
          block[key] = value;
        }
      }
      if (payload.indent === null) delete block.indent;
      else if (payload.indent !== undefined) block.indent = clamp(Number(payload.indent), 0, 8);
      if (payload.lineSpacing === null) delete block.lineSpacing;
      else if (payload.lineSpacing !== undefined) block.lineSpacing = Math.max(1, Math.min(3, Number(payload.lineSpacing) || 1));
      if (payload.spaceBefore === null) delete block.spaceBefore;
      else if (payload.spaceBefore !== undefined) block.spaceBefore = clamp(Number(payload.spaceBefore), 0, 96);
      if (payload.spaceAfter === null) delete block.spaceAfter;
      else if (payload.spaceAfter !== undefined) block.spaceAfter = clamp(Number(payload.spaceAfter), 0, 96);
      if (payload.listStyle === null || payload.listStyle === "") delete block.listStyle;
      else if (payload.listStyle !== undefined) {
        if (payload.listStyle !== "bullet" && payload.listStyle !== "number") throw new TfoError("E_INVALID_PAYLOAD", "Invalid listStyle");
        block.listStyle = payload.listStyle;
      }
      const inversePayload: Record<string, unknown> = {
        targetId,
        blockType: previous.type,
        level: previous.type === "heading" ? previous.level ?? 1 : null
      };
      for (const key of ["bold", "italic", "underline", "strike", "superscript", "subscript", "align", "fontSize", "fontFamily", "color", "highlight", "indent", "lineSpacing", "spaceBefore", "spaceAfter", "listStyle"] as const) {
        inversePayload[key] = previous[key] ?? null;
      }
      return { doc, inverse: "format.block", inversePayload, changed: { targetId } };
    }
    case "writer.addBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.addBlock requires writer");
      const rawType = String(payload.blockType ?? "paragraph");
      if (!["paragraph", "heading", "list"].includes(rawType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
      const type = rawType as WriterBlockType;
      const afterId = payload.afterId === undefined ? undefined : String(payload.afterId);
      const index = afterId ? doc.writer.blocks.findIndex((b) => b.id === afterId) + 1 : doc.writer.blocks.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.writer.blocks.some((b) => b.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
      const block: WriterBlock = { id: explicitId ?? newId("b"), type, text: String(payload.text ?? "").slice(0, 100_000) };
      if (type === "heading") block.level = clamp(Number(payload.level ?? 1), 1, 6);
      if (type === "list") block.listStyle = payload.listStyle === "number" ? "number" : "bullet";
      doc.writer.blocks.splice(Math.max(0, index), 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: block.id }, changed: { targetId: block.id } };
    }
    case "writer.deleteBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.deleteBlock requires writer");
      const targetId = String(payload.targetId ?? "");
      const index = doc.writer.blocks.findIndex((b) => b.id === targetId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      const existing = doc.writer.blocks[index]!;
      if (existing.type === "sectionBreak") {
        throw new TfoError("E_INVALID_PAYLOAD", "Use writer.deleteSectionBreak to delete a section break");
      }
      if (doc.writer.blocks.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A document needs at least one block");
      const [removed] = doc.writer.blocks.splice(index, 1);
      return { doc, inverse: "writer.insertBlock", inversePayload: { index, block: removed }, changed: { targetId } };
    }
    case "writer.insertBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.insertBlock requires writer");
      const raw = payload.block;
      if (!isPlainObject(raw)) throw new TfoError("E_INVALID_PAYLOAD", "block required");
      const block = sanitizeWriterBlock(raw);
      if (block.type === "sectionBreak") {
        throw new TfoError("E_INVALID_PAYLOAD", "Use writer.addSectionBreak to insert a section break");
      }
      const index = clamp(Number(payload.index ?? doc.writer.blocks.length), 0, doc.writer.blocks.length);
      if (doc.writer.blocks.some((b) => b.id === block.id)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
      doc.writer.blocks.splice(index, 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: block.id }, changed: { targetId: block.id } };
    }
    case "writer.moveBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.moveBlock requires writer");
      const targetId = String(payload.targetId ?? "");
      const index = doc.writer.blocks.findIndex((b) => b.id === targetId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      const direction = payload.direction === "up" ? "up" : payload.direction === "down" ? "down" : "";
      if (!direction) throw new TfoError("E_INVALID_PAYLOAD", "direction must be up or down");
      const next = direction === "up" ? index - 1 : index + 1;
      if (next < 0 || next >= doc.writer.blocks.length) throw new TfoError("E_INVALID_PAYLOAD", "Block cannot move further");
      const [block] = doc.writer.blocks.splice(index, 1);
      doc.writer.blocks.splice(next, 0, block!);
      return { doc, inverse: "writer.moveBlock", inversePayload: { targetId, direction: direction === "up" ? "down" : "up" }, changed: { targetId } };
    }
    case "writer.insertTable": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.insertTable requires writer");
      const afterId = payload.afterId === undefined || payload.afterId === null ? undefined : String(payload.afterId);
      const index = afterId ? doc.writer.blocks.findIndex((b) => b.id === afterId) + 1 : doc.writer.blocks.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.writer.blocks.some((b) => b.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
      const rawRows = payload.rows ?? [["", "", ""], ["", "", ""], ["", "", ""]];
      const table = normalizeTableRows(rawRows);
      const block: WriterBlock = {
        id: explicitId ?? newId("b"),
        type: "table",
        text: "",
        rows: table.rows,
        headerRow: payload.headerRow === false ? false : table.headerRow
      };
      doc.writer.blocks.splice(Math.max(0, index), 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: block.id }, changed: { targetId: block.id } };
    }
    case "writer.setPageSetup": {
      requireWriter(doc, "writer.setPageSetup");
      const { sectionId, explicit } = parseExplicitSectionId(payload);
      const target = findPageTarget(doc, sectionId, "writer.setPageSetup");
      const previous = target.previous;
      const next = applyPageSetupPatch(previous, payload, { mode: "command" });
      target.set(next);
      const changedTarget = sectionId === FIRST_SECTION_ID && !explicit ? "page" : sectionId;
      const inversePayload: Record<string, unknown> = { page: previous };
      if (explicit || sectionId !== FIRST_SECTION_ID) inversePayload.sectionId = sectionId;
      return { doc, inverse: "writer.setPageSetup", inversePayload, changed: { targetId: changedTarget } };
    }
    case "writer.setHeaderFooter": {
      requireWriter(doc, "writer.setHeaderFooter");
      const { sectionId, explicit } = parseExplicitSectionId(payload);
      const target = findPageTarget(doc, sectionId, "writer.setHeaderFooter");
      const kind = payload.kind;
      if (kind !== "header" && kind !== "footer") throw new TfoError("E_INVALID_PAYLOAD", "kind must be header or footer");
      const variant = payload.variant;
      if (variant !== "default" && variant !== "first" && variant !== "even") {
        throw new TfoError("E_INVALID_PAYLOAD", "variant must be default, first or even");
      }
      const page = target.previous;
      const set = kind === "header" ? page.headers : page.footers;
      const previousSlot = cloneHeaderFooterSlot(set[variant]);
      const nextSlot = mergeHeaderFooterSlot(previousSlot, payload.slot, { mode: "command" });
      set[variant] = nextSlot;
      const next = normalizePageSetup(page, { mode: "command" });
      target.set(next);
      const changedTarget = sectionId === FIRST_SECTION_ID && !explicit ? "page" : sectionId;
      const inversePayload: Record<string, unknown> = { kind, variant, slot: previousSlot };
      if (explicit || sectionId !== FIRST_SECTION_ID) inversePayload.sectionId = sectionId;
      return { doc, inverse: "writer.setHeaderFooter", inversePayload, changed: { targetId: changedTarget } };
    }
    case "writer.insertPageBreak": {
      const writer = requireWriter(doc, "writer.insertPageBreak");
      const blockId = payload.id !== undefined ? validateNewBlockId(payload.id, writer.blocks) : newId("b");
      const index = resolveBreakInsertPosition(writer, payload, true);
      const block: WriterBlock = { id: blockId, type: "pageBreak", text: "" };
      writer.blocks.splice(index, 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: blockId }, changed: { targetId: blockId } };
    }
    case "writer.addSectionBreak": {
      const writer = requireWriter(doc, "writer.addSectionBreak");
      const existingSections = writer.sections ?? [];
      if (1 + existingSections.length >= MAX_WRITER_SECTIONS) {
        throw new TfoError("E_INVALID_PAYLOAD", `A document cannot exceed ${MAX_WRITER_SECTIONS} sections`);
      }
      if (payload.blockId !== undefined && payload.id !== undefined && payload.blockId !== payload.id) {
        throw new TfoError("E_INVALID_PAYLOAD", "blockId and id must match when both are provided");
      }
      const rawBlockId = payload.blockId !== undefined ? payload.blockId : payload.id;
      const blockId = rawBlockId !== undefined ? validateNewBlockId(rawBlockId, writer.blocks) : newId("b");
      let sectionId: string;
      if (payload.sectionId !== undefined) {
        sectionId = validateSectionId(payload.sectionId);
        if (sectionId === FIRST_SECTION_ID) throw new TfoError("E_INVALID_PAYLOAD", "sectionId sec-0 is reserved for the first section");
        if (existingSections.some((item) => item.id === sectionId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate section id");
      } else {
        do {
          sectionId = newId("sec");
        } while (sectionId === FIRST_SECTION_ID || existingSections.some((item) => item.id === sectionId));
        if (sectionId.length > MAX_SECTION_ID_LENGTH) sectionId = sectionId.slice(0, MAX_SECTION_ID_LENGTH);
      }
      let startType: WriterSectionStartType = "nextPage";
      if (payload.startType !== undefined) {
        if (!isWriterSectionStartType(payload.startType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid section startType");
        startType = payload.startType;
      }
      const index = resolveBreakInsertPosition(writer, payload, false);
      const breaksBefore = writer.blocks.slice(0, index).filter((block) => block.type === "sectionBreak").length;
      const insertAt = Math.min(breaksBefore, existingSections.length);
      let previousPage: ResolvedPageSetup;
      if (insertAt === 0) previousPage = resolvePageSetup(writer.page ?? createDefaultPageSetup());
      else {
        const previousSection = existingSections[insertAt - 1];
        previousPage = previousSection
          ? resolvePageSetup(previousSection.page)
          : resolvePageSetup(writer.page ?? createDefaultPageSetup());
      }
      let page: ResolvedPageSetup;
      if (payload.page === undefined || payload.page === null) {
        page = previousPage;
      } else {
        if (!isPlainObject(payload.page)) throw new TfoError("E_INVALID_PAYLOAD", "page must be an object");
        page = applyPageSetupPatch(previousPage, payload.page, { mode: "command", allowStructured: true });
      }
      const block: WriterBlock = { id: blockId, type: "sectionBreak", text: "", sectionId };
      const section: WriterSection = { id: sectionId, startType, page };
      writer.blocks.splice(index, 0, block);
      const nextSections = [...existingSections];
      nextSections.splice(insertAt, 0, section);
      writer.sections = nextSections;
      return { doc, inverse: "writer.deleteSectionBreak", inversePayload: { targetId: blockId }, changed: { targetId: sectionId } };
    }
    case "writer.updateSection": {
      requireWriter(doc, "writer.updateSection");
      const sectionId = String(payload.sectionId ?? "");
      const target = findPageTarget(doc, sectionId, "writer.updateSection");
      const hasSection = payload.section !== undefined;
      const hasStartType = payload.startType !== undefined;
      const hasPage = payload.page !== undefined;
      if (hasSection) {
        if (hasStartType || hasPage) throw new TfoError("E_INVALID_PAYLOAD", "section cannot be combined with startType or page");
        if (!isPlainObject(payload.section)) throw new TfoError("E_INVALID_PAYLOAD", "section must be an object");
        const rawSection = payload.section;
        if (rawSection.id !== undefined && rawSection.id !== sectionId) {
          throw new TfoError("E_INVALID_PAYLOAD", "section.id must match sectionId");
        }
        if (target.isFirst) {
          if (rawSection.startType !== undefined) throw new TfoError("E_INVALID_PAYLOAD", "First section cannot have startType");
          if (!isPlainObject(rawSection.page)) throw new TfoError("E_INVALID_PAYLOAD", "section.page must be an object");
          const previousPage = target.previous;
          const nextPage = applyPageSetupPatch(previousPage, rawSection.page, { mode: "command", allowStructured: true });
          target.set(nextPage);
          return { doc, inverse: "writer.setPageSetup", inversePayload: { page: previousPage }, changed: { targetId: sectionId } };
        }
        const nextStartType = rawSection.startType;
        if (!isWriterSectionStartType(nextStartType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid section startType");
        if (!isPlainObject(rawSection.page)) throw new TfoError("E_INVALID_PAYLOAD", "section.page must be an object");
        const previousSection = target.section!;
        const previousFull: WriterSection = { id: previousSection.id, startType: previousSection.startType, page: target.previous };
        const nextPage = normalizePageSetup(rawSection.page, { mode: "command" });
        previousSection.startType = nextStartType;
        previousSection.page = nextPage;
        return { doc, inverse: "writer.updateSection", inversePayload: { sectionId, section: previousFull }, changed: { targetId: sectionId } };
      }
      if (target.isFirst) {
        if (hasStartType) throw new TfoError("E_INVALID_PAYLOAD", "First section cannot have startType");
        const previousPage = target.previous;
        if (hasPage) {
          if (!isPlainObject(payload.page)) throw new TfoError("E_INVALID_PAYLOAD", "page must be an object");
          const nextPage = applyPageSetupPatch(previousPage, payload.page, { mode: "command", allowStructured: true });
          target.set(nextPage);
        }
        return { doc, inverse: "writer.setPageSetup", inversePayload: { page: previousPage }, changed: { targetId: sectionId } };
      }
      const previousSection = target.section!;
      const previousFull: WriterSection = { id: previousSection.id, startType: previousSection.startType, page: target.previous };
      const nextStartType = payload.startType;
      if (hasStartType) {
        if (!isWriterSectionStartType(nextStartType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid section startType");
      }
      let nextPage: ResolvedPageSetup | undefined;
      if (hasPage) {
        if (!isPlainObject(payload.page)) throw new TfoError("E_INVALID_PAYLOAD", "page must be an object");
        nextPage = applyPageSetupPatch(target.previous, payload.page, { mode: "command", allowStructured: true });
      }
      if (hasStartType) previousSection.startType = nextStartType as WriterSectionStartType;
      if (nextPage) previousSection.page = nextPage;
      return { doc, inverse: "writer.updateSection", inversePayload: { sectionId, section: previousFull }, changed: { targetId: sectionId } };
    }
    case "writer.deleteSectionBreak": {
      const writer = requireWriter(doc, "writer.deleteSectionBreak");
      const targetId = String(payload.targetId ?? "");
      const blockIndex = writer.blocks.findIndex((block) => block.id === targetId);
      if (blockIndex < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      const block = writer.blocks[blockIndex]!;
      if (block.type !== "sectionBreak") throw new TfoError("E_INVALID_PAYLOAD", "Target block is not a section break");
      const sections = writer.sections ?? [];
      const sectionIndex = sections.findIndex((item) => item.id === block.sectionId);
      if (sectionIndex < 0) throw new TfoError("E_TARGET_NOT_FOUND", "Section not found for section break");
      const removed = sections[sectionIndex]!;
      const previousPage = resolvePageSetup(removed.page);
      writer.blocks.splice(blockIndex, 1);
      const nextSections = sections.filter((_, index) => index !== sectionIndex);
      if (nextSections.length) writer.sections = nextSections;
      else delete writer.sections;
      return {
        doc,
        inverse: "writer.addSectionBreak",
        inversePayload: { blockId: targetId, sectionId: removed.id, startType: removed.startType, page: previousPage, index: blockIndex },
        changed: { targetId }
      };
    }
    case "table.setCell": {
      const block = findTableBlock(doc, String(payload.targetId ?? ""));
      const row = Math.trunc(Number(payload.row));
      const col = Math.trunc(Number(payload.col));
      if (!Number.isFinite(row) || !Number.isFinite(col) || !block.rows || row < 0 || col < 0 || row >= block.rows.length || col >= (block.rows[0]?.length ?? 0)) {
        throw new TfoError("E_TARGET_NOT_FOUND", "Table cell out of range");
      }
      const prev = block.rows[row]![col] ?? "";
      block.rows[row]![col] = String(payload.value ?? "").slice(0, 2000);
      return { doc, inverse: "table.setCell", inversePayload: { targetId: block.id, row, col, value: prev }, changed: { targetId: block.id, offset: row, length: col } };
    }
    case "table.addRow": {
      const block = findTableBlock(doc, String(payload.targetId ?? ""));
      const rows = block.rows!;
      const width = rows[0]?.length ?? 0;
      const index = clamp(Number(payload.index ?? rows.length), 0, rows.length);
      const rawCells = Array.isArray(payload.cells) ? payload.cells : [];
      const cells = Array.from({ length: width }, (_, i) => String(rawCells[i] ?? "").slice(0, 2000));
      rows.splice(index, 0, cells);
      return { doc, inverse: "table.deleteRow", inversePayload: { targetId: block.id, row: index }, changed: { targetId: block.id } };
    }
    case "table.deleteRow": {
      const block = findTableBlock(doc, String(payload.targetId ?? ""));
      const rows = block.rows!;
      const row = Math.trunc(Number(payload.row));
      if (!Number.isFinite(row) || row < 0 || row >= rows.length) throw new TfoError("E_TARGET_NOT_FOUND", "Table row out of range");
      if (rows.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A table needs at least one row");
      const [removed] = rows.splice(row, 1);
      return { doc, inverse: "table.addRow", inversePayload: { targetId: block.id, index: row, cells: removed ?? [] }, changed: { targetId: block.id } };
    }
    case "table.addColumn": {
      const block = findTableBlock(doc, String(payload.targetId ?? ""));
      const rows = block.rows!;
      const width = rows[0]?.length ?? 0;
      if (width >= 30) throw new TfoError("E_INVALID_PAYLOAD", "Table cannot exceed 30 columns");
      const index = clamp(Number(payload.index ?? width), 0, width);
      const rawCells = Array.isArray(payload.cells) ? payload.cells : [];
      rows.forEach((row, i) => row.splice(index, 0, String(rawCells[i] ?? "").slice(0, 2000)));
      return { doc, inverse: "table.deleteColumn", inversePayload: { targetId: block.id, col: index }, changed: { targetId: block.id } };
    }
    case "table.deleteColumn": {
      const block = findTableBlock(doc, String(payload.targetId ?? ""));
      const rows = block.rows!;
      const width = rows[0]?.length ?? 0;
      const col = Math.trunc(Number(payload.col));
      if (!Number.isFinite(col) || col < 0 || col >= width) throw new TfoError("E_TARGET_NOT_FOUND", "Table column out of range");
      if (width <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A table needs at least one column");
      const removed = rows.map((row) => row.splice(col, 1)[0] ?? "");
      return { doc, inverse: "table.addColumn", inversePayload: { targetId: block.id, index: col, cells: removed }, changed: { targetId: block.id } };
    }
    case "calc.set": {
      if (doc.kind !== "calc" || !doc.calc) throw new TfoError("E_TARGET_NOT_FOUND", "calc.set requires calc");
      if (!Number.isFinite(Number(payload.row)) || !Number.isFinite(Number(payload.col))) throw new TfoError("E_INVALID_PAYLOAD", "row/col required");
      const row = clamp(Number(payload.row ?? 0), 0, doc.calc.sheet.rows - 1);
      const col = clamp(Number(payload.col ?? 0), 0, doc.calc.sheet.cols - 1);
      const key = `${row},${col}`;
      const prev = doc.calc.sheet.cells[key] ?? "";
      const value = String(payload.value ?? "").slice(0, 32767);
      if (value === "") delete doc.calc.sheet.cells[key];
      else doc.calc.sheet.cells[key] = value;
      return { doc, inverse: "calc.set", inversePayload: { row, col, value: prev }, changed: { targetId: key } };
    }
    case "calc.format": {
      if (doc.kind !== "calc" || !doc.calc) throw new TfoError("E_TARGET_NOT_FOUND", "calc.format requires calc");
      if (!Number.isFinite(Number(payload.row)) || !Number.isFinite(Number(payload.col))) throw new TfoError("E_INVALID_PAYLOAD", "row/col required");
      const row = clamp(Number(payload.row ?? 0), 0, doc.calc.sheet.rows - 1);
      const col = clamp(Number(payload.col ?? 0), 0, doc.calc.sheet.cols - 1);
      const key = `${row},${col}`;
      const styles = (doc.calc.sheet.styles ??= {});
      const previous = styles[key];
      const next = calcStyleFromPayload(payload, previous);
      if (Object.keys(next).length === 0) delete styles[key];
      else styles[key] = next;
      if (Object.keys(styles).length === 0) delete doc.calc.sheet.styles;
      return { doc, inverse: "calc.format", inversePayload: inverseCalcStylePayload(row, col, previous), changed: { targetId: key } };
    }
    case "calc.insertRows":
    case "calc.deleteRows": {
      if (doc.kind !== "calc" || !doc.calc) throw new TfoError("E_TARGET_NOT_FOUND", `${kind} requires calc`);
      const sheet = doc.calc.sheet;
      const index = Math.trunc(Number(payload.index));
      const count = Math.max(1, Math.min(100, Math.trunc(Number(payload.count ?? 1)) || 1));
      if (!Number.isFinite(index) || index < 0 || index >= sheet.rows) throw new TfoError("E_TARGET_NOT_FOUND", "Row index out of range");
      if (kind === "calc.insertRows") {
        if (index + count > sheet.rows) throw new TfoError("E_INVALID_PAYLOAD", "Insert exceeds sheet row limit");
        const result = rebuildCalcRows(sheet, index, count, "insert", isPlainObject(payload.cells) ? (payload.cells as Record<string, string>) : undefined, isPlainObject(payload.styles) ? (payload.styles as Record<string, CalcCellStyle>) : undefined);
        sheet.cells = result.cells;
        if (Object.keys(result.styles).length) sheet.styles = result.styles;
        else delete sheet.styles;
        return { doc, inverse: "calc.deleteRows", inversePayload: { index, count }, changed: { targetId: `${index},0` } };
      }
      if (index + count > sheet.rows) throw new TfoError("E_INVALID_PAYLOAD", "Delete exceeds sheet row limit");
      const removedCells: Record<string, string> = {};
      const removedStyles: Record<string, CalcCellStyle> = {};
      for (let r = index; r < index + count; r++) {
        for (let c = 0; c < sheet.cols; c++) {
          const key = `${r},${c}`;
          if (sheet.cells[key] !== undefined) removedCells[`${r - index},${c}`] = sheet.cells[key]!;
          const st = sheet.styles?.[key];
          if (st) removedStyles[`${r - index},${c}`] = { ...st };
        }
      }
      const result = rebuildCalcRows(sheet, index, count, "delete");
      sheet.cells = result.cells;
      if (Object.keys(result.styles).length) sheet.styles = result.styles;
      else delete sheet.styles;
      return { doc, inverse: "calc.insertRows", inversePayload: { index, count, ...(Object.keys(removedCells).length ? { cells: removedCells } : {}), ...(Object.keys(removedStyles).length ? { styles: removedStyles } : {}) }, changed: { targetId: `${index},0` } };
    }
    case "calc.insertCols":
    case "calc.deleteCols": {
      if (doc.kind !== "calc" || !doc.calc) throw new TfoError("E_TARGET_NOT_FOUND", `${kind} requires calc`);
      const sheet = doc.calc.sheet;
      const index = Math.trunc(Number(payload.index));
      const count = Math.max(1, Math.min(100, Math.trunc(Number(payload.count ?? 1)) || 1));
      if (!Number.isFinite(index) || index < 0 || index >= sheet.cols) throw new TfoError("E_TARGET_NOT_FOUND", "Column index out of range");
      if (kind === "calc.insertCols") {
        if (index + count > sheet.cols) throw new TfoError("E_INVALID_PAYLOAD", "Insert exceeds sheet column limit");
        const result = rebuildCalcCols(sheet, index, count, "insert", isPlainObject(payload.cells) ? (payload.cells as Record<string, string>) : undefined, isPlainObject(payload.styles) ? (payload.styles as Record<string, CalcCellStyle>) : undefined);
        sheet.cells = result.cells;
        if (Object.keys(result.styles).length) sheet.styles = result.styles;
        else delete sheet.styles;
        return { doc, inverse: "calc.deleteCols", inversePayload: { index, count }, changed: { targetId: `0,${index}` } };
      }
      if (index + count > sheet.cols) throw new TfoError("E_INVALID_PAYLOAD", "Delete exceeds sheet column limit");
      const removedCells: Record<string, string> = {};
      const removedStyles: Record<string, CalcCellStyle> = {};
      for (let c = index; c < index + count; c++) {
        for (let r = 0; r < sheet.rows; r++) {
          const key = `${r},${c}`;
          if (sheet.cells[key] !== undefined) removedCells[`${r},${c - index}`] = sheet.cells[key]!;
          const st = sheet.styles?.[key];
          if (st) removedStyles[`${r},${c - index}`] = { ...st };
        }
      }
      const result = rebuildCalcCols(sheet, index, count, "delete");
      sheet.cells = result.cells;
      if (Object.keys(result.styles).length) sheet.styles = result.styles;
      else delete sheet.styles;
      return { doc, inverse: "calc.insertCols", inversePayload: { index, count, ...(Object.keys(removedCells).length ? { cells: removedCells } : {}), ...(Object.keys(removedStyles).length ? { styles: removedStyles } : {}) }, changed: { targetId: `0,${index}` } };
    }
    case "slide.update": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "slide.update requires impress");
      const slideId = String(payload.slideId ?? "");
      const slide = doc.impress.slides.find((s) => s.id === slideId);
      if (!slide) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const previous: Slide = structuredClone(slide);
      if (typeof payload.notes === "string") slide.notes = payload.notes.slice(0, 100_000);
      if (payload.layout === null || payload.layout === "") delete slide.layout;
      else if (payload.layout !== undefined) {
        if (!SLIDE_LAYOUTS.includes(payload.layout as SlideLayout)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid slide layout");
        slide.layout = payload.layout as SlideLayout;
      }
      if (payload.background === null || payload.background === "") delete slide.background;
      else if (payload.background !== undefined) {
        if (!validColor(payload.background)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid background color");
        slide.background = payload.background;
      }
      if (payload.shapes !== undefined) {
        if (payload.shapes === null) delete slide.shapes;
        else {
          slide.shapes = sanitizeSlideShapes(payload.shapes);
          syncSlideProjection(slide);
        }
      }
      if (payload.title !== undefined || payload.body !== undefined) {
        if (Array.isArray(slide.shapes)) {
          // Shape slides keep title/body as projections of real placeholder boxes.
          // Only touch placeholder shapes when the requested projection actually
          // changes; this keeps inverse payloads (which carry the prior slide)
          // from materializing duplicate placeholders for non-placeholder text.
          const requestedTitle = typeof payload.title === "string" ? payload.title.slice(0, 2000) : undefined;
          const requestedBody = typeof payload.body === "string" ? payload.body.slice(0, 100_000) : undefined;
          let touched = false;
          if (requestedTitle !== undefined && requestedTitle !== slide.title) {
            upsertPlaceholderShape(slide, "title", requestedTitle);
            touched = true;
          }
          if (requestedBody !== undefined && requestedBody !== slide.body) {
            upsertPlaceholderShape(slide, "body", requestedBody);
            touched = true;
          }
          if (touched) syncSlideProjection(slide);
        } else {
          if (typeof payload.title === "string") slide.title = payload.title.slice(0, 2000);
          if (typeof payload.body === "string") slide.body = payload.body.slice(0, 100_000);
        }
      }
      const inversePayload: Record<string, unknown> = { slideId, title: previous.title, body: previous.body, notes: previous.notes ?? "" };
      inversePayload.layout = previous.layout ?? null;
      inversePayload.background = previous.background ?? null;
      inversePayload.shapes = previous.shapes ? structuredClone(previous.shapes) : null;
      return { doc, inverse: "slide.update", inversePayload, changed: { targetId: slideId } };
    }
    case "impress.addSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.addSlide requires impress");
      const afterId = payload.afterId === undefined || payload.afterId === null ? undefined : String(payload.afterId);
      const index = afterId ? doc.impress.slides.findIndex((s) => s.id === afterId) + 1 : doc.impress.slides.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.impress.slides.some((s) => s.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate slide id");
      const slideId = explicitId ?? newId("s");
      const rawSlide: Record<string, unknown> = {
        id: slideId,
        notes: payload.notes ?? "",
        layout: payload.layout,
        background: payload.background
      };
      if (payload.shapes !== undefined) {
        rawSlide.shapes = payload.shapes;
      } else {
        rawSlide.title = payload.title ?? "New slide";
        rawSlide.body = payload.body ?? "";
      }
      const slide = sanitizeSlide(rawSlide, slideId);
      if (payload.shapes !== undefined) {
        const requestedTitle = typeof payload.title === "string" ? payload.title.slice(0, 2000) : undefined;
        const requestedBody = typeof payload.body === "string" ? payload.body.slice(0, 100_000) : undefined;
        let touched = false;
        if (requestedTitle !== undefined && requestedTitle !== slide.title) {
          upsertPlaceholderShape(slide, "title", requestedTitle);
          touched = true;
        }
        if (requestedBody !== undefined && requestedBody !== slide.body) {
          upsertPlaceholderShape(slide, "body", requestedBody);
          touched = true;
        }
        if (touched) syncSlideProjection(slide);
      }
      doc.impress.slides.splice(Math.max(0, index), 0, slide);
      return { doc, inverse: "impress.deleteSlide", inversePayload: { slideId: slide.id }, changed: { targetId: slide.id } };
    }
    case "impress.deleteSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.deleteSlide requires impress");
      const slideId = String(payload.slideId ?? "");
      const index = doc.impress.slides.findIndex((s) => s.id === slideId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      if (doc.impress.slides.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A presentation needs at least one slide");
      const [removed] = doc.impress.slides.splice(index, 1);
      return { doc, inverse: "impress.insertSlide", inversePayload: { index, slide: removed }, changed: { targetId: slideId } };
    }
    case "impress.insertSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.insertSlide requires impress");
      const raw = payload.slide;
      if (!isPlainObject(raw) || typeof raw.id !== "string" || !raw.id) throw new TfoError("E_INVALID_PAYLOAD", "slide required");
      if (doc.impress.slides.some((s) => s.id === raw.id)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate slide id");
      const slide = sanitizeSlide(raw);
      const index = clamp(Number(payload.index ?? doc.impress.slides.length), 0, doc.impress.slides.length);
      doc.impress.slides.splice(index, 0, slide);
      return { doc, inverse: "impress.deleteSlide", inversePayload: { slideId: slide.id }, changed: { targetId: slide.id } };
    }
    case "impress.moveSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.moveSlide requires impress");
      const slideId = String(payload.slideId ?? "");
      const index = doc.impress.slides.findIndex((s) => s.id === slideId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const direction = payload.direction === "up" ? "up" : payload.direction === "down" ? "down" : "";
      if (!direction) throw new TfoError("E_INVALID_PAYLOAD", "direction must be up or down");
      const next = direction === "up" ? index - 1 : index + 1;
      if (next < 0 || next >= doc.impress.slides.length) throw new TfoError("E_INVALID_PAYLOAD", "Slide cannot move further");
      const [slide] = doc.impress.slides.splice(index, 1);
      doc.impress.slides.splice(next, 0, slide!);
      return { doc, inverse: "impress.moveSlide", inversePayload: { slideId, direction: direction === "up" ? "down" : "up" }, changed: { targetId: slideId } };
    }
    case "impress.duplicateSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.duplicateSlide requires impress");
      const slideId = String(payload.slideId ?? "");
      const index = doc.impress.slides.findIndex((s) => s.id === slideId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.impress.slides.some((s) => s.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate slide id");
      const copy = structuredClone(doc.impress.slides[index]!);
      copy.id = explicitId ?? newId("s");
      doc.impress.slides.splice(index + 1, 0, copy);
      return { doc, inverse: "impress.deleteSlide", inversePayload: { slideId: copy.id }, changed: { targetId: copy.id } };
    }
    case "impress.addShape": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.addShape requires impress");
      const slideId = String(payload.slideId ?? "");
      const slide = doc.impress.slides.find((s) => s.id === slideId);
      if (!slide) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      let raw: Record<string, unknown>;
      if (payload.shape !== undefined) {
        if (!isPlainObject(payload.shape)) throw new TfoError("E_INVALID_PAYLOAD", "shape must be an object");
        raw = { ...(payload.shape as Record<string, unknown>) };
      } else {
        raw = { ...payload };
        delete raw.slideId;
        delete raw.index;
      }
      if (typeof raw.id !== "string" || !raw.id) {
        raw.id = typeof payload.id === "string" && payload.id ? payload.id : newId("sh");
      }
      delete raw.slideId;
      delete raw.index;
      const shapes = ensureSlideShapes(slide);
      if (shapes.some((shape) => shape.id === raw.id)) throw new TfoError("E_INVALID_PAYLOAD", `Duplicate shape id: ${String(raw.id)}`);
      const shape = sanitizeSlideShape(raw);
      const index = clamp(Number(payload.index ?? shapes.length), 0, shapes.length);
      shapes.splice(index, 0, shape);
      syncSlideProjection(slide);
      return {
        doc,
        inverse: "impress.deleteShape",
        inversePayload: { slideId, shapeId: shape.id },
        changed: { targetId: slideId }
      };
    }
    case "impress.updateShape": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.updateShape requires impress");
      const slideId = String(payload.slideId ?? "");
      const slide = doc.impress.slides.find((s) => s.id === slideId);
      if (!slide) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const shapeId = String(payload.shapeId ?? "");
      const shapes = ensureSlideShapes(slide);
      const index = shapes.findIndex((shape) => shape.id === shapeId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Shape not found: ${shapeId}`);
      const previous = structuredClone(shapes[index]!);
      const patch: Record<string, unknown> = isPlainObject(payload.patch) ? { ...(payload.patch as Record<string, unknown>) } : {};
      for (const key of [
        "kind", "name", "placeholder", "x", "y", "width", "height", "rotation", "geometry", "fill", "stroke",
        "strokeWidth", "text", "fontSize", "bold", "italic", "underline", "align", "color", "verticalAlign", "image", "rawXml"
      ]) {
        if (Object.prototype.hasOwnProperty.call(payload, key)) patch[key] = payload[key];
      }
      const next = structuredClone(previous);
      applySlideShapePatch(next, patch);
      shapes[index] = next;
      syncSlideProjection(slide);
      return {
        doc,
        inverse: "impress.updateShape",
        inversePayload: { slideId, shapeId, patch: fullShapePatch(previous) },
        changed: { targetId: slideId }
      };
    }
    case "impress.deleteShape": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.deleteShape requires impress");
      const slideId = String(payload.slideId ?? "");
      const slide = doc.impress.slides.find((s) => s.id === slideId);
      if (!slide) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const shapeId = String(payload.shapeId ?? "");
      const shapes = ensureSlideShapes(slide);
      const index = shapes.findIndex((shape) => shape.id === shapeId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Shape not found: ${shapeId}`);
      const [removed] = shapes.splice(index, 1);
      syncSlideProjection(slide);
      return {
        doc,
        inverse: "impress.addShape",
        inversePayload: { slideId, index, shape: removed },
        changed: { targetId: slideId }
      };
    }
    case "pdf.addPage": {
      if (doc.kind !== "pdf" || !doc.pdf) throw new TfoError("E_TARGET_NOT_FOUND", "pdf.addPage requires pdf");
      const afterId = payload.afterId === undefined || payload.afterId === null ? undefined : String(payload.afterId);
      const index = afterId ? doc.pdf.pages.findIndex((p) => p.id === afterId) + 1 : doc.pdf.pages.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `PDF page not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.pdf.pages.some((p) => p.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate page id");
      const page = { id: explicitId ?? newId("p"), text: String(payload.text ?? "").slice(0, 100_000) };
      doc.pdf.pages.splice(Math.max(0, index), 0, page);
      return { doc, inverse: "pdf.deletePage", inversePayload: { pageId: page.id }, changed: { targetId: page.id } };
    }
    case "pdf.insertPage": {
      if (doc.kind !== "pdf" || !doc.pdf) throw new TfoError("E_TARGET_NOT_FOUND", "pdf.insertPage requires pdf");
      const raw = payload.page;
      if (!isPlainObject(raw) || typeof raw.id !== "string" || !raw.id) throw new TfoError("E_INVALID_PAYLOAD", "page required");
      if (raw.id.length > 128) throw new TfoError("E_INVALID_PAYLOAD", "page id too long");
      if (doc.pdf.pages.some((p) => p.id === raw.id)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate page id");
      const page = { id: raw.id, text: String(raw.text ?? "").slice(0, 100_000) };
      const index = clamp(Number(payload.index ?? doc.pdf.pages.length), 0, doc.pdf.pages.length);
      doc.pdf.pages.splice(index, 0, page);
      return { doc, inverse: "pdf.deletePage", inversePayload: { pageId: page.id }, changed: { targetId: page.id } };
    }
    case "pdf.deletePage": {
      if (doc.kind !== "pdf" || !doc.pdf) throw new TfoError("E_TARGET_NOT_FOUND", "pdf.deletePage requires pdf");
      const pageId = String(payload.pageId ?? "");
      const index = doc.pdf.pages.findIndex((p) => p.id === pageId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `PDF page not found: ${pageId}`);
      if (doc.pdf.pages.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A PDF needs at least one page");
      const [removed] = doc.pdf.pages.splice(index, 1);
      return { doc, inverse: "pdf.insertPage", inversePayload: { index, page: removed }, changed: { targetId: pageId } };
    }
    case "pdf.movePage": {
      if (doc.kind !== "pdf" || !doc.pdf) throw new TfoError("E_TARGET_NOT_FOUND", "pdf.movePage requires pdf");
      const pageId = String(payload.pageId ?? "");
      const index = doc.pdf.pages.findIndex((p) => p.id === pageId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `PDF page not found: ${pageId}`);
      const direction = payload.direction === "up" ? "up" : payload.direction === "down" ? "down" : "";
      if (!direction) throw new TfoError("E_INVALID_PAYLOAD", "direction must be up or down");
      const next = direction === "up" ? index - 1 : index + 1;
      if (next < 0 || next >= doc.pdf.pages.length) throw new TfoError("E_INVALID_PAYLOAD", "Page cannot move further");
      const [page] = doc.pdf.pages.splice(index, 1);
      doc.pdf.pages.splice(next, 0, page!);
      return { doc, inverse: "pdf.movePage", inversePayload: { pageId, direction: direction === "up" ? "down" : "up" }, changed: { targetId: pageId } };
    }
    case "doc.find": {
      const result = findDocument(input, payload);
      return { doc, inverse: "doc.find", inversePayload: payload, changed: {}, result, noop: true };
    }
    case "doc.replace": {
      const parsed = parseFindPayload(payload, "doc.replace");
      const allMatches = collectMatches(input, parsed);
      const matchCount = allMatches.length;
      const replacement = parsed.replacement ?? "";
      const selected =
        parsed.all
          ? allMatches
          : matchCount > 0
            ? [allMatches[resolveMatchIndex(parsed, matchCount)]!]
            : [];
      // Replacing text with an identical string is a no-op (no rev, undo entry or event).
      const changedMatches = selected.filter((match) => match.text !== replacement);
      const replaced = changedMatches.length;
      const resultMatches = changedMatches.slice(0, parsed.limit);
      const result: ReplaceResult = {
        kind: "replace",
        query: parsed.query,
        replacement,
        replaced,
        match_count: matchCount,
        matches: resultMatches,
        truncated: replaced > resultMatches.length,
        options: parsed.options,
        capabilities: parsed.capabilities,
        rev: 0
      };
      if (replaced === 0) {
        return { doc, inverse: "doc.restore", inversePayload: { snapshot: cloneDoc(input) }, changed: {}, result, noop: true };
      }
      const fields = listSearchFields(doc);
      const fieldByKey = new Map<string, ScopedTextField>();
      for (const field of fields) fieldByKey.set(locationKey(field.targetId, field.field, field.row, field.col, field.shapeId), field);
      const grouped = new Map<string, FindMatch[]>();
      for (const match of changedMatches) {
        const key = locationKey(match.targetId, match.field, match.row, match.col, match.shapeId);
        const bucket = grouped.get(key);
        if (bucket) bucket.push(match);
        else grouped.set(key, [match]);
      }
      for (const [key, bucket] of grouped) {
        const field = fieldByKey.get(key);
        if (!field) continue;
        let text = field.get();
        const descending = [...bucket].sort((a, b) => b.offset - a.offset);
        for (const match of descending) {
          if (match.offset < 0 || match.offset + match.length > text.length) continue;
          text = text.slice(0, match.offset) + replacement + text.slice(match.offset + match.length);
        }
        field.set(text);
      }
      const changedRanges: ChangedRange[] = [];
      const seenRanges = new Set<string>();
      for (const match of changedMatches) {
        let range: ChangedRange;
        if (doc.kind === "calc" || doc.kind === "impress") {
          range = { targetId: match.targetId };
        } else if (match.row !== undefined && match.col !== undefined) {
          // Writer table cells use row/col offsets like table.setCell.
          range = { targetId: match.targetId, offset: match.row, length: match.col };
        } else {
          range = { targetId: match.targetId, offset: match.offset, length: match.length };
        }
        const key = `${range.targetId}\u0000${range.offset ?? ""}\u0000${range.length ?? ""}`;
        if (seenRanges.has(key)) continue;
        seenRanges.add(key);
        changedRanges.push(range);
      }
      return {
        doc,
        inverse: "doc.restore",
        inversePayload: { snapshot: cloneDoc(input) },
        changed: changedRanges[0] ?? {},
        changedRanges,
        result
      };
    }
    case "doc.restore": {
      const snapshot = payload.snapshot;
      if (!isPlainObject(snapshot) || typeof snapshot.kind !== "string" || !["writer", "calc", "impress", "pdf"].includes(snapshot.kind)) {
        throw new TfoError("E_INVALID_PAYLOAD", "doc.restore requires a document snapshot");
      }
      return {
        doc: cloneDoc(snapshot as unknown as DocData),
        inverse: "doc.restore",
        inversePayload: { snapshot: cloneDoc(input) },
        changed: { targetId: "doc" }
      };
    }
    case "doc.setTitle": {
      const prev = doc.title;
      const title = String(payload.title ?? "").slice(0, 512);
      if (!title) throw new TfoError("E_INVALID_PAYLOAD", "Title must not be empty");
      doc.title = title;
      return { doc, inverse: "doc.setTitle", inversePayload: { title: prev }, changed: { targetId: "title" } };
    }
    default:
      throw new TfoError("E_COMMAND_UNSUPPORTED", `Unsupported command: ${String(kind)}`);
  }
}

export function plainText(doc: DocData): string {
  switch (doc.kind) {
    case "writer":
      return (doc.writer?.blocks ?? [])
        .filter((b) => b.type !== "pageBreak" && b.type !== "sectionBreak")
        .map((b) => {
          if (b.type === "table" && b.rows) return b.rows.map((row) => row.join("\t")).join("\n");
          return b.text;
        })
        .join("\n");
    case "calc": {
      const sheet = doc.calc!.sheet;
      return Object.entries(sheet.cells)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => {
          const [r, c] = k.split(",").map(Number);
          const display = r !== undefined && c !== undefined && Number.isFinite(r) && Number.isFinite(c) ? evaluatedCellText(sheet, r, c) : v;
          return `${k}: ${display}`;
        })
        .join("\n");
    }
    case "impress":
      return (doc.impress?.slides ?? [])
        .map((s) => {
          if (Array.isArray(s.shapes)) {
            const text = effectiveSlideShapes(s)
              .map((shape) => shape.text ?? "")
              .filter(Boolean)
              .join("\n");
            return text;
          }
          return `${s.title}\n${s.body}`;
        })
        .join("\n\n");
    case "pdf":
      return (doc.pdf?.pages ?? []).map((p) => p.text).join("\n\n");
  }
}

export interface TransactionRecord {
  kind: InputKind | string;
  payload: Record<string, unknown>;
  inverse: InputKind | "doc.restore";
  inversePayload: Record<string, unknown>;
}

export interface CommittedEvent {
  type: "rev.committed";
  rev: number;
  parent_rev: number;
  hash: string;
  ts: number;
  author: string;
  attribution: AiAttribution;
  view_id: string;
  changed_ranges: ChangedRange[];
}

export interface EventEnvelope {
  seq: number;
  event: CommittedEvent | { type: string; [key: string]: unknown };
}

export interface ApplyTxnResult {
  ack: { txn_id: string; status: "ok"; rev: number; seq: number; result?: DocumentCommandResult };
  event?: CommittedEvent;
  duplicate?: boolean;
}

const DEFAULT_HISTORY = 20;
const DEFAULT_EVENT_BUFFER = 500;

/**
 * Authoritative per-document state: revisions, snapshots, per-user undo/redo,
 * idempotency and an ephemeral event replay buffer.
 */
export class DocSession {
  doc: DocData;
  rev: number;
  snapshots = new Map<number, StoredSnapshot>();
  private undoStacks = new Map<string, TransactionRecord[]>();
  private redoStacks = new Map<string, TransactionRecord[]>();
  private idempotency = new Map<string, ApplyTxnResult>();
  private viewOwners = new Map<string, string>();
  events: EventEnvelope[] = [];
  private seq = 0;
  author = "system";
  private historyLimit: number;
  private eventLimit: number;

  constructor(doc: DocData, rev = 0, historyLimit = DEFAULT_HISTORY, eventLimit = DEFAULT_EVENT_BUFFER) {
    this.doc = cloneDoc(doc);
    this.rev = rev;
    this.historyLimit = historyLimit;
    this.eventLimit = eventLimit;
    this.rememberSnapshot({
      rev,
      parentRev: rev > 0 ? rev - 1 : null,
      hash: docHash(this.doc),
      ts: Date.now(),
      author: this.author,
      data: cloneDoc(this.doc)
    });
  }

  private rememberSnapshot(s: StoredSnapshot): void {
    this.snapshots.set(s.rev, s);
    while (this.snapshots.size > this.historyLimit) {
      const oldest = Math.min(...this.snapshots.keys());
      if (oldest === this.rev) break;
      this.snapshots.delete(oldest);
    }
  }

  bindView(viewId: string, userId: string): void {
    this.viewOwners.set(viewId, userId);
  }

  ownerOfView(viewId: string): string | undefined {
    return this.viewOwners.get(viewId);
  }

  applyTransaction(userId: string, viewId: string, cmd: InputCommand, now = Date.now(), authorOverride?: string): ApplyTxnResult {
    const idemKey = `${viewId}\u0000${cmd.txn_id}`;
    const prior = this.idempotency.get(idemKey);
    if (prior) return { ...prior, duplicate: true };
    if (typeof cmd.txn_id !== "string" || cmd.txn_id.length === 0 || cmd.txn_id.length > 128) {
      throw new TfoError("E_INVALID_PAYLOAD", "txn_id must be 1..128 chars");
    }
    this.bindView(viewId, userId);
    const attribution: AiAttribution = cmd.attribution === "ai" ? "ai" : "user";
    const author = authorOverride ?? (attribution === "ai" ? aiIdentityUsername(userId) : userId);
    const rememberIdempotent = (value: ApplyTxnResult): ApplyTxnResult => {
      this.idempotency.set(idemKey, value);
      if (this.idempotency.size > 2000) {
        const first = this.idempotency.keys().next().value;
        if (first) this.idempotency.delete(first);
      }
      return value;
    };
    if (cmd.kind === "doc.find") {
      // Read-only query: no rev advance, no event, no undo entry; viewer connections are allowed by the server.
      const findResult = findDocument(this.doc, cmd.payload);
      findResult.rev = this.rev;
      return rememberIdempotent({
        ack: { txn_id: cmd.txn_id, status: "ok", rev: this.rev, seq: this.seq, result: findResult }
      });
    }
    if (cmd.kind === "doc.restore") throw new TfoError("E_COMMAND_UNSUPPORTED", "Unsupported command: doc.restore");

    let record: TransactionRecord;
    let changed: ChangedRange[] = [];
    let commandResult: DocumentCommandResult | undefined;
    if (cmd.kind === "undo" || cmd.kind === "redo") {
      const undo = this.undoStacks.get(userId) ?? [];
      const redo = this.redoStacks.get(userId) ?? [];
      if (cmd.kind === "undo") {
        const last = undo.pop();
        if (!last) throw new TfoError("E_NOTHING_TO_UNDO", "Nothing to undo for this user");
        const res = applyCommand(this.doc, last.inverse, last.inversePayload);
        this.doc = res.doc;
        changed = [res.changed];
        redo.push({ kind: "restore", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload });
        this.undoStacks.set(userId, undo);
        this.redoStacks.set(userId, redo);
        record = { kind: "undo", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload };
      } else {
        const last = redo.pop();
        if (!last) throw new TfoError("E_NOTHING_TO_REDO", "Nothing to redo for this user");
        const res = applyCommand(this.doc, last.inverse, last.inversePayload);
        this.doc = res.doc;
        changed = [res.changed];
        undo.push({ kind: "restore", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload });
        this.undoStacks.set(userId, undo);
        this.redoStacks.set(userId, redo);
        record = { kind: "redo", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload };
      }
    } else {
      const res = applyCommand(this.doc, cmd.kind, cmd.payload);
      if (res.noop) {
        if (res.result) res.result.rev = this.rev;
        return rememberIdempotent({
          ack: { txn_id: cmd.txn_id, status: "ok", rev: this.rev, seq: this.seq, ...(res.result ? { result: res.result } : {}) }
        });
      }
      this.doc = res.doc;
      changed = res.changedRanges && res.changedRanges.length > 0 ? res.changedRanges : [res.changed];
      commandResult = res.result;
      record = { kind: cmd.kind, payload: cmd.payload, inverse: res.inverse, inversePayload: res.inversePayload };
      const undo = this.undoStacks.get(userId) ?? [];
      undo.push(record);
      if (undo.length > 200) undo.shift();
      this.undoStacks.set(userId, undo);
      this.redoStacks.set(userId, []);
    }

    const parentRev = this.rev;
    this.rev += 1;
    const hash = docHash(this.doc);
    const ts = now;
    this.rememberSnapshot({ rev: this.rev, parentRev, hash, ts, author, attribution, data: cloneDoc(this.doc) });
    this.seq += 1;
    const event: CommittedEvent = {
      type: "rev.committed",
      rev: this.rev,
      parent_rev: parentRev,
      hash,
      ts,
      author,
      attribution,
      view_id: viewId,
      changed_ranges: changed
    };
    this.events.push({ seq: this.seq, event });
    if (this.events.length > this.eventLimit) this.events.shift();

    if (commandResult) commandResult.rev = this.rev;
    const result: ApplyTxnResult = {
      ack: { txn_id: cmd.txn_id, status: "ok", rev: this.rev, seq: this.seq, ...(commandResult ? { result: commandResult } : {}) },
      event
    };
    return rememberIdempotent(result);
  }

  lastSeq(): number {
    return this.seq;
  }

  replaySince(lastEventSeq: number): EventEnvelope[] | null {
    if (!Number.isFinite(lastEventSeq) || lastEventSeq < 0 || lastEventSeq > this.seq) return null;
    if (lastEventSeq === this.seq) return [];
    if (this.events.length === 0) return lastEventSeq === 0 ? [] : null;
    const firstSeq = this.events[0]!.seq;
    if (lastEventSeq < firstSeq - 1) return null;
    return this.events.filter((e) => e.seq > lastEventSeq);
  }

  snapshot(rev?: number): StoredSnapshot | undefined {
    return this.snapshots.get(rev ?? this.rev);
  }

  currentSnapshot(): StoredSnapshot {
    return this.snapshots.get(this.rev)!;
  }
}

export function validateInputCommand(raw: unknown): InputCommand {
  if (!raw || typeof raw !== "object") throw new TfoError("E_INVALID_MESSAGE", "input.command must be an object");
  const o = raw as Record<string, unknown>;
  if (typeof o.view_id !== "string" || !o.view_id) throw new TfoError("E_INVALID_MESSAGE", "view_id required");
  if (typeof o.txn_id !== "string" || !o.txn_id) throw new TfoError("E_INVALID_MESSAGE", "txn_id required");
  if (typeof o.seq !== "number" || !Number.isFinite(o.seq)) throw new TfoError("E_INVALID_MESSAGE", "seq required");
  if (typeof o.kind !== "string" || !o.kind) throw new TfoError("E_INVALID_MESSAGE", "kind required");
  if (o.payload !== undefined && (typeof o.payload !== "object" || o.payload === null || Array.isArray(o.payload))) {
    throw new TfoError("E_INVALID_MESSAGE", "payload must be an object");
  }
  if (o.attribution !== undefined && o.attribution !== "user" && o.attribution !== "ai") {
    throw new TfoError("E_INVALID_MESSAGE", "attribution must be \"user\" or \"ai\"");
  }
  return {
    view_id: o.view_id,
    txn_id: o.txn_id,
    seq: o.seq,
    kind: o.kind,
    payload: (o.payload as Record<string, unknown>) ?? {},
    ...(o.attribution !== undefined ? { attribution: o.attribution as AiAttribution } : {})
  };
}
