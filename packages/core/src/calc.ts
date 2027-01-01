/**
 * Clean-room spreadsheet formula evaluator and display helpers.
 * Supports cell references, ranges, arithmetic/comparison/text operators and a
 * practical set of common functions without external dependencies.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcCellStyle, CalcNumberFormat, CalcSheet } from "./types.ts";
import {
  CalcError,
  callFunction as callRegisteredFunction,
  asNumber as cfAsNumber,
  asText as cfAsText,
  asBool as cfAsBool,
  compareValues as cfCompareValues,
  isRange as cfIsRange,
  isOmitted as cfIsOmitted,
  isLambdaValue,
  resolveFunctionName,
  MAX_LAMBDA_DEPTH,
  MAX_LAMBDA_PARAMS,
  MAX_LAMBDA_CALLS,
  type EvalValue as CfEvalValue,
  type LambdaValue
} from "./calc-functions/index.ts";

export { CalcError };

const REF = /^\$?([A-Za-z]{1,4})\$?([0-9]+)$/;

export const MAX_FORMULA_LENGTH = 8192;
export const MAX_FORMULA_TOKENS = 2048;
export const MAX_PARSE_DEPTH = 128;
export const MAX_CELL_RECURSION_DEPTH = 64;
export const MAX_RANGE_CELLS = 100000;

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
  rows: number;
  cols: number;
  row0?: number;
  col0?: number;
  sheet?: string;
  isRef?: boolean;
}
interface OmittedValue {
  kind: "omitted";
}
type EvalValue = Scalar | RangeValue | OmittedValue | LambdaValue;

function isRange(v: EvalValue): v is RangeValue {
  return cfIsRange(v as CfEvalValue);
}

function asRangeValue(v: EvalValue): RangeValue {
  if (isRange(v)) return v;
  if (isLambdaValue(v)) return { kind: "range", values: [new CalcError("#VALUE!")], rows: 1, cols: 1 };
  return { kind: "range", values: [v as Scalar], rows: 1, cols: 1 };
}
function isError(v: unknown): v is CalcError {
  return v instanceof CalcError;
}

type Token =
  | { type: "num"; value: number }
  | { type: "str"; value: string }
  | { type: "err"; value: string }
  | { type: "ref"; value: string; sheet?: string }
  | { type: "range"; value: [string, string]; sheet?: string }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "lbrace" }
  | { type: "rbrace" }
  | { type: "semicolon" }
  | { type: "eof" };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const readRef = (at: number): { raw: string; next: number } | null => {
    const m = /^\$?[A-Za-z]{1,4}\$?[0-9]+/.exec(src.slice(at));
    if (!m) return null;
    return { raw: m[0], next: at + m[0].length };
  };
  const isRefBoundary = (at: number, end: number): boolean => !/[A-Za-z0-9_.(!]/.test(src[end] ?? "");
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Optional sheet qualifier: 'Sheet 2'!A1 or Sheet3!A1.
    let sheet: string | undefined;
    if (ch === "'") {
      const quoted = /^'((?:[^']|'')+)'!/.exec(src.slice(i));
      if (quoted) {
        sheet = quoted[1]!.replace(/''/g, "'");
        i += quoted[0].length;
      }
    } else if (/[A-Za-z_]/.test(ch)) {
      const sheetMatch = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(src.slice(i));
      if (sheetMatch) {
        sheet = sheetMatch[1]!;
        i += sheetMatch[0].length;
      }
    }
    const at = sheet === undefined ? ch : src[i]!;
    if (sheet !== undefined) {
      // Consume the referenced item after the sheet qualifier.
      const wholeCols = /^\$?([A-Za-z]{1,4}):\$?([A-Za-z]{1,4})(?![A-Za-z0-9_.(!])/.exec(src.slice(i));
      if (wholeCols) {
        tokens.push({ type: "range", value: [`${wholeCols[1]}1`, `${wholeCols[2]}${"1048576"}`], sheet });
        i += wholeCols[0].length;
        continue;
      }
      const wholeRows = /^\$?([0-9]+):\$?([0-9]+)(?![A-Za-z0-9_.(!])/.exec(src.slice(i));
      if (wholeRows) {
        tokens.push({ type: "range", value: [`A${wholeRows[1]}`, `XFD${wholeRows[2]}`], sheet });
        i += wholeRows[0].length;
        continue;
      }
      const r1 = readRef(i);
      if (r1 && isRefBoundary(i, r1.next)) {
        if (src[r1.next] === ":") {
          const r2 = readRef(r1.next + 1);
          if (r2 && isRefBoundary(r1.next + 1, r2.next)) {
            tokens.push({ type: "range", value: [r1.raw, r2.raw], sheet });
            i = r2.next;
            continue;
          }
        }
        tokens.push({ type: "ref", value: r1.raw, sheet });
        i = r1.next;
        continue;
      }
    }
    void at;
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
    if (ch === "#") {
      const err = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|SPILL!|CALC!|CIRC!)/i.exec(src.slice(i));
      if (err) {
        tokens.push({ type: "err", value: err[0].toUpperCase() });
        i += err[0].length;
        continue;
      }
    }
    // Whole column/row ranges: A:A, 1:1.
    const wholeCols = /^\$?([A-Za-z]{1,4}):\$?([A-Za-z]{1,4})(?![A-Za-z0-9_.(!])/.exec(src.slice(i));
    if (wholeCols) {
      tokens.push({ type: "range", value: [`${wholeCols[1]}1`, `${wholeCols[2]}1048576`] });
      i += wholeCols[0].length;
      continue;
    }
    const wholeRows = /^\$?([0-9]+):\$?([0-9]+)(?![A-Za-z0-9_.(!])/.exec(src.slice(i));
    if (wholeRows) {
      tokens.push({ type: "range", value: [`A${wholeRows[1]}`, `XFD${wholeRows[2]}`] });
      i += wholeRows[0].length;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      tokens.push({ type: "num", value: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    const first = readRef(i);
    if (first && isRefBoundary(i, first.next)) {
      if (src[first.next] === ":") {
        const second = readRef(first.next + 1);
        if (second && isRefBoundary(first.next + 1, second.next)) {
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
    if (ch === "{") {
      tokens.push({ type: "lbrace" });
      i++;
      continue;
    }
    if (ch === "}") {
      tokens.push({ type: "rbrace" });
      i++;
      continue;
    }
    if (ch === ";") {
      tokens.push({ type: "semicolon" });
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
  return cfAsNumber(v as CfEvalValue);
}

function asText(v: EvalValue): string {
  if (isLambdaValue(v)) return "#CALC!";
  return cfAsText(v as CfEvalValue);
}

function asBool(v: EvalValue): boolean | CalcError {
  return cfAsBool(v as CfEvalValue);
}

function flatten(v: EvalValue): Scalar[] {
  if (cfIsOmitted(v as CfEvalValue)) return [];
  if (isLambdaValue(v)) return [new CalcError("#VALUE!")];
  return isRange(v) ? v.values : [v as Scalar];
}

function formatNumeric(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

function compareValues(a: EvalValue, b: EvalValue, op: string): boolean | CalcError {
  return cfCompareValues(a as CfEvalValue, b as CfEvalValue, op);
}

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function normalizeFunctionName(name: string): string {
  let out = name.toUpperCase();
  for (;;) {
    if (out.startsWith("_XLFN.")) out = out.slice(6);
    else if (out.startsWith("_XLWS.")) out = out.slice(6);
    else if (out.startsWith("COM.MICROSOFT.")) out = out.slice(14);
    else if (out.startsWith("ORG.OPENOFFICE.")) out = out.slice(15);
    else break;
  }
  return out;
}

function orderCompare(a: Scalar, b: Scalar): number | null {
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

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWildcard(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "~") {
      i++;
      continue;
    }
    if (pattern[i] === "*" || pattern[i] === "?") return true;
  }
  return false;
}

function wildcardRegex(pattern: string): RegExp {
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

function parseCriterionOperand(text: string): Scalar {
  const trimmed = text.trim();
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return text;
}

function criteriaMatcher(criteria: Scalar): (v: Scalar) => boolean {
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
  const useWildcard = typeof target === "string" && (op === "=" || op === "<>") && hasWildcard(target);
  const re = useWildcard && typeof target === "string" ? wildcardRegex(target) : null;
  return (v: Scalar): boolean => {
    if (isError(v)) return false;
    if (re) {
      const matched = re.test(asText(v));
      return op === "<>" ? !matched : matched;
    }
    return compareValues(v, target, op) === true;
  };
}

function excelSerialFromDate(date: Date): number {
  return Math.floor((date.getTime() - EXCEL_EPOCH_MS) / 86400000);
}

function dateFromExcelSerial(serial: number): Date {
  return new Date(EXCEL_EPOCH_MS + Math.floor(serial) * 86400000);
}

function scalarToDate(v: Scalar): Date | null {
  if (isError(v)) return null;
  if (typeof v === "number") return dateFromExcelSerial(v);
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return null;
    if (/^[-+]?\d+(?:\.\d+)?$/.test(trimmed)) return dateFromExcelSerial(Number(trimmed));
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  return null;
}

function groupDigits(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatWithPattern(value: Scalar, pattern: string): string {
  if (isError(value)) return value.code;
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  let num: number | null = null;
  if (typeof value === "number") num = value;
  else {
    const trimmed = value.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) num = Number(trimmed);
  }
  if (num === null) return asText(value);
  const section = pattern.split(";")[0] ?? pattern;
  if (/[ymd]/i.test(section) && !/[#0]/.test(section)) {
    const d = dateFromExcelSerial(num);
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return section
      .replace(/yyyy/gi, yyyy)
      .replace(/yy/gi, yyyy.slice(-2))
      .replace(/mm/gi, mm)
      .replace(/dd/gi, dd);
  }
  const percent = section.includes("%");
  if (percent) num *= 100;
  const decimalsMatch = /\.(0+|#+)/.exec(section);
  const decimals = decimalsMatch ? decimalsMatch[1]!.length : 0;
  const useGrouping = section.includes(",");
  const currencyMatch = /[$€£¥₹]/.exec(section);
  const currency = currencyMatch ? currencyMatch[0] : "";
  const negative = num < 0;
  let fixed = Math.abs(num).toFixed(decimals);
  if (useGrouping) {
    const parts = fixed.split(".");
    fixed = `${groupDigits(parts[0] ?? "0")}${parts[1] !== undefined ? `.${parts[1]}` : ""}`;
  }
  return `${negative ? "-" : ""}${currency}${fixed}${percent ? "%" : ""}`;
}

function lookupEqual(cell: Scalar, lookup: Scalar, allowWildcard: boolean): boolean {
  if (isError(cell) || isError(lookup)) return false;
  if (allowWildcard && typeof lookup === "string" && hasWildcard(lookup)) return wildcardRegex(lookup).test(asText(cell));
  return orderCompare(cell, lookup) === 0;
}

interface NameEnv {
  vars: Map<string, EvalValue>;
  parent: NameEnv | null;
}

interface EvalState {
  lambdaDepth: number;
  lambdaCalls: number;
}

function createNameEnv(parent: NameEnv | null): NameEnv {
  return { vars: new Map(), parent };
}

const LAMBDA_CONSUMING_FUNCTIONS = new Set(["MAP", "REDUCE", "SCAN", "BYROW", "BYCOL", "MAKEARRAY"]);
const LAMBDA_PASSTHROUGH_FUNCTIONS = new Set(["IF", "IFERROR", "IFNA", "IFS", "CHOOSE", "SWITCH"]);

class FormulaParser {
  private pos = 0;
  private depth = 0;
  private depthExceeded = false;
  constructor(
    private tokens: Token[],
    private sheet: CalcSheet,
    private stack: Set<string>,
    private currentRow?: number,
    private currentCol?: number,
    private env: NameEnv | null = null,
    private state: EvalState = { lambdaDepth: 0, lambdaCalls: 0 }
  ) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { type: "eof" };
  }
  private take(): Token {
    return this.tokens[this.pos++] ?? { type: "eof" };
  }
  private enterDepth(): boolean {
    if (this.depth >= MAX_PARSE_DEPTH) {
      this.depthExceeded = true;
      return false;
    }
    this.depth++;
    return true;
  }
  private leaveDepth(): void {
    this.depth--;
  }
  private isArgSeparator(tok: Token): boolean {
    return tok.type === "comma" || tok.type === "semicolon";
  }
  private lookupName(name: string): EvalValue | undefined {
    const key = name.toUpperCase();
    let current = this.env;
    while (current) {
      if (current.vars.has(key)) return current.vars.get(key);
      current = current.parent;
    }
    return undefined;
  }
  private parseBindingName(token: Token | undefined, seen: Set<string>): string | CalcError {
    if (!token || token.type !== "ident") return new CalcError("#VALUE!");
    const name = token.value;
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) return new CalcError("#VALUE!");
    const upper = name.toUpperCase();
    if (upper === "TRUE" || upper === "FALSE") return new CalcError("#VALUE!");
    if (seen.has(upper)) return new CalcError("#VALUE!");
    return upper;
  }
  private parseCallArgs(): EvalValue[] | CalcError {
    const args: EvalValue[] = [];
    if (this.peek().type === "rparen") {
      this.take();
      return args;
    }
    while (true) {
      if (this.isArgSeparator(this.peek())) {
        args.push({ kind: "omitted" });
        this.take();
        continue;
      }
      if (this.peek().type === "rparen") {
        args.push({ kind: "omitted" });
        break;
      }
      args.push(this.parseComparison());
      if (this.isArgSeparator(this.peek())) {
        this.take();
        if (this.peek().type === "rparen") {
          args.push({ kind: "omitted" });
          break;
        }
        continue;
      }
      break;
    }
    if (this.take().type !== "rparen") return new CalcError("#NAME?");
    return args;
  }
  /** Capture raw token slices for lazy special forms such as LAMBDA and LET. */
  private parseRawCallArgs(): Token[][] | CalcError {
    const args: Token[][] = [];
    let current: Token[] = [];
    let parenDepth = 0;
    let braceDepth = 0;
    if (this.peek().type === "rparen") {
      this.take();
      return args;
    }
    while (true) {
      const tok = this.take();
      if (tok.type === "eof") return new CalcError("#VALUE!");
      if (tok.type === "lparen") {
        parenDepth++;
        current.push(tok);
        continue;
      }
      if (tok.type === "rparen") {
        if (parenDepth > 0) {
          parenDepth--;
          current.push(tok);
          continue;
        }
        args.push(current);
        return args;
      }
      if (tok.type === "lbrace") {
        braceDepth++;
        current.push(tok);
        continue;
      }
      if (tok.type === "rbrace") {
        if (braceDepth > 0) braceDepth--;
        current.push(tok);
        continue;
      }
      if (parenDepth === 0 && braceDepth === 0 && this.isArgSeparator(tok)) {
        args.push(current);
        current = [];
        continue;
      }
      current.push(tok);
    }
  }
  private parseLambda(): EvalValue {
    const raw = this.parseRawCallArgs();
    if (raw instanceof CalcError) return raw;
    if (raw.length < 1) return new CalcError("#VALUE!");
    const bodyTokens = raw[raw.length - 1] ?? [];
    if (bodyTokens.length === 0) return new CalcError("#VALUE!");
    const paramSlices = raw.slice(0, -1);
    if (paramSlices.length > MAX_LAMBDA_PARAMS) return new CalcError("#VALUE!");
    const params: string[] = [];
    const seen = new Set<string>();
    for (const slice of paramSlices) {
      if (slice.length !== 1) return new CalcError("#VALUE!");
      const name = this.parseBindingName(slice[0], seen);
      if (name instanceof CalcError) return name;
      seen.add(name);
      params.push(name);
    }
    const closureEnv = this.env;
    const sheet = this.sheet;
    const stack = this.stack;
    const currentRow = this.currentRow;
    const currentCol = this.currentCol;
    const state = this.state;
    const lambda: LambdaValue = {
      kind: "lambda",
      params,
      invoke: (callArgs: EvalValue[]): EvalValue => {
        if (callArgs.length !== params.length) return new CalcError("#VALUE!");
        if (state.lambdaDepth >= MAX_LAMBDA_DEPTH || state.lambdaCalls >= MAX_LAMBDA_CALLS) {
          return new CalcError("#VALUE!");
        }
        state.lambdaDepth++;
        state.lambdaCalls++;
        try {
          const callEnv = createNameEnv(closureEnv);
          for (let i = 0; i < params.length; i++) {
            const value = callArgs[i];
            callEnv.vars.set(params[i]!, value === undefined ? { kind: "omitted" } : value);
          }
          return evaluateTokenSlice(bodyTokens, sheet, stack, currentRow, currentCol, callEnv, state);
        } catch {
          return new CalcError("#VALUE!");
        } finally {
          state.lambdaDepth--;
        }
      }
    };
    return lambda;
  }
  private parseLet(): EvalValue {
    const raw = this.parseRawCallArgs();
    if (raw instanceof CalcError) return raw;
    if (raw.length < 3 || raw.length % 2 !== 1) return new CalcError("#VALUE!");
    const bindingCount = (raw.length - 1) / 2;
    if (bindingCount > MAX_LAMBDA_PARAMS) return new CalcError("#VALUE!");
    const bodyTokens = raw[raw.length - 1] ?? [];
    if (bodyTokens.length === 0) return new CalcError("#VALUE!");
    const childEnv = createNameEnv(this.env);
    const seen = new Set<string>();
    for (let i = 0; i < raw.length - 1; i += 2) {
      const nameSlice = raw[i] ?? [];
      const valueTokens = raw[i + 1] ?? [];
      if (nameSlice.length !== 1 || valueTokens.length === 0) return new CalcError("#VALUE!");
      const name = this.parseBindingName(nameSlice[0], seen);
      if (name instanceof CalcError) return name;
      const value = evaluateTokenSlice(valueTokens, this.sheet, this.stack, this.currentRow, this.currentCol, childEnv, this.state);
      // Errors stored in a LET binding propagate only if the name is used.
      seen.add(name);
      childEnv.vars.set(name, value);
    }
    return evaluateTokenSlice(bodyTokens, this.sheet, this.stack, this.currentRow, this.currentCol, childEnv, this.state);
  }
  parse(): EvalValue {
    const value = this.parseComparison();
    if (this.depthExceeded) return new CalcError("#VALUE!");
    if (this.peek().type !== "eof") return new CalcError("#NAME?");
    return value;
  }
  private parseComparison(): EvalValue {
    if (!this.enterDepth()) return new CalcError("#VALUE!");
    try {
      let left = this.parseConcat();
      while (this.peek().type === "op" && ["=", "<>", "<", ">", "<=", ">="].includes((this.peek() as { value: string }).value)) {
        const op = (this.take() as { value: string }).value;
        const right = this.parseConcat();
        if (isError(left)) return left;
        if (isError(right)) return right;
        if (isLambdaValue(left)) return new CalcError("#CALC!");
        if (isLambdaValue(right)) return new CalcError("#CALC!");
        const cmp = compareValues(left, right, op);
        if (isError(cmp)) return cmp;
        left = cmp;
      }
      return left;
    } finally {
      this.leaveDepth();
    }
  }
  private parseConcat(): EvalValue {
    let left = this.parseAddSub();
    while (this.peek().type === "op" && (this.peek() as { value: string }).value === "&") {
      this.take();
      const right = this.parseAddSub();
      if (isError(left)) return left;
      if (isError(right)) return right;
      if (isLambdaValue(left)) return new CalcError("#CALC!");
      if (isLambdaValue(right)) return new CalcError("#CALC!");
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
    if (!this.enterDepth()) return new CalcError("#VALUE!");
    try {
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
    } finally {
      this.leaveDepth();
    }
  }
  private parseUnary(): EvalValue {
    if (!this.enterDepth()) return new CalcError("#VALUE!");
    try {
      if (this.peek().type === "op" && ["+", "-"].includes((this.peek() as { value: string }).value)) {
        const op = (this.take() as { value: string }).value;
        const value = this.parseUnary();
        if (op === "+") return asNumber(value);
        const n = asNumber(value);
        return isError(n) ? n : -(n as number);
      }
      return this.parsePostfix();
    } finally {
      this.leaveDepth();
    }
  }
  private parsePostfix(): EvalValue {
    let value = this.parsePrimary();
    while (true) {
      const next = this.peek();
      if (next.type === "op" && (next as { value: string }).value === "%") {
        this.take();
        const n = asNumber(value);
        if (isError(n)) return n;
        value = (n as number) / 100;
        continue;
      }
      // Immediate invocation of a LAMBDA value: LAMBDA(x,x+1)(2).
      if (next.type === "lparen") {
        if (isError(value)) {
          this.take();
          const skipped = this.parseCallArgs();
          if (skipped instanceof CalcError) return skipped;
          continue;
        }
        if (!isLambdaValue(value)) break;
        this.take();
        const args = this.parseCallArgs();
        if (args instanceof CalcError) return args;
        value = value.invoke(args);
        continue;
      }
      break;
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
      case "err":
        return new CalcError(tok.value);
      case "ref": {
        if (tok.sheet !== undefined && tok.sheet.toLowerCase() !== this.sheet.name.toLowerCase()) return new CalcError("#REF!");
        const at = parseCellRef(tok.value);
        if (!at) return new CalcError("#REF!");
        const value = this.cellValue(at.row, at.col);
        return { kind: "range", values: [value], rows: 1, cols: 1, row0: at.row, col0: at.col, isRef: true };
      }
      case "range": {
        if (tok.sheet !== undefined && tok.sheet.toLowerCase() !== this.sheet.name.toLowerCase()) return new CalcError("#REF!");
        const a = parseCellRef(tok.value[0]);
        const b = parseCellRef(tok.value[1]);
        if (!a || !b) return new CalcError("#REF!");
        const r0 = Math.min(a.row, b.row);
        const r1 = Math.max(a.row, b.row);
        const c0 = Math.min(a.col, b.col);
        const c1 = Math.max(a.col, b.col);
        if (r0 >= this.sheet.rows || c0 >= this.sheet.cols || r1 < 0 || c1 < 0) return new CalcError("#REF!");
        const rEnd = Math.min(r1, this.sheet.rows - 1);
        const cEnd = Math.min(c1, this.sheet.cols - 1);
        if ((rEnd - r0 + 1) * (cEnd - c0 + 1) > MAX_RANGE_CELLS) return new CalcError("#VALUE!");
        const values: Scalar[] = [];
        for (let r = r0; r <= rEnd; r++) {
          for (let c = c0; c <= cEnd; c++) {
            values.push(this.cellValue(r, c));
          }
        }
        return {
          kind: "range",
          values,
          rows: Math.max(0, rEnd - r0 + 1),
          cols: Math.max(0, cEnd - c0 + 1),
          row0: r0,
          col0: c0,
          isRef: true
        };
      }
      case "ident": {
        const upper = tok.value.toUpperCase();
        if (this.peek().type === "lparen") {
          this.take();
          const normalized = normalizeFunctionName(tok.value);
          if (normalized === "LAMBDA") return this.parseLambda();
          if (normalized === "LET") return this.parseLet();
          const bound = this.lookupName(upper);
          if (bound !== undefined) {
            if (!isLambdaValue(bound)) return new CalcError("#VALUE!");
            const boundArgs = this.parseCallArgs();
            if (boundArgs instanceof CalcError) return boundArgs;
            return bound.invoke(boundArgs);
          }
          const args = this.parseCallArgs();
          if (args instanceof CalcError) return args;
          const resolved = resolveFunctionName(tok.value);
          const keepsLambdas =
            resolved !== null &&
            (LAMBDA_CONSUMING_FUNCTIONS.has(resolved) || LAMBDA_PASSTHROUGH_FUNCTIONS.has(resolved));
          const dispatchArgs = keepsLambdas
            ? args
            : args.map((arg) => (isLambdaValue(arg) ? new CalcError("#VALUE!") : arg));
          return callRegisteredFunction(
            upper,
            dispatchArgs as unknown as CfEvalValue[],
            this.sheet,
            (r, c) => this.cellValue(r, c),
            this.currentRow,
            this.currentCol
          ) as EvalValue;
        }
        if (upper === "TRUE") return true;
        if (upper === "FALSE") return false;
        const bound = this.lookupName(upper);
        if (bound !== undefined) return bound;
        return new CalcError("#NAME?");
      }
      case "lbrace":
        return this.parseArrayConstant();
      case "lparen": {
        const value = this.parseComparison();
        if (this.take().type !== "rparen") return new CalcError("#VALUE!");
        return value;
      }
      default:
        return new CalcError("#VALUE!");
    }
  }
  private parseArrayElement(): Scalar {
    let sign = 1;
    while (this.peek().type === "op" && ["+", "-"].includes((this.peek() as { value: string }).value)) {
      const op = (this.take() as { value: string }).value;
      if (op === "-") sign = -sign;
    }
    const tok = this.take();
    switch (tok.type) {
      case "num":
        return sign * tok.value;
      case "str":
        return tok.value;
      case "err":
        return new CalcError(tok.value);
      case "ident": {
        const upper = tok.value.toUpperCase();
        if (upper === "TRUE") return true;
        if (upper === "FALSE") return false;
        return new CalcError("#NAME?");
      }
      default:
        return new CalcError("#VALUE!");
    }
  }
  private parseArrayConstant(): EvalValue {
    const rows: Scalar[][] = [];
    let row: Scalar[] = [];
    if (this.peek().type === "rbrace") {
      this.take();
      return new CalcError("#VALUE!");
    }
    while (true) {
      row.push(this.parseArrayElement());
      const next = this.peek();
      if (next.type === "comma") {
        this.take();
        continue;
      }
      if (next.type === "semicolon") {
        this.take();
        rows.push(row);
        row = [];
        continue;
      }
      if (next.type === "rbrace") {
        this.take();
        rows.push(row);
        break;
      }
      return new CalcError("#VALUE!");
    }
    const cols = Math.max(0, ...rows.map((r) => r.length));
    const values: Scalar[] = [];
    for (const r of rows) {
      for (let c = 0; c < cols; c++) values.push(r[c] ?? new CalcError("#N/A"));
    }
    return { kind: "range", values, rows: rows.length, cols, isRef: false };
  }
  private cellValue(row: number, col: number): Scalar {
    if (row < 0 || col < 0 || row >= this.sheet.rows || col >= this.sheet.cols) return new CalcError("#REF!");
    return evaluateRawCell(this.sheet, row, col, this.stack);
  }
}

function evaluateTokenSlice(
  tokens: Token[],
  sheet: CalcSheet,
  stack: Set<string>,
  currentRow: number | undefined,
  currentCol: number | undefined,
  env: NameEnv | null,
  state: EvalState
): EvalValue {
  if (tokens.length === 0) return new CalcError("#VALUE!");
  try {
    const parser = new FormulaParser([...tokens, { type: "eof" }], sheet, stack, currentRow, currentCol, env, state);
    return parser.parse();
  } catch {
    return new CalcError("#VALUE!");
  }
}

function callFunction(name: string, args: EvalValue[], sheet: CalcSheet, stack: Set<string>): EvalValue {
  const values = (): Scalar[] => args.flatMap((a) => flatten(a));
  const scalarOf = (value: EvalValue | undefined): Scalar => {
    if (value === undefined) return "";
    if (isLambdaValue(value)) return new CalcError("#VALUE!");
    if (isRange(value)) return value.values[0] ?? "";
    return value as Scalar;
  };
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
  const textArg = (index: number): string | CalcError => {
    if (index >= args.length) return new CalcError("#VALUE!");
    const v = args[index]!;
    if (isRange(v) || isLambdaValue(v)) return new CalcError("#VALUE!");
    if (isError(v)) return v;
    return asText(v);
  };
  const collectPairs = (start: number): Array<{ range: RangeValue; match: (v: Scalar) => boolean }> | CalcError => {
    if ((args.length - start) % 2 !== 0) return new CalcError("#VALUE!");
    const pairs: Array<{ range: RangeValue; match: (v: Scalar) => boolean }> = [];
    for (let i = start; i < args.length; i += 2) {
      const range = asRangeValue(args[i]!);
      const criteriaArg = args[i + 1]!;
      const criteriaScalar = scalarOf(criteriaArg);
      pairs.push({ range, match: criteriaMatcher(criteriaScalar) });
    }
    return pairs;
  };
  const pairsMatchAt = (pairs: Array<{ range: RangeValue; match: (v: Scalar) => boolean }>, index: number): boolean =>
    pairs.every((pair) => pair.match(pair.range.values[index] ?? ""));
  switch (name) {
    case "SUM": {
      const nums = numeric();
      return isError(nums) ? nums : (nums as number[]).reduce((a, b) => a + b, 0);
    }
    case "PRODUCT": {
      const nums = numeric();
      if (isError(nums)) return nums;
      const list = nums as number[];
      return list.length ? list.reduce((a, b) => a * b, 1) : 0;
    }
    case "SUMSQ": {
      const nums = numeric();
      if (isError(nums)) return nums;
      return (nums as number[]).reduce((a, b) => a + b * b, 0);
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
    case "MEDIAN": {
      const nums = numeric();
      if (isError(nums)) return nums;
      const list = [...(nums as number[])].sort((a, b) => a - b);
      if (!list.length) return new CalcError("#NUM!");
      const mid = Math.floor(list.length / 2);
      return list.length % 2 === 0 ? ((list[mid - 1] ?? 0) + (list[mid] ?? 0)) / 2 : list[mid] ?? 0;
    }
    case "STDEV":
    case "STDEV.S":
    case "STDEVP":
    case "STDEV.P": {
      const nums = numeric();
      if (isError(nums)) return nums;
      const list = nums as number[];
      const population = name === "STDEVP" || name === "STDEV.P";
      if (list.length < (population ? 1 : 2)) return new CalcError("#DIV/0!");
      const mean = list.reduce((a, b) => a + b, 0) / list.length;
      const sumSq = list.reduce((a, b) => a + (b - mean) * (b - mean), 0);
      return Math.sqrt(sumSq / (list.length - (population ? 0 : 1)));
    }
    case "LARGE":
    case "SMALL": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(args[0]!);
      const kNum = numArg(1);
      if (isError(kNum)) return kNum;
      const k = Math.trunc(kNum as number);
      const nums: number[] = [];
      for (const v of range.values) {
        if (isError(v)) return v;
        if (typeof v === "number") nums.push(v);
      }
      if (k < 1 || k > nums.length) return new CalcError("#NUM!");
      nums.sort((a, b) => a - b);
      return name === "LARGE" ? nums[nums.length - k] ?? 0 : nums[k - 1] ?? 0;
    }
    case "COUNT": {
      const err = firstError();
      if (err) return err;
      return values().filter((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))).length;
    }
    case "COUNTA": {
      const err = firstError();
      if (err) return err;
      return values().filter((v) => typeof v === "boolean" || String(v) !== "").length;
    }
    case "COUNTBLANK": {
      return values().filter((v) => v === "").length;
    }
    case "COUNTIF": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(args[0]!);
      const criteriaScalar = scalarOf(args[1]!);
      const match = criteriaMatcher(criteriaScalar);
      return range.values.filter((v) => match(v)).length;
    }
    case "COUNTIFS": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const pairs = collectPairs(0);
      if (isError(pairs)) return pairs;
      const length = pairs[0]!.range.values.length;
      if (pairs.some((pair) => pair.range.values.length !== length)) return new CalcError("#VALUE!");
      let count = 0;
      for (let i = 0; i < length; i++) if (pairsMatchAt(pairs, i)) count++;
      return count;
    }
    case "SUMIF": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(args[0]!);
      const match = criteriaMatcher(scalarOf(args[1]!));
      const sumRange = args.length >= 3 ? asRangeValue(args[2]!) : range;
      if (sumRange.values.length !== range.values.length) return new CalcError("#VALUE!");
      let total = 0;
      for (let i = 0; i < range.values.length; i++) {
        if (!match(range.values[i]!)) continue;
        const sumValue = sumRange.values[i]!;
        if (isError(sumValue)) return sumValue;
        if (typeof sumValue === "number") total += sumValue;
      }
      return total;
    }
    case "SUMIFS": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const sumRange = asRangeValue(args[0]!);
      const pairs = collectPairs(1);
      if (isError(pairs)) return pairs;
      const length = sumRange.values.length;
      if (pairs.some((pair) => pair.range.values.length !== length)) return new CalcError("#VALUE!");
      let total = 0;
      for (let i = 0; i < length; i++) {
        if (!pairsMatchAt(pairs, i)) continue;
        const sumValue = sumRange.values[i]!;
        if (isError(sumValue)) return sumValue;
        if (typeof sumValue === "number") total += sumValue;
      }
      return total;
    }
    case "AVERAGEIF": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(args[0]!);
      const match = criteriaMatcher(scalarOf(args[1]!));
      const avgRange = args.length >= 3 ? asRangeValue(args[2]!) : range;
      if (avgRange.values.length !== range.values.length) return new CalcError("#VALUE!");
      let total = 0;
      let count = 0;
      for (let i = 0; i < range.values.length; i++) {
        if (!match(range.values[i]!)) continue;
        const avgValue = avgRange.values[i]!;
        if (isError(avgValue)) return avgValue;
        if (typeof avgValue === "number") {
          total += avgValue;
          count++;
        }
      }
      return count > 0 ? total / count : new CalcError("#DIV/0!");
    }
    case "AVERAGEIFS": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const avgRange = asRangeValue(args[0]!);
      const pairs = collectPairs(1);
      if (isError(pairs)) return pairs;
      const length = avgRange.values.length;
      if (pairs.some((pair) => pair.range.values.length !== length)) return new CalcError("#VALUE!");
      let total = 0;
      let count = 0;
      for (let i = 0; i < length; i++) {
        if (!pairsMatchAt(pairs, i)) continue;
        const avgValue = avgRange.values[i]!;
        if (isError(avgValue)) return avgValue;
        if (typeof avgValue === "number") {
          total += avgValue;
          count++;
        }
      }
      return count > 0 ? total / count : new CalcError("#DIV/0!");
    }
    case "MINIFS":
    case "MAXIFS": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const valueRange = asRangeValue(args[0]!);
      const pairs = collectPairs(1);
      if (isError(pairs)) return pairs;
      const length = valueRange.values.length;
      if (pairs.some((pair) => pair.range.values.length !== length)) return new CalcError("#VALUE!");
      const nums: number[] = [];
      for (let i = 0; i < length; i++) {
        if (!pairsMatchAt(pairs, i)) continue;
        const v = valueRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") nums.push(v);
      }
      if (!nums.length) return 0;
      return name === "MINIFS" ? Math.min(...nums) : Math.max(...nums);
    }
    case "SUMPRODUCT": {
      if (!args.length) return new CalcError("#VALUE!");
      const ranges = args.map((arg) => asRangeValue(arg));
      const length = ranges[0]!.values.length;
      if (ranges.some((range) => range.values.length !== length)) return new CalcError("#VALUE!");
      let total = 0;
      for (let i = 0; i < length; i++) {
        let product = 1;
        for (const range of ranges) {
          const v = range.values[i]!;
          if (isError(v)) return v;
          if (typeof v === "number") product *= v;
          else product = 0;
        }
        total += product;
      }
      return total;
    }
    case "RANK":
    case "RANK.EQ": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const lookup = scalarOf(args[0]!);
      if (isError(lookup)) return lookup;
      const range = asRangeValue(args[1]!);
      let order = 0;
      if (args.length >= 3) {
        const o = numArg(2);
        if (isError(o)) return o;
        order = Math.trunc(o as number);
      }
      let found = false;
      let rank = 1;
      for (const v of range.values) {
        const cmp = orderCompare(v, lookup);
        if (cmp === null) continue;
        if (cmp === 0) found = true;
        else if (order === 0 ? cmp > 0 : cmp < 0) rank++;
      }
      return found ? rank : new CalcError("#N/A");
    }
    case "ROUND": {
      const n = numArg(0);
      const digits = numArg(1, 0);
      if (isError(n)) return n;
      if (isError(digits)) return digits;
      const factor = Math.pow(10, Math.trunc(digits as number));
      return Math.round((n as number) * factor) / factor;
    }
    case "ROUNDUP": {
      const n = numArg(0);
      const digits = numArg(1, 0);
      if (isError(n)) return n;
      if (isError(digits)) return digits;
      const factor = Math.pow(10, Math.trunc(digits as number));
      const value = n as number;
      return (Math.sign(value) * Math.ceil(Math.abs(value) * factor)) / factor;
    }
    case "ROUNDDOWN":
    case "TRUNC": {
      const n = numArg(0);
      const digits = numArg(1, 0);
      if (isError(n)) return n;
      if (isError(digits)) return digits;
      const factor = Math.pow(10, Math.trunc(digits as number));
      return Math.trunc((n as number) * factor) / factor;
    }
    case "MROUND": {
      const n = numArg(0);
      const multiple = numArg(1);
      if (isError(n)) return n;
      if (isError(multiple)) return multiple;
      const m = multiple as number;
      if (m === 0) return 0;
      if ((n as number) !== 0 && Math.sign(n as number) !== Math.sign(m)) return new CalcError("#NUM!");
      const q = (n as number) / m;
      return (q < 0 ? -Math.round(-q) : Math.round(q)) * m;
    }
    case "CEILING":
    case "FLOOR": {
      const n = numArg(0);
      const sig = numArg(1, 1);
      if (isError(n)) return n;
      if (isError(sig)) return sig;
      if ((sig as number) === 0) return 0;
      return name === "CEILING" ? Math.ceil((n as number) / (sig as number)) * (sig as number) : Math.floor((n as number) / (sig as number)) * (sig as number);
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
    case "SIGN": {
      const n = numArg(0);
      return isError(n) ? n : Math.sign(n as number);
    }
    case "EXP": {
      const n = numArg(0);
      if (isError(n)) return n;
      const result = Math.exp(n as number);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
    case "LN": {
      const n = numArg(0);
      if (isError(n)) return n;
      return (n as number) <= 0 ? new CalcError("#NUM!") : Math.log(n as number);
    }
    case "LOG10": {
      const n = numArg(0);
      if (isError(n)) return n;
      return (n as number) <= 0 ? new CalcError("#NUM!") : Math.log10(n as number);
    }
    case "LOG": {
      const n = numArg(0);
      const base = numArg(1, 10);
      if (isError(n)) return n;
      if (isError(base)) return base;
      if ((n as number) <= 0 || (base as number) <= 0 || (base as number) === 1) return new CalcError("#NUM!");
      return Math.log(n as number) / Math.log(base as number);
    }
    case "SIN": {
      const n = numArg(0);
      return isError(n) ? n : Math.sin(n as number);
    }
    case "COS": {
      const n = numArg(0);
      return isError(n) ? n : Math.cos(n as number);
    }
    case "TAN": {
      const n = numArg(0);
      return isError(n) ? n : Math.tan(n as number);
    }
    case "RADIANS": {
      const n = numArg(0);
      return isError(n) ? n : ((n as number) * Math.PI) / 180;
    }
    case "DEGREES": {
      const n = numArg(0);
      return isError(n) ? n : ((n as number) * 180) / Math.PI;
    }
    case "PI":
      return Math.PI;
    case "VLOOKUP": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(args[0]!);
      if (isError(lookup)) return lookup;
      const table = asRangeValue(args[1]!);
      const colN = numArg(2);
      if (isError(colN)) return colN;
      const colIndex = Math.trunc(colN as number);
      if (colIndex < 1 || colIndex > table.cols) return new CalcError("#REF!");
      let approximate = true;
      if (args.length >= 4) {
        const flag = asBool(args[3]!);
        if (isError(flag)) return flag;
        approximate = flag as boolean;
      }
      if (table.rows === 0 || table.cols === 0) return new CalcError("#N/A");
      if (!approximate) {
        for (let r = 0; r < table.rows; r++) {
          if (lookupEqual(table.values[r * table.cols] ?? "", lookup, true)) return table.values[r * table.cols + (colIndex - 1)] ?? "";
        }
        return new CalcError("#N/A");
      }
      let candidate = -1;
      for (let r = 0; r < table.rows; r++) {
        const cmp = orderCompare(table.values[r * table.cols] ?? "", lookup);
        if (cmp === null) continue;
        if (cmp <= 0) candidate = r;
        else break;
      }
      return candidate >= 0 ? table.values[candidate * table.cols + (colIndex - 1)] ?? "" : new CalcError("#N/A");
    }
    case "HLOOKUP": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(args[0]!);
      if (isError(lookup)) return lookup;
      const table = asRangeValue(args[1]!);
      const rowN = numArg(2);
      if (isError(rowN)) return rowN;
      const rowIndex = Math.trunc(rowN as number);
      if (rowIndex < 1 || rowIndex > table.rows) return new CalcError("#REF!");
      let approximate = true;
      if (args.length >= 4) {
        const flag = asBool(args[3]!);
        if (isError(flag)) return flag;
        approximate = flag as boolean;
      }
      if (table.rows === 0 || table.cols === 0) return new CalcError("#N/A");
      if (!approximate) {
        for (let c = 0; c < table.cols; c++) {
          if (lookupEqual(table.values[c] ?? "", lookup, true)) return table.values[(rowIndex - 1) * table.cols + c] ?? "";
        }
        return new CalcError("#N/A");
      }
      let candidate = -1;
      for (let c = 0; c < table.cols; c++) {
        const cmp = orderCompare(table.values[c] ?? "", lookup);
        if (cmp === null) continue;
        if (cmp <= 0) candidate = c;
        else break;
      }
      return candidate >= 0 ? table.values[(rowIndex - 1) * table.cols + candidate] ?? "" : new CalcError("#N/A");
    }
    case "INDEX": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(args[0]!);
      const rowNum = numArg(1);
      if (isError(rowNum)) return rowNum;
      const rowArg = Math.trunc(rowNum as number);
      let colArg = 1;
      let hasCol = false;
      if (args.length >= 3) {
        const colNum = numArg(2);
        if (isError(colNum)) return colNum;
        colArg = Math.trunc(colNum as number);
        hasCol = true;
      }
      if (!hasCol && range.rows === 1 && range.cols > 1) {
        if (rowArg < 1 || rowArg > range.cols) return new CalcError("#REF!");
        return range.values[rowArg - 1] ?? new CalcError("#REF!");
      }
      if (rowArg < 0 || colArg < 0 || rowArg > range.rows || colArg > range.cols) return new CalcError("#REF!");
      if (rowArg === 0 && colArg === 0) return range;
      if (rowArg === 0) {
        if (colArg < 1 || colArg > range.cols) return new CalcError("#REF!");
        const columnValues: Scalar[] = [];
        for (let r = 0; r < range.rows; r++) columnValues.push(range.values[r * range.cols + (colArg - 1)] ?? "");
        return { kind: "range", values: columnValues, rows: range.rows, cols: 1 };
      }
      if (colArg === 0) {
        if (rowArg < 1 || rowArg > range.rows) return new CalcError("#REF!");
        const start = (rowArg - 1) * range.cols;
        return { kind: "range", values: range.values.slice(start, start + range.cols), rows: 1, cols: range.cols };
      }
      if (rowArg < 1 || colArg < 1) return new CalcError("#REF!");
      return range.values[(rowArg - 1) * range.cols + (colArg - 1)] ?? new CalcError("#REF!");
    }
    case "MATCH": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const lookup = scalarOf(args[0]!);
      if (isError(lookup)) return lookup;
      const range = asRangeValue(args[1]!);
      let matchType = 1;
      if (args.length >= 3) {
        const mt = numArg(2);
        if (isError(mt)) return mt;
        matchType = Math.trunc(mt as number);
      }
      if (matchType === 0) {
        for (let i = 0; i < range.values.length; i++) {
          if (lookupEqual(range.values[i]!, lookup, true)) return i + 1;
        }
        return new CalcError("#N/A");
      }
      let best = -1;
      for (let i = 0; i < range.values.length; i++) {
        const cmp = orderCompare(range.values[i]!, lookup);
        if (cmp === null) continue;
        if (matchType > 0 ? cmp <= 0 : cmp >= 0) best = i;
      }
      return best >= 0 ? best + 1 : new CalcError("#N/A");
    }
    case "XLOOKUP": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(args[0]!);
      if (isError(lookup)) return lookup;
      const lookupRange = asRangeValue(args[1]!);
      const returnRange = asRangeValue(args[2]!);
      let matchMode = 0;
      if (args.length >= 5) {
        const mm = numArg(4);
        if (isError(mm)) return mm;
        matchMode = Math.trunc(mm as number);
      }
      let searchMode = 1;
      if (args.length >= 6) {
        const sm = numArg(5);
        if (isError(sm)) return sm;
        searchMode = Math.trunc(sm as number);
      }
      const length = Math.min(lookupRange.values.length, returnRange.values.length);
      const indices: number[] = [];
      if (searchMode === -1) for (let i = length - 1; i >= 0; i--) indices.push(i);
      else for (let i = 0; i < length; i++) indices.push(i);
      for (const i of indices) {
        const candidate = lookupRange.values[i] ?? "";
        const matched =
          matchMode === 2 ? lookupEqual(candidate, lookup, true) : matchMode === 0 || matchMode === -1 || matchMode === 1 ? lookupEqual(candidate, lookup, false) : false;
        if (matched) return returnRange.values[i] ?? "";
      }
      if (matchMode === -1 || matchMode === 1) {
        let bestIndex = -1;
        let bestCmp = 0;
        for (let i = 0; i < length; i++) {
          const cmp = orderCompare(lookupRange.values[i] ?? "", lookup);
          if (cmp === null) continue;
          if (matchMode === -1 && cmp < 0) {
            if (bestIndex < 0 || cmp > bestCmp) {
              bestIndex = i;
              bestCmp = cmp;
            }
          } else if (matchMode === 1 && cmp > 0) {
            if (bestIndex < 0 || cmp < bestCmp) {
              bestIndex = i;
              bestCmp = cmp;
            }
          }
        }
        if (bestIndex >= 0) return returnRange.values[bestIndex] ?? "";
      }
      return args.length >= 4 ? args[3]! : new CalcError("#N/A");
    }
    case "CHOOSE": {
      const indexNum = numArg(0);
      if (isError(indexNum)) return indexNum;
      const index = Math.trunc(indexNum as number);
      if (index < 1 || index >= args.length) return new CalcError("#VALUE!");
      return args[index]!;
    }
    case "IFERROR": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const value = args[0]!;
      if (isError(value)) return args[1]!;
      if (isRange(value) && value.values.some((v) => isError(v))) return args[1]!;
      return value;
    }
    case "IFNA": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const value = args[0]!;
      if (isError(value) && value.code === "#N/A") return args[1]!;
      if (isRange(value) && value.values.some((v) => isError(v) && v.code === "#N/A")) return args[1]!;
      return value;
    }
    case "ISERROR":
    case "ISERR":
    case "ISNA": {
      const value = args[0];
      if (value === undefined) return new CalcError("#VALUE!");
      const list = flatten(value);
      if (name === "ISERROR") return list.some((v) => isError(v));
      if (name === "ISERR") return list.some((v) => isError(v) && v.code !== "#N/A");
      return list.some((v) => isError(v) && v.code === "#N/A");
    }
    case "ISBLANK": {
      return args.length >= 1 && scalarOf(args[0]) === "";
    }
    case "ISNUMBER": {
      if (args.length < 1) return new CalcError("#VALUE!");
      return args.length >= 1 && typeof scalarOf(args[0]) === "number";
    }
    case "ISTEXT": {
      if (args.length < 1) return new CalcError("#VALUE!");
      return typeof scalarOf(args[0]) === "string";
    }
    case "ISLOGICAL": {
      if (args.length < 1) return new CalcError("#VALUE!");
      return typeof scalarOf(args[0]) === "boolean";
    }
    case "TYPE": {
      if (args.length < 1) return new CalcError("#VALUE!");
      const v = args[0]!;
      if (isRange(v)) return 64;
      if (isError(v)) return 16;
      if (typeof v === "number") return 1;
      if (typeof v === "string") return 2;
      return 4;
    }
    case "NA":
      return new CalcError("#N/A");
    case "ERROR.TYPE": {
      const v = scalarOf(args[0]);
      if (!isError(v)) return new CalcError("#N/A");
      const map: Record<string, number> = {
        "#NULL!": 1,
        "#DIV/0!": 2,
        "#VALUE!": 3,
        "#REF!": 4,
        "#NAME?": 5,
        "#NUM!": 6,
        "#N/A": 7
      };
      return map[v.code] ?? new CalcError("#N/A");
    }
    case "TRUE":
      return true;
    case "FALSE":
      return false;
    case "AND": {
      const err = firstError();
      if (err) return err;
      const list = values();
      return list.length > 0 && list.every((v) => asBool(v) === true);
    }
    case "OR": {
      const err = firstError();
      if (err) return err;
      return values().some((v) => asBool(v) === true);
    }
    case "XOR": {
      const err = firstError();
      if (err) return err;
      return values().filter((v) => asBool(v) === true).length % 2 === 1;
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
    case "IFS": {
      if (args.length < 2 || args.length % 2 !== 0) return new CalcError("#VALUE!");
      for (let i = 0; i < args.length; i += 2) {
        const cond = asBool(args[i]!);
        if (isError(cond)) return cond;
        if (cond) return args[i + 1]!;
      }
      return new CalcError("#N/A");
    }
    case "SWITCH": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const target = scalarOf(args[0]!);
      let i = 1;
      while (i + 1 < args.length) {
        if (compareValues(target, scalarOf(args[i]!), "=") === true) return args[i + 1]!;
        i += 2;
      }
      return i < args.length ? args[i]! : new CalcError("#N/A");
    }
    case "LEN": {
      const text = textArg(0);
      return isError(text) ? text : (text as string).length;
    }
    case "UPPER": {
      const text = textArg(0);
      return isError(text) ? text : (text as string).toUpperCase();
    }
    case "LOWER": {
      const text = textArg(0);
      return isError(text) ? text : (text as string).toLowerCase();
    }
    case "PROPER": {
      const text = textArg(0);
      if (isError(text)) return text;
      return (text as string).replace(/[A-Za-z]+(?:'[A-Za-z]+)?/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
    }
    case "TRIM": {
      const text = textArg(0);
      return isError(text) ? text : (text as string).trim().replace(/ +/g, " ");
    }
    case "CLEAN": {
      const text = textArg(0);
      return isError(text) ? text : (text as string).replace(/[\x00-\x1F]/g, "");
    }
    case "LEFT":
    case "RIGHT": {
      const text = textArg(0);
      if (isError(text)) return text;
      const countNum = numArg(1, 1);
      if (isError(countNum)) return countNum;
      const count = Math.trunc(countNum as number);
      if (count < 0) return new CalcError("#VALUE!");
      const s = text as string;
      return name === "LEFT" ? s.slice(0, count) : count === 0 ? "" : s.slice(-count);
    }
    case "MID": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const text = textArg(0);
      if (isError(text)) return text;
      const startNum = numArg(1);
      const countNum = numArg(2);
      if (isError(startNum)) return startNum;
      if (isError(countNum)) return countNum;
      const start = Math.trunc(startNum as number);
      const count = Math.trunc(countNum as number);
      if (start < 1 || count < 0) return new CalcError("#VALUE!");
      return (text as string).slice(start - 1, start - 1 + count);
    }
    case "FIND":
    case "SEARCH": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const needle = textArg(0);
      const haystack = textArg(1);
      if (isError(needle)) return needle;
      if (isError(haystack)) return haystack;
      let start = 1;
      if (args.length >= 3) {
        const s = numArg(2);
        if (isError(s)) return s;
        start = Math.trunc(s as number);
      }
      const h = haystack as string;
      if (start < 1 || start > h.length + 1) return new CalcError("#VALUE!");
      const n = needle as string;
      const found = name === "FIND" ? h.indexOf(n, start - 1) : h.toLowerCase().indexOf(n.toLowerCase(), start - 1);
      return found >= 0 ? found + 1 : new CalcError("#VALUE!");
    }
    case "SUBSTITUTE": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const text = textArg(0);
      const oldText = textArg(1);
      const newText = textArg(2);
      if (isError(text)) return text;
      if (isError(oldText)) return oldText;
      if (isError(newText)) return newText;
      const source = text as string;
      const search = oldText as string;
      if (search === "") return source;
      if (args.length < 4) return source.split(search).join(newText as string);
      const instanceNum = numArg(3);
      if (isError(instanceNum)) return instanceNum;
      const instance = Math.trunc(instanceNum as number);
      if (instance < 1) return new CalcError("#VALUE!");
      let from = 0;
      let count = 0;
      let foundAt = -1;
      for (;;) {
        const at = source.indexOf(search, from);
        if (at < 0) break;
        count++;
        if (count === instance) {
          foundAt = at;
          break;
        }
        from = at + search.length;
      }
      if (foundAt < 0) return source;
      return source.slice(0, foundAt) + (newText as string) + source.slice(foundAt + search.length);
    }
    case "REPLACE": {
      if (args.length < 4) return new CalcError("#VALUE!");
      const text = textArg(0);
      const startNum = numArg(1);
      const countNum = numArg(2);
      const newText = textArg(3);
      if (isError(text)) return text;
      if (isError(startNum)) return startNum;
      if (isError(countNum)) return countNum;
      if (isError(newText)) return newText;
      const start = Math.trunc(startNum as number);
      const count = Math.trunc(countNum as number);
      if (start < 1 || count < 0) return new CalcError("#VALUE!");
      const s = text as string;
      return s.slice(0, start - 1) + (newText as string) + s.slice(start - 1 + count);
    }
    case "REPT": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const text = textArg(0);
      if (isError(text)) return text;
      const countNum = numArg(1);
      if (isError(countNum)) return countNum;
      const count = Math.trunc(countNum as number);
      if (count < 0 || (text as string).length * count > 32767) return new CalcError("#VALUE!");
      return (text as string).repeat(count);
    }
    case "EXACT": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const a = textArg(0);
      const b = textArg(1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return a === b;
    }
    case "CHAR": {
      const n = numArg(0);
      if (isError(n)) return n;
      const code = Math.trunc(n as number);
      if (code < 1 || code > 255) return new CalcError("#VALUE!");
      return String.fromCharCode(code);
    }
    case "CODE": {
      const text = textArg(0);
      if (isError(text)) return text;
      return (text as string).length ? (text as string).charCodeAt(0) : new CalcError("#VALUE!");
    }
    case "TEXT": {
      if (args.length < 2) return new CalcError("#VALUE!");
      const format = textArg(1);
      if (isError(format)) return format;
      return formatWithPattern(scalarOf(args[0]), format as string);
    }
    case "VALUE": {
      const text = textArg(0);
      if (isError(text)) return text;
      const cleaned = (text as string).trim().replace(/[,\s$€£¥₹]/g, "");
      if (cleaned === "") return new CalcError("#VALUE!");
      const percent = cleaned.endsWith("%");
      const numericText = percent ? cleaned.slice(0, -1) : cleaned;
      const n = Number(numericText);
      if (!Number.isFinite(n)) return new CalcError("#VALUE!");
      return percent ? n / 100 : n;
    }
    case "TEXTJOIN": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const delimiter = textArg(0);
      if (isError(delimiter)) return delimiter;
      const ignoreEmpty = asBool(args[1]!);
      if (isError(ignoreEmpty)) return ignoreEmpty;
      const rest = args.slice(2).flatMap((arg) => flatten(arg)).map((v) => asText(v));
      return rest.filter((part) => !(ignoreEmpty && part === "")).join(delimiter as string);
    }
    case "CONCAT":
    case "CONCATENATE":
      return values().map(asText).join("");
    case "DATE": {
      if (args.length < 3) return new CalcError("#VALUE!");
      const yNum = numArg(0);
      const mNum = numArg(1);
      const dNum = numArg(2);
      if (isError(yNum)) return yNum;
      if (isError(mNum)) return mNum;
      if (isError(dNum)) return dNum;
      let year = Math.trunc(yNum as number);
      if (year >= 0 && year < 1900) year += 1900;
      const date = new Date(Date.UTC(year, Math.trunc(mNum as number) - 1, Math.trunc(dNum as number)));
      return excelSerialFromDate(date);
    }
    case "DATEVALUE": {
      const text = textArg(0);
      if (isError(text)) return text;
      const date = scalarToDate(text as string);
      return date ? excelSerialFromDate(date) : new CalcError("#VALUE!");
    }
    case "YEAR":
    case "MONTH":
    case "DAY":
    case "WEEKDAY": {
      if (args.length < 1) return new CalcError("#VALUE!");
      const date = scalarToDate(scalarOf(args[0]!));
      if (!date) return new CalcError("#VALUE!");
      if (name === "YEAR") return date.getUTCFullYear();
      if (name === "MONTH") return date.getUTCMonth() + 1;
      if (name === "DAY") return date.getUTCDate();
      let returnType = 1;
      if (args.length >= 2) {
        const rt = numArg(1, 1);
        if (isError(rt)) return rt;
        returnType = Math.trunc(rt as number);
      }
      const jsDay = date.getUTCDay();
      if (returnType === 2) return ((jsDay + 6) % 7) + 1;
      if (returnType === 3) return (jsDay + 6) % 7;
      return jsDay + 1;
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
  if (raw.length > MAX_FORMULA_LENGTH + 1) return new CalcError("#VALUE!");
  if (stack.size >= MAX_CELL_RECURSION_DEPTH) return new CalcError("#VALUE!");
  stack.add(key);
  try {
    const tokens = tokenize(raw.slice(1));
    if (tokens.length - 1 > MAX_FORMULA_TOKENS) return new CalcError("#VALUE!");
    const parser = new FormulaParser(tokens, sheet, stack, row, col);
    let value = parser.parse();
    if (isRange(value)) value = value.values[0] ?? "";
    if (isLambdaValue(value)) return new CalcError("#CALC!");
    if (cfIsOmitted(value as CfEvalValue)) return "";
    return value as Scalar;
  } catch {
    return new CalcError("#VALUE!");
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
