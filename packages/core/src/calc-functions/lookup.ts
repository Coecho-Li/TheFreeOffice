/**
 * Lookup and reference functions (VLOOKUP/HLOOKUP/LOOKUP/INDEX/MATCH/
 * XLOOKUP/XMATCH/CHOOSE/OFFSET/INDIRECT/ADDRESS/ROW/COLUMN/SORT/FILTER/
 * UNIQUE/HSTACK/VSTACK/TEXTSPLIT...).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import { mean, median, modeSingle, stddev, variance } from "./stats-core.ts";
import type { EvalValue, FunctionContext, RangeValue, Scalar } from "./types.ts";
import {
  arg,
  argCountError,
  asBool,
  asNumber,
  asRangeValue,
  asText,
  compareValues,
  flatten,
  formatNumeric,
  hasWildcard,
  isError,
  isOmitted,
  isRange,
  lookupEqual,
  makeRange,
  matrixFromRange,
  numArg,
  orderCompare,
  rangeFromMatrix,
  scalarArg,
  scalarOf,
  textArg
} from "./values.ts";

function cellAt(ctx: FunctionContext, row: number, col: number): Scalar {
  if (row < 0 || col < 0) return new CalcError("#REF!");
  if (ctx.sheet && (row >= ctx.sheet.rows || col >= ctx.sheet.cols)) return new CalcError("#REF!");
  if (ctx.evaluateCell) return ctx.evaluateCell(row, col);
  if (!ctx.sheet) return new CalcError("#REF!");
  const raw = ctx.sheet.cells[`${row},${col}`] ?? "";
  if (raw === "") return "";
  if (raw.toUpperCase() === "TRUE") return true;
  if (raw.toUpperCase() === "FALSE") return false;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function rangeFromCoords(ctx: FunctionContext, row0: number, col0: number, rows: number, cols: number): RangeValue | CalcError {
  if (!ctx.sheet) return new CalcError("#REF!");
  if (rows < 1 || cols < 1) return new CalcError("#REF!");
  if (row0 < 0 || col0 < 0 || row0 + rows > ctx.sheet.rows || col0 + cols > ctx.sheet.cols) return new CalcError("#REF!");
  const values: Scalar[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) values.push(cellAt(ctx, row0 + r, col0 + c));
  }
  return makeRange(values, rows, cols, { row0, col0, isRef: true });
}

function requireRef(ctx: FunctionContext, index: number): RangeValue | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return new CalcError("#VALUE!");
  if (isRange(v) && v.isRef) return v;
  return new CalcError("#VALUE!");
}

function colIndexFromLetters(letters: string): number {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col - 1;
}

function lettersFromCol(col: number): string {
  let n = Math.max(0, Math.trunc(col));
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function parseA1Range(text: string): { row0: number; col0: number; row1: number; col1: number } | null {
  const m = /^\$?([A-Za-z]{1,4})\$?(\d+)(?::\$?([A-Za-z]{1,4})\$?(\d+))?$/.exec(text.trim());
  if (!m) return null;
  const c0 = colIndexFromLetters(m[1]!);
  const r0 = Number(m[2]) - 1;
  const c1 = m[3] ? colIndexFromLetters(m[3]) : c0;
  const r1 = m[4] ? Number(m[4]) - 1 : r0;
  if (!Number.isFinite(r0) || !Number.isFinite(r1) || r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return null;
  return { row0: Math.min(r0, r1), col0: Math.min(c0, c1), row1: Math.max(r0, r1), col1: Math.max(c0, c1) };
}

function parseR1C1Range(text: string, curRow: number, curCol: number): { row0: number; col0: number; row1: number; col1: number } | null {
  const one = (s: string): { row: number; col: number } | null => {
    const m = /^R(?:\[(-?\d+)\]|(\d+))?C(?:\[(-?\d+)\]|(\d+))?$/i.exec(s.trim());
    if (!m) return null;
    let row: number;
    if (m[1] !== undefined) row = curRow + Number(m[1]);
    else if (m[2] !== undefined) row = Number(m[2]) - 1;
    else row = curRow;
    let col: number;
    if (m[3] !== undefined) col = curCol + Number(m[3]);
    else if (m[4] !== undefined) col = Number(m[4]) - 1;
    else col = curCol;
    return { row, col };
  };
  const parts = text.split(":");
  const a = one(parts[0] ?? "");
  const b = parts[1] ? one(parts[1]) : a;
  if (!a || !b) return null;
  return { row0: Math.min(a.row, b.row), col0: Math.min(a.col, b.col), row1: Math.max(a.row, b.row), col1: Math.max(a.col, b.col) };
}

function vectorValues(v: RangeValue): Scalar[] {
  return v.values;
}

function matchIndex(lookup: Scalar, range: RangeValue, matchMode: number): number {
  // XMATCH match modes: 0 exact, -1 exact or next smaller, 1 exact or next larger, 2 wildcard.
  if (isError(lookup)) return -1;
  const values = range.values;
  if (matchMode === 2 || matchMode === 0 || matchMode === -1 || matchMode === 1) {
    for (let i = 0; i < values.length; i++) {
      const cand = values[i]!;
      if (isError(cand)) continue;
      const equal = matchMode === 2 ? lookupEqual(cand, lookup, true) : orderCompare(cand, lookup) === 0;
      if (equal) return i;
    }
  }
  if (matchMode === -1 || matchMode === 1) {
    let best = -1;
    let bestCmp = 0;
    for (let i = 0; i < values.length; i++) {
      const cand = values[i]!;
      const cmp = orderCompare(cand, lookup);
      if (cmp === null) continue;
      if (matchMode === -1 && cmp < 0) {
        if (best < 0 || cmp > bestCmp) {
          best = i;
          bestCmp = cmp;
        }
      } else if (matchMode === 1 && cmp > 0) {
        if (best < 0 || cmp < bestCmp) {
          best = i;
          bestCmp = cmp;
        }
      }
    }
    return best;
  }
  return -1;
}

function exactMatchIndex(lookup: Scalar, range: RangeValue, allowWildcard = false): number {
  for (let i = 0; i < range.values.length; i++) {
    if (lookupEqual(range.values[i]!, lookup, allowWildcard)) return i;
  }
  return -1;
}

function approximateMatchIndex(lookup: Scalar, range: RangeValue, ascending: boolean): number {
  let best = -1;
  for (let i = 0; i < range.values.length; i++) {
    const cmp = orderCompare(range.values[i]!, lookup);
    if (cmp === null) continue;
    if (ascending) {
      if (cmp <= 0) best = i;
      else break;
    } else {
      if (cmp >= 0) best = i;
      else break;
    }
  }
  if (best < 0) {
    // Unsorted data: fall back to a scan for the closest candidate.
    for (let i = 0; i < range.values.length; i++) {
      const cmp = orderCompare(range.values[i]!, lookup);
      if (cmp === null) continue;
      if (ascending ? cmp <= 0 : cmp >= 0) {
        if (best < 0 || (ascending ? orderCompare(range.values[i]!, range.values[best]!)! > 0 : orderCompare(range.values[i]!, range.values[best]!)! < 0)) best = i;
      }
    }
  }
  return best;
}

function lookupVectorValues(v: EvalValue): Scalar[] {
  return asRangeValue(v).values;
}

function lookupResult(lookup: Scalar, result: RangeValue, index: number, orientation: "row" | "col"): EvalValue {
  if (index < 0) return new CalcError("#N/A");
  if (orientation === "col") {
    if (result.cols === 1) return result.values[index] ?? "";
    if (result.rows === 1) return result.values[index] ?? "";
    // Return the matched row as a 1 x cols array.
    const start = index * result.cols;
    return makeRange(result.values.slice(start, start + result.cols), 1, result.cols);
  }
  if (result.rows === 1) return result.values[index] ?? "";
  if (result.cols === 1) return result.values[index] ?? "";
  const values: Scalar[] = [];
  for (let r = 0; r < result.rows; r++) values.push(result.values[r * result.cols + index] ?? "");
  return makeRange(values, result.rows, 1);
}

function sortRange(rv: RangeValue, indices: number[]): RangeValue {
  const rows = indices.length;
  const cols = rv.cols;
  const values: Scalar[] = [];
  for (const idx of indices) {
    for (let c = 0; c < cols; c++) values.push(rv.values[idx * rv.cols + c] ?? "");
  }
  const out = makeRange(values, rows, cols);
  if (rv.isRef) {
    out.isRef = true;
    out.row0 = rv.row0;
    out.col0 = rv.col0;
  }
  return out;
}

function compareSortCells(a: Scalar, b: Scalar, descending: boolean): number {
  if (isError(a) && isError(b)) return a.code.localeCompare(b.code);
  if (isError(a)) return 1;
  if (isError(b)) return -1;
  if (a === "" && b !== "") return 1;
  if (b === "" && a !== "") return -1;
  const cmp = orderCompare(a, b);
  const r = cmp === null ? 0 : cmp;
  return descending ? -r : r;
}

function wildcardTextToRegex(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length) {
      out += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$", "i");
}

// ---------------------------------------------------------------------------
// Shared helpers for GROUPBY / PIVOTBY (derived from LibreOffice Calc
// sc/source/core/tool/{GroupingFunction,GroupByFunction,PivotByFunction}.cxx,
// MPL-2.0; see README.md for attribution).
// ---------------------------------------------------------------------------

type GroupKeyClass = 0 | 1 | 2 | 3 | 4; // number < text < logical < error < empty

function groupCellClass(value: Scalar | undefined): GroupKeyClass {
  if (value === undefined) return 4;
  if (isError(value)) return 3;
  if (typeof value === "number") return 0;
  if (typeof value === "boolean") return 2;
  if (value === "") return 4;
  return 1;
}

function groupKeyCanonical(value: Scalar | undefined): string {
  switch (groupCellClass(value)) {
    case 0:
      return `n:${String(value as number)}`;
    case 1:
      return `t:${String(value).toLowerCase()}`;
    case 2:
      return `l:${value ? 1 : 0}`;
    case 3:
      return `e:${(value as CalcError).code}`;
    default:
      return "z:";
  }
}

function compareGroupCells(a: Scalar | undefined, b: Scalar | undefined): number {
  const ca = groupCellClass(a);
  const cb = groupCellClass(b);
  if (ca !== cb) return ca - cb;
  switch (ca) {
    case 0: {
      const x = a as number;
      const y = b as number;
      return x < y ? -1 : x > y ? 1 : 0;
    }
    case 1: {
      const x = String(a).toLowerCase();
      const y = String(b).toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    }
    case 2: {
      const x = a ? 1 : 0;
      const y = b ? 1 : 0;
      return x - y;
    }
    case 3: {
      const x = (a as CalcError).code;
      const y = (b as CalcError).code;
      return x < y ? -1 : x > y ? 1 : 0;
    }
    default:
      return 0;
  }
}

/** Compare two cells for an output sort; empty cells always sort last, as in Calc. */
function compareGroupCellsForSort(a: Scalar | undefined, b: Scalar | undefined, ascending: boolean): number {
  const ea = groupCellClass(a) === 4;
  const eb = groupCellClass(b) === 4;
  if (ea || eb) {
    if (ea === eb) return 0;
    return ea ? 1 : -1;
  }
  const result = compareGroupCells(a, b);
  return ascending ? result : -result;
}

interface GroupNode {
  level: number;
  parent: number;
  children: number[];
  rows: number[];
}

function buildGroupNodes(
  selectedRows: number[],
  keyCols: number,
  keyAt: (row: number, col: number) => Scalar
): GroupNode[] {
  const nodes: GroupNode[] = [{ level: 0, parent: -1, children: [], rows: [...selectedRows] }];
  if (keyCols <= 0) return nodes;
  const lookups: Array<Map<string, number> | undefined> = [new Map()];
  for (const row of selectedRows) {
    let nodeIndex = 0;
    for (let col = 0; col < keyCols; col++) {
      const lookup = lookups[nodeIndex]!;
      const key = groupKeyCanonical(keyAt(row, col));
      let child = lookup.get(key);
      if (child === undefined) {
        child = nodes.length;
        nodes.push({ level: col + 1, parent: nodeIndex, children: [], rows: [] });
        nodes[nodeIndex]!.children.push(child);
        lookup.set(key, child);
        if (col + 1 < keyCols) lookups[child] = new Map();
      }
      nodes[child]!.rows.push(row);
      nodeIndex = child;
    }
  }
  return nodes;
}

/** First input row of each key level fixed by a group node (root gives none). */
function groupNodeKeyRows(nodes: GroupNode[], nodeIndex: number): number[] {
  const node = nodes[nodeIndex]!;
  const rows = new Array<number>(node.level);
  for (let current = nodeIndex; nodes[current]!.level > 0; current = nodes[current]!.parent) {
    const cur = nodes[current]!;
    rows[cur.level - 1] = cur.rows[0] ?? -1;
  }
  return rows;
}

interface GroupSortEntry {
  /** Zero-based result column: key columns followed by value result columns. */
  column: number;
  ascending: boolean;
}

interface GroupSortOrder {
  entries: GroupSortEntry[];
  keyAscending: boolean[];
  valueSort?: { column: number; ascending: boolean };
}

function parseGroupSortOrder(
  raw: EvalValue | undefined,
  keyCols: number,
  resultCols: number
): GroupSortOrder | CalcError {
  const order: GroupSortOrder = { entries: [], keyAscending: new Array<boolean>(keyCols).fill(true) };
  if (raw === undefined || isOmitted(raw)) return order;
  if (isError(raw)) return raw;
  let entries: Scalar[];
  if (isRange(raw)) {
    if (raw.rows !== 1 && raw.cols !== 1) return new CalcError("#VALUE!");
    entries = raw.values;
  } else {
    entries = [raw];
  }
  if (entries.length === 0) return new CalcError("#VALUE!");
  const used = new Set<number>();
  const maxColumn = keyCols + resultCols;
  for (const entry of entries) {
    if (isError(entry)) return entry;
    if (typeof entry !== "number" || !Number.isFinite(entry) || !Number.isInteger(entry)) {
      return new CalcError("#VALUE!");
    }
    const column = Math.abs(entry);
    if (column < 1 || column > maxColumn) return new CalcError("#VALUE!");
    const index = column - 1;
    if (used.has(index)) return new CalcError("#VALUE!");
    if (entries.length > 1 && index >= keyCols) return new CalcError("#VALUE!");
    used.add(index);
    const ascending = entry > 0;
    order.entries.push({ column: index, ascending });
    if (index < keyCols) order.keyAscending[index] = ascending;
    else order.valueSort = { column: index - keyCols, ascending };
  }
  return order;
}

function optionalGroupIntArg(ctx: FunctionContext, index: number): number | undefined | CalcError {
  const value = arg(ctx, index);
  if (value === undefined) return undefined;
  if (isError(value)) return value;
  const n = asNumber(value);
  return isError(n) ? n : Math.trunc(n);
}

function selectGroupRows(
  filter: EvalValue | undefined,
  rowCount: number,
  hasHeaderRow: boolean
): number[] | CalcError {
  const selected: number[] = [];
  const firstRow = hasHeaderRow ? 1 : 0;
  if (filter === undefined) {
    for (let row = firstRow; row < rowCount; row++) selected.push(row);
  } else {
    if (isError(filter)) return filter;
    if (!isRange(filter)) return new CalcError("#VALUE!");
    if (filter.cols !== 1 || filter.rows !== rowCount) return new CalcError("#VALUE!");
    for (let row = firstRow; row < rowCount; row++) {
      const value = filter.values[row] ?? "";
      const cls = groupCellClass(value);
      if (cls === 1 || cls === 3) return new CalcError("#VALUE!"); // text or error in filter
      if (cls === 4) continue;
      if (typeof value === "boolean") {
        if (value) selected.push(row);
      } else if (typeof value === "number") {
        if (value !== 0) selected.push(row);
      } else {
        return new CalcError("#VALUE!");
      }
    }
  }
  if (selected.length === 0) return new CalcError("#VALUE!");
  return selected;
}

function startsWithGroupHeaderRow(values: RangeValue): boolean {
  if (values.rows < 2 || values.cols < 1) return false;
  return groupCellClass(values.values[0]) === 1 && groupCellClass(values.values[values.cols]) === 0;
}

function intersectSortedRows(a: number[], b: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i]!;
    const y = b[j]!;
    if (x === y) {
      out.push(x);
      i++;
      j++;
    } else if (x < y) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

type GroupAggregateKind =
  | "SUM"
  | "AVERAGE"
  | "COUNT"
  | "COUNTA"
  | "MAX"
  | "MIN"
  | "PRODUCT"
  | "STDEV.S"
  | "STDEV.P"
  | "VAR.S"
  | "VAR.P"
  | "MEDIAN"
  | "MODE.SNGL"
  | "PERCENTOF"
  | "ARRAYTOTEXT"
  | "CONCAT";

function parseGroupFunction(raw: EvalValue | undefined): GroupAggregateKind | CalcError {
  if (raw === undefined || isOmitted(raw)) return new CalcError("#VALUE!");
  if (isError(raw)) return raw;
  let value: Scalar;
  if (isRange(raw)) {
    if (raw.values.length !== 1) return new CalcError("#VALUE!");
    value = raw.values[0] ?? "";
  } else {
    value = raw;
  }
  if (isError(value)) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) return new CalcError("#VALUE!");
    // Public Excel GROUPBY documentation describes `function` as an eta-reduced
    // lambda/function name (SUM, AVERAGE, PERCENTOF, ...), not as a number. The
    // 1..19 function_num range belongs to AGGREGATE. As a compatibility extension
    // we accept 1..13 using the numbering listed in the task checklist; 14..19
    // have no documented single-column GROUPBY aggregate and are rejected.
    switch (value) {
      case 1:
        return "SUM";
      case 2:
        return "AVERAGE";
      case 3:
        return "COUNT";
      case 4:
        return "COUNTA";
      case 5:
        return "MAX";
      case 6:
        return "MIN";
      case 7:
        return "PRODUCT";
      case 8:
        return "STDEV.S";
      case 9:
        return "STDEV.P";
      case 10:
        return "VAR.S";
      case 11:
        return "VAR.P";
      case 12:
        return "MEDIAN";
      case 13:
        return "MODE.SNGL";
      default:
        return new CalcError("#VALUE!");
    }
  }
  if (typeof value === "boolean") return new CalcError("#VALUE!");
  switch (String(value).trim().toUpperCase()) {
    case "SUM":
      return "SUM";
    case "AVERAGE":
    case "AVG":
      return "AVERAGE";
    case "COUNT":
      return "COUNT";
    case "COUNTA":
      return "COUNTA";
    case "MAX":
      return "MAX";
    case "MIN":
      return "MIN";
    case "PRODUCT":
      return "PRODUCT";
    case "STDEV.S":
    case "STDEV":
      return "STDEV.S";
    case "STDEV.P":
    case "STDEVP":
      return "STDEV.P";
    case "VAR.S":
    case "VAR":
      return "VAR.S";
    case "VAR.P":
    case "VARP":
      return "VAR.P";
    case "MEDIAN":
      return "MEDIAN";
    case "MODE.SNGL":
    case "MODE":
      return "MODE.SNGL";
    case "PERCENTOF":
      return "PERCENTOF";
    case "ARRAYTOTEXT":
      return "ARRAYTOTEXT";
    case "CONCAT":
      return "CONCAT";
    default:
      return new CalcError("#VALUE!");
  }
}

function aggregateGroupValues(kind: GroupAggregateKind, values: Scalar[], allValues?: Scalar[]): Scalar {
  for (const value of values) if (isError(value)) return value;
  if (allValues) for (const value of allValues) if (isError(value)) return value;

  const nums: number[] = [];
  let nonEmpty = 0;
  for (const value of values) {
    if (value === "") continue;
    nonEmpty++;
    if (typeof value === "number" && Number.isFinite(value)) nums.push(value);
  }
  switch (kind) {
    case "SUM": {
      let total = 0;
      for (const n of nums) total += n;
      return total;
    }
    case "AVERAGE":
      return nums.length ? mean(nums) : new CalcError("#DIV/0!");
    case "COUNT":
      return nums.length;
    case "COUNTA":
      return nonEmpty;
    case "MAX":
      return nums.length ? Math.max(...nums) : 0;
    case "MIN":
      return nums.length ? Math.min(...nums) : 0;
    case "PRODUCT": {
      if (!nums.length) return 0;
      let product = 1;
      for (const n of nums) product *= n;
      return product;
    }
    case "STDEV.S":
      return nums.length >= 2 ? stddev(nums, true) : new CalcError("#DIV/0!");
    case "STDEV.P":
      return nums.length >= 1 ? stddev(nums, false) : new CalcError("#DIV/0!");
    case "VAR.S":
      return nums.length >= 2 ? variance(nums, true) : new CalcError("#DIV/0!");
    case "VAR.P":
      return nums.length >= 1 ? variance(nums, false) : new CalcError("#DIV/0!");
    case "MEDIAN": {
      const m = median(nums);
      return Number.isNaN(m) ? new CalcError("#NUM!") : m;
    }
    case "MODE.SNGL": {
      const m = modeSingle(nums);
      return m === null ? new CalcError("#N/A") : m;
    }
    case "PERCENTOF": {
      if (!allValues) return new CalcError("#VALUE!");
      let subset = 0;
      for (const n of nums) subset += n;
      let total = 0;
      for (const value of allValues) {
        if (typeof value === "number" && Number.isFinite(value)) total += value;
      }
      return total === 0 ? new CalcError("#DIV/0!") : subset / total;
    }
    case "ARRAYTOTEXT":
      return values
        .filter((value) => value !== "")
        .map((value) => asText(value))
        .join(", ");
    case "CONCAT":
      return values.map((value) => asText(value)).join("");
    default:
      return new CalcError("#VALUE!");
  }
}

interface GroupTotalsLayout {
  grandTotal: boolean;
  totalsAtTop: boolean;
  subtotalLevels: number;
}

function resolveGroupTotals(
  rawDepth: number | undefined,
  keyCols: number,
  subtotalsAllowed: boolean
): GroupTotalsLayout | CalcError {
  const depthValue = rawDepth ?? 1;
  const depth = Math.abs(depthValue);
  const maxDepth = subtotalsAllowed ? Math.max(keyCols, 1) : 1;
  if (depth > maxDepth) return new CalcError("#VALUE!");
  return {
    grandTotal: depth > 0,
    totalsAtTop: depthValue < 0,
    subtotalLevels: depth > 1 ? depth - 1 : 0
  };
}

function listGroupNodes(nodes: GroupNode[], totals: GroupTotalsLayout): number[] {
  if (nodes.length === 1) return [0];
  const output: number[] = [];
  if (totals.grandTotal && totals.totalsAtTop) output.push(0);
  const appendGroup = (nodeIndex: number): void => {
    const node = nodes[nodeIndex]!;
    if (node.children.length === 0) {
      output.push(nodeIndex);
      return;
    }
    const isSubtotal = node.level <= totals.subtotalLevels;
    if (isSubtotal && totals.totalsAtTop) output.push(nodeIndex);
    for (const child of node.children) appendGroup(child);
    if (isSubtotal && !totals.totalsAtTop) output.push(nodeIndex);
  };
  for (const child of nodes[0]!.children) appendGroup(child);
  if (totals.grandTotal && !totals.totalsAtTop) output.push(0);
  return output;
}

function groupHeaderSpec(
  ctx: FunctionContext,
  index: number,
  values: RangeValue,
  defaultShowWhenMultiKey: boolean | null,
  multiKey: boolean
): { hasHeaderRow: boolean; showHeaders: boolean } | CalcError {
  const raw = optionalGroupIntArg(ctx, index);
  if (isError(raw)) return raw;
  if (raw === undefined) {
    const hasHeaderRow = startsWithGroupHeaderRow(values);
    const showHeaders = defaultShowWhenMultiKey === null ? false : hasHeaderRow && multiKey;
    return { hasHeaderRow, showHeaders };
  }
  if (raw < 0 || raw > 3) return new CalcError("#VALUE!");
  return { hasHeaderRow: raw === 1 || raw === 3, showHeaders: raw >= 2 };
}

function toGroupRange(value: EvalValue | undefined): RangeValue | undefined {
  if (value === undefined || isOmitted(value)) return undefined;
  if (isRange(value)) return value;
  return { kind: "range", values: [value as Scalar], rows: 1, cols: 1, isRef: false };
}

registerFunctions([
  {
    name: "VLOOKUP",
    category: "lookup",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const table = asRangeValue(arg(ctx, 1));
      const colRaw = numArg(ctx, 2);
      if (isError(colRaw)) return colRaw;
      const colIndex = Math.trunc(colRaw);
      if (colIndex < 1 || colIndex > table.cols) return new CalcError("#REF!");
      let approximate = true;
      if (arg(ctx, 3) !== undefined) {
        const flag = asBool(arg(ctx, 3));
        if (isError(flag)) return flag;
        approximate = flag as boolean;
      }
      if (table.rows === 0 || table.cols === 0) return new CalcError("#N/A");
      const firstCol = makeRange(
        Array.from({ length: table.rows }, (_, r) => table.values[r * table.cols] ?? ""),
        table.rows,
        1
      );
      const idx = approximate ? approximateMatchIndex(lookup, firstCol, true) : exactMatchIndex(lookup, firstCol, true);
      if (idx < 0) return new CalcError("#N/A");
      return table.values[idx * table.cols + (colIndex - 1)] ?? "";
    }
  },
  {
    name: "HLOOKUP",
    category: "lookup",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const table = asRangeValue(arg(ctx, 1));
      const rowRaw = numArg(ctx, 2);
      if (isError(rowRaw)) return rowRaw;
      const rowIndex = Math.trunc(rowRaw);
      if (rowIndex < 1 || rowIndex > table.rows) return new CalcError("#REF!");
      let approximate = true;
      if (arg(ctx, 3) !== undefined) {
        const flag = asBool(arg(ctx, 3));
        if (isError(flag)) return flag;
        approximate = flag as boolean;
      }
      if (table.rows === 0 || table.cols === 0) return new CalcError("#N/A");
      const firstRow = makeRange(table.values.slice(0, table.cols), 1, table.cols);
      const idx = approximate ? approximateMatchIndex(lookup, firstRow, true) : exactMatchIndex(lookup, firstRow, true);
      if (idx < 0) return new CalcError("#N/A");
      return table.values[(rowIndex - 1) * table.cols + idx] ?? "";
    }
  },
  {
    name: "LOOKUP",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const lookupRange = asRangeValue(arg(ctx, 1));
      let lookupVec = lookupRange;
      let resultVec: RangeValue;
      if (arg(ctx, 2) !== undefined) {
        resultVec = asRangeValue(arg(ctx, 2));
      } else if (lookupRange.rows > 1 && lookupRange.cols > 1) {
        // Vector form: search first row or column depending on dimensions.
        if (lookupRange.cols > lookupRange.rows) {
          lookupVec = makeRange(lookupRange.values.slice(0, lookupRange.cols), 1, lookupRange.cols);
          resultVec = makeRange(lookupRange.values.slice((lookupRange.rows - 1) * lookupRange.cols), 1, lookupRange.cols);
        } else {
          lookupVec = makeRange(
            Array.from({ length: lookupRange.rows }, (_, r) => lookupRange.values[r * lookupRange.cols] ?? ""),
            lookupRange.rows,
            1
          );
          resultVec = makeRange(
            Array.from({ length: lookupRange.rows }, (_, r) => lookupRange.values[r * lookupRange.cols + lookupRange.cols - 1] ?? ""),
            lookupRange.rows,
            1
          );
        }
      } else {
        resultVec = lookupVec;
      }
      const idx = approximateMatchIndex(lookup, lookupVec, true);
      if (idx < 0) return new CalcError("#N/A");
      return resultVec.values[idx] ?? new CalcError("#N/A");
    }
  },
  {
    name: "INDEX",
    category: "lookup",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const array = asRangeValue(arg(ctx, 0));
      const rowRaw = numArg(ctx, 1, 0);
      if (isError(rowRaw)) return rowRaw;
      const rowArg = Math.trunc(rowRaw);
      let colArg = 0;
      let hasCol = false;
      if (arg(ctx, 2) !== undefined) {
        const colRaw = numArg(ctx, 2);
        if (isError(colRaw)) return colRaw;
        colArg = Math.trunc(colRaw);
        hasCol = true;
      }
      if (!hasCol) {
        if (array.rows === 1 && array.cols > 1) {
          colArg = rowArg;
          if (rowArg === 0) return array;
          if (rowArg < 1 || rowArg > array.cols) return new CalcError("#REF!");
          return array.values[rowArg - 1] ?? new CalcError("#REF!");
        }
        if (array.cols === 1) {
          if (rowArg === 0) return array;
          if (rowArg < 1 || rowArg > array.rows) return new CalcError("#REF!");
          return array.values[rowArg - 1] ?? new CalcError("#REF!");
        }
        colArg = 0;
      }
      if (rowArg < 0 || colArg < 0 || rowArg > array.rows || colArg > array.cols) return new CalcError("#REF!");
      if (rowArg === 0 && colArg === 0) return array;
      if (rowArg === 0) {
        if (colArg < 1 || colArg > array.cols) return new CalcError("#REF!");
        const columnValues: Scalar[] = [];
        for (let r = 0; r < array.rows; r++) columnValues.push(array.values[r * array.cols + (colArg - 1)] ?? "");
        return makeRange(columnValues, array.rows, 1);
      }
      if (colArg === 0) {
        if (rowArg < 1 || rowArg > array.rows) return new CalcError("#REF!");
        const start = (rowArg - 1) * array.cols;
        return makeRange(array.values.slice(start, start + array.cols), 1, array.cols);
      }
      if (rowArg < 1 || rowArg > array.rows) return new CalcError("#REF!");
      const value = array.values[(rowArg - 1) * array.cols + (colArg - 1)];
      return value ?? new CalcError("#REF!");
    }
  },
  {
    name: "MATCH",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const range = asRangeValue(arg(ctx, 1));
      let matchType = 1;
      if (arg(ctx, 2) !== undefined) {
        const mt = numArg(ctx, 2, 1);
        if (isError(mt)) return mt;
        matchType = Math.trunc(mt);
      }
      if (range.values.length === 0) return new CalcError("#N/A");
      if (matchType === 0) {
        const idx = exactMatchIndex(lookup, range, true);
        return idx >= 0 ? idx + 1 : new CalcError("#N/A");
      }
      const idx = approximateMatchIndex(lookup, range, matchType > 0);
      return idx >= 0 ? idx + 1 : new CalcError("#N/A");
    }
  },
  {
    name: "XLOOKUP",
    category: "lookup",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const lookupRange = asRangeValue(arg(ctx, 1));
      const returnRange = asRangeValue(arg(ctx, 2));
      let matchMode = 0;
      if (arg(ctx, 4) !== undefined) {
        const mm = numArg(ctx, 4, 0);
        if (isError(mm)) return mm;
        matchMode = Math.trunc(mm);
      }
      let searchMode = 1;
      if (arg(ctx, 5) !== undefined) {
        const sm = numArg(ctx, 5, 1);
        if (isError(sm)) return sm;
        searchMode = Math.trunc(sm);
      }
      const length = Math.min(lookupRange.values.length, returnRange.values.length);
      if (length < lookupRange.values.length && lookupRange.values.length !== returnRange.values.length && returnRange.values.length !== 1) {
        return new CalcError("#VALUE!");
      }
      const indices: number[] = [];
      if (searchMode === -1) for (let i = length - 1; i >= 0; i--) indices.push(i);
      else for (let i = 0; i < length; i++) indices.push(i);
      for (const i of indices) {
        const candidate = lookupRange.values[i] ?? "";
        const matched =
          matchMode === 2
            ? lookupEqual(candidate, lookup, true)
            : orderCompare(candidate, lookup) === 0;
        if (matched) {
          if (returnRange.values.length === 1) return returnRange.values[0] ?? "";
          if (lookupRange.cols > 1 && returnRange.rows === lookupRange.rows) {
            // Vertical lookup result row.
            const start = i * returnRange.cols;
            return makeRange(returnRange.values.slice(start, start + returnRange.cols), 1, returnRange.cols);
          }
          return returnRange.values[i] ?? "";
        }
      }
      if (matchMode === -1 || matchMode === 1) {
        const idx = matchIndex(lookup, lookupRange, matchMode);
        if (idx >= 0) {
          if (returnRange.values.length === 1) return returnRange.values[0] ?? "";
          if (lookupRange.cols > 1 && returnRange.rows === lookupRange.rows) {
            const start = idx * returnRange.cols;
            return makeRange(returnRange.values.slice(start, start + returnRange.cols), 1, returnRange.cols);
          }
          return returnRange.values[idx] ?? "";
        }
      }
      if (arg(ctx, 3) !== undefined) return arg(ctx, 3)!;
      return new CalcError("#N/A");
    }
  },
  {
    name: "XMATCH",
    category: "lookup",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      const lookup = scalarOf(arg(ctx, 0));
      if (isError(lookup)) return lookup;
      const range = asRangeValue(arg(ctx, 1));
      let matchMode = 0;
      if (arg(ctx, 2) !== undefined) {
        const mm = numArg(ctx, 2, 0);
        if (isError(mm)) return mm;
        matchMode = Math.trunc(mm);
      }
      let searchMode = 1;
      if (arg(ctx, 3) !== undefined) {
        const sm = numArg(ctx, 3, 1);
        if (isError(sm)) return sm;
        searchMode = Math.trunc(sm);
      }
      if (searchMode === -1) {
        const reversed = makeRange([...range.values].reverse(), range.rows, range.cols);
        const idx = matchIndex(lookup, reversed, matchMode);
        return idx >= 0 ? range.values.length - idx : new CalcError("#N/A");
      }
      const idx = matchIndex(lookup, range, matchMode);
      return idx >= 0 ? idx + 1 : new CalcError("#N/A");
    }
  },
  {
    name: "CHOOSE",
    category: "lookup",
    minArgs: 2,
    fn: (ctx) => {
      const idxRaw = numArg(ctx, 0);
      if (isError(idxRaw)) return idxRaw;
      const index = Math.trunc(idxRaw);
      if (index < 1 || index >= ctx.args.length) return new CalcError("#VALUE!");
      return arg(ctx, index) ?? "";
    }
  },
  {
    name: "ADDRESS",
    category: "lookup",
    minArgs: 2,
    maxArgs: 5,
    fn: (ctx) => {
      const rowRaw = numArg(ctx, 0);
      const colRaw = numArg(ctx, 1);
      if (isError(rowRaw)) return rowRaw;
      if (isError(colRaw)) return colRaw;
      const row = Math.trunc(rowRaw);
      const col = Math.trunc(colRaw);
      if (row < 1 || col < 1) return new CalcError("#VALUE!");
      const absNumRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 1) : 1;
      if (isError(absNumRaw)) return absNumRaw;
      const absNum = Math.trunc(absNumRaw);
      if (absNum < 1 || absNum > 4) return new CalcError("#VALUE!");
      const a1Raw = arg(ctx, 3) !== undefined ? asBool(arg(ctx, 3)) : true;
      if (isError(a1Raw)) return a1Raw;
      const a1 = a1Raw as boolean;
      let sheetName: string | null = null;
      if (arg(ctx, 4) !== undefined) {
        const s = scalarOf(arg(ctx, 4));
        if (isError(s)) return s;
        if (asText(s) !== "") sheetName = asText(s);
      }
      let addr: string;
      if (a1) {
        const colPart = absNum === 1 || absNum === 3 ? `$${lettersFromCol(col - 1)}` : lettersFromCol(col - 1);
        const rowPart = absNum === 1 || absNum === 2 ? `$${row}` : String(row);
        addr = `${colPart}${rowPart}`;
      } else {
        const rPart = absNum === 1 || absNum === 2 ? `R${row}` : `R[${row}]`;
        const cPart = absNum === 1 || absNum === 3 ? `C${col}` : `C[${col}]`;
        addr = `${rPart}${cPart}`;
      }
      if (sheetName !== null) {
        const needsQuote = /[^A-Za-z0-9_.]/.test(sheetName);
        const esc = sheetName.replace(/'/g, "''");
        return `${needsQuote ? `'${esc}'` : esc}!${addr}`;
      }
      return addr;
    }
  },
  {
    name: "ROW",
    category: "lookup",
    minArgs: 0,
    maxArgs: 1,
    fn: (ctx) => {
      if (arg(ctx, 0) === undefined) return (ctx.currentRow ?? 0) + 1;
      const ref = requireRef(ctx, 0);
      if (isError(ref)) return ref;
      if (ref.row0 === undefined) return new CalcError("#VALUE!");
      if (ref.rows > 1) {
        const values = Array.from({ length: ref.rows }, (_, i) => ref.row0! + i + 1);
        return makeRange(values, ref.rows, 1);
      }
      return ref.row0 + 1;
    }
  },
  {
    name: "COLUMN",
    category: "lookup",
    minArgs: 0,
    maxArgs: 1,
    fn: (ctx) => {
      if (arg(ctx, 0) === undefined) return (ctx.currentCol ?? 0) + 1;
      const ref = requireRef(ctx, 0);
      if (isError(ref)) return ref;
      if (ref.col0 === undefined) return new CalcError("#VALUE!");
      if (ref.cols > 1) {
        const values = Array.from({ length: ref.cols }, (_, i) => ref.col0! + i + 1);
        return makeRange(values, 1, ref.cols);
      }
      return ref.col0 + 1;
    }
  },
  {
    name: "ROWS",
    category: "lookup",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined || isOmitted(v)) return new CalcError("#VALUE!");
      return isRange(v) ? v.rows : 1;
    }
  },
  {
    name: "COLUMNS",
    category: "lookup",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined || isOmitted(v)) return new CalcError("#VALUE!");
      return isRange(v) ? v.cols : 1;
    }
  },
  {
    name: "AREAS",
    category: "lookup",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const ref = requireRef(ctx, 0);
      return isError(ref) ? ref : ref.areas?.length ?? 1;
    }
  },
  {
    name: "OFFSET",
    category: "lookup",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      const ref = requireRef(ctx, 0);
      if (isError(ref)) return ref;
      const rowsRaw = numArg(ctx, 1);
      const colsRaw = numArg(ctx, 2);
      if (isError(rowsRaw)) return rowsRaw;
      if (isError(colsRaw)) return colsRaw;
      const heightRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3, ref.rows) : ref.rows;
      const widthRaw = arg(ctx, 4) !== undefined ? numArg(ctx, 4, ref.cols) : ref.cols;
      if (isError(heightRaw)) return heightRaw;
      if (isError(widthRaw)) return widthRaw;
      const height = Math.trunc(heightRaw);
      const width = Math.trunc(widthRaw);
      if (height < 1 || width < 1) return new CalcError("#REF!");
      if (ref.row0 === undefined || ref.col0 === undefined) return new CalcError("#VALUE!");
      return rangeFromCoords(ctx, ref.row0 + Math.trunc(rowsRaw), ref.col0 + Math.trunc(colsRaw), height, width);
    }
  },
  {
    name: "INDIRECT",
    category: "lookup",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const textRaw = scalarArg(ctx, 0);
      if (isError(textRaw)) return textRaw;
      const text = asText(textRaw).trim();
      if (!text) return new CalcError("#REF!");
      let a1 = true;
      if (arg(ctx, 1) !== undefined) {
        const b = asBool(arg(ctx, 1));
        if (isError(b)) return b;
        a1 = b as boolean;
      }
      let target = text;
      const bang = target.lastIndexOf("!");
      if (bang >= 0) target = target.slice(bang + 1).replace(/'/g, "");
      const coords = a1 ? parseA1Range(target) : parseR1C1Range(target, ctx.currentRow ?? 0, ctx.currentCol ?? 0);
      if (!coords) return new CalcError("#REF!");
      return rangeFromCoords(ctx, coords.row0, coords.col0, coords.row1 - coords.row0 + 1, coords.col1 - coords.col0 + 1);
    }
  },
  {
    name: "SHEET",
    category: "lookup",
    minArgs: 0,
    maxArgs: 1,
    fn: (ctx) => {
      if (arg(ctx, 0) === undefined) return 1;
      const v = scalarOf(arg(ctx, 0));
      if (isError(v)) return v;
      if (typeof v === "string" && v !== "" && v !== (ctx.sheet?.name ?? "")) {
        if (v.toUpperCase() === (ctx.sheet?.name ?? "").toUpperCase()) return 1;
        return new CalcError("#N/A");
      }
      return 1;
    }
  },
  {
    name: "SHEETS",
    category: "lookup",
    minArgs: 0,
    maxArgs: 1,
    fn: () => 1
  },
  {
    name: "HYPERLINK",
    category: "lookup",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      if (arg(ctx, 1) !== undefined) return arg(ctx, 1)!;
      return arg(ctx, 0) ?? "";
    }
  },
  {
    name: "TRANSPOSE",
    category: "lookup",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const matrix = matrixFromRange(rv);
      const out: Scalar[][] = [];
      for (let c = 0; c < rv.cols; c++) {
        const row: Scalar[] = [];
        for (let r = 0; r < rv.rows; r++) row.push(matrix[r]?.[c] ?? "");
        out.push(row);
      }
      return rangeFromMatrix(out);
    }
  },
  {
    name: "SORT",
    category: "lookup",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      let sortIndex = 1;
      if (arg(ctx, 1) !== undefined) {
        const s = numArg(ctx, 1, 1);
        if (isError(s)) return s;
        sortIndex = Math.trunc(s);
      }
      let descending = false;
      if (arg(ctx, 2) !== undefined) {
        const o = numArg(ctx, 2, 1);
        if (isError(o)) return o;
        descending = Math.trunc(o) < 0;
      }
      const byColRaw = arg(ctx, 3) !== undefined ? asBool(arg(ctx, 3)) : false;
      if (isError(byColRaw)) return byColRaw;
      const byCol = byColRaw as boolean;
      if (byCol) {
        const transposed = asRangeValue(
          (() => {
            const matrix = matrixFromRange(rv);
            const out: Scalar[][] = [];
            for (let c = 0; c < rv.cols; c++) {
              const row: Scalar[] = [];
              for (let r = 0; r < rv.rows; r++) row.push(matrix[r]?.[c] ?? "");
              out.push(row);
            }
            return rangeFromMatrix(out);
          })()
        );
        if (sortIndex < 1 || sortIndex > transposed.cols) return new CalcError("#VALUE!");
        const indices = Array.from({ length: transposed.rows }, (_, i) => i);
        indices.sort((a, b) => compareSortCells(transposed.values[a * transposed.cols + sortIndex - 1] ?? "", transposed.values[b * transposed.cols + sortIndex - 1] ?? "", descending));
        const sorted = sortRange(transposed, indices);
        const matrix = matrixFromRange(sorted);
        const out: Scalar[][] = [];
        for (let c = 0; c < sorted.cols; c++) {
          const row: Scalar[] = [];
          for (let r = 0; r < sorted.rows; r++) row.push(matrix[r]?.[c] ?? "");
          out.push(row);
        }
        return rangeFromMatrix(out);
      }
      if (sortIndex < 1 || sortIndex > rv.cols) return new CalcError("#VALUE!");
      const indices = Array.from({ length: rv.rows }, (_, i) => i);
      indices.sort((a, b) => compareSortCells(rv.values[a * rv.cols + sortIndex - 1] ?? "", rv.values[b * rv.cols + sortIndex - 1] ?? "", descending));
      return sortRange(rv, indices);
    }
  },
  {
    name: "SORTBY",
    category: "lookup",
    minArgs: 2,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const levels: Array<{ key: RangeValue; descending: boolean }> = [];
      for (let i = 1; i < ctx.args.length; i += 2) {
        const key = asRangeValue(arg(ctx, i));
        let desc = false;
        if (arg(ctx, i + 1) !== undefined) {
          const o = numArg(ctx, i + 1, 1);
          if (isError(o)) return o;
          desc = Math.trunc(o) < 0;
        }
        if (key.values.length !== rv.rows && key.values.length !== rv.cols) return new CalcError("#VALUE!");
        levels.push({ key, descending: desc });
      }
      const flat = levels.every((l) => l.key.values.length === rv.rows) ;
      if (rv.rows >= rv.cols || flat) {
        const indices = Array.from({ length: rv.rows }, (_, i) => i);
        indices.sort((a, b) => {
          for (const lvl of levels) {
            const cmp = compareSortCells(lvl.key.values[a] ?? "", lvl.key.values[b] ?? "", lvl.descending);
            if (cmp !== 0) return cmp;
          }
          return 0;
        });
        return sortRange(rv, indices);
      }
      const indices = Array.from({ length: rv.cols }, (_, i) => i);
      indices.sort((a, b) => {
        for (const lvl of levels) {
          const cmp = compareSortCells(lvl.key.values[a] ?? "", lvl.key.values[b] ?? "", lvl.descending);
          if (cmp !== 0) return cmp;
        }
        return 0;
      });
      const values: Scalar[] = [];
      for (let r = 0; r < rv.rows; r++) for (const c of indices) values.push(rv.values[r * rv.cols + c] ?? "");
      return makeRange(values, rv.rows, rv.cols);
    }
  },
  {
    name: "FILTER",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const array = asRangeValue(arg(ctx, 0));
      const include = asRangeValue(arg(ctx, 1));
      const ifEmpty = arg(ctx, 2);
      if (include.values.length === array.rows) {
        const matrix = matrixFromRange(array);
        const kept: Scalar[][] = [];
        for (let r = 0; r < array.rows; r++) {
          const flag = include.values[r];
          if (isError(flag)) return flag;
          const truthy = typeof flag === "boolean" ? flag : typeof flag === "number" ? flag !== 0 : false;
          if (truthy) kept.push(matrix[r] ?? []);
        }
        if (!kept.length) return ifEmpty !== undefined ? ifEmpty : new CalcError("#CALC!");
        return rangeFromMatrix(kept);
      }
      if (include.values.length === array.cols) {
        const matrix = matrixFromRange(array);
        const cols: number[] = [];
        for (let c = 0; c < array.cols; c++) {
          const flag = include.values[c];
          if (isError(flag)) return flag;
          if ((typeof flag === "boolean" ? flag : typeof flag === "number" ? flag !== 0 : false)) cols.push(c);
        }
        if (!cols.length) return ifEmpty !== undefined ? ifEmpty : new CalcError("#CALC!");
        const out = matrix.map((row) => cols.map((c) => row[c] ?? ""));
        return rangeFromMatrix(out);
      }
      return new CalcError("#VALUE!");
    }
  },
  {
    name: "UNIQUE",
    category: "lookup",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const byColRaw = arg(ctx, 1) !== undefined ? asBool(arg(ctx, 1)) : false;
      if (isError(byColRaw)) return byColRaw;
      const byCol = byColRaw as boolean;
      const exactlyOnceRaw = arg(ctx, 2) !== undefined ? asBool(arg(ctx, 2)) : false;
      if (isError(exactlyOnceRaw)) return exactlyOnceRaw;
      const exactlyOnce = exactlyOnceRaw as boolean;
      if (byCol) {
        const matrix = matrixFromRange(rv);
        const cols = Array.from({ length: rv.cols }, (_, c) => matrix.map((row) => String(row[c] ?? "")));
        const counts = new Map<string, number>();
        for (const c of cols) {
          const key = c.join("\u0001");
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const seen = new Set<string>();
        const chosen: number[] = [];
        cols.forEach((colValues, c) => {
          const key = colValues.join("\u0001");
          if (seen.has(key)) return;
          seen.add(key);
          if (exactlyOnce && counts.get(key) !== 1) return;
          chosen.push(c);
        });
        if (!chosen.length) return new CalcError("#CALC!");
        const out = matrix.map((row) => chosen.map((c) => row[c] ?? ""));
        return rangeFromMatrix(out);
      }
      const matrix = matrixFromRange(rv);
      const rows = matrix.map((row) => row.map(String));
      const counts = new Map<string, number>();
      for (const row of rows) {
        const key = row.join("\u0001");
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const seen = new Set<string>();
      const kept: Scalar[][] = [];
      rows.forEach((row, i) => {
        const key = row.join("\u0001");
        if (seen.has(key)) return;
        seen.add(key);
        if (exactlyOnce && counts.get(key) !== 1) return;
        kept.push(matrix[i] ?? []);
      });
      if (!kept.length) return new CalcError("#CALC!");
      return rangeFromMatrix(kept);
    }
  },
  {
    name: "HSTACK",
    category: "lookup",
    fn: (ctx) => {
      const ranges = ctx.args.map((a) => asRangeValue(a));
      if (!ranges.length) return new CalcError("#VALUE!");
      const maxRows = Math.max(...ranges.map((r) => r.rows));
      let totalCols = 0;
      for (const r of ranges) totalCols += r.cols;
      const values: Scalar[] = [];
      for (let row = 0; row < maxRows; row++) {
        for (const r of ranges) {
          for (let c = 0; c < r.cols; c++) {
            values.push(row < r.rows ? r.values[row * r.cols + c] ?? "" : new CalcError("#N/A"));
          }
        }
      }
      return makeRange(values, maxRows, totalCols);
    }
  },
  {
    name: "VSTACK",
    category: "lookup",
    fn: (ctx) => {
      const ranges = ctx.args.map((a) => asRangeValue(a));
      if (!ranges.length) return new CalcError("#VALUE!");
      const maxCols = Math.max(...ranges.map((r) => r.cols));
      let totalRows = 0;
      for (const r of ranges) totalRows += r.rows;
      const values: Scalar[] = [];
      for (const r of ranges) {
        for (let row = 0; row < r.rows; row++) {
          for (let c = 0; c < maxCols; c++) {
            values.push(c < r.cols ? r.values[row * r.cols + c] ?? "" : new CalcError("#N/A"));
          }
        }
      }
      return makeRange(values, totalRows, maxCols);
    }
  },
  {
    name: "TAKE",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const rowsRaw = numArg(ctx, 1);
      if (isError(rowsRaw)) return rowsRaw;
      let takeRows = Math.trunc(rowsRaw);
      const colsRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, rv.cols) : rv.cols;
      if (isError(colsRaw)) return colsRaw;
      let takeCols = Math.trunc(colsRaw);
      if (takeRows === 0 || takeCols === 0) return new CalcError("#CALC!");
      const matrix = matrixFromRange(rv);
      let selectedRows: Scalar[][];
      if (takeRows > 0) selectedRows = matrix.slice(0, Math.min(takeRows, rv.rows));
      else selectedRows = matrix.slice(Math.max(0, rv.rows + takeRows));
      const out = selectedRows.map((row) => {
        if (takeCols > 0) return row.slice(0, Math.min(takeCols, rv.cols));
        return row.slice(Math.max(0, rv.cols + takeCols));
      });
      return rangeFromMatrix(out);
    }
  },
  {
    name: "DROP",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const rowsRaw = numArg(ctx, 1);
      if (isError(rowsRaw)) return rowsRaw;
      let dropRows = Math.trunc(rowsRaw);
      const colsRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 0) : 0;
      if (isError(colsRaw)) return colsRaw;
      let dropCols = Math.trunc(colsRaw);
      const matrix = matrixFromRange(rv);
      let rowsSel: Scalar[][];
      if (dropRows > 0) rowsSel = matrix.slice(Math.min(dropRows, rv.rows));
      else if (dropRows < 0) rowsSel = matrix.slice(0, Math.max(0, rv.rows + dropRows));
      else rowsSel = matrix;
      const out = rowsSel.map((row) => {
        if (dropCols > 0) return row.slice(Math.min(dropCols, rv.cols));
        if (dropCols < 0) return row.slice(0, Math.max(0, rv.cols + dropCols));
        return row;
      });
      if (!out.length || !out[0]?.length) return new CalcError("#CALC!");
      return rangeFromMatrix(out);
    }
  },
  {
    name: "EXPAND",
    category: "lookup",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const rowsRaw = numArg(ctx, 1);
      if (isError(rowsRaw)) return rowsRaw;
      const targetRows = Math.trunc(rowsRaw);
      const colsRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, rv.cols) : rv.cols;
      if (isError(colsRaw)) return colsRaw;
      const targetCols = Math.trunc(colsRaw);
      if (targetRows < rv.rows || targetCols < rv.cols) return new CalcError("#VALUE!");
      const pad = arg(ctx, 3) !== undefined ? arg(ctx, 3)! : new CalcError("#N/A");
      const matrix = matrixFromRange(rv);
      const out: Scalar[][] = [];
      for (let r = 0; r < targetRows; r++) {
        const row: Scalar[] = [];
        for (let c = 0; c < targetCols; c++) {
          if (r < rv.rows && c < rv.cols) row.push(matrix[r]?.[c] ?? "");
          else row.push(isError(pad) ? pad : typeof pad === "object" ? pad : (pad as Scalar));
        }
        out.push(row);
      }
      return rangeFromMatrix(out, { row0: 0, col0: 0 });
    }
  },
  {
    name: "CHOOSECOLS",
    category: "lookup",
    minArgs: 2,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const matrix = matrixFromRange(rv);
      const selected: number[] = [];
      for (let i = 1; i < ctx.args.length; i++) {
        const n = numArg(ctx, i);
        if (isError(n)) return n;
        let idx = Math.trunc(n);
        if (idx === 0 || Math.abs(idx) > rv.cols) return new CalcError("#VALUE!");
        if (idx < 0) idx = rv.cols + idx + 1;
        selected.push(idx - 1);
      }
      const out = matrix.map((row) => selected.map((c) => row[c] ?? ""));
      return rangeFromMatrix(out);
    }
  },
  {
    name: "CHOOSEROWS",
    category: "lookup",
    minArgs: 2,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const matrix = matrixFromRange(rv);
      const out: Scalar[][] = [];
      for (let i = 1; i < ctx.args.length; i++) {
        const n = numArg(ctx, i);
        if (isError(n)) return n;
        let idx = Math.trunc(n);
        if (idx === 0 || Math.abs(idx) > rv.rows) return new CalcError("#VALUE!");
        if (idx < 0) idx = rv.rows + idx + 1;
        out.push(matrix[idx - 1] ?? []);
      }
      return rangeFromMatrix(out);
    }
  },
  {
    name: "TOCOL",
    category: "lookup",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const ignoreRaw = arg(ctx, 1) !== undefined ? numArg(ctx, 1, 0) : 0;
      if (isError(ignoreRaw)) return ignoreRaw;
      const ignore = Math.trunc(ignoreRaw);
      const scanByColRaw = arg(ctx, 2) !== undefined ? asBool(arg(ctx, 2)) : false;
      if (isError(scanByColRaw)) return scanByColRaw;
      const scanByCol = scanByColRaw as boolean;
      const matrix = matrixFromRange(rv);
      const raw: Scalar[] = [];
      if (scanByCol) {
        for (let c = 0; c < rv.cols; c++) for (let r = 0; r < rv.rows; r++) raw.push(matrix[r]?.[c] ?? "");
      } else {
        for (let r = 0; r < rv.rows; r++) for (let c = 0; c < rv.cols; c++) raw.push(matrix[r]?.[c] ?? "");
      }
      const filtered = raw.filter((v) => {
        if (ignore === 1 && v === "") return false;
        if (ignore === 2 && isError(v)) return false;
        if (ignore === 3 && (v === "" || isError(v))) return false;
        return true;
      });
      return makeRange(filtered, filtered.length, 1);
    }
  },
  {
    name: "TOROW",
    category: "lookup",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const ignoreRaw = arg(ctx, 1) !== undefined ? numArg(ctx, 1, 0) : 0;
      if (isError(ignoreRaw)) return ignoreRaw;
      const ignore = Math.trunc(ignoreRaw);
      const scanByColRaw = arg(ctx, 2) !== undefined ? asBool(arg(ctx, 2)) : false;
      if (isError(scanByColRaw)) return scanByColRaw;
      const scanByCol = scanByColRaw as boolean;
      const matrix = matrixFromRange(rv);
      const raw: Scalar[] = [];
      if (scanByCol) {
        for (let c = 0; c < rv.cols; c++) for (let r = 0; r < rv.rows; r++) raw.push(matrix[r]?.[c] ?? "");
      } else {
        for (let r = 0; r < rv.rows; r++) for (let c = 0; c < rv.cols; c++) raw.push(matrix[r]?.[c] ?? "");
      }
      const filtered = raw.filter((v) => {
        if (ignore === 1 && v === "") return false;
        if (ignore === 2 && isError(v)) return false;
        if (ignore === 3 && (v === "" || isError(v))) return false;
        return true;
      });
      return makeRange(filtered, 1, filtered.length);
    }
  },
  {
    name: "WRAPROWS",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const wrapRaw = numArg(ctx, 1);
      if (isError(wrapRaw)) return wrapRaw;
      const wrap = Math.trunc(wrapRaw);
      if (wrap < 1) return new CalcError("#NUM!");
      const pad = arg(ctx, 2) !== undefined ? arg(ctx, 2)! : new CalcError("#N/A");
      const flat = flatten(rv);
      const rows = Math.ceil(flat.length / wrap);
      const values: Scalar[] = [];
      for (let i = 0; i < rows * wrap; i++) {
        if (i < flat.length) values.push(flat[i]!);
        else values.push(isError(pad) ? pad : typeof pad === "object" ? pad : (pad as Scalar));
      }
      return makeRange(values, rows, wrap);
    }
  },
  {
    name: "WRAPCOLS",
    category: "lookup",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      const wrapRaw = numArg(ctx, 1);
      if (isError(wrapRaw)) return wrapRaw;
      const wrap = Math.trunc(wrapRaw);
      if (wrap < 1) return new CalcError("#NUM!");
      const pad = arg(ctx, 2) !== undefined ? arg(ctx, 2)! : new CalcError("#N/A");
      const flat = flatten(rv);
      const cols = Math.ceil(flat.length / wrap);
      const values: Scalar[] = [];
      for (let r = 0; r < wrap; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = c * wrap + r;
          if (idx < flat.length) values.push(flat[idx]!);
          else values.push(isError(pad) ? pad : typeof pad === "object" ? pad : (pad as Scalar));
        }
      }
      return makeRange(values, wrap, cols);
    }
  },
  {
    name: "TEXTSPLIT",
    category: "lookup",
    minArgs: 2,
    maxArgs: 6,
    fn: (ctx) => {
      const textRaw = scalarArg(ctx, 0);
      if (isError(textRaw)) return textRaw;
      const text = asText(textRaw);
      const colDelimRaw = arg(ctx, 1) !== undefined ? scalarOf(arg(ctx, 1)) : null;
      const rowDelimRaw = arg(ctx, 2) !== undefined ? scalarOf(arg(ctx, 2)) : null;
      if (colDelimRaw !== null && isError(colDelimRaw)) return colDelimRaw;
      if (rowDelimRaw !== null && isError(rowDelimRaw)) return rowDelimRaw;
      const ignoreEmptyRaw = arg(ctx, 3) !== undefined ? asBool(arg(ctx, 3)) : false;
      if (isError(ignoreEmptyRaw)) return ignoreEmptyRaw;
      const ignoreEmpty = ignoreEmptyRaw as boolean;
      const matchModeRaw = arg(ctx, 4) !== undefined ? numArg(ctx, 4, 0) : 0;
      if (isError(matchModeRaw)) return matchModeRaw;
      const caseInsensitive = Math.trunc(matchModeRaw) === 1;
      const pad = arg(ctx, 5) !== undefined ? arg(ctx, 5)! : new CalcError("#N/A");
      let rowParts: string[];
      const rowDelim = rowDelimRaw !== null ? asText(rowDelimRaw) : "";
      if (rowDelim) {
        const hay = caseInsensitive ? text.toLowerCase() : text;
        const needle = caseInsensitive ? rowDelim.toLowerCase() : rowDelim;
        rowParts = caseInsensitive ? hay.split(needle).map((_, i) => text.split(new RegExp(rowDelim.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"))[i] ?? "") : text.split(rowDelim);
      } else {
        rowParts = [text];
      }
      const colDelim = colDelimRaw !== null ? asText(colDelimRaw) : "";
      const matrix = rowParts.map((part) => {
        if (!colDelim) return [part];
        let cells: string[];
        if (caseInsensitive) {
          cells = part.split(new RegExp(colDelim.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
        } else cells = part.split(colDelim);
        if (ignoreEmpty) cells = cells.filter((c) => c !== "");
        return cells;
      });
      if (ignoreEmpty) {
        for (let i = 0; i < rowParts.length; i++) if (rowParts[i] === "") matrix.splice(i, 1);
      }
      const maxCols = Math.max(1, ...matrix.map((r) => r.length));
      const out: Scalar[][] = matrix.map((row) => {
        const r: Scalar[] = [...row];
        while (r.length < maxCols) r.push(isError(pad) ? pad : typeof pad === "object" ? pad : (pad as Scalar));
        return r;
      });
      if (!out.length) return new CalcError("#CALC!");
      return rangeFromMatrix(out);
    }
  },
  {
    name: "SEQUENCE",
    category: "lookup",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const rowsRaw = numArg(ctx, 0);
      const colsRaw = arg(ctx, 1) !== undefined ? numArg(ctx, 1, 1) : 1;
      const startRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 1) : 1;
      const stepRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3, 1) : 1;
      if (isError(rowsRaw)) return rowsRaw;
      if (isError(colsRaw)) return colsRaw;
      if (isError(startRaw)) return startRaw;
      if (isError(stepRaw)) return stepRaw;
      const rows = Math.trunc(rowsRaw);
      const cols = Math.trunc(colsRaw);
      if (rows < 1 || cols < 1 || rows * cols > 1_000_000) return new CalcError("#VALUE!");
      const values: number[] = [];
      for (let i = 0; i < rows * cols; i++) values.push(startRaw + i * stepRaw);
      return makeRange(values, rows, cols);
    }
  },
  {
    name: "MULTIRANGE",
    aliases: ["ORG.OPENOFFICE.MULTIRANGE"],
    category: "other",
    minArgs: 1,
    maxArgs: null,
    fn: (ctx) => {
      const areas: RangeValue[] = [];
      for (const a of ctx.args) {
        if (isError(a)) return a;
        if (!isRange(a)) return new CalcError("#VALUE!");
        if (a.areas && a.areas.length > 0) areas.push(...a.areas);
        else areas.push(a);
      }
      if (areas.length === 1) return areas[0]!;
      const cols = Math.max(...areas.map((a) => a.cols));
      let rows = 0;
      const values: Scalar[] = [];
      for (const area of areas) {
        rows += area.rows;
        for (let r = 0; r < area.rows; r++) {
          for (let c = 0; c < cols; c++) {
            values.push(c < area.cols ? area.values[r * area.cols + c] ?? "" : "");
          }
        }
      }
      return { kind: "range", values, rows, cols, isRef: true, areas };
    }
  },
  {
    name: "STYLE",
    aliases: ["ORG.OPENOFFICE.STYLE"],
    category: "lookup",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const style1 = textArg(ctx, 0);
      if (isError(style1)) return style1;
      if (arg(ctx, 1) !== undefined) {
        const timeout = numArg(ctx, 1);
        if (isError(timeout)) return timeout;
      }
      if (arg(ctx, 2) !== undefined) {
        const style2 = textArg(ctx, 2);
        if (isError(style2)) return style2;
      }
      // Style application is a document side effect; the formula result is 0.
      return 0;
    }
  },
  {
    name: "DDE",
    category: "lookup",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      if (ctx.args.length === 4) {
        const modeRaw = numArg(ctx, 3);
        if (isError(modeRaw)) return modeRaw;
        const mode = Math.trunc(modeRaw);
        if (mode < 0 || mode > 255) return new CalcError("#VALUE!");
      }
      const application = textArg(ctx, 0);
      const topic = textArg(ctx, 1);
      const item = textArg(ctx, 2);
      if (isError(application)) return application;
      if (isError(topic)) return topic;
      if (isError(item)) return item;
      // DDE links need a document link manager; headless evaluation returns #VALUE!.
      return new CalcError("#VALUE!");
    }
  },
  {
    name: "GETPIVOTDATA",
    category: "lookup",
    minArgs: 0,
    maxArgs: null,
    fn: (ctx) => {
      if (ctx.args.length < 2 || ctx.args.length % 2 === 1) return new CalcError("#REF!");
      for (const a of ctx.args) if (isError(a)) return a;
      // No pivot table model is attached to sheets in this evaluator.
      return new CalcError("#REF!");
    }
  },
  {
    name: "GROUPBY",
    aliases: ["COM.MICROSOFT.GROUPBY"],
    category: "lookup",
    minArgs: 3,
    maxArgs: 8,
    fn: (ctx) => {
      const countErr = argCountError(ctx, 3, 8);
      if (countErr) return countErr;
      const keyArg = arg(ctx, 0);
      const valueArg = arg(ctx, 1);
      const fnArg = arg(ctx, 2);
      if (keyArg === undefined || valueArg === undefined || fnArg === undefined) return new CalcError("#VALUE!");
      if (isError(keyArg)) return keyArg;
      if (isError(valueArg)) return valueArg;
      const keys = toGroupRange(keyArg);
      const values = toGroupRange(valueArg);
      if (!keys || !values) return new CalcError("#VALUE!");
      if (keys.cols < 1 || values.cols < 1 || keys.rows < 1 || keys.rows !== values.rows) {
        return new CalcError("#VALUE!");
      }
      const kind = parseGroupFunction(fnArg);
      if (isError(kind)) return kind;
      const headers = groupHeaderSpec(ctx, 3, values, null, false);
      if (isError(headers)) return headers;
      const rawDepth = optionalGroupIntArg(ctx, 4);
      if (isError(rawDepth)) return rawDepth;
      const sortOrder = parseGroupSortOrder(arg(ctx, 5), keys.cols, values.cols);
      if (isError(sortOrder)) return sortOrder;
      const filter = arg(ctx, 6);
      const selectedRows = selectGroupRows(filter, values.rows, headers.hasHeaderRow);
      if (isError(selectedRows)) return selectedRows;
      const rawRelationship = optionalGroupIntArg(ctx, 7);
      if (isError(rawRelationship)) return rawRelationship;
      const relationship = rawRelationship ?? 0;
      if (relationship !== 0 && relationship !== 1) return new CalcError("#VALUE!");
      const table = relationship === 1;
      let depth = rawDepth;
      // LibreOffice GroupByFunction::ReadArguments shows subtotals for a value
      // sort in a hierarchy when total_depth is omitted.
      if (depth === undefined && sortOrder.valueSort && !table) depth = keys.cols;
      const totals = resolveGroupTotals(depth, keys.cols, !table);
      if (isError(totals)) return totals;
      const nodes = buildGroupNodes(selectedRows, keys.cols, (row, col) => keys.values[row * keys.cols + col] ?? "");
      const aggregatesCache = new Map<number, Scalar[]>();
      const aggregatesAt = (nodeIndex: number): Scalar[] => {
        const cached = aggregatesCache.get(nodeIndex);
        if (cached) return cached;
        const rows = nodes[nodeIndex]!.rows;
        const result: Scalar[] = [];
        for (let valueCol = 0; valueCol < values.cols; valueCol++) {
          const groupValues = rows.map((row) => values.values[row * values.cols + valueCol] ?? "");
          const allValues =
            kind === "PERCENTOF"
              ? selectedRows.map((row) => values.values[row * values.cols + valueCol] ?? "")
              : undefined;
          result.push(aggregateGroupValues(kind, groupValues, allValues));
        }
        aggregatesCache.set(nodeIndex, result);
        return result;
      };
      let finalNodes: number[];
      if (table) {
        const leaves: number[] = [];
        for (let i = 0; i < nodes.length; i++) if (nodes[i]!.level === keys.cols) leaves.push(i);
        const keyForLeaf = (nodeIndex: number, col: number): Scalar => {
          const row = nodes[nodeIndex]!.rows[0] ?? -1;
          return row >= 0 ? keys.values[row * keys.cols + col] ?? "" : "";
        };
        const compareLeaves = (a: number, b: number): number => {
          for (const entry of sortOrder.entries) {
            let result: number;
            if (entry.column < keys.cols) {
              result = compareGroupCellsForSort(
                keyForLeaf(a, entry.column),
                keyForLeaf(b, entry.column),
                entry.ascending
              );
            } else {
              const valueCol = entry.column - keys.cols;
              result = compareGroupCellsForSort(
                aggregatesAt(a)[valueCol] ?? "",
                aggregatesAt(b)[valueCol] ?? "",
                entry.ascending
              );
            }
            if (result !== 0) return result;
          }
          const rightToLeft = sortOrder.entries.length > 0;
          for (let i = 0; i < keys.cols; i++) {
            const col = rightToLeft ? keys.cols - 1 - i : i;
            const result = compareGroupCellsForSort(
              keyForLeaf(a, col),
              keyForLeaf(b, col),
              sortOrder.keyAscending[col] ?? true
            );
            if (result !== 0) return result;
          }
          return 0;
        };
        leaves.sort(compareLeaves);
        finalNodes = [];
        if (totals.grandTotal && totals.totalsAtTop) finalNodes.push(0);
        finalNodes.push(...leaves);
        if (totals.grandTotal && !totals.totalsAtTop) finalNodes.push(0);
      } else {
        const compareChildren = (a: number, b: number): number => {
          if (sortOrder.valueSort) {
            const valueCol = sortOrder.valueSort.column;
            const result = compareGroupCellsForSort(
              aggregatesAt(a)[valueCol] ?? "",
              aggregatesAt(b)[valueCol] ?? "",
              sortOrder.valueSort.ascending
            );
            if (result !== 0) return result;
          }
          const level = nodes[a]!.level - 1;
          const rowA = nodes[a]!.rows[0] ?? -1;
          const rowB = nodes[b]!.rows[0] ?? -1;
          const keyA = rowA >= 0 ? keys.values[rowA * keys.cols + level] ?? "" : "";
          const keyB = rowB >= 0 ? keys.values[rowB * keys.cols + level] ?? "" : "";
          return compareGroupCellsForSort(keyA, keyB, sortOrder.keyAscending[level] ?? true);
        };
        const sortTree = (nodeIndex: number): void => {
          const node = nodes[nodeIndex]!;
          if (node.children.length === 0) return;
          node.children.sort(compareChildren);
          for (const child of node.children) sortTree(child);
        };
        sortTree(0);
        finalNodes = listGroupNodes(nodes, totals);
      }
      const matrix: Scalar[][] = [];
      if (headers.showHeaders) {
        const headerRow: Scalar[] = [];
        for (let col = 0; col < keys.cols; col++) {
          headerRow.push(headers.hasHeaderRow ? keys.values[col] ?? "" : `Row Field ${col + 1}`);
        }
        for (let col = 0; col < values.cols; col++) {
          headerRow.push(headers.hasHeaderRow ? values.values[col] ?? "" : `Value ${col + 1}`);
        }
        matrix.push(headerRow);
      }
      const totalLabel = totals.subtotalLevels > 0 ? "Grand Total" : "Total";
      for (const nodeIndex of finalNodes) {
        const keyRows = groupNodeKeyRows(nodes, nodeIndex);
        const row: Scalar[] = new Array<Scalar>(keys.cols + values.cols).fill("");
        for (let col = 0; col < keys.cols; col++) {
          if (nodeIndex !== 0 && col < keyRows.length) {
            const keyRow = keyRows[col]!;
            row[col] = keyRow >= 0 ? keys.values[keyRow * keys.cols + col] ?? "" : "";
          }
        }
        if (nodeIndex === 0) row[0] = totalLabel;
        const aggregates = aggregatesAt(nodeIndex);
        for (let col = 0; col < values.cols; col++) row[keys.cols + col] = aggregates[col] ?? "";
        matrix.push(row);
      }
      return rangeFromMatrix(matrix);
    }
  },
  {
    name: "PIVOTBY",
    aliases: ["COM.MICROSOFT.PIVOTBY"],
    category: "lookup",
    minArgs: 2,
    maxArgs: 11,
    fn: (ctx) => {
      // LibreOffice PivotByFunction::ReadArguments requires 4..11 parameters:
      // row_fields and column_fields may each be omitted (missing argument), but
      // at least one must be present. The catalog minArgs=2 reflects the two
      // optional leading fields; fewer than 4 arguments yields #VALUE!.
      if (ctx.args.length < 4 || ctx.args.length > 11) return new CalcError("#VALUE!");
      const rowArg = arg(ctx, 0);
      const colArg = arg(ctx, 1);
      const valueArg = arg(ctx, 2);
      const fnArg = arg(ctx, 3);
      if (valueArg === undefined || fnArg === undefined) return new CalcError("#VALUE!");
      if (rowArg !== undefined && isError(rowArg)) return rowArg;
      if (colArg !== undefined && isError(colArg)) return colArg;
      if (isError(valueArg)) return valueArg;
      const rowKeys = rowArg !== undefined ? toGroupRange(rowArg) : undefined;
      const colKeys = colArg !== undefined ? toGroupRange(colArg) : undefined;
      const values = toGroupRange(valueArg);
      if (!values) return new CalcError("#VALUE!");
      if (!rowKeys && !colKeys) return new CalcError("#VALUE!");
      if (values.rows < 1 || values.cols < 1) return new CalcError("#VALUE!");
      if (rowKeys && (rowKeys.rows !== values.rows || rowKeys.cols < 1)) return new CalcError("#VALUE!");
      if (colKeys && (colKeys.rows !== values.rows || colKeys.cols < 1)) return new CalcError("#VALUE!");
      const rowKeyCols = rowKeys?.cols ?? 0;
      const colKeyCols = colKeys?.cols ?? 0;
      const kind = parseGroupFunction(fnArg);
      if (isError(kind)) return kind;
      const headers = groupHeaderSpec(ctx, 4, values, true, rowKeyCols > 1 || colKeyCols > 1);
      if (isError(headers)) return headers;
      const rawRowDepth = optionalGroupIntArg(ctx, 5);
      if (isError(rawRowDepth)) return rawRowDepth;
      const rowSortOrder = parseGroupSortOrder(arg(ctx, 6), rowKeyCols, values.cols);
      if (isError(rowSortOrder)) return rowSortOrder;
      const rawColDepth = optionalGroupIntArg(ctx, 7);
      if (isError(rawColDepth)) return rawColDepth;
      const colSortOrder = parseGroupSortOrder(arg(ctx, 8), colKeyCols, values.cols);
      if (isError(colSortOrder)) return colSortOrder;
      const filter = arg(ctx, 9);
      const selectedRows = selectGroupRows(filter, values.rows, headers.hasHeaderRow);
      if (isError(selectedRows)) return selectedRows;
      const rawRelativeTo = optionalGroupIntArg(ctx, 10);
      if (isError(rawRelativeTo)) return rawRelativeTo;
      const relativeTo = rawRelativeTo ?? 0;
      if (relativeTo < 0 || relativeTo > 4) return new CalcError("#VALUE!");
      const rowTotals = resolveGroupTotals(rawRowDepth, rowKeyCols, true);
      if (isError(rowTotals)) return rowTotals;
      const colTotals = resolveGroupTotals(rawColDepth, colKeyCols, true);
      if (isError(colTotals)) return colTotals;
      const rowKeyAt = (row: number, col: number): Scalar =>
        rowKeys ? rowKeys.values[row * rowKeys.cols + col] ?? "" : "";
      const colKeyAt = (row: number, col: number): Scalar =>
        colKeys ? colKeys.values[row * colKeys.cols + col] ?? "" : "";
      const rowNodes = buildGroupNodes(selectedRows, rowKeyCols, rowKeyAt);
      const colNodes = buildGroupNodes(selectedRows, colKeyCols, colKeyAt);
      const cellCache = new Map<string, Scalar>();
      const computeCell = (rowNodeIndex: number, colNodeIndex: number, valueCol: number): Scalar => {
        const cacheKey = `${rowNodeIndex},${colNodeIndex},${valueCol}`;
        const cached = cellCache.get(cacheKey);
        if (cached !== undefined) return cached;
        const rows = intersectSortedRows(rowNodes[rowNodeIndex]!.rows, colNodes[colNodeIndex]!.rows);
        let result: Scalar;
        if (rows.length === 0) {
          result = "";
        } else {
          const groupValues = rows.map((row) => values.values[row * values.cols + valueCol] ?? "");
          let allValues: Scalar[] | undefined;
          if (kind === "PERCENTOF") {
            let totalRowNode = rowNodeIndex;
            let totalColNode = colNodeIndex;
            switch (relativeTo) {
              case 0:
                totalRowNode = 0;
                break;
              case 1:
                totalColNode = 0;
                break;
              case 2:
                totalRowNode = 0;
                totalColNode = 0;
                break;
              case 3:
                totalColNode = Math.max(0, colNodes[colNodeIndex]!.parent);
                break;
              default:
                totalRowNode = Math.max(0, rowNodes[rowNodeIndex]!.parent);
                break;
            }
            const totalRows = intersectSortedRows(rowNodes[totalRowNode]!.rows, colNodes[totalColNode]!.rows);
            allValues = totalRows.map((row) => values.values[row * values.cols + valueCol] ?? "");
          }
          result = aggregateGroupValues(kind, groupValues, allValues);
        }
        cellCache.set(cacheKey, result);
        return result;
      };
      const sortPivotTree = (
        nodes: GroupNode[],
        keyRange: RangeValue | undefined,
        keyCols: number,
        order: GroupSortOrder,
        isRow: boolean
      ): void => {
        if (!keyRange || keyCols <= 0) return;
        const compareChildren = (a: number, b: number): number => {
          if (order.valueSort) {
            const valueCol = order.valueSort.column;
            const result = isRow
              ? compareGroupCellsForSort(
                  computeCell(a, 0, valueCol),
                  computeCell(b, 0, valueCol),
                  order.valueSort.ascending
                )
              : compareGroupCellsForSort(
                  computeCell(0, a, valueCol),
                  computeCell(0, b, valueCol),
                  order.valueSort.ascending
                );
            if (result !== 0) return result;
          }
          const level = nodes[a]!.level - 1;
          const rowA = nodes[a]!.rows[0] ?? -1;
          const rowB = nodes[b]!.rows[0] ?? -1;
          const keyA = rowA >= 0 ? keyRange.values[rowA * keyRange.cols + level] ?? "" : "";
          const keyB = rowB >= 0 ? keyRange.values[rowB * keyRange.cols + level] ?? "" : "";
          return compareGroupCellsForSort(keyA, keyB, order.keyAscending[level] ?? true);
        };
        const recurse = (nodeIndex: number): void => {
          const node = nodes[nodeIndex]!;
          if (node.children.length === 0) return;
          node.children.sort(compareChildren);
          for (const child of node.children) recurse(child);
        };
        recurse(0);
      };
      sortPivotTree(rowNodes, rowKeys, rowKeyCols, rowSortOrder, true);
      sortPivotTree(colNodes, colKeys, colKeyCols, colSortOrder, false);
      const rowOutput = listGroupNodes(rowNodes, rowTotals);
      const colOutput = listGroupNodes(colNodes, colTotals);
      const functionRow = false; // a single function does not add a label row
      const valueHeaderRow = (headers.showHeaders || values.cols > 1) && !functionRow;
      const headerRowCount = colKeyCols + (valueHeaderRow ? 1 : 0);
      const outputRows = headerRowCount + rowOutput.length;
      const outputCols = rowKeyCols + colOutput.length * values.cols;
      const matrix: Scalar[][] = [];
      for (let r = 0; r < outputRows; r++) matrix.push(new Array<Scalar>(outputCols).fill(""));
      const setCell = (row: number, col: number, value: Scalar): void => {
        if (row < 0 || row >= outputRows || col < 0 || col >= outputCols) return;
        matrix[row]![col] = value;
      };
      const columnTotalLabel = colTotals.subtotalLevels > 0 ? "Grand Total" : "Total";
      for (let colIndex = 0; colIndex < colOutput.length; colIndex++) {
        const colNodeIndex = colOutput[colIndex]!;
        const keyRows = groupNodeKeyRows(colNodes, colNodeIndex);
        for (let valueCol = 0; valueCol < values.cols; valueCol++) {
          const outCol = rowKeyCols + colIndex * values.cols + valueCol;
          if (colNodeIndex === 0 && colKeyCols > 0) setCell(0, outCol, columnTotalLabel);
          for (let level = 0; level < keyRows.length && level < colKeyCols; level++) {
            const keyRow = keyRows[level]!;
            if (keyRow >= 0 && colKeys) {
              setCell(level, outCol, colKeys.values[keyRow * colKeys.cols + level] ?? "");
            }
          }
          if (valueHeaderRow) {
            const valueHeaderRowIndex = colKeyCols + (functionRow ? 1 : 0);
            if (headers.hasHeaderRow) setCell(valueHeaderRowIndex, outCol, values.values[valueCol] ?? "");
            else setCell(valueHeaderRowIndex, outCol, `Value ${valueCol + 1}`);
          }
        }
      }
      if (headers.showHeaders) {
        const fieldRow = headerRowCount - 1;
        for (let col = 0; col < rowKeyCols; col++) {
          const header = headers.hasHeaderRow ? rowKeys?.values[col] ?? "" : `Row Field ${col + 1}`;
          setCell(fieldRow, col, header);
        }
      }
      const rowTotalLabel = rowTotals.subtotalLevels > 0 ? "Grand Total" : "Total";
      for (let rowIndex = 0; rowIndex < rowOutput.length; rowIndex++) {
        const rowNodeIndex = rowOutput[rowIndex]!;
        const outRow = headerRowCount + rowIndex;
        const keyRows = groupNodeKeyRows(rowNodes, rowNodeIndex);
        if (rowNodeIndex === 0 && rowKeyCols > 0) setCell(outRow, 0, rowTotalLabel);
        for (let level = 0; level < keyRows.length && level < rowKeyCols; level++) {
          const keyRow = keyRows[level]!;
          if (keyRow >= 0 && rowKeys) {
            setCell(outRow, level, rowKeys.values[keyRow * rowKeys.cols + level] ?? "");
          }
        }
        for (let colIndex = 0; colIndex < colOutput.length; colIndex++) {
          const colNodeIndex = colOutput[colIndex]!;
          for (let valueCol = 0; valueCol < values.cols; valueCol++) {
            const outCol = rowKeyCols + colIndex * values.cols + valueCol;
            setCell(outRow, outCol, computeCell(rowNodeIndex, colNodeIndex, valueCol));
          }
        }
      }
      return rangeFromMatrix(matrix);
    }
  },
  {
    name: "TABLE",
    aliases: ["MULTIPLE.OPERATIONS"],
    category: "other",
    minArgs: 0,
    maxArgs: null,
    fn: (ctx) => {
      // LibreOffice ocTableOp (sc/source/core/tool/interpr4.cxx ScTableOp) is a
      // simulated data table that needs 3 or 5 single-cell references:
      // (formula, old1, new1 [, old2, new2]). It works by re-evaluating the
      // formula cell with substituted inputs. This evaluator is eager and has no
      // substitution/recalculation model, so the table cannot be evaluated here.
      // We validate the references, propagate errors, and return #VALUE!.
      if (ctx.args.length < 1) return new CalcError("#VALUE!");
      if (ctx.args.length !== 3 && ctx.args.length !== 5) return new CalcError("#VALUE!");
      for (const raw of ctx.args) {
        if (isError(raw)) return raw;
        if (!isRange(raw)) return new CalcError("#VALUE!");
        if (raw.rows !== 1 || raw.cols !== 1) return new CalcError("#VALUE!");
        if (!(raw.isRef === true || raw.row0 !== undefined)) return new CalcError("#VALUE!");
        const cell = raw.values[0] ?? "";
        if (isError(cell)) return cell;
      }
      return new CalcError("#VALUE!");
    }
  },
  {
    name: "GOALSEEK",
    aliases: ["ORG.OPENOFFICE.GOALSEEK"],
    category: "other",
    minArgs: 0,
    maxArgs: null,
    fn: (ctx) => {
      // LibreOffice parclass.cxx: ocBackSolver (GOALSEEK / ORG.OPENOFFICE.GOALSEEK)
      // is "goal seek via menu, not a real function"; there is no Calc formula
      // evaluator implementation. Validate/ propagate errors, then return #VALUE!.
      for (const raw of ctx.args) {
        if (isError(raw)) return raw;
        if (isRange(raw)) {
          for (const cell of raw.values) if (isError(cell)) return cell;
        }
      }
      return new CalcError("#VALUE!");
    }
  }
]);


