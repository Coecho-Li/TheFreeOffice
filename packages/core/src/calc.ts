/**
 * Clean-room spreadsheet formula evaluator and display helpers.
 * Supports cell references, ranges, arithmetic/comparison/text operators and a
 * practical set of common functions without external dependencies.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcCellStyle, CalcNumberFormat, CalcSheet } from "./types.ts";

export class CalcError {
  constructor(public readonly code: string) {}
  toString(): string {
    return this.code;
  }
}

const REF = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/;

export function columnLabel(index: number): string {
  let n = Math.max(0, Math.trunc(index));
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function cellRef(row: number, col: number): string {
  return `${columnLabel(col)}${row + 1}`;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = REF.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  col -= 1;
  const row = Number(m[2]) - 1;
  if (!Number.isFinite(row) || !Number.isFinite(col) || row < 0 || col < 0) return null;
  return { row, col };
}

type Scalar = number | string | boolean | CalcError;
interface RangeValue {
  kind: "range";
  values: Scalar[];
}
type EvalValue = Scalar | RangeValue;

function isRange(v: EvalValue): v is RangeValue {
  return typeof v === "object" && v !== null && (v as RangeValue).kind === "range";
}
function isError(v: unknown): v is CalcError {
  return v instanceof CalcError;
}

type Token =
  | { type: "num"; value: number }
  | { type: "str"; value: string }
  | { type: "ref"; value: string }
  | { type: "range"; value: [string, string] }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "eof" };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const readRef = (at: number): { raw: string; next: number } | null => {
    const m = /^\$?[A-Za-z]{1,3}\$?[0-9]+/.exec(src.slice(at));
    if (!m) return null;
    return { raw: m[0], next: at + m[0].length };
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let out = "";
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            out += '"';
            j += 2;
            continue;
          }
          break;
        }
        out += src[j]!;
        j++;
      }
      tokens.push({ type: "str", value: out });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      tokens.push({ type: "num", value: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    const first = readRef(i);
    if (first && !/[A-Za-z0-9_.]/.test(src[first.next] ?? "")) {
      if (src[first.next] === ":") {
        const second = readRef(first.next + 1);
        if (second && !/[A-Za-z0-9_.]/.test(src[second.next] ?? "")) {
          tokens.push({ type: "range", value: [first.raw, second.raw] });
          i = second.next;
          continue;
        }
      }
      tokens.push({ type: "ref", value: first.raw });
      i = first.next;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i))!;
      tokens.push({ type: "ident", value: m[0] });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<=", ">=", "<>"].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/^&%=<>".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    // Ignore an unsupported character by treating the whole formula as an error later.
    tokens.push({ type: "ident", value: `#UNSUPPORTED:${ch}` });
    i++;
  }
  tokens.push({ type: "eof" });
  return tokens;
}

function asNumber(v: EvalValue): number | CalcError {
  if (isRange(v)) return new CalcError("#VALUE!");
  if (v instanceof CalcError) return v;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).trim();
  if (s === "") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : new CalcError("#VALUE!");
}

function asText(v: EvalValue): string {
  if (isRange(v)) return flatten(v).map(asText).join("");
  if (v instanceof CalcError) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatNumeric(v);
  return String(v);
}

function asBool(v: EvalValue): boolean | CalcError {
  if (isRange(v)) return new CalcError("#VALUE!");
  if (v instanceof CalcError) return v;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toLowerCase();
  return s !== "" && s !== "0" && s !== "false";
}

function flatten(v: EvalValue): Scalar[] {
  return isRange(v) ? v.values : [v];
}

function formatNumeric(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

function compareValues(a: EvalValue, b: EvalValue, op: string): boolean | CalcError {
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (isRange(a) || isRange(b)) return new CalcError("#VALUE!");
  let av: number | string;
  let bv: number | string;
  if (typeof a === "number" && typeof b === "number") {
    av = a;
    bv = b;
  } else if (typeof a === "boolean" || typeof b === "boolean") {
    av = a ? 1 : 0;
    bv = b ? 1 : 0;
  } else {
    const an = typeof a === "string" && a.trim() !== "" ? Number(a) : Number.NaN;
    const bn = typeof b === "string" && b.trim() !== "" ? Number(b) : Number.NaN;
    if (Number.isFinite(an) && Number.isFinite(bn)) {
      av = an;
      bv = bn;
    } else {
      av = String(a).toLowerCase();
      bv = String(b).toLowerCase();
    }
  }
  const cmp = (() => {
    if (typeof av === "string" || typeof bv === "string") {
      const a = String(av).toLowerCase();
      const b = String(bv).toLowerCase();
      return a < b ? -1 : a > b ? 1 : 0;
    }
    const a = Number(av);
    const b = Number(bv);
    return a < b ? -1 : a > b ? 1 : 0;
  })();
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

class FormulaParser {
  private pos = 0;
  constructor(
    private tokens: Token[],
    private sheet: CalcSheet,
    private stack: Set<string>
  ) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { type: "eof" };
  }
  private take(): Token {
    return this.tokens[this.pos++] ?? { type: "eof" };
  }
  parse(): EvalValue {
    const value = this.parseComparison();
    if (this.peek().type !== "eof") return new CalcError("#NAME?");
    return value;
  }
  private parseComparison(): EvalValue {
    let left = this.parseConcat();
    while (this.peek().type === "op" && ["=", "<>", "<", ">", "<=", ">="].includes((this.peek() as { value: string }).value)) {
      const op = (this.take() as { value: string }).value;
      const right = this.parseConcat();
      if (isError(left)) return left;
      if (isError(right)) return right;
      const cmp = compareValues(left, right, op);
      if (isError(cmp)) return cmp;
      left = cmp;
    }
    return left;
  }
  private parseConcat(): EvalValue {
    let left = this.parseAddSub();
    while (this.peek().type === "op" && (this.peek() as { value: string }).value === "&") {
      this.take();
      const right = this.parseAddSub();
      if (isError(left)) return left;
      if (isError(right)) return right;
      left = asText(left) + asText(right);
    }
    return left;
  }
  private parseAddSub(): EvalValue {
    let left = this.parseMulDiv();
    while (this.peek().type === "op" && ["+", "-"].includes((this.peek() as { value: string }).value)) {
      const op = (this.take() as { value: string }).value;
      const right = this.parseMulDiv();
      const a = asNumber(left);
      const b = asNumber(right);
      if (isError(a)) return a;
      if (isError(b)) return b;
      left = op === "+" ? (a as number) + (b as number) : (a as number) - (b as number);
    }
    return left;
  }
  private parseMulDiv(): EvalValue {
    let left = this.parsePower();
    while (this.peek().type === "op" && ["*", "/"].includes((this.peek() as { value: string }).value)) {
      const op = (this.take() as { value: string }).value;
      const right = this.parsePower();
      const a = asNumber(left);
      const b = asNumber(right);
      if (isError(a)) return a;
      if (isError(b)) return b;
      if (op === "*") left = (a as number) * (b as number);
      else if ((b as number) === 0) return new CalcError("#DIV/0!");
      else left = (a as number) / (b as number);
    }
    return left;
  }
  private parsePower(): EvalValue {
    const base = this.parseUnary();
    if (this.peek().type === "op" && (this.peek() as { value: string }).value === "^") {
      this.take();
      const exponent = this.parsePower();
      const a = asNumber(base);
      const b = asNumber(exponent);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const result = Math.pow(a as number, b as number);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
    return base;
  }
  private parseUnary(): EvalValue {
    if (this.peek().type === "op" && ["+", "-"].includes((this.peek() as { value: string }).value)) {
      const op = (this.take() as { value: string }).value;
      const value = this.parseUnary();
      if (op === "+") return asNumber(value);
      const n = asNumber(value);
      return isError(n) ? n : -(n as number);
    }
    return this.parsePostfix();
  }
  private parsePostfix(): EvalValue {
    let value = this.parsePrimary();
    while (this.peek().type === "op" && (this.peek() as { value: string }).value === "%") {
      this.take();
      const n = asNumber(value);
      if (isError(n)) return n;
      value = (n as number) / 100;
    }
    return value;
  }
  private parsePrimary(): EvalValue {
    const tok = this.take();
    switch (tok.type) {
      case "num":
        return tok.value;
      case "str":
        return tok.value;
      case "ref": {
        const at = parseCellRef(tok.value);
        if (!at) return new CalcError("#REF!");
        return this.cellValue(at.row, at.col);
      }
      case "range": {
        const a = parseCellRef(tok.value[0]);
        const b = parseCellRef(tok.value[1]);
        if (!a || !b) return new CalcError("#REF!");
        const r0 = Math.min(a.row, b.row);
        const r1 = Math.max(a.row, b.row);
        const c0 = Math.min(a.col, b.col);
        const c1 = Math.max(a.col, b.col);
        if (r0 >= this.sheet.rows || c0 >= this.sheet.cols || r1 < 0 || c1 < 0) return new CalcError("#REF!");
        const values: Scalar[] = [];
        for (let r = r0; r <= Math.min(r1, this.sheet.rows - 1); r++) {
          for (let c = c0; c <= Math.min(c1, this.sheet.cols - 1); c++) {
            values.push(this.cellValue(r, c));
          }
        }
        return { kind: "range", values };
      }
      case "ident": {
        const upper = tok.value.toUpperCase();
        if (upper === "TRUE") return true;
        if (upper === "FALSE") return false;
        if (this.peek().type === "lparen") {
          this.take();
          const args: EvalValue[] = [];
          if (this.peek().type !== "rparen") {
            while (true) {
              args.push(this.parseComparison());
              if (this.peek().type === "comma") {
                this.take();
                continue;
              }
              break;
            }
          }
          if (this.take().type !== "rparen") return new CalcError("#NAME?");
          return callFunction(upper, args, this.sheet, this.stack);
        }
        return new CalcError("#NAME?");
      }
      case "lparen": {
        const value = this.parseComparison();
        if (this.take().type !== "rparen") return new CalcError("#VALUE!");
        return value;
      }
      default:
        return new CalcError("#VALUE!");
    }
  }
  private cellValue(row: number, col: number): Scalar {
    if (row < 0 || col < 0 || row >= this.sheet.rows || col >= this.sheet.cols) return new CalcError("#REF!");
    return evaluateRawCell(this.sheet, row, col, this.stack);
  }
}

function callFunction(name: string, args: EvalValue[], sheet: CalcSheet, stack: Set<string>): EvalValue {
  const values = (): Scalar[] => args.flatMap((a) => flatten(a));
  const firstError = (): CalcError | null => {
    for (const v of values()) if (v instanceof CalcError) return v;
    return null;
  };
  const numeric = (): number[] | CalcError => {
    const err = firstError();
    if (err) return err;
    const out: number[] = [];
    for (const v of values()) {
      if (typeof v === "number") out.push(v);
      else if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) out.push(Number(v));
    }
    return out;
  };
  const numArg = (index: number, fallback?: number): number | CalcError => {
    if (index >= args.length) return fallback !== undefined ? fallback : new CalcError("#VALUE!");
    return asNumber(args[index]!);
  };
  switch (name) {
    case "SUM": {
      const nums = numeric();
      return isError(nums) ? nums : (nums as number[]).reduce((a, b) => a + b, 0);
    }
    case "AVERAGE":
    case "AVG": {
      const nums = numeric();
      if (isError(nums)) return nums;
      const list = nums as number[];
      return list.length ? list.reduce((a, b) => a + b, 0) / list.length : new CalcError("#DIV/0!");
    }
    case "MIN": {
      const nums = numeric();
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.min(...(nums as number[])) : 0;
    }
    case "MAX": {
      const nums = numeric();
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.max(...(nums as number[])) : 0;
    }
    case "COUNT": {
      const err = firstError();
      if (err) return err;
      return values().filter((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))).length;
    }
    case "COUNTA": {
      const err = firstError();
      if (err) return err;
      return values().filter((v) => typeof v === "boolean" || (String(v) !== "")).length;
    }
    case "ROUND": {
      const n = numArg(0);
      const digits = numArg(1, 0);
      if (isError(n)) return n;
      if (isError(digits)) return digits;
      const factor = Math.pow(10, Math.trunc(digits as number));
      return Math.round((n as number) * factor) / factor;
    }
    case "ABS": {
      const n = numArg(0);
      return isError(n) ? n : Math.abs(n as number);
    }
    case "SQRT": {
      const n = numArg(0);
      if (isError(n)) return n;
      return (n as number) < 0 ? new CalcError("#NUM!") : Math.sqrt(n as number);
    }
    case "POWER": {
      const a = numArg(0);
      const b = numArg(1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const result = Math.pow(a as number, b as number);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
    case "MOD": {
      const a = numArg(0);
      const b = numArg(1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return (b as number) === 0 ? new CalcError("#DIV/0!") : (a as number) % (b as number);
    }
    case "INT": {
      const n = numArg(0);
      return isError(n) ? n : Math.floor(n as number);
    }
    case "PI":
      return Math.PI;
    case "LEN":
      if (!args[0]) return new CalcError("#VALUE!");
      return asText(args[0]).length;
    case "UPPER":
      if (!args[0]) return new CalcError("#VALUE!");
      return asText(args[0]).toUpperCase();
    case "LOWER":
      if (!args[0]) return new CalcError("#VALUE!");
      return asText(args[0]).toLowerCase();
    case "CONCAT":
    case "CONCATENATE":
      return values().map(asText).join("");
    case "AND": {
      const err = firstError();
      if (err) return err;
      return values().length > 0 && values().every((v) => typeof v === "boolean" ? v : String(v).trim() !== "" && String(v) !== "0");
    }
    case "OR": {
      const err = firstError();
      if (err) return err;
      return values().some((v) => typeof v === "boolean" ? v : String(v).trim() !== "" && String(v) !== "0");
    }
    case "NOT": {
      if (!args[0]) return new CalcError("#VALUE!");
      const b = asBool(args[0]);
      return isError(b) ? b : !(b as boolean);
    }
    case "IF": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const cond = asBool(args[0]!);
      if (isError(cond)) return cond;
      if (cond) return args[1]!;
      return args[2] ?? "";
    }
    case "TODAY":
      return new Date().toISOString().slice(0, 10);
    case "NOW":
      return new Date().toISOString().replace("T", " ").slice(0, 19);
    default:
      return new CalcError("#NAME?");
  }
}

function evaluateRawCell(sheet: CalcSheet, row: number, col: number, stack: Set<string>): Scalar {
  const key = `${row},${col}`;
  if (stack.has(key)) return new CalcError("#CIRC!");
  const raw = sheet.cells[key] ?? "";
  if (!raw.startsWith("=")) {
    if (raw === "") return "";
    if (raw.toUpperCase() === "TRUE") return true;
    if (raw.toUpperCase() === "FALSE") return false;
    const n = Number(raw);
    return raw.trim() !== "" && Number.isFinite(n) ? n : raw;
  }
  stack.add(key);
  try {
    const tokens = tokenize(raw.slice(1));
    const parser = new FormulaParser(tokens, sheet, stack);
    let value = parser.parse();
    if (isRange(value)) value = value.values[0] ?? "";
    return value;
  } catch {
    return new CalcError("#ERROR!");
  } finally {
    stack.delete(key);
  }
}

/** Evaluate a cell to its scalar result (raw text, number, boolean or CalcError). */
export function evaluateCellValue(sheet: CalcSheet, row: number, col: number): Scalar {
  return evaluateRawCell(sheet, row, col, new Set());
}

/** Display value before applying a cell's number format. */
export function evaluatedCellText(sheet: CalcSheet, row: number, col: number): string {
  const value = evaluateCellValue(sheet, row, col);
  if (value instanceof CalcError) return value.code;
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return formatNumeric(value);
  return value;
}

export function defaultCurrency(locale: string): string {
  if (locale.startsWith("zh")) return "CNY";
  if (locale.startsWith("ja")) return "JPY";
  if (locale.startsWith("ko")) return "KRW";
  if (locale.startsWith("pt")) return "BRL";
  if (locale.startsWith("ru")) return "RUB";
  if (locale === "en") return "USD";
  if (["de", "fr", "es", "it"].some((l) => locale.startsWith(l))) return "EUR";
  return "USD";
}

export function formatCellDisplay(sheet: CalcSheet, row: number, col: number, style?: CalcCellStyle, locale = "en"): string {
  const value = evaluateCellValue(sheet, row, col);
  if (value instanceof CalcError) return value.code;
  const fmt: CalcNumberFormat = style?.numberFormat ?? "general";
  if (typeof value === "number") {
    switch (fmt) {
      case "number":
        return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
      case "currency":
        return new Intl.NumberFormat(locale, { style: "currency", currency: defaultCurrency(locale) }).format(value);
      case "percent":
        return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(value);
      case "date": {
        const ms = Date.UTC(1899, 11, 30) + value * 86400000;
        return new Date(ms).toLocaleDateString(locale);
      }
      case "text":
        return formatNumeric(value);
      default:
        return formatNumeric(value);
    }
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (fmt === "text") return String(value);
  if (fmt === "date") {
    const parsed = Date.parse(String(value));
    if (Number.isFinite(parsed)) return new Date(parsed).toLocaleDateString(locale);
  }
  return String(value);
}

/** Build an AutoSum formula for the contiguous numeric block directly above (or left of) a cell. */
export function autoSumFormula(sheet: CalcSheet, row: number, col: number): string {
  let start = row - 1;
  let count = 0;
  while (start >= 0) {
    const raw = sheet.cells[`${start},${col}`];
    if (raw === undefined || raw === "") break;
    const value = evaluateCellValue(sheet, start, col);
    if (value instanceof CalcError || typeof value === "string") break;
    count++;
    start--;
  }
  if (count > 0) {
    const from = cellRef(start + 1, col);
    const to = cellRef(row - 1, col);
    return `=SUM(${from}:${to})`;
  }
  let leftStart = col - 1;
  let leftCount = 0;
  while (leftStart >= 0) {
    const raw = sheet.cells[`${row},${leftStart}`];
    if (raw === undefined || raw === "") break;
    const value = evaluateCellValue(sheet, row, leftStart);
    if (value instanceof CalcError || typeof value === "string") break;
    leftCount++;
    leftStart--;
  }
  if (leftCount > 0) {
    const from = cellRef(row, leftStart + 1);
    const to = cellRef(row, col - 1);
    return `=SUM(${from}:${to})`;
  }
  return "=SUM()";
}
