/**
 * Writer page format model helpers: units, paper presets, normalization,
 * validation, legacy field bridging and header/footer slot utilities.
 * Pure functions only; no DOM or Node.js dependencies.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import {
  TfoError,
  type GutterPosition,
  type HeaderFooterFieldName,
  type HeaderFooterParagraph,
  type HeaderFooterRun,
  type HeaderFooterSet,
  type HeaderFooterSlot,
  type PageMargins,
  type PageNumberFormat,
  type PageOrientation,
  type PaperPreset,
  type TextAlign,
  type WriterColumns,
  type WriterPageBackgroundPlaceholder,
  type WriterPageBorderPlaceholder,
  type WriterPageExtras,
  type WriterPageNumbering,
  type WriterPageSetup,
  type WriterSectionStartType
} from "./types.ts";

/** All internal lengths are millimetres quantized to 0.001 mm. */
export const MM_QUANTUM = 0.001;
export const MM_PER_INCH = 25.4;
export const TWIPS_PER_INCH = 1440;
export const MM_PER_CM = 10;
export const MM_PER_PT = MM_PER_INCH / 72;
export const EMU_PER_MM = 36000;

export const PAGE_SIZE_MIN_MM = 10;
export const PAGE_SIZE_MAX_MM = 1000;
export const PAGE_MARGIN_MIN_MM = 0;
export const PAGE_MARGIN_MAX_MM = 100;
export const LEGACY_MARGIN_MIN_MM = 5;
export const LEGACY_MARGIN_MAX_MM = 40;
export const GUTTER_MIN_MM = 0;
export const GUTTER_MAX_MM = 50;
export const HEADER_DISTANCE_DEFAULT_MM = 12.7;
export const FOOTER_DISTANCE_DEFAULT_MM = 12.7;
export const HEADER_DISTANCE_MIN_MM = 0;
export const HEADER_DISTANCE_MAX_MM = 100;
export const FOOTER_DISTANCE_MIN_MM = 0;
export const FOOTER_DISTANCE_MAX_MM = 100;
export const COLUMN_COUNT_MIN = 1;
export const COLUMN_COUNT_MAX = 12;
export const COLUMN_GAP_DEFAULT_MM = 10;
export const COLUMN_GAP_MIN_MM = 0;
export const COLUMN_GAP_MAX_MM = 50;
export const PAGE_NUMBER_START_MIN = 1;
export const PAGE_NUMBER_START_MAX = 99999;
export const HEADER_FOOTER_MAX_PARAGRAPHS = 20;
export const HEADER_FOOTER_MAX_RUNS = 50;
export const HEADER_FOOTER_MAX_RUN_TEXT = 1000;
export const HEADER_FOOTER_MAX_SLOT_TEXT = 2000;
export const LEGACY_HEADER_MAX_CHARS = 200;
export const MAX_RAW_FRAGMENT_BYTES = 64 * 1024;
export const MAX_RAW_TOTAL_BYTES = 256 * 1024;
export const MAX_WRITER_SECTIONS = 50;
export const MAX_SECTION_ID_LENGTH = 128;
export const FIRST_SECTION_ID = "sec-0";

export const PAPER_PRESET_MM: Record<Exclude<PaperPreset, "custom">, { widthMm: number; heightMm: number }> = {
  a3: { widthMm: 297, heightMm: 420 },
  a4: { widthMm: 210, heightMm: 297 },
  a5: { widthMm: 148, heightMm: 210 },
  b5: { widthMm: 176, heightMm: 250 },
  "16k": { widthMm: 184, heightMm: 260 },
  "32k": { widthMm: 130, heightMm: 184 },
  letter: { widthMm: 215.9, heightMm: 279.4 }
};

export const PAPER_PRESETS: readonly PaperPreset[] = ["a3", "a4", "a5", "b5", "16k", "32k", "letter", "custom"];
export const PAGE_ORIENTATIONS: readonly PageOrientation[] = ["portrait", "landscape"];
export const GUTTER_POSITIONS: readonly GutterPosition[] = ["left", "right", "top"];
export const PAGE_NUMBER_FORMATS: readonly PageNumberFormat[] = [
  "decimal",
  "decimalZero",
  "upperRoman",
  "lowerRoman",
  "upperLetter",
  "lowerLetter",
  "chineseCounting",
  "chineseLegal"
];
export const HEADER_FOOTER_FIELD_NAMES: readonly HeaderFooterFieldName[] = ["PAGE", "NUMPAGES", "DATE", "TIME"];
export const HEADER_FOOTER_VARIANTS = ["default", "first", "even"] as const;
export type HeaderFooterVariant = (typeof HEADER_FOOTER_VARIANTS)[number];
export const TEXT_ALIGN_VALUES: readonly TextAlign[] = ["left", "center", "right", "justify"];
export const BORDER_SIDES = ["top", "right", "bottom", "left"] as const;
export const BORDER_STYLES = ["single", "double", "dotted", "dashed"] as const;
export const WRITER_SECTION_START_TYPES: readonly WriterSectionStartType[] = ["continuous", "nextPage", "nextColumn", "evenPage", "oddPage"];

export const PAGE_WARNING_CODES = {
  clamped: "E_PAGE_VALUE_CLAMPED",
  presetInferred: "E_PAGE_PRESET_INFERRED",
  unsupported: "E_PAGE_UNSUPPORTED_FEATURE",
  decorRawOnly: "E_PAGE_DECOR_RAW_ONLY",
  exportDegraded: "E_PAGE_EXPORT_DEGRADED",
  sectionApproximated: "E_PAGE_SECTION_APPROXIMATED"
} as const;

export interface PageSetupWarning {
  code: string;
  message: string;
}

export type PageSetupMode = "command" | "import";

export interface NormalizePageSetupOptions {
  /** "command" throws E_INVALID_PAYLOAD for illegal values; "import" degrades with warnings. */
  mode?: PageSetupMode;
  warnings?: PageSetupWarning[];
}

export interface ApplyPageSetupPatchOptions extends NormalizePageSetupOptions {
  /** Internal restore/copy path (addSectionBreak/updateSection) may carry structured fields. */
  allowStructured?: boolean;
}

export interface ResolvedPageSetup extends WriterPageSetup {
  widthMm: number;
  heightMm: number;
  margins: PageMargins;
  gutter: number;
  gutterPosition: GutterPosition;
  headerDistance: number;
  footerDistance: number;
  differentFirstPage: boolean;
  oddEven: boolean;
  headers: HeaderFooterSet;
  footers: HeaderFooterSet;
  columns: WriterColumns;
  pageNumbering: WriterPageNumbering;
  pageBorder: WriterPageBorderPlaceholder | null;
  pageBackground: WriterPageBackgroundPlaceholder | null;
}

/* ------------------------------- utilities -------------------------------- */

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new TfoError("E_INVALID_PAYLOAD", message);
}

function warn(warnings: PageSetupWarning[] | undefined, code: string, message: string): void {
  warnings?.push({ code, message });
}

function quantize(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const out = Math.round(value * factor) / factor;
  return out === 0 ? 0 : out;
}

export function quantizeMm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return quantize(value, 3);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/* ------------------------------ unit conversions --------------------------- */

export function mmToTwip(mm: number): number {
  return Math.round((mm * TWIPS_PER_INCH) / MM_PER_INCH);
}
export function twipToMm(twip: number): number {
  return quantizeMm((twip * MM_PER_INCH) / TWIPS_PER_INCH);
}
export const mmToTwips = mmToTwip;
export const twipsToMm = twipToMm;

export function mmToMm100(mm: number): number {
  return Math.round(mm * 100);
}
export function mm100ToMm(mm100: number): number {
  return quantizeMm(mm100 / 100);
}

export function mmToCm(mm: number): number {
  const out = quantize(mm / MM_PER_CM, 4);
  return out === 0 ? 0 : out;
}
export function cmToMm(cm: number): number {
  return quantizeMm(cm * MM_PER_CM);
}

export function mmToInch(mm: number): number {
  return mm / MM_PER_INCH;
}
export function inchToMm(inch: number): number {
  return quantizeMm(inch * MM_PER_INCH);
}
export const mmToIn = mmToInch;
export const inToMm = inchToMm;

export function mmToPt(mm: number): number {
  return mm / MM_PER_PT;
}
export function ptToMm(pt: number): number {
  return quantizeMm(pt * MM_PER_PT);
}

export function mmToEmu(mm: number): number {
  return Math.round(mm * EMU_PER_MM);
}
export function emuToMm(emu: number): number {
  return quantizeMm(emu / EMU_PER_MM);
}

/* ------------------------- enums / raw readers ----------------------------- */

function readFinite(
  value: unknown,
  field: string,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): number | undefined {
  if (value === undefined) return undefined;
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && value.trim() !== "") n = Number(value);
  else n = Number.NaN;
  if (Number.isFinite(n)) return n;
  if (mode === "command") invalid(`${field} must be a finite number`);
  warn(warnings, PAGE_WARNING_CODES.clamped, `${field} is not a finite number; using fallback`);
  return undefined;
}

function readBoolean(
  value: unknown,
  field: string,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  if (mode === "command") invalid(`${field} must be a boolean`);
  warn(warnings, PAGE_WARNING_CODES.clamped, `${field} must be a boolean; using fallback`);
  return undefined;
}

function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  if (mode === "command") invalid(`Invalid ${field}`);
  warn(warnings, PAGE_WARNING_CODES.clamped, `Invalid ${field}; using fallback`);
  return undefined;
}

function readMm(
  value: unknown,
  field: string,
  min: number,
  max: number,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): number | undefined {
  const n = readFinite(value, field, mode, warnings);
  if (n === undefined) return undefined;
  const q = quantizeMm(n);
  const c = clamp(q, min, max);
  if (c !== q) warn(warnings, PAGE_WARNING_CODES.clamped, `${field} clamped to ${min}..${max} mm`);
  return c;
}

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function isWriterSectionStartType(value: unknown): value is WriterSectionStartType {
  return typeof value === "string" && (WRITER_SECTION_START_TYPES as readonly string[]).includes(value);
}

export function validateSectionId(value: unknown, field = "sectionId"): string {
  if (typeof value !== "string" || !value) invalid(`${field} required`);
  if (value.length > MAX_SECTION_ID_LENGTH) invalid(`${field} too long`);
  return value;
}

export function matchPaperPreset(widthMm: number, heightMm: number, tolerance = 0.5): Exclude<PaperPreset, "custom"> | undefined {
  for (const key of Object.keys(PAPER_PRESET_MM) as Array<Exclude<PaperPreset, "custom">>) {
    const preset = PAPER_PRESET_MM[key];
    const direct = Math.abs(widthMm - preset.widthMm) <= tolerance && Math.abs(heightMm - preset.heightMm) <= tolerance;
    const swapped = Math.abs(widthMm - preset.heightMm) <= tolerance && Math.abs(heightMm - preset.widthMm) <= tolerance;
    if (direct || swapped) return key;
  }
  return undefined;
}

function presetDimensions(preset: Exclude<PaperPreset, "custom">, orientation: PageOrientation): { widthMm: number; heightMm: number } {
  const base = PAPER_PRESET_MM[preset];
  return orientation === "landscape"
    ? { widthMm: base.heightMm, heightMm: base.widthMm }
    : { widthMm: base.widthMm, heightMm: base.heightMm };
}

/* ----------------------------- header/footer -------------------------------- */

export function createEmptyHeaderFooterSlot(): HeaderFooterSlot {
  return { enabled: false, paragraphs: [] };
}

export function createEmptyHeaderFooterSet(): HeaderFooterSet {
  return {
    default: createEmptyHeaderFooterSlot(),
    first: createEmptyHeaderFooterSlot(),
    even: createEmptyHeaderFooterSlot()
  };
}

function cloneRun(run: HeaderFooterRun): HeaderFooterRun {
  return run.field !== undefined ? { field: run.field } : { text: run.text ?? "" };
}

function cloneParagraph(paragraph: HeaderFooterParagraph): HeaderFooterParagraph {
  const out: HeaderFooterParagraph = { runs: paragraph.runs.map(cloneRun) };
  if (paragraph.align !== undefined) out.align = paragraph.align;
  return out;
}

export function cloneHeaderFooterSlot(slot: HeaderFooterSlot): HeaderFooterSlot {
  return { enabled: slot.enabled, paragraphs: slot.paragraphs.map(cloneParagraph) };
}

export function cloneHeaderFooterSet(set: HeaderFooterSet): HeaderFooterSet {
  return {
    default: cloneHeaderFooterSlot(set.default),
    first: cloneHeaderFooterSlot(set.first),
    even: cloneHeaderFooterSlot(set.even)
  };
}

export function headerFooterFieldToken(field: HeaderFooterFieldName): string {
  return `{${field}}`;
}

export function headerFooterSlotToText(slot: HeaderFooterSlot, maxChars = LEGACY_HEADER_MAX_CHARS): string {
  if (!slot.enabled) return "";
  const parts: string[] = [];
  for (const paragraph of slot.paragraphs) {
    let line = "";
    for (const run of paragraph.runs) {
      line += run.field !== undefined ? headerFooterFieldToken(run.field) : run.text ?? "";
    }
    parts.push(line);
  }
  return parts.join("\n").slice(0, maxChars);
}

export function legacyTextToHeaderFooterSlot(text: string): HeaderFooterSlot {
  const truncated = text.slice(0, LEGACY_HEADER_MAX_CHARS);
  if (!truncated) return createEmptyHeaderFooterSlot();
  const paragraphs: HeaderFooterParagraph[] = truncated.split("\n").map((line) => ({ runs: [{ text: line }] }));
  return { enabled: true, paragraphs: paragraphs.slice(0, HEADER_FOOTER_MAX_PARAGRAPHS) };
}

function runTextLength(run: HeaderFooterRun): number {
  if (run.field !== undefined) return headerFooterFieldToken(run.field).length;
  return (run.text ?? "").length;
}

function slotTextLength(slot: HeaderFooterSlot): number {
  let total = 0;
  for (const paragraph of slot.paragraphs) {
    for (const run of paragraph.runs) total += runTextLength(run);
  }
  return total;
}

function normalizeRun(raw: unknown, mode: PageSetupMode, warnings?: PageSetupWarning[]): HeaderFooterRun | undefined {
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("Header/footer run must be an object");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer run must be an object; dropped");
    return undefined;
  }
  const hasText = raw.text !== undefined;
  const hasField = raw.field !== undefined;
  if (hasText === hasField) {
    if (mode === "command") invalid("Header/footer run must contain exactly one of text or field");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer run must contain exactly one of text or field; dropped");
    return undefined;
  }
  if (hasField) {
    if (typeof raw.field !== "string" || !(HEADER_FOOTER_FIELD_NAMES as readonly string[]).includes(raw.field)) {
      if (mode === "command") invalid("Invalid header/footer field");
      warn(warnings, PAGE_WARNING_CODES.unsupported, "Invalid header/footer field; dropped");
      return undefined;
    }
    return { field: raw.field as HeaderFooterFieldName };
  }
  if (typeof raw.text !== "string") {
    if (mode === "command") invalid("Header/footer run text must be a string");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer run text must be a string; dropped");
    return undefined;
  }
  if (raw.text.length > HEADER_FOOTER_MAX_RUN_TEXT) {
    if (mode === "command") invalid(`Header/footer run text exceeds ${HEADER_FOOTER_MAX_RUN_TEXT} characters`);
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer run text truncated");
    return { text: raw.text.slice(0, HEADER_FOOTER_MAX_RUN_TEXT) };
  }
  return { text: raw.text };
}

function normalizeSlot(raw: unknown, mode: PageSetupMode, warnings?: PageSetupWarning[]): HeaderFooterSlot {
  if (raw === undefined || raw === null) return createEmptyHeaderFooterSlot();
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("Header/footer slot must be an object");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer slot must be an object; using empty slot");
    return createEmptyHeaderFooterSlot();
  }
  let enabled = false;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") {
      if (mode === "command") invalid("Header/footer slot enabled must be a boolean");
      warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer slot enabled must be a boolean");
    } else enabled = raw.enabled;
  }
  let rawParagraphs: unknown[] = [];
  if (raw.paragraphs !== undefined) {
    if (!Array.isArray(raw.paragraphs)) {
      if (mode === "command") invalid("Header/footer paragraphs must be an array");
      warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer paragraphs must be an array; using empty");
    } else {
      rawParagraphs = raw.paragraphs;
    }
  }
  if (rawParagraphs.length > HEADER_FOOTER_MAX_PARAGRAPHS) {
    if (mode === "command") invalid(`Header/footer slot exceeds ${HEADER_FOOTER_MAX_PARAGRAPHS} paragraphs`);
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer slot paragraphs truncated");
    rawParagraphs = rawParagraphs.slice(0, HEADER_FOOTER_MAX_PARAGRAPHS);
  }
  const paragraphs: HeaderFooterParagraph[] = [];
  for (const rawParagraph of rawParagraphs) {
    if (!isPlainObject(rawParagraph)) {
      if (mode === "command") invalid("Header/footer paragraph must be an object");
      warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer paragraph must be an object; dropped");
      continue;
    }
    let align: TextAlign | undefined;
    if (rawParagraph.align !== undefined) {
      if (typeof rawParagraph.align === "string" && (TEXT_ALIGN_VALUES as readonly string[]).includes(rawParagraph.align)) {
        align = rawParagraph.align as TextAlign;
      } else if (mode === "command") {
        invalid("Invalid header/footer paragraph align");
      } else {
        warn(warnings, PAGE_WARNING_CODES.clamped, "Invalid header/footer paragraph align; ignored");
      }
    }
    let rawRuns: unknown[] = [];
    if (rawParagraph.runs === undefined) {
      if (mode === "command") invalid("Header/footer paragraph runs are required");
    } else if (!Array.isArray(rawParagraph.runs)) {
      if (mode === "command") invalid("Header/footer paragraph runs must be an array");
      warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer paragraph runs must be an array");
    } else rawRuns = rawParagraph.runs;
    if (rawRuns.length > HEADER_FOOTER_MAX_RUNS) {
      if (mode === "command") invalid(`Header/footer paragraph exceeds ${HEADER_FOOTER_MAX_RUNS} runs`);
      warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer paragraph runs truncated");
      rawRuns = rawRuns.slice(0, HEADER_FOOTER_MAX_RUNS);
    }
    const runs: HeaderFooterRun[] = [];
    for (const rawRun of rawRuns) {
      const run = normalizeRun(rawRun, mode, warnings);
      if (run) runs.push(run);
    }
    const paragraph: HeaderFooterParagraph = { runs };
    if (align !== undefined) paragraph.align = align;
    paragraphs.push(paragraph);
  }
  const slot: HeaderFooterSlot = { enabled, paragraphs };
  const total = slotTextLength(slot);
  if (total > HEADER_FOOTER_MAX_SLOT_TEXT) {
    if (mode === "command") invalid(`Header/footer slot exceeds ${HEADER_FOOTER_MAX_SLOT_TEXT} characters`);
    warn(warnings, PAGE_WARNING_CODES.clamped, "Header/footer slot text truncated");
    let remaining = HEADER_FOOTER_MAX_SLOT_TEXT;
    for (const paragraph of slot.paragraphs) {
      const keptRuns: HeaderFooterRun[] = [];
      for (const run of paragraph.runs) {
        if (remaining <= 0) break;
        if (run.field !== undefined) {
          const length = headerFooterFieldToken(run.field).length;
          if (length <= remaining) {
            keptRuns.push(run);
            remaining -= length;
          }
        } else {
          const text = run.text ?? "";
          if (text.length <= remaining) {
            keptRuns.push({ text });
            remaining -= text.length;
          } else {
            keptRuns.push({ text: text.slice(0, remaining) });
            remaining = 0;
          }
        }
      }
      paragraph.runs = keptRuns;
    }
  }
  return slot;
}

export function validateHeaderFooter(raw: unknown, options: NormalizePageSetupOptions = {}): HeaderFooterSlot {
  return normalizeSlot(raw, options.mode ?? "command", options.warnings);
}

export function normalizeHeaderFooterSet(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): HeaderFooterSet {
  if (raw === undefined || raw === null) return createEmptyHeaderFooterSet();
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("headers/footers must be an object");
    warn(warnings, PAGE_WARNING_CODES.clamped, "headers/footers must be an object; using empty slots");
    return createEmptyHeaderFooterSet();
  }
  return {
    default: normalizeSlot(raw.default, mode, warnings),
    first: normalizeSlot(raw.first, mode, warnings),
    even: normalizeSlot(raw.even, mode, warnings)
  };
}

/** Merge a setHeaderFooter slot patch into an existing canonical slot. */
export function mergeHeaderFooterSlot(
  current: HeaderFooterSlot,
  patch: unknown,
  options: NormalizePageSetupOptions = {}
): HeaderFooterSlot {
  const mode = options.mode ?? "command";
  const warnings = options.warnings;
  if (patch === null) return createEmptyHeaderFooterSlot();
  if (!isPlainObject(patch)) {
    if (mode === "command") invalid("slot must be an object or null");
    warn(warnings, PAGE_WARNING_CODES.clamped, "slot must be an object or null; keeping current slot");
    return cloneHeaderFooterSlot(current);
  }
  let enabled = current.enabled;
  if (patch.enabled !== undefined) {
    const next = readBoolean(patch.enabled, "slot.enabled", mode, warnings);
    if (next !== undefined) enabled = next;
  }
  let paragraphs = current.paragraphs.map(cloneParagraph);
  if (patch.paragraphs !== undefined) {
    if (!Array.isArray(patch.paragraphs)) {
      if (mode === "command") invalid("slot.paragraphs must be an array");
      warn(warnings, PAGE_WARNING_CODES.clamped, "slot.paragraphs must be an array; keeping current paragraphs");
    } else {
      const normalized = normalizeSlot({ enabled, paragraphs: patch.paragraphs }, mode, warnings);
      paragraphs = normalized.paragraphs;
    }
  }
  const slot: HeaderFooterSlot = { enabled, paragraphs };
  // Re-validate the merged slot limits.
  return normalizeSlot(slot, mode, warnings);
}

/* -------------------------------- columns ---------------------------------- */

export function createDefaultColumns(): WriterColumns {
  return { count: 1, equalWidth: true, gapMm: COLUMN_GAP_DEFAULT_MM, separator: false };
}

function cloneColumns(columns: WriterColumns): WriterColumns {
  const out: WriterColumns = {
    count: columns.count,
    equalWidth: columns.equalWidth,
    gapMm: columns.gapMm,
    separator: columns.separator
  };
  if (columns.relativeWidths) out.relativeWidths = [...columns.relativeWidths];
  return out;
}

function normalizeRelativeWidths(
  raw: unknown,
  count: number,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): number[] | undefined {
  if (!Array.isArray(raw)) {
    if (mode === "command") invalid("relativeWidths is required when equalWidth is false");
    warn(warnings, PAGE_WARNING_CODES.clamped, "relativeWidths missing; using equal width");
    return undefined;
  }
  if (raw.length !== count) {
    if (mode === "command") invalid("relativeWidths length must match column count");
    warn(warnings, PAGE_WARNING_CODES.clamped, "relativeWidths length mismatch; using equal width");
    return undefined;
  }
  const weights: number[] = [];
  for (const item of raw) {
    let n: number;
    if (typeof item === "number") n = item;
    else if (typeof item === "string" && item.trim() !== "") n = Number(item);
    else n = Number.NaN;
    if (!Number.isFinite(n) || n <= 0) {
      if (mode === "command") invalid("relativeWidths entries must be positive finite numbers");
      warn(warnings, PAGE_WARNING_CODES.clamped, "Invalid relativeWidths; using equal width");
      return undefined;
    }
    weights.push(n);
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum) || sum <= 0) {
    if (mode === "command") invalid("relativeWidths sum must be positive");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Invalid relativeWidths sum; using equal width");
    return undefined;
  }
  const normalized: number[] = [];
  let allocated = 0;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      const last = quantize(100 - allocated, 4);
      if (last <= 0) {
        if (mode === "command") invalid("relativeWidths normalization produced a non-positive last value");
        warn(warnings, PAGE_WARNING_CODES.clamped, "relativeWidths precision collapsed; using equal width");
        return undefined;
      }
      normalized.push(last);
    } else {
      const value = quantize((weights[i]! / sum) * 100, 4);
      normalized.push(value);
      allocated += value;
    }
  }
  return normalized;
}

function normalizeColumns(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[],
  baseInput?: WriterColumns
): WriterColumns {
  const base = baseInput ? cloneColumns(baseInput) : createDefaultColumns();
  if (raw === undefined) return base;
  if (raw === null) return createDefaultColumns();
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("columns must be an object or null");
    warn(warnings, PAGE_WARNING_CODES.clamped, "columns must be an object or null; keeping fallback");
    return base;
  }
  if (raw.count !== undefined) {
    const n = readFinite(raw.count, "columns.count", mode, warnings);
    if (n !== undefined) {
      let count = n;
      if (!Number.isInteger(count)) {
        if (mode === "command") invalid("columns.count must be an integer");
        warn(warnings, PAGE_WARNING_CODES.clamped, "columns.count truncated to integer");
        count = Math.trunc(count);
      }
      const clamped = clamp(count, COLUMN_COUNT_MIN, COLUMN_COUNT_MAX);
      if (clamped !== count) warn(warnings, PAGE_WARNING_CODES.clamped, "columns.count clamped to 1..12");
      base.count = clamped;
    }
  }
  if (raw.equalWidth !== undefined) {
    const b = readBoolean(raw.equalWidth, "columns.equalWidth", mode, warnings);
    if (b !== undefined) base.equalWidth = b;
  }
  if (raw.gapMm !== undefined) {
    const gap = readMm(raw.gapMm, "columns.gapMm", COLUMN_GAP_MIN_MM, COLUMN_GAP_MAX_MM, mode, warnings);
    if (gap !== undefined) base.gapMm = gap;
  }
  if (raw.separator !== undefined) {
    const b = readBoolean(raw.separator, "columns.separator", mode, warnings);
    if (b !== undefined) base.separator = b;
  }
  if (base.equalWidth) {
    delete base.relativeWidths;
  } else {
    const source = raw.relativeWidths !== undefined ? raw.relativeWidths : base.relativeWidths;
    const normalized = normalizeRelativeWidths(source, base.count, mode, warnings);
    if (normalized) base.relativeWidths = normalized;
    else {
      base.equalWidth = true;
      delete base.relativeWidths;
    }
  }
  return base;
}

/* ----------------------------- page numbering ------------------------------- */

export function createDefaultPageNumbering(): WriterPageNumbering {
  return { format: "decimal" };
}

function clonePageNumbering(numbering: WriterPageNumbering): WriterPageNumbering {
  const out: WriterPageNumbering = { format: numbering.format };
  if (numbering.start !== undefined) out.start = numbering.start;
  return out;
}

function normalizePageNumbering(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[],
  baseInput?: WriterPageNumbering
): WriterPageNumbering {
  const base = baseInput ? clonePageNumbering(baseInput) : createDefaultPageNumbering();
  if (raw === undefined) return base;
  if (raw === null) return createDefaultPageNumbering();
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("pageNumbering must be an object or null");
    warn(warnings, PAGE_WARNING_CODES.clamped, "pageNumbering must be an object or null; using default");
    return createDefaultPageNumbering();
  }
  if (raw.format !== undefined) {
    const format = readEnum(raw.format, PAGE_NUMBER_FORMATS, "pageNumbering.format", mode, warnings);
    if (format !== undefined) base.format = format;
  }
  if (raw.start === null) {
    delete base.start;
  } else if (raw.start !== undefined) {
    const n = readFinite(raw.start, "pageNumbering.start", mode, warnings);
    if (n !== undefined) {
      if (mode === "command") {
        if (!Number.isInteger(n)) invalid("pageNumbering.start must be an integer");
        base.start = clamp(n, PAGE_NUMBER_START_MIN, PAGE_NUMBER_START_MAX);
      } else {
        const rounded = Math.trunc(n);
        const clamped = clamp(rounded, PAGE_NUMBER_START_MIN, PAGE_NUMBER_START_MAX);
        if (clamped !== n) warn(warnings, PAGE_WARNING_CODES.clamped, "pageNumbering.start clamped to 1..99999");
        base.start = clamped;
      }
    }
  }
  return base;
}

/* ------------------------ page border/background/extras --------------------- */

function normalizePageBorder(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): WriterPageBorderPlaceholder | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("pageBorder must be an object or null");
    warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "Invalid pageBorder placeholder ignored");
    return null;
  }
  const rawSides = Array.isArray(raw.sides) ? raw.sides : [];
  const sides: Array<"top" | "right" | "bottom" | "left"> = [];
  for (const side of rawSides) {
    if (typeof side === "string" && (BORDER_SIDES as readonly string[]).includes(side)) {
      const typed = side as "top" | "right" | "bottom" | "left";
      if (!sides.includes(typed)) sides.push(typed);
    } else if (mode === "command") {
      invalid("Invalid pageBorder side");
    } else {
      warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "Invalid pageBorder side ignored");
    }
  }
  if (sides.length === 0) {
    if (mode === "command") invalid("pageBorder.sides must contain at least one valid side");
    warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "pageBorder has no valid sides; placeholder dropped");
    return null;
  }
  let style: WriterPageBorderPlaceholder["style"] = "single";
  if (raw.style !== undefined) {
    const parsed = readEnum(raw.style, BORDER_STYLES, "pageBorder.style", mode, warnings);
    if (parsed !== undefined) style = parsed;
  } else if (mode === "command") {
    invalid("pageBorder.style required");
  }
  const width = readMm(raw.widthMm, "pageBorder.widthMm", 0.25, 10, mode, warnings);
  if (width === undefined) {
    if (mode === "command") invalid("pageBorder.widthMm required");
    warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "pageBorder.widthMm missing; placeholder dropped");
    return null;
  }
  const out: WriterPageBorderPlaceholder = { sides, style, widthMm: width };
  if (raw.color !== undefined) {
    if (isHexColor(raw.color)) out.color = raw.color;
    else if (mode === "command") invalid("pageBorder.color must be #rrggbb");
    else warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "Invalid pageBorder.color ignored");
  }
  if (raw.offsetFrom !== undefined) {
    const offset = readEnum(raw.offsetFrom, ["text", "page"] as const, "pageBorder.offsetFrom", mode, warnings);
    if (offset !== undefined) out.offsetFrom = offset;
  }
  if (raw.paddingMm !== undefined) {
    const padding = readMm(raw.paddingMm, "pageBorder.paddingMm", 0, 50, mode, warnings);
    if (padding !== undefined) out.paddingMm = padding;
  }
  return out;
}

function normalizePageBackground(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): WriterPageBackgroundPlaceholder | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("pageBackground must be an object or null");
    warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "Invalid pageBackground placeholder ignored");
    return null;
  }
  const out: WriterPageBackgroundPlaceholder = {};
  if (raw.color !== undefined) {
    if (isHexColor(raw.color)) out.color = raw.color;
    else if (mode === "command") invalid("pageBackground.color must be #rrggbb");
    else warn(warnings, PAGE_WARNING_CODES.decorRawOnly, "Invalid pageBackground.color ignored");
  }
  return out;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function normalizeExtras(
  raw: unknown,
  mode: PageSetupMode,
  warnings?: PageSetupWarning[]
): WriterPageExtras | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("extras must be an object");
    warn(warnings, PAGE_WARNING_CODES.unsupported, "extras must be an object; ignored");
    return undefined;
  }
  let totalBytes = 0;
  const acceptXml = (xml: unknown): string | undefined => {
    if (typeof xml !== "string") return undefined;
    const bytes = utf8ByteLength(xml);
    if (bytes > MAX_RAW_FRAGMENT_BYTES || totalBytes + bytes > MAX_RAW_TOTAL_BYTES) {
      warn(warnings, PAGE_WARNING_CODES.unsupported, "Raw page fragment exceeds size limit; dropped");
      return undefined;
    }
    totalBytes += bytes;
    return xml;
  };
  const out: WriterPageExtras = {};
  if (raw.sourceFormat === "docx" || raw.sourceFormat === "odt") out.sourceFormat = raw.sourceFormat;
  const rawDocx = raw.docx;
  if (isPlainObject(rawDocx)) {
    const docx: NonNullable<WriterPageExtras["docx"]> = {};
    if (Array.isArray(rawDocx.sectPrChildren)) {
      const children: Array<{ name: string; xml: string }> = [];
      for (const child of rawDocx.sectPrChildren) {
        if (!isPlainObject(child)) continue;
        const name = child.name;
        if (typeof name !== "string" || !name) continue;
        const xml = acceptXml(child.xml);
        if (xml !== undefined) children.push({ name, xml });
      }
      if (children.length) docx.sectPrChildren = children;
    }
    if (Array.isArray(rawDocx.settingsFlags)) {
      const flags = rawDocx.settingsFlags.filter((flag): flag is string => typeof flag === "string" && flag.length > 0);
      if (flags.length) docx.settingsFlags = flags;
    }
    if (Object.keys(docx).length) out.docx = docx;
  }
  const rawOdt = raw.odt;
  if (isPlainObject(rawOdt)) {
    const odt: NonNullable<WriterPageExtras["odt"]> = {};
    const readAttrs = (value: unknown): Record<string, string> | undefined => {
      if (!isPlainObject(value)) return undefined;
      const attrs: Record<string, string> = {};
      for (const [key, attrValue] of Object.entries(value)) {
        if (typeof attrValue !== "string") continue;
        const xml = acceptXml(attrValue);
        if (xml !== undefined) attrs[key] = xml;
      }
      return Object.keys(attrs).length ? attrs : undefined;
    };
    const pageLayoutAttrs = readAttrs(rawOdt.pageLayoutAttrs);
    if (pageLayoutAttrs) odt.pageLayoutAttrs = pageLayoutAttrs;
    const masterPageAttrs = readAttrs(rawOdt.masterPageAttrs);
    if (masterPageAttrs) odt.masterPageAttrs = masterPageAttrs;
    if (Array.isArray(rawOdt.rawXml)) {
      const rawXml: string[] = [];
      for (const fragment of rawOdt.rawXml) {
        const xml = acceptXml(fragment);
        if (xml !== undefined) rawXml.push(xml);
      }
      if (rawXml.length) odt.rawXml = rawXml;
    }
    if (Object.keys(odt).length) out.odt = odt;
  }
  return Object.keys(out).length ? out : undefined;
}

/* --------------------------- page setup normalize --------------------------- */

export function createDefaultPageSetup(): ResolvedPageSetup {
  return {
    size: "a4",
    orientation: "portrait",
    margin: 20,
    header: "",
    footer: "",
    widthMm: 210,
    heightMm: 297,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
    gutter: 0,
    gutterPosition: "left",
    headerDistance: HEADER_DISTANCE_DEFAULT_MM,
    footerDistance: FOOTER_DISTANCE_DEFAULT_MM,
    differentFirstPage: false,
    oddEven: false,
    headers: createEmptyHeaderFooterSet(),
    footers: createEmptyHeaderFooterSet(),
    columns: createDefaultColumns(),
    pageNumbering: createDefaultPageNumbering(),
    pageBorder: null,
    pageBackground: null
  };
}

export function normalizePageSetup(rawInput: unknown, options: NormalizePageSetupOptions = {}): ResolvedPageSetup {
  const mode = options.mode ?? "import";
  const warnings = options.warnings;
  const raw = rawInput === undefined || rawInput === null ? {} : rawInput;
  if (!isPlainObject(raw)) {
    if (mode === "command") invalid("Page setup must be an object");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Page setup must be an object; using defaults");
    return createDefaultPageSetup();
  }

  let size: PaperPreset | undefined;
  if (raw.size !== undefined) {
    if (typeof raw.size === "string" && (PAPER_PRESETS as readonly string[]).includes(raw.size)) {
      size = raw.size as PaperPreset;
    } else if (mode === "command") {
      invalid("Invalid paper size");
    } else {
      warn(warnings, PAGE_WARNING_CODES.presetInferred, "Unknown paper size; treating as custom");
      size = "custom";
    }
  }

  let orientation: PageOrientation | undefined;
  if (raw.orientation !== undefined) {
    if (raw.orientation === "portrait" || raw.orientation === "landscape") orientation = raw.orientation;
    else if (mode === "command") invalid("Invalid orientation");
    else warn(warnings, PAGE_WARNING_CODES.clamped, "Invalid orientation; deriving from page size");
  }

  let widthMm = readMm(raw.widthMm, "widthMm", PAGE_SIZE_MIN_MM, PAGE_SIZE_MAX_MM, mode, warnings);
  let heightMm = readMm(raw.heightMm, "heightMm", PAGE_SIZE_MIN_MM, PAGE_SIZE_MAX_MM, mode, warnings);

  // If only one dimension is present (or none) complete it from the paper preset.
  if (widthMm === undefined || heightMm === undefined) {
    if (size === "custom") {
      if (mode === "command") invalid("Custom paper size requires widthMm and heightMm");
      warn(warnings, PAGE_WARNING_CODES.presetInferred, "Custom paper size missing dimensions; using A4 fallback");
      const dims = presetDimensions("a4", orientation ?? "portrait");
      if (widthMm === undefined) widthMm = dims.widthMm;
      if (heightMm === undefined) heightMm = dims.heightMm;
    } else {
      const presetKey: Exclude<PaperPreset, "custom"> = size ?? "a4";
      const base = PAPER_PRESET_MM[presetKey];
      let guessOrientation: PageOrientation = orientation ?? "portrait";
      if (orientation === undefined) {
        if (widthMm !== undefined && Math.abs(widthMm - base.heightMm) <= 0.5) guessOrientation = "landscape";
        else if (heightMm !== undefined && Math.abs(heightMm - base.widthMm) <= 0.5) guessOrientation = "landscape";
      }
      const dims = presetDimensions(presetKey, guessOrientation);
      if (widthMm === undefined && heightMm === undefined) {
        widthMm = dims.widthMm;
        heightMm = dims.heightMm;
      } else if (mode === "command" && size !== undefined) {
        invalid("widthMm and heightMm must be provided together");
      } else {
        if (mode === "command") invalid("widthMm and heightMm must be provided together unless a preset supplies both");
        warn(warnings, PAGE_WARNING_CODES.presetInferred, "Missing page dimension; using preset dimension");
        if (widthMm === undefined) widthMm = dims.widthMm;
        if (heightMm === undefined) heightMm = dims.heightMm;
      }
    }
  }
  const finalWidth = widthMm!;
  const finalHeight = heightMm!;

  let finalOrientation: PageOrientation;
  if (finalWidth > finalHeight) finalOrientation = "landscape";
  else if (finalWidth < finalHeight) finalOrientation = "portrait";
  else finalOrientation = orientation ?? "portrait";

  if (orientation !== undefined && finalWidth !== finalHeight && orientation !== finalOrientation) {
    if (mode === "command") invalid("orientation conflicts with widthMm/heightMm");
    warn(warnings, PAGE_WARNING_CODES.clamped, "orientation conflicts with page dimensions; dimensions win");
  }

  let finalSize: PaperPreset;
  if (size && size !== "custom") {
    const expected = presetDimensions(size, finalOrientation);
    if (Math.abs(finalWidth - expected.widthMm) <= 0.5 && Math.abs(finalHeight - expected.heightMm) <= 0.5) {
      finalSize = size;
    } else if (mode === "command") {
      invalid("Paper preset conflicts with widthMm/heightMm");
    } else {
      warn(warnings, PAGE_WARNING_CODES.presetInferred, "Paper preset does not match width/height; using custom");
      finalSize = "custom";
    }
  } else if (size === "custom") {
    finalSize = "custom";
  } else {
    finalSize = matchPaperPreset(finalWidth, finalHeight) ?? "custom";
  }

  // Legacy margin bridge: old documents without margins copy the legacy margin to all sides.
  let legacyMargin = 20;
  if (raw.margin !== undefined) {
    const n = readFinite(raw.margin, "margin", mode, warnings);
    if (n !== undefined) {
      const q = quantizeMm(n);
      const c = clamp(q, LEGACY_MARGIN_MIN_MM, LEGACY_MARGIN_MAX_MM);
      if (c !== q) warn(warnings, PAGE_WARNING_CODES.clamped, "Legacy margin clamped to 5..40 mm");
      legacyMargin = c;
    }
  }
  const margins: PageMargins = {
    top: legacyMargin,
    right: legacyMargin,
    bottom: legacyMargin,
    left: legacyMargin
  };
  if (raw.margins !== undefined && raw.margins !== null) {
    const rawMargins = raw.margins;
    if (!isPlainObject(rawMargins)) {
      if (mode === "command") invalid("margins must be an object");
      warn(warnings, PAGE_WARNING_CODES.clamped, "margins must be an object; using legacy margin");
    } else {
      for (const side of BORDER_SIDES) {
        if (rawMargins[side] === undefined) continue;
        const value = readMm(rawMargins[side], `margins.${side}`, PAGE_MARGIN_MIN_MM, PAGE_MARGIN_MAX_MM, mode, warnings);
        if (value !== undefined) margins[side] = value;
      }
    }
  }

  let gutter = 0;
  if (raw.gutter !== undefined) {
    const value = readMm(raw.gutter, "gutter", GUTTER_MIN_MM, GUTTER_MAX_MM, mode, warnings);
    if (value !== undefined) gutter = value;
  }
  let gutterPosition: GutterPosition = "left";
  if (raw.gutterPosition !== undefined) {
    const parsed = readEnum(raw.gutterPosition, GUTTER_POSITIONS, "gutterPosition", mode, warnings);
    if (parsed !== undefined) gutterPosition = parsed;
  }
  let headerDistance = HEADER_DISTANCE_DEFAULT_MM;
  if (raw.headerDistance !== undefined) {
    const value = readMm(raw.headerDistance, "headerDistance", HEADER_DISTANCE_MIN_MM, HEADER_DISTANCE_MAX_MM, mode, warnings);
    if (value !== undefined) headerDistance = value;
  }
  let footerDistance = FOOTER_DISTANCE_DEFAULT_MM;
  if (raw.footerDistance !== undefined) {
    const value = readMm(raw.footerDistance, "footerDistance", FOOTER_DISTANCE_MIN_MM, FOOTER_DISTANCE_MAX_MM, mode, warnings);
    if (value !== undefined) footerDistance = value;
  }
  let differentFirstPage = false;
  if (raw.differentFirstPage !== undefined) {
    const value = readBoolean(raw.differentFirstPage, "differentFirstPage", mode, warnings);
    if (value !== undefined) differentFirstPage = value;
  }
  let oddEven = false;
  if (raw.oddEven !== undefined) {
    const value = readBoolean(raw.oddEven, "oddEven", mode, warnings);
    if (value !== undefined) oddEven = value;
  }

  const columns = normalizeColumns(raw.columns, mode, warnings);
  const pageNumbering = normalizePageNumbering(raw.pageNumbering, mode, warnings);

  const legacyHeader = raw.header === undefined || raw.header === null ? undefined : String(raw.header).slice(0, LEGACY_HEADER_MAX_CHARS);
  const legacyFooter = raw.footer === undefined || raw.footer === null ? undefined : String(raw.footer).slice(0, LEGACY_HEADER_MAX_CHARS);
  let headers: HeaderFooterSet;
  if (raw.headers !== undefined && raw.headers !== null) {
    headers = normalizeHeaderFooterSet(raw.headers, mode, warnings);
  } else {
    headers = createEmptyHeaderFooterSet();
    if (legacyHeader !== undefined) headers.default = legacyTextToHeaderFooterSlot(legacyHeader);
  }
  let footers: HeaderFooterSet;
  if (raw.footers !== undefined && raw.footers !== null) {
    footers = normalizeHeaderFooterSet(raw.footers, mode, warnings);
  } else {
    footers = createEmptyHeaderFooterSet();
    if (legacyFooter !== undefined) footers.default = legacyTextToHeaderFooterSlot(legacyFooter);
  }

  const pageBorder = normalizePageBorder(raw.pageBorder, mode, warnings);
  const pageBackground = normalizePageBackground(raw.pageBackground, mode, warnings);
  const extras = normalizeExtras(raw.extras, mode, warnings);

  // Structural constraint: content area must be at least 10 mm in both directions.
  const MIN_CONTENT = PAGE_SIZE_MIN_MM;
  if (finalWidth - margins.left - margins.right - gutter < MIN_CONTENT) {
    if (mode === "command") invalid("Page content width must be at least 10 mm");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Horizontal margins/gutter reduced to keep a 10 mm content area");
    const allowed = Math.max(0, finalWidth - MIN_CONTENT);
    if (gutter > allowed) gutter = quantizeMm(allowed);
    const remaining = Math.max(0, allowed - gutter);
    const sum = margins.left + margins.right;
    if (sum > remaining) {
      const factor = sum > 0 ? remaining / sum : 0;
      margins.left = quantizeMm(margins.left * factor);
      margins.right = quantizeMm(margins.right * factor);
      const over = quantizeMm(margins.left + margins.right + gutter - allowed);
      if (over > 0) margins.right = quantizeMm(Math.max(0, margins.right - over));
    }
  }
  if (finalHeight - margins.top - margins.bottom < MIN_CONTENT) {
    if (mode === "command") invalid("Page content height must be at least 10 mm");
    warn(warnings, PAGE_WARNING_CODES.clamped, "Vertical margins reduced to keep a 10 mm content area");
    const allowed = Math.max(0, finalHeight - MIN_CONTENT);
    const sum = margins.top + margins.bottom;
    if (sum > allowed) {
      const factor = sum > 0 ? allowed / sum : 0;
      margins.top = quantizeMm(margins.top * factor);
      margins.bottom = quantizeMm(margins.bottom * factor);
      const over = quantizeMm(margins.top + margins.bottom - allowed);
      if (over > 0) margins.bottom = quantizeMm(Math.max(0, margins.bottom - over));
    }
  }

  const marginProjection = quantizeMm(clamp(margins.top, LEGACY_MARGIN_MIN_MM, LEGACY_MARGIN_MAX_MM));
  const headerProjection = headerFooterSlotToText(headers.default, LEGACY_HEADER_MAX_CHARS);
  const footerProjection = headerFooterSlotToText(footers.default, LEGACY_HEADER_MAX_CHARS);

  const result: ResolvedPageSetup = {
    size: finalSize,
    orientation: finalOrientation,
    margin: marginProjection,
    header: headerProjection,
    footer: footerProjection,
    widthMm: finalWidth,
    heightMm: finalHeight,
    margins,
    gutter,
    gutterPosition,
    headerDistance,
    footerDistance,
    differentFirstPage,
    oddEven,
    headers,
    footers,
    columns,
    pageNumbering,
    pageBorder,
    pageBackground
  };
  if (extras) result.extras = extras;
  return result;
}

export function resolvePageSetup(
  raw?: Partial<WriterPageSetup> | null,
  warnings?: PageSetupWarning[]
): ResolvedPageSetup {
  return normalizePageSetup(raw ?? {}, { mode: "import", warnings });
}

/* --------------------------- patch / diff helpers --------------------------- */

const PAGE_PAYLOAD_FIELDS = [
  "size",
  "orientation",
  "margin",
  "margins",
  "widthMm",
  "heightMm",
  "gutter",
  "gutterPosition",
  "headerDistance",
  "footerDistance",
  "differentFirstPage",
  "oddEven",
  "columns",
  "pageNumbering",
  "header",
  "footer",
  "headers",
  "footers",
  "pageBorder",
  "pageBackground",
  "extras"
] as const;

export function isFullPageSetup(value: unknown): value is WriterPageSetup {
  if (!isPlainObject(value)) return false;
  const legacyComplete =
    typeof value.size === "string" &&
    typeof value.orientation === "string" &&
    typeof value.margin === "number" &&
    typeof value.header === "string" &&
    typeof value.footer === "string";
  if (!legacyComplete) return false;
  return value.widthMm !== undefined || value.margins !== undefined || value.headers !== undefined || value.footers !== undefined;
}

/**
 * Apply a writer.setPageSetup / section page patch to a canonical base page.
 * Command mode validates strictly and throws E_INVALID_PAYLOAD for illegal values.
 */
export function applyPageSetupPatch(
  currentInput: Partial<WriterPageSetup> | undefined,
  payloadInput: Record<string, unknown>,
  options: ApplyPageSetupPatchOptions = {}
): ResolvedPageSetup {
  const mode = options.mode ?? "command";
  const warnings = options.warnings;
  const allowStructured = options.allowStructured ?? false;
  const base = normalizePageSetup(currentInput ?? {}, { mode: "import" });
  if (!isPlainObject(payloadInput)) {
    if (mode === "command") invalid("Page setup payload must be an object");
    return base;
  }
  const payload = payloadInput;

  if (payload.page !== undefined) {
    if (!isPlainObject(payload.page)) invalid("page must be an object");
    const conflicting = PAGE_PAYLOAD_FIELDS.filter((key) => payload[key] !== undefined);
    if (conflicting.length > 0) invalid(`page cannot be combined with other page fields: ${conflicting.join(", ")}`);
    return normalizePageSetup(payload.page, { mode: "command", warnings });
  }

  if (allowStructured && isFullPageSetup(payload)) {
    return normalizePageSetup(payload, { mode: mode === "command" ? "command" : "import", warnings });
  }

  if (payload.margin !== undefined && payload.margins !== undefined) {
    invalid("margin and margins cannot be used together");
  }

  // ---- geometry ----
  let size: PaperPreset = base.size;
  let orientation: PageOrientation = base.orientation;
  let widthMm = base.widthMm;
  let heightMm = base.heightMm;

  let requestedSize: PaperPreset | undefined;
  if (payload.size !== undefined) {
    if (typeof payload.size === "string" && (PAPER_PRESETS as readonly string[]).includes(payload.size)) {
      requestedSize = payload.size as PaperPreset;
    } else if (mode === "command") {
      invalid("Invalid paper size");
    } else {
      warn(warnings, PAGE_WARNING_CODES.presetInferred, "Unknown paper size; treating as custom");
      requestedSize = "custom";
    }
  }
  let requestedOrientation: PageOrientation | undefined;
  if (payload.orientation !== undefined) {
    const parsed = readEnum(payload.orientation, PAGE_ORIENTATIONS, "orientation", mode, warnings);
    if (parsed !== undefined) requestedOrientation = parsed;
  }
  const rawWidth = readFinite(payload.widthMm, "widthMm", mode, warnings);
  const rawHeight = readFinite(payload.heightMm, "heightMm", mode, warnings);
  const widthProvided = rawWidth !== undefined;
  const heightProvided = rawHeight !== undefined;

  const clampDim = (value: number, field: string): number => {
    const q = quantizeMm(value);
    const c = clamp(q, PAGE_SIZE_MIN_MM, PAGE_SIZE_MAX_MM);
    if (c !== q) warn(warnings, PAGE_WARNING_CODES.clamped, `${field} clamped to 10..1000 mm`);
    return c;
  };

  if (widthProvided || heightProvided) {
    if (widthProvided) widthMm = clampDim(rawWidth!, "widthMm");
    if (heightProvided) heightMm = clampDim(rawHeight!, "heightMm");
    if (widthMm > heightMm) {
      if (requestedOrientation !== undefined && requestedOrientation !== "landscape") {
        if (mode === "command") invalid("orientation conflicts with widthMm/heightMm");
        warn(warnings, PAGE_WARNING_CODES.clamped, "orientation conflicts with dimensions; dimensions win");
      }
      orientation = "landscape";
    } else if (widthMm < heightMm) {
      if (requestedOrientation !== undefined && requestedOrientation !== "portrait") {
        if (mode === "command") invalid("orientation conflicts with widthMm/heightMm");
        warn(warnings, PAGE_WARNING_CODES.clamped, "orientation conflicts with dimensions; dimensions win");
      }
      orientation = "portrait";
    } else {
      orientation = requestedOrientation ?? orientation;
    }
    if (requestedSize !== undefined) {
      if (requestedSize === "custom") size = "custom";
      else {
        const expected = presetDimensions(requestedSize, orientation);
        if (Math.abs(widthMm - expected.widthMm) > 0.5 || Math.abs(heightMm - expected.heightMm) > 0.5) {
          if (mode === "command") invalid("Paper preset conflicts with widthMm/heightMm");
          warn(warnings, PAGE_WARNING_CODES.presetInferred, "Paper preset conflicts with dimensions; using custom");
          size = "custom";
        } else {
          size = requestedSize;
        }
      }
    } else {
      size = matchPaperPreset(widthMm, heightMm) ?? "custom";
    }
  } else if (requestedSize !== undefined) {
    if (requestedSize === "custom") {
      if (mode === "command") invalid("Custom paper size requires widthMm and heightMm");
      warn(warnings, PAGE_WARNING_CODES.presetInferred, "Custom paper size without dimensions; keeping current dimensions");
      size = "custom";
    } else {
      orientation = requestedOrientation ?? orientation;
      const dims = presetDimensions(requestedSize, orientation);
      widthMm = dims.widthMm;
      heightMm = dims.heightMm;
      size = requestedSize;
    }
  } else if (requestedOrientation !== undefined) {
    if (requestedOrientation !== orientation) {
      if (widthMm !== heightMm) {
        const temp = widthMm;
        widthMm = heightMm;
        heightMm = temp;
      }
      orientation = requestedOrientation;
    }
  }

  // ---- margins / gutter / distances ----
  const margins: PageMargins = { ...base.margins };
  if (payload.margin !== undefined) {
    const n = readFinite(payload.margin, "margin", mode, warnings);
    if (n !== undefined) {
      const q = quantizeMm(n);
      const c = clamp(q, LEGACY_MARGIN_MIN_MM, LEGACY_MARGIN_MAX_MM);
      if (c !== q) warn(warnings, PAGE_WARNING_CODES.clamped, "margin clamped to 5..40 mm");
      margins.top = c;
      margins.right = c;
      margins.bottom = c;
      margins.left = c;
    }
  } else if (payload.margins !== undefined) {
    const rawMargins = payload.margins;
    if (!isPlainObject(rawMargins)) {
      if (mode === "command") invalid("margins must be an object");
      warn(warnings, PAGE_WARNING_CODES.clamped, "margins must be an object; ignored");
    } else {
      for (const side of BORDER_SIDES) {
        if (rawMargins[side] === undefined) continue;
        const value = readMm(rawMargins[side], `margins.${side}`, PAGE_MARGIN_MIN_MM, PAGE_MARGIN_MAX_MM, mode, warnings);
        if (value !== undefined) margins[side] = value;
      }
    }
  }

  let gutter = base.gutter;
  if (payload.gutter !== undefined) {
    const value = readMm(payload.gutter, "gutter", GUTTER_MIN_MM, GUTTER_MAX_MM, mode, warnings);
    if (value !== undefined) gutter = value;
  }
  let gutterPosition = base.gutterPosition;
  if (payload.gutterPosition !== undefined) {
    const parsed = readEnum(payload.gutterPosition, GUTTER_POSITIONS, "gutterPosition", mode, warnings);
    if (parsed !== undefined) gutterPosition = parsed;
  }
  let headerDistance = base.headerDistance;
  if (payload.headerDistance !== undefined) {
    const value = readMm(payload.headerDistance, "headerDistance", HEADER_DISTANCE_MIN_MM, HEADER_DISTANCE_MAX_MM, mode, warnings);
    if (value !== undefined) headerDistance = value;
  }
  let footerDistance = base.footerDistance;
  if (payload.footerDistance !== undefined) {
    const value = readMm(payload.footerDistance, "footerDistance", FOOTER_DISTANCE_MIN_MM, FOOTER_DISTANCE_MAX_MM, mode, warnings);
    if (value !== undefined) footerDistance = value;
  }
  let differentFirstPage = base.differentFirstPage;
  if (payload.differentFirstPage !== undefined) {
    const value = readBoolean(payload.differentFirstPage, "differentFirstPage", mode, warnings);
    if (value !== undefined) differentFirstPage = value;
  }
  let oddEven = base.oddEven;
  if (payload.oddEven !== undefined) {
    const value = readBoolean(payload.oddEven, "oddEven", mode, warnings);
    if (value !== undefined) oddEven = value;
  }

  let columns = cloneColumns(base.columns);
  if (payload.columns === null) columns = createDefaultColumns();
  else if (payload.columns !== undefined) columns = normalizeColumns(payload.columns, mode, warnings, columns);

  let pageNumbering = clonePageNumbering(base.pageNumbering);
  if (payload.pageNumbering === null) pageNumbering = createDefaultPageNumbering();
  else if (payload.pageNumbering !== undefined) {
    pageNumbering = normalizePageNumbering(payload.pageNumbering, mode, warnings, pageNumbering);
  }

  let headers = cloneHeaderFooterSet(base.headers);
  let footers = cloneHeaderFooterSet(base.footers);
  if (allowStructured && payload.headers !== undefined) {
    headers = payload.headers === null ? createEmptyHeaderFooterSet() : normalizeHeaderFooterSet(payload.headers, mode, warnings);
  }
  if (allowStructured && payload.footers !== undefined) {
    footers = payload.footers === null ? createEmptyHeaderFooterSet() : normalizeHeaderFooterSet(payload.footers, mode, warnings);
  }
  const headersExplicit = allowStructured && payload.headers !== undefined;
  const footersExplicit = allowStructured && payload.footers !== undefined;
  if (!headersExplicit && payload.header !== undefined) {
    const text = payload.header === null ? "" : String(payload.header).slice(0, LEGACY_HEADER_MAX_CHARS);
    headers = { ...headers, default: legacyTextToHeaderFooterSlot(text) };
  }
  if (!footersExplicit && payload.footer !== undefined) {
    const text = payload.footer === null ? "" : String(payload.footer).slice(0, LEGACY_HEADER_MAX_CHARS);
    footers = { ...footers, default: legacyTextToHeaderFooterSlot(text) };
  }

  let pageBorder = base.pageBorder;
  if (allowStructured && payload.pageBorder !== undefined) {
    pageBorder = normalizePageBorder(payload.pageBorder, mode, warnings);
  }
  let pageBackground = base.pageBackground;
  if (allowStructured && payload.pageBackground !== undefined) {
    pageBackground = normalizePageBackground(payload.pageBackground, mode, warnings);
  }
  let extras = base.extras;
  if (allowStructured && payload.extras !== undefined) {
    extras = normalizeExtras(payload.extras, mode, warnings);
  }

  const candidate: Record<string, unknown> = {
    size,
    orientation,
    widthMm,
    heightMm,
    margins,
    gutter,
    gutterPosition,
    headerDistance,
    footerDistance,
    differentFirstPage,
    oddEven,
    headers,
    footers,
    columns,
    pageNumbering,
    pageBorder,
    pageBackground
  };
  if (extras !== undefined) candidate.extras = extras;
  return normalizePageSetup(candidate, { mode: mode === "command" ? "command" : "import", warnings });
}

export function diffPageSetup(
  previous: Partial<WriterPageSetup> | undefined,
  next: Partial<WriterPageSetup> | undefined
): Partial<WriterPageSetup> {
  const a = resolvePageSetup(previous);
  const b = resolvePageSetup(next);
  const out: Partial<WriterPageSetup> = {};
  const writable = out as Record<string, unknown>;
  const keys: Array<keyof ResolvedPageSetup> = [
    "size",
    "orientation",
    "margin",
    "header",
    "footer",
    "widthMm",
    "heightMm",
    "margins",
    "gutter",
    "gutterPosition",
    "headerDistance",
    "footerDistance",
    "differentFirstPage",
    "oddEven",
    "headers",
    "footers",
    "columns",
    "pageNumbering",
    "pageBorder",
    "pageBackground",
    "extras"
  ];
  for (const key of keys) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) writable[key] = b[key];
  }
  return out;
}
