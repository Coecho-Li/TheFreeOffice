/**
 * Coercion, range, comparison, criteria and wildcard helpers shared by
 * Calc function implementations.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcSheet } from "../types.ts";
import { CalcError, isCalcError } from "./errors.ts";
import type { EvalValue, FunctionContext, OmittedValue, RangeValue, Scalar } from "./types.ts";

export function isError(v: unknown): v is CalcError {
  return isCalcError(v);
}

export function isRange(v: EvalValue | Scalar | OmittedValue | undefined): v is RangeValue {
  return typeof v === "object" && v !== null && (v as RangeValue).kind === "range";
}

export function isOmitted(v: EvalValue | undefined): v is OmittedValue {
  return typeof v === "object" && v !== null && (v as OmittedValue).kind === "omitted";
}

export function flatten(v: EvalValue | undefined): Scalar[] {
  if (v === undefined || isOmitted(v)) return [];
  if (isRange(v)) return v.values;
  return [v as Scalar];
}

export function scalarOf(v: EvalValue | undefined): Scalar {
  if (v === undefined || isOmitted(v)) return "";
  if (isRange(v)) return v.values[0] ?? "";
  return v as Scalar;
}

export function asRangeValue(v: EvalValue | undefined): RangeValue {
  if (v === undefined || isOmitted(v)) return { kind: "range", values: [""], rows: 1, cols: 1 };
  if (isRange(v)) return v;
  return { kind: "range", values: [v as Scalar], rows: 1, cols: 1 };
}

export function makeRange(values: Scalar[], rows: number, cols: number, origin?: { row0: number; col0: number; sheet?: string; isRef?: boolean }): RangeValue {
  const out: RangeValue = { kind: "range", values, rows, cols };
  if (origin) {
    out.row0 = origin.row0;
    out.col0 = origin.col0;
    if (origin.sheet !== undefined) out.sheet = origin.sheet;
    out.isRef = origin.isRef ?? true;
  }
  return out;
}

export function matrixFromRange(rv: RangeValue): Scalar[][] {
  const out: Scalar[][] = [];
  for (let r = 0; r < rv.rows; r++) {
    const row: Scalar[] = [];
    for (let c = 0; c < rv.cols; c++) row.push(rv.values[r * rv.cols + c] ?? "");
    out.push(row);
  }
  return out;
}

export function rangeFromMatrix(matrix: Scalar[][], origin?: { row0: number; col0: number; sheet?: string; isRef?: boolean }): RangeValue {
  const rows = matrix.length;
  const cols = rows ? Math.max(0, ...matrix.map((r) => r.length)) : 0;
  const values: Scalar[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) values.push(matrix[r]?.[c] ?? "");
  }
  return makeRange(values, rows, cols, origin);
}

export function formatNumeric(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

export function asNumber(v: EvalValue | undefined): number | CalcError {
  if (v === undefined || isOmitted(v)) return 0;
  if (isRange(v)) {
    if (v.values.length === 0) return 0;
    if (v.values.length > 1) return new CalcError("#VALUE!");
    return asNumber(v.values[0]);
  }
  if (isError(v)) return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : new CalcError("#NUM!");
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).trim();
  if (s === "") return 0;
  const n = parseLocaleNumber(s);
  return n !== null ? n : new CalcError("#VALUE!");
}

/** Parse a plain or localized number (thousands separators, percent sign). */
export function parseLocaleNumber(raw: string): number | null {
  let s = raw.trim();
  if (s === "") return null;
  let percent = false;
  if (s.endsWith("%")) {
    percent = true;
    s = s.slice(0, -1).trim();
  }
  s = s.replace(/[,\s\u00a0]/g, "");
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return percent ? n / 100 : n;
}

export function asText(v: EvalValue | undefined): string {
  if (v === undefined || isOmitted(v)) return "";
  if (isRange(v)) return v.values.map((x) => asText(x)).join("");
  if (isError(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatNumeric(v);
  return String(v);
}

export function asBool(v: EvalValue | undefined): boolean | CalcError {
  if (v === undefined || isOmitted(v)) return false;
  if (isRange(v)) {
    if (v.values.length === 0) return false;
    if (v.values.length > 1) return new CalcError("#VALUE!");
    return asBool(v.values[0]);
  }
  if (isError(v)) return v;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim();
  if (s === "") return false;
  if (s.toUpperCase() === "TRUE") return true;
  if (s.toUpperCase() === "FALSE") return false;
  const n = parseLocaleNumber(s);
  if (n !== null) return n !== 0;
  return new CalcError("#VALUE!");
}

export function arg(ctx: FunctionContext, index: number): EvalValue | undefined {
  const value = ctx.args[index];
  if (value === undefined || isOmitted(value)) return undefined;
  return value;
}

export function hasArg(ctx: FunctionContext, index: number): boolean {
  return arg(ctx, index) !== undefined;
}

export function argCountError(ctx: FunctionContext, min: number, max?: number | null): CalcError | null {
  if (ctx.args.length < min) return new CalcError("#VALUE!");
  if (max !== undefined && max !== null && ctx.args.length > max) return new CalcError("#VALUE!");
  return null;
}

export function numArg(ctx: FunctionContext, index: number, fallback?: number): number | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback !== undefined ? fallback : new CalcError("#VALUE!");
  return asNumber(v);
}

export function intArg(ctx: FunctionContext, index: number, fallback?: number): number | CalcError {
  const n = numArg(ctx, index, fallback);
  return isError(n) ? n : Math.trunc(n);
}

export function textArg(ctx: FunctionContext, index: number, fallback?: string): string | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback !== undefined ? fallback : new CalcError("#VALUE!");
  if (isRange(v)) {
    if (v.values.length > 1) return new CalcError("#VALUE!");
    const inner = v.values[0] ?? "";
    return isError(inner) ? inner : asText(inner);
  }
  if (isError(v)) return v;
  return asText(v);
}

export function boolArg(ctx: FunctionContext, index: number, fallback?: boolean): boolean | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback !== undefined ? fallback : new CalcError("#VALUE!");
  const b = asBool(v);
  return isError(b) ? b : b;
}

export function scalarArg(ctx: FunctionContext, index: number, fallback?: Scalar): Scalar | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback !== undefined ? fallback : new CalcError("#VALUE!");
  if (isRange(v)) {
    if (v.values.length > 1) return new CalcError("#VALUE!");
    return v.values[0] ?? "";
  }
  if (isOmitted(v)) return fallback !== undefined ? fallback : "";
  return v;
}

/** First error found anywhere in the supplied arguments (or literal arrays). */
export function firstError(args: EvalValue[]): CalcError | null {
  for (const a of args) {
    if (isOmitted(a)) continue;
    if (isError(a)) return a;
    if (isRange(a)) {
      for (const v of a.values) if (isError(v)) return v;
    }
  }
  return null;
}

export function collectScalars(args: EvalValue[]): Scalar[] {
  const out: Scalar[] = [];
  for (const a of args) {
    if (isOmitted(a)) continue;
    if (isRange(a)) out.push(...a.values);
    else out.push(a as Scalar);
  }
  return out;
}

export interface CollectNumberOptions {
  /** Include booleans and text from ranges converted using A-function rules. */
  includeA?: boolean;
  /** Include text/logical values when passed directly (default true). */
  directConvert?: boolean;
}

/**
 * Collect numeric values following Calc/Excel aggregation rules:
 * ranges ignore text/logical unless includeA; direct scalars coerce
 * booleans/numeric text; errors always propagate.
 */
export function collectNumbers(args: EvalValue[], options: CollectNumberOptions = {}): number[] | CalcError {
  const includeA = options.includeA ?? false;
  const directConvert = options.directConvert ?? true;
  const out: number[] = [];
  const addValue = (v: Scalar, fromRange: boolean): CalcError | null => {
    if (isError(v)) return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return new CalcError("#NUM!");
      out.push(v);
      return null;
    }
    if (fromRange) {
      if (!includeA) return null;
      if (typeof v === "boolean") {
        out.push(v ? 1 : 0);
        return null;
      }
      if (typeof v === "string") {
        if (v.trim() === "") return null;
        const n = parseLocaleNumber(v);
        out.push(n !== null ? n : 0);
      }
      return null;
    }
    if (typeof v === "boolean") {
      out.push(v ? 1 : 0);
      return null;
    }
    if (typeof v === "string") {
      if (v.trim() === "") return null;
      const n = parseLocaleNumber(v);
      if (n !== null) {
        out.push(n);
        return null;
      }
      if (includeA) {
        out.push(0);
        return null;
      }
      return directConvert ? new CalcError("#VALUE!") : null;
    }
    return null;
  };
  for (const a of args) {
    if (isOmitted(a)) continue;
    if (isRange(a)) {
      for (const v of a.values) {
        const err = addValue(v, true);
        if (err) return err;
      }
    } else if (isError(a)) {
      return a;
    } else {
      const err = addValue(a as Scalar, false);
      if (err) return err;
    }
  }
  return out;
}

/** Flatten arguments into numbers without converting text (except numeric strings). */
export function collectRawNumbers(args: EvalValue[]): number[] | CalcError {
  return collectNumbers(args, { directConvert: true });
}

/** Return scalar pairs (x,y) from two range arguments. */
export function pairedNumbers(a: EvalValue | undefined, b: EvalValue | undefined): Array<[number, number]> | CalcError {
  const ra = asRangeValue(a);
  const rb = asRangeValue(b);
  const len = Math.min(ra.values.length, rb.values.length);
  if (ra.values.length !== rb.values.length) return new CalcError("#N/A");
  const out: Array<[number, number]> = [];
  for (let i = 0; i < len; i++) {
    const va = ra.values[i]!;
    const vb = rb.values[i]!;
    if (isError(va)) return va;
    if (isError(vb)) return vb;
    const na = typeof va === "number" ? va : typeof va === "string" && va.trim() !== "" ? parseLocaleNumber(va) : null;
    const nb = typeof vb === "number" ? vb : typeof vb === "string" && vb.trim() !== "" ? parseLocaleNumber(vb) : null;
    if (na !== null && nb !== null) out.push([na, nb]);
  }
  return out;
}

export function typeRank(v: Scalar): number {
  if (typeof v === "number") return 0;
  if (typeof v === "string") return 1;
  if (typeof v === "boolean") return 2;
  return 3;
}

function comparableValue(v: Scalar): number | string | boolean {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v;
  if (isError(v)) return v.code;
  const trimmed = v.trim();
  if (trimmed !== "" && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return v.toLowerCase();
}

export function compareValues(a: EvalValue | undefined, b: EvalValue | undefined, op: string): boolean | CalcError {
  if (isError(a)) return a;
  if (isError(b)) return b;
  let av: Scalar = scalarOf(a);
  let bv: Scalar = scalarOf(b);
  if (isRange(a) && a.values.length > 1) return new CalcError("#VALUE!");
  if (isRange(b) && b.values.length > 1) return new CalcError("#VALUE!");
  if (isError(av)) return av;
  if (isError(bv)) return bv;
  // Empty cell behaves as empty string; comparisons against numbers coerce 0/blank.
  if (av === "" && typeof bv === "number") av = 0;
  if (bv === "" && typeof av === "number") bv = 0;
  const ca = comparableValue(av);
  const cb = comparableValue(bv);
  let cmp = 0;
  const bothNumeric = typeof ca === "number" && typeof cb === "number";
  if (bothNumeric) {
    cmp = (ca as number) < (cb as number) ? -1 : (ca as number) > (cb as number) ? 1 : 0;
  } else if (typeof ca === "string" && typeof cb === "string") {
    cmp = ca < cb ? -1 : ca > cb ? 1 : 0;
  } else {
    const ra = typeRank(av);
    const rb = typeRank(bv);
    if (ra !== rb) cmp = ra < rb ? -1 : 1;
    else {
      const sa = String(ca);
      const sb = String(cb);
      cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
    }
  }
  switch (op) {
    case "=":
      return cmp === 0;
    case "<>":
      return cmp !== 0;
    case "<":
      return cmp < 0;
    case ">":
      return cmp > 0;
    case "<=":
      return cmp <= 0;
    case ">=":
      return cmp >= 0;
    default:
      return new CalcError("#VALUE!");
  }
}

/** Lookup ordering used by MATCH/VLOOKUP/approximate lookups. */
export function orderCompare(a: Scalar, b: Scalar): number | null {
  if (isError(a) || isError(b)) return null;
  const asNumberLike = (v: Scalar): number | null => {
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
    }
    return null;
  };
  const an = asNumberLike(a);
  const bn = asNumberLike(b);
  if (an !== null && bn !== null) return an < bn ? -1 : an > bn ? 1 : 0;
  const as = asText(a).toLowerCase();
  const bs = asText(b).toLowerCase();
  return as < bs ? -1 : as > bs ? 1 : 0;
}

export function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasWildcard(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "~") {
      i++;
      continue;
    }
    if (pattern[i] === "*" || pattern[i] === "?") return true;
  }
  return false;
}

export function wildcardRegex(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length) {
      i++;
      out += escapeRegexChar(pattern[i]!);
    } else if (ch === "*") {
      out += ".*";
    } else if (ch === "?") {
      out += ".";
    } else {
      out += escapeRegexChar(ch);
    }
  }
  out += "$";
  return new RegExp(out, "i");
}

export function wildcardMatch(text: string, pattern: string): boolean {
  if (!hasWildcard(pattern)) return text.toLowerCase() === pattern.toLowerCase();
  return wildcardRegex(pattern).test(text);
}

function parseCriterionOperand(text: string): Scalar {
  const trimmed = text.trim();
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (trimmed.toUpperCase() === "TRUE") return true;
  if (trimmed.toUpperCase() === "FALSE") return false;
  return text;
}

/** Helper used by COUNTIF/SUMIF/AVERAGEIF/SUMIFS/MINIFS/MAXIFS. */
export function criteriaMatcher(criteria: Scalar): (v: Scalar) => boolean {
  if (isError(criteria)) {
    const code = criteria.code;
    return (v: Scalar) => isError(v) && v.code === code;
  }
  let op = "=";
  let target: Scalar = criteria;
  if (typeof criteria === "string") {
    const m = /^(<=|>=|<>|=|<|>)([\s\S]*)$/.exec(criteria);
    if (m) {
      op = m[1]!;
      target = parseCriterionOperand(m[2] ?? "");
    } else {
      target = parseCriterionOperand(criteria);
    }
  }
  // Empty criterion matches blank cells for "=" and non-blank for "<>".
  if (target === "" && (op === "=" || op === "<>")) {
    return (v: Scalar) => {
      const blank = v === "";
      return op === "=" ? blank : !blank;
    };
  }
  const useWildcard = typeof target === "string" && (op === "=" || op === "<>") && hasWildcard(target);
  const re = useWildcard && typeof target === "string" ? wildcardRegex(target) : null;
  return (v: Scalar): boolean => {
    if (isError(v)) return false;
    if (re) {
      const matched = re.test(asText(v));
      return op === "<>" ? !matched : matched;
    }
    if (typeof target === "string" && typeof v === "string" && op === "=" && target === "") return v === "";
    const result = compareValues(v, target, op);
    return result === true;
  };
}

export function lookupEqual(cell: Scalar, lookup: Scalar, allowWildcard: boolean): boolean {
  if (isError(cell) || isError(lookup)) return false;
  if (allowWildcard && typeof lookup === "string" && hasWildcard(lookup)) {
    return wildcardRegex(lookup).test(asText(cell));
  }
  return orderCompare(cell, lookup) === 0;
}

/** Round half away from zero, as Calc's ROUND does. */
export function roundHalfAwayFromZero(value: number): number {
  if (value >= 0) return Math.floor(value + 0.5);
  return Math.ceil(value - 0.5);
}

/** Round value to a number of decimal places (negative digits round left of decimal). */
export function roundToDigits(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  if (!Number.isFinite(factor) || factor === 0) return 0;
  const scaled = value * factor;
  if (!Number.isFinite(scaled)) return value;
  return roundHalfAwayFromZero(scaled) / factor;
}

export function flattenDouble(args: EvalValue[]): number[] | CalcError {
  return collectNumbers(args, { directConvert: true });
}

export function requireSheet(ctx: FunctionContext): CalcSheet | CalcError {
  return ctx.sheet ?? new CalcError("#REF!");
}
