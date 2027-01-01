/**
 * Database functions (DSUM/DAVERAGE/DCOUNT/DCOUNTA/DGET/DMAX/DMIN/DSTDEV/
 * DSTDEVP/DVAR/DVARP/DPRODUCT). The database argument is a range whose first
 * row contains field names; criteria is a range with field names in its first
 * row, rows of criteria (OR) combined by columns (AND).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext, RangeValue, Scalar } from "./types.ts";
import {
  arg,
  asRangeValue,
  asText,
  criteriaMatcher,
  isError,
  matrixFromRange,
  numArg,
  scalarOf
} from "./values.ts";

interface DbRow {
  cells: Scalar[];
  byName: Map<string, Scalar>;
}

function parseDatabase(ctx: FunctionContext, dbIndex = 0): { rows: DbRow[]; headers: string[] } | CalcError {
  const raw = arg(ctx, dbIndex);
  if (raw === undefined) return new CalcError("#VALUE!");
  const range = asRangeValue(raw);
  if (range.rows < 2 || range.cols < 1) return new CalcError("#VALUE!");
  const matrix = matrixFromRange(range);
  const headerRow = matrix[0] ?? [];
  const headers = headerRow.map((h) => {
    if (isError(h)) return h.code;
    return asText(h).trim();
  });
  const rows: DbRow[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r] ?? [];
    const byName = new Map<string, Scalar>();
    for (let c = 0; c < headers.length; c++) byName.set(headers[c]!.toUpperCase(), cells[c] ?? "");
    rows.push({ cells, byName });
  }
  return { rows, headers };
}

function resolveField(fieldArg: Scalar, headers: string[]): number | CalcError {
  if (isError(fieldArg)) return fieldArg;
  if (typeof fieldArg === "number") {
    const idx = Math.trunc(fieldArg) - 1;
    if (idx < 0 || idx >= headers.length) return new CalcError("#VALUE!");
    return idx;
  }
  const name = asText(fieldArg).trim().toUpperCase();
  if (name === "") return new CalcError("#VALUE!");
  const idx = headers.findIndex((h) => h.toUpperCase() === name);
  return idx >= 0 ? idx : new CalcError("#VALUE!");
}

function matchCriteria(row: DbRow, criteria: RangeValue): boolean {
  if (criteria.rows < 2) return true;
  const matrix = matrixFromRange(criteria);
  const critHeaders = (matrix[0] ?? []).map((h) => (isError(h) ? h.code : asText(h).trim().toUpperCase()));
  const critRows = matrix.slice(1);
  // A criteria row with no non-empty cells matches every record.
  const anyCondition = critRows.some((cr) => cr.some((v) => v !== ""));
  if (!anyCondition && critRows.length > 0) return true;
  for (const cr of critRows) {
    let rowMatches = true;
    for (let c = 0; c < critHeaders.length; c++) {
      const crit = cr[c] ?? "";
      if (crit === "") continue;
      const header = critHeaders[c]!;
      const cell = row.byName.get(header);
      if (cell === undefined) {
        // Criteria column not present in database headers: ignore or fail match.
        rowMatches = false;
        break;
      }
      const matcher = criteriaMatcher(crit);
      if (!matcher(cell)) {
        rowMatches = false;
        break;
      }
    }
    if (rowMatches) return true;
  }
  return false;
}

function filteredValues(ctx: FunctionContext): { values: Scalar[]; sampleRows: DbRow[]; fieldIdx: number } | CalcError {
  const parsed = parseDatabase(ctx, 0);
  if (isError(parsed)) return parsed;
  const fieldArg = scalarOf(arg(ctx, 1));
  if (isError(fieldArg)) return fieldArg;
  const fieldIdx = resolveField(fieldArg, parsed.headers);
  if (isError(fieldIdx)) return fieldIdx;
  const criteriaRaw = arg(ctx, 2);
  if (criteriaRaw === undefined) return new CalcError("#VALUE!");
  const criteria = asRangeValue(criteriaRaw);
  if (criteria.rows < 2) return new CalcError("#VALUE!");
  const matched = parsed.rows.filter((r) => matchCriteria(r, criteria));
  return {
    values: matched.map((r) => r.cells[fieldIdx] ?? ""),
    sampleRows: matched,
    fieldIdx
  };
}

function numericValues(values: Scalar[]): number[] | CalcError {
  const out: number[] = [];
  for (const v of values) {
    if (isError(v)) return v;
    if (typeof v === "number") out.push(v);
  }
  return out;
}

function registerDb(
  name: string,
  fn: (ctx: FunctionContext) => Scalar | CalcError
): void {
  registerFunctions([
    {
      name,
      category: "database",
      minArgs: 3,
      maxArgs: 3,
      fn: (ctx) => {
        const res = filteredValues(ctx);
        if (isError(res)) return res;
        return fn(ctx);
      }
    }
  ]);
}

function variance(nums: number[], sample: boolean): number | CalcError {
  const n = nums.length;
  if (sample ? n < 2 : n < 1) return new CalcError("#DIV/0!");
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  const ss = nums.reduce((sum, v) => sum + (v - mean) ** 2, 0);
  return ss / (sample ? n - 1 : n);
}

registerFunctions([
  {
    name: "DSUM",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return nums.reduce((a, b) => a + b, 0);
    }
  },
  {
    name: "DAVERAGE",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      if (nums.length === 0) return new CalcError("#DIV/0!");
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    }
  },
  {
    name: "DCOUNT",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      return res.values.filter((v) => typeof v === "number").length;
    }
  },
  {
    name: "DCOUNTA",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      return res.values.filter((v) => {
        if (isError(v)) return true;
        return v !== "";
      }).length;
    }
  },
  {
    name: "DGET",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      if (res.values.length === 0) return new CalcError("#VALUE!");
      if (res.values.length > 1) return new CalcError("#NUM!");
      const v = res.values[0]!;
      return v === "" ? new CalcError("#VALUE!") : v;
    }
  },
  {
    name: "DMAX",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return nums.length ? Math.max(...nums) : 0;
    }
  },
  {
    name: "DMIN",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return nums.length ? Math.min(...nums) : 0;
    }
  },
  {
    name: "DPRODUCT",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return nums.reduce((a, b) => a * b, 1);
    }
  },
  {
    name: "DSTDEV",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      const v = variance(nums, true);
      return isError(v) ? v : Math.sqrt(v);
    }
  },
  {
    name: "DSTDEVP",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      const v = variance(nums, false);
      return isError(v) ? v : Math.sqrt(v);
    }
  },
  {
    name: "DVAR",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return variance(nums, true);
    }
  },
  {
    name: "DVARP",
    category: "database",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const res = filteredValues(ctx);
      if (isError(res)) return res;
      const nums = numericValues(res.values);
      if (isError(nums)) return nums;
      return variance(nums, false);
    }
  }
]);
