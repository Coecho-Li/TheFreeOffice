/**
 * Array and matrix functions (SUMPRODUCT/MMULT/MINVERSE/MDETERM/MUNIT/
 * FREQUENCY/TREND/GROWTH/LINEST/LOGEST/FOURIER).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext, RangeValue, Scalar } from "./types.ts";
import {
  arg,
  asBool,
  asRangeValue,
  isError,
  isRange,
  makeRange,
  matrixFromRange,
  numArg,
  rangeFromMatrix
} from "./values.ts";

function numericOrNullOrErr(v: Scalar): number | null | CalcError {
  if (isError(v)) return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : new CalcError("#NUM!");
  return null;
}

function determinant(matrix: number[][]): number {
  const n = matrix.length;
  const a = matrix.map((r) => [...r]);
  let det = 1;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-12) return 0;
    if (pivot !== col) {
      const tmp = a[pivot]!;
      a[pivot] = a[col]!;
      a[col] = tmp;
      det = -det;
    }
    const p = a[col]![col]!;
    det *= p;
    for (let row = col + 1; row < n; row++) {
      const factor = a[row]![col]! / p;
      for (let k = col; k < n; k++) a[row]![k] = a[row]![k]! - factor * a[col]![k]!;
    }
  }
  return det;
}

function invert(matrix: number[][]): number[][] | null {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = a[pivot]!;
      a[pivot] = a[col]!;
      a[col] = tmp;
    }
    const p = a[col]![col]!;
    for (let k = 0; k < 2 * n; k++) a[col]![k] = a[col]![k]! / p;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row]![col]!;
      if (factor === 0) continue;
      for (let k = 0; k < 2 * n; k++) a[row]![k] = a[row]![k]! - factor * a[col]![k]!;
    }
  }
  return a.map((row) => row.slice(n));
}

function solveLinearSystem(a: number[][], b: number[]): number[] | null {
  const inv = invert(a);
  if (!inv) return null;
  return inv.map((row) => row.reduce((sum, v, j) => sum + v * (b[j] ?? 0), 0));
}

interface RegressionData {
  coefficients: number[];
  /** coefficients ordered highest power first: [m_k, ..., m_1, intercept] */
  standardErrors?: number[];
  r2?: number;
  seY?: number;
  fStat?: number;
  df?: number;
  ssReg?: number;
  ssResid?: number;
}

function extractPairs(knownY: EvalValue | undefined, knownX: EvalValue | undefined): { ys: number[]; xs: number[][]; yShape: RangeValue } | CalcError {
  const yRange = asRangeValue(knownY);
  const yShape = yRange;
  const xRange = knownX === undefined ? undefined : asRangeValue(knownX);
  const ys: number[] = [];
  const xs: number[][] = [];
  const xIsVector = !xRange || xRange.rows === 1 || xRange.cols === 1;
  if (!xRange) {
    for (let i = 0; i < yRange.values.length; i++) {
      const yv = yRange.values[i]!;
      if (isError(yv)) return yv;
      if (typeof yv !== "number") continue;
      ys.push(yv);
      xs.push([i + 1]);
    }
    return { ys, xs, yShape };
  }
  if (xIsVector) {
    const len = Math.min(yRange.values.length, xRange.values.length);
    if (yRange.values.length !== xRange.values.length) return new CalcError("#REF!");
    for (let i = 0; i < len; i++) {
      const yv = numericOrNullOrErr(yRange.values[i]!);
      if (isError(yv)) return yv;
      const xv = numericOrNullOrErr(xRange.values[i]!);
      if (isError(xv)) return xv;
      if (yv === null || xv === null) continue;
      ys.push(yv);
      xs.push([xv]);
    }
    return { ys, xs, yShape };
  }
  // X is a 2D matrix: rows must match y length (or transpose).
  let xRows = xRange.rows;
  let xCols = xRange.cols;
  let xMatrix = matrixFromRange(xRange);
  if (xRows === yRange.values.length) {
    // rows = observations, cols = variables
  } else if (xCols === yRange.values.length) {
    // Excel convention may place variables in rows; transpose.
    xMatrix = xMatrix[0]!.map((_, c) => xMatrix.map((row) => row[c] ?? ""));
    xRows = xRange.cols;
    xCols = xRange.rows;
  } else {
    return new CalcError("#REF!");
  }
  void xRows;
  for (let i = 0; i < yRange.values.length; i++) {
    const yv = numericOrNullOrErr(yRange.values[i]!);
    if (isError(yv)) return yv;
    if (yv === null) continue;
    const row: number[] = [];
    let skip = false;
    for (let c = 0; c < xCols; c++) {
      const xv = numericOrNullOrErr(xMatrix[i]?.[c] ?? "");
      if (isError(xv)) return xv;
      if (xv === null) {
        skip = true;
        break;
      }
      row.push(xv);
    }
    if (skip) continue;
    ys.push(yv);
    xs.push(row);
  }
  return { ys, xs, yShape };
}

function regressMulti(ys: number[], xs: number[][], withIntercept: boolean): RegressionData | CalcError {
  const n = ys.length;
  if (n === 0) return new CalcError("#NUM!");
  const k = xs[0]?.length ?? 0;
  const vars = withIntercept ? k + 1 : k;
  const cols = n;
  if (cols <= vars) {
    // Underdetermined; still solve via normal equations if possible.
  }
  const xtx: number[][] = Array.from({ length: vars }, () => Array.from({ length: vars }, () => 0));
  const xty: number[] = Array.from({ length: vars }, () => 0);
  const rowVec = (i: number): number[] => {
    const v = [...xs[i]!];
    if (withIntercept) v.push(1);
    return v;
  };
  for (let i = 0; i < n; i++) {
    const r = rowVec(i);
    for (let a = 0; a < vars; a++) {
      xty[a] = xty[a]! + r[a]! * ys[i]!;
      for (let b = 0; b < vars; b++) xtx[a]![b] = xtx[a]![b]! + r[a]! * r[b]!;
    }
  }
  const beta = solveLinearSystem(xtx, xty);
  if (!beta) return new CalcError("#NUM!");
  // beta order is [m1, ..., mk, b]. LINEST returns [mk, ..., m1, b].
  const reorder = (values: number[]): number[] => {
    const slopes = values.slice(0, k).reverse();
    return withIntercept ? [...slopes, values[k] ?? 0] : slopes;
  };
  const coefficients = reorder(beta);
  const fitted = ys.map((_, i) => {
    const r = rowVec(i);
    return r.reduce((sum, v, j) => sum + v * beta[j]!, 0);
  });
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  const ssResid = ys.reduce((sum, y, i) => sum + (y - fitted[i]!) ** 2, 0);
  const ssTotal = ys.reduce((sum, y) => sum + (y - meanY) ** 2, 0);
  const ssReg = Math.max(0, ssTotal - ssResid);
  const df = n - vars;
  const seY = df > 0 ? Math.sqrt(ssResid / df) : 0;
  const r2 = ssTotal > 0 ? ssReg / ssTotal : 1;
  // Standard errors from covariance matrix diag * seY^2.
  const inv = invert(xtx);
  const standardErrors = inv
    ? reorder(beta.map((_, idx) => Math.sqrt(Math.max(0, inv[idx]![idx]! * seY * seY))))
    : undefined;
  const fStat = vars > 1 && df > 0 && ssResid > 0 ? (ssReg / (vars - 1)) / (ssResid / df) : 0;
  return {
    coefficients,
    standardErrors,
    r2,
    seY,
    fStat,
    df,
    ssReg,
    ssResid
  };
}

function predictMulti(data: RegressionData, xs: number[][], withIntercept: boolean): number[] | CalcError {
  const result: number[] = [];
  const k = xs[0]?.length ?? 0;
  const intercept = withIntercept ? data.coefficients[data.coefficients.length - 1] ?? 0 : 0;
  const slopeCoefficients = withIntercept ? data.coefficients.slice(0, -1) : data.coefficients;
  const beta = [...slopeCoefficients].reverse();
  for (const row of xs) {
    if (row.length < k) return new CalcError("#VALUE!");
    let value = intercept;
    for (let j = 0; j < k; j++) value += (beta[j] ?? 0) * row[j]!;
    result.push(value);
  }
  return result;
}

function linestOutput(data: RegressionData, stats: boolean): RangeValue {
  const k = data.coefficients.length;
  if (!stats) {
    return makeRange([...data.coefficients], 1, k);
  }
  // 5 rows x k columns per Excel LINEST.
  const rows = 5;
  const grid: Scalar[][] = Array.from({ length: rows }, () => Array.from({ length: k }, () => new CalcError("#N/A")));
  for (let c = 0; c < k; c++) {
    grid[0]![c] = data.coefficients[c] ?? 0;
    grid[1]![c] = data.standardErrors?.[c] ?? 0;
    if (c === 0) grid[2]![c] = data.r2 ?? 0;
    if (c === 1) grid[2]![c] = data.seY ?? 0;
    if (c === 0) grid[3]![c] = data.fStat ?? 0;
    if (c === 1) grid[3]![c] = data.df ?? 0;
    if (c === 0) grid[4]![c] = data.ssReg ?? 0;
    if (c === 1) grid[4]![c] = data.ssResid ?? 0;
  }
  return rangeFromMatrix(grid);
}

function fourierDft(values: number[], inverse: boolean): { re: number[]; im: number[] } {
  const n = values.length;
  const re: number[] = new Array(n).fill(0);
  const im: number[] = new Array(n).fill(0);
  const sign = inverse ? 1 : -1;
  for (let k = 0; k < n; k++) {
    let rr = 0;
    let ii = 0;
    for (let t = 0; t < n; t++) {
      const ang = (sign * 2 * Math.PI * k * t) / n;
      rr += values[t]! * Math.cos(ang);
      ii += values[t]! * Math.sin(ang);
    }
    re[k] = inverse ? rr / n : rr;
    im[k] = inverse ? ii / n : ii;
  }
  return { re, im };
}

registerFunctions([
  {
    name: "SUMPRODUCT",
    category: "array",
    minArgs: 1,
    fn: (ctx) => {
      if (ctx.args.length === 0) return new CalcError("#VALUE!");
      const arrays = ctx.args.map((a) => asRangeValue(a));
      const len = arrays[0]!.values.length;
      const shape = arrays[0]!;
      for (const a of arrays) {
        if (a.values.length !== len || a.rows !== shape.rows || a.cols !== shape.cols) return new CalcError("#VALUE!");
      }
      let total = 0;
      for (let i = 0; i < len; i++) {
        let product = 1;
        for (const a of arrays) {
          const v = a.values[i]!;
          if (isError(v)) return v;
          if (typeof v === "number") product *= v;
          else product *= 0;
        }
        total += product;
      }
      return total;
    }
  },
  {
    name: "SUMX2MY2",
    category: "array",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = asRangeValue(arg(ctx, 0));
      const b = asRangeValue(arg(ctx, 1));
      if (a.values.length !== b.values.length) return new CalcError("#N/A");
      let total = 0;
      for (let i = 0; i < a.values.length; i++) {
        const x = a.values[i]!;
        const y = b.values[i]!;
        if (isError(x)) return x;
        if (isError(y)) return y;
        if (typeof x === "number" && typeof y === "number") total += x * x - y * y;
      }
      return total;
    }
  },
  {
    name: "SUMX2PY2",
    category: "array",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = asRangeValue(arg(ctx, 0));
      const b = asRangeValue(arg(ctx, 1));
      if (a.values.length !== b.values.length) return new CalcError("#N/A");
      let total = 0;
      for (let i = 0; i < a.values.length; i++) {
        const x = a.values[i]!;
        const y = b.values[i]!;
        if (isError(x)) return x;
        if (isError(y)) return y;
        if (typeof x === "number" && typeof y === "number") total += x * x + y * y;
      }
      return total;
    }
  },
  {
    name: "SUMXMY2",
    category: "array",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = asRangeValue(arg(ctx, 0));
      const b = asRangeValue(arg(ctx, 1));
      if (a.values.length !== b.values.length) return new CalcError("#N/A");
      let total = 0;
      for (let i = 0; i < a.values.length; i++) {
        const x = a.values[i]!;
        const y = b.values[i]!;
        if (isError(x)) return x;
        if (isError(y)) return y;
        if (typeof x === "number" && typeof y === "number") total += (x - y) ** 2;
      }
      return total;
    }
  },
  {
    name: "MMULT",
    category: "array",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = asRangeValue(arg(ctx, 0));
      const b = asRangeValue(arg(ctx, 1));
      if (a.rows !== b.rows && a.cols !== b.rows) return new CalcError("#VALUE!");
      if (a.cols !== b.rows) return new CalcError("#VALUE!");
      const m1 = matrixFromRange(a);
      const m2 = matrixFromRange(b);
      const out: Scalar[][] = [];
      for (let i = 0; i < a.rows; i++) {
        const row: Scalar[] = [];
        for (let j = 0; j < b.cols; j++) {
          let sum = 0;
          for (let k = 0; k < a.cols; k++) {
            const av = m1[i]?.[k] ?? "";
            const bv = m2[k]?.[j] ?? "";
            if (isError(av)) return av;
            if (isError(bv)) return bv;
            if (typeof av !== "number" || typeof bv !== "number") return new CalcError("#VALUE!");
            sum += av * bv;
          }
          row.push(sum);
        }
        out.push(row);
      }
      return rangeFromMatrix(out);
    }
  },
  {
    name: "MDETERM",
    category: "array",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      if (rv.rows !== rv.cols) return new CalcError("#VALUE!");
      const m = matrixFromRange(rv);
      const nums: number[][] = [];
      for (const row of m) {
        const r: number[] = [];
        for (const v of row) {
          if (isError(v)) return v;
          if (typeof v !== "number") return new CalcError("#VALUE!");
          r.push(v);
        }
        nums.push(r);
      }
      return determinant(nums);
    }
  },
  {
    name: "MINVERSE",
    category: "array",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const rv = asRangeValue(arg(ctx, 0));
      if (rv.rows !== rv.cols) return new CalcError("#VALUE!");
      const m = matrixFromRange(rv);
      const nums: number[][] = [];
      for (const row of m) {
        const r: number[] = [];
        for (const v of row) {
          if (isError(v)) return v;
          if (typeof v !== "number") return new CalcError("#VALUE!");
          r.push(v);
        }
        nums.push(r);
      }
      const inv = invert(nums);
      if (!inv) return new CalcError("#NUM!");
      return rangeFromMatrix(inv);
    }
  },
  {
    name: "MUNIT",
    category: "array",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const nRaw = numArg(ctx, 0);
      if (isError(nRaw)) return nRaw;
      const n = Math.trunc(nRaw);
      if (n < 1 || n > 1000) return new CalcError("#VALUE!");
      const out: Scalar[][] = Array.from({ length: n }, (_, r) =>
        Array.from({ length: n }, (_, c) => (r === c ? 1 : 0))
      );
      return rangeFromMatrix(out);
    }
  },
  {
    name: "FREQUENCY",
    category: "array",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const data = asRangeValue(arg(ctx, 0));
      const bins = asRangeValue(arg(ctx, 1));
      const dataNums: number[] = [];
      for (const v of data.values) {
        if (isError(v)) return v;
        if (typeof v === "number") dataNums.push(v);
      }
      const bounds: number[] = [];
      for (const v of bins.values) {
        if (isError(v)) return v;
        if (typeof v === "number") bounds.push(v);
      }
      if (bounds.length === 0) return new CalcError("#N/A");
      const counts = new Array<number>(bounds.length + 1).fill(0);
      for (const d of dataNums) {
        let idx = 0;
        while (idx < bounds.length && d > bounds[idx]!) idx++;
        counts[idx] = counts[idx]! + 1;
      }
      return makeRange(counts, bounds.length + 1, 1);
    }
  },
  {
    name: "LINEST",
    category: "array",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const pairs = extractPairs(arg(ctx, 0), arg(ctx, 1));
      if (isError(pairs)) return pairs;
      let withIntercept = true;
      if (arg(ctx, 2) !== undefined) {
        const b = asBool(arg(ctx, 2));
        if (isError(b)) return b;
        withIntercept = b as boolean;
      }
      let stats = false;
      if (arg(ctx, 3) !== undefined) {
        const b = asBool(arg(ctx, 3));
        if (isError(b)) return b;
        stats = b as boolean;
      }
      const reg = regressMulti(pairs.ys, pairs.xs, withIntercept);
      if (isError(reg)) return reg;
      return linestOutput(reg, stats);
    }
  },
  {
    name: "LOGEST",
    category: "array",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const pairs = extractPairs(arg(ctx, 0), arg(ctx, 1));
      if (isError(pairs)) return pairs;
      let withIntercept = true;
      if (arg(ctx, 2) !== undefined) {
        const b = asBool(arg(ctx, 2));
        if (isError(b)) return b;
        withIntercept = b as boolean;
      }
      let stats = false;
      if (arg(ctx, 3) !== undefined) {
        const b = asBool(arg(ctx, 3));
        if (isError(b)) return b;
        stats = b as boolean;
      }
      const logYs: number[] = [];
      for (const y of pairs.ys) {
        if (y <= 0) return new CalcError("#NUM!");
        logYs.push(Math.log(y));
      }
      const reg = regressMulti(logYs, pairs.xs, withIntercept);
      if (isError(reg)) return reg;
      const transformed: RegressionData = {
        ...reg,
        coefficients: reg.coefficients.map((c) => Math.exp(c))
      };
      return linestOutput(transformed, stats);
    }
  },
  {
    name: "TREND",
    category: "array",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const pairs = extractPairs(arg(ctx, 0), arg(ctx, 1));
      if (isError(pairs)) return pairs;
      let withIntercept = true;
      if (arg(ctx, 3) !== undefined) {
        const b = asBool(arg(ctx, 3));
        if (isError(b)) return b;
        withIntercept = b as boolean;
      }
      const reg = regressMulti(pairs.ys, pairs.xs, withIntercept);
      if (isError(reg)) return reg;
      let preds: number[] | CalcError;
      if (arg(ctx, 2) === undefined) {
        // Omitted new_x predicts at the original observation points.
        preds = predictMulti(reg, pairs.xs, withIntercept);
      } else {
        const newXRange = asRangeValue(arg(ctx, 2));
        const xs: number[][] = [];
        const varCount = pairs.xs[0]?.length ?? 1;
        // A single row/col of length varCount is one observation vector.
        if (varCount > 1 && newXRange.values.length === varCount && (newXRange.rows === 1 || newXRange.cols === 1)) {
          const vec: number[] = [];
          for (const v of newXRange.values) {
            if (isError(v)) return v;
            if (typeof v !== "number") return new CalcError("#VALUE!");
            vec.push(v);
          }
          xs.push(vec);
        } else {
          const newMatrix = matrixFromRange(newXRange);
          if (newXRange.cols === 1) {
            for (const row of newMatrix) {
              const v = row[0]!;
              if (isError(v)) return v;
              if (typeof v !== "number") return new CalcError("#VALUE!");
              xs.push([v]);
            }
          } else if (newXRange.rows === 1) {
            for (const v of newXRange.values) {
              if (isError(v)) return v;
              if (typeof v !== "number") return new CalcError("#VALUE!");
              xs.push([v]);
            }
          } else {
            for (let r = 0; r < newMatrix.length; r++) {
              const row: number[] = [];
              for (let c = 0; c < newMatrix[r]!.length; c++) {
                const v = newMatrix[r]![c]!;
                if (isError(v)) return v;
                if (typeof v !== "number") return new CalcError("#VALUE!");
                row.push(v);
              }
              xs.push(row);
            }
          }
        }
        preds = predictMulti(reg, xs, withIntercept);
      }
      if (isError(preds)) return preds;
      const list = preds as number[];
      if (pairs.yShape.rows === 1 && pairs.yShape.cols > 1) return makeRange(list, 1, list.length);
      return makeRange(list, list.length, 1);
    }
  },
  {
    name: "GROWTH",
    category: "array",
    minArgs: 1,
    maxArgs: 4,
    fn: (ctx) => {
      const pairs = extractPairs(arg(ctx, 0), arg(ctx, 1));
      if (isError(pairs)) return pairs;
      let withIntercept = true;
      if (arg(ctx, 3) !== undefined) {
        const b = asBool(arg(ctx, 3));
        if (isError(b)) return b;
        withIntercept = b as boolean;
      }
      const logYs: number[] = [];
      for (const y of pairs.ys) {
        if (y <= 0) return new CalcError("#NUM!");
        logYs.push(Math.log(y));
      }
      const reg = regressMulti(logYs, pairs.xs, withIntercept);
      if (isError(reg)) return reg;
      let newXs: number[][];
      let shapeRows = pairs.xs.length;
      let shapeCols = 1;
      if (arg(ctx, 2) === undefined) {
        newXs = pairs.xs;
        if (pairs.yShape.rows === 1) {
          shapeRows = 1;
          shapeCols = pairs.xs.length;
        }
      } else {
        const newRange = asRangeValue(arg(ctx, 2));
        newXs = [];
        if (newRange.cols === 1) {
          for (const v of newRange.values) {
            if (isError(v)) return v;
            if (typeof v !== "number") return new CalcError("#VALUE!");
            newXs.push([v]);
          }
          shapeRows = newXs.length;
          shapeCols = 1;
        } else if (newRange.rows === 1) {
          for (const v of newRange.values) {
            if (isError(v)) return v;
            if (typeof v !== "number") return new CalcError("#VALUE!");
            newXs.push([v]);
          }
          shapeRows = 1;
          shapeCols = newXs.length;
        } else {
          const m = matrixFromRange(newRange);
          for (let r = 0; r < m.length; r++) {
            const row: number[] = [];
            for (let c = 0; c < m[r]!.length; c++) {
              const v = m[r]![c]!;
              if (isError(v)) return v;
              if (typeof v !== "number") return new CalcError("#VALUE!");
              row.push(v);
            }
            newXs.push(row);
          }
          shapeRows = newRange.rows;
          shapeCols = newRange.cols;
        }
      }
      const preds = predictMulti(reg, newXs, withIntercept);
      if (isError(preds)) return preds;
      const values = (preds as number[]).map((v) => {
        const r = Math.exp(v);
        return Number.isFinite(r) ? r : new CalcError("#NUM!");
      });
      return makeRange(values, shapeRows, shapeCols);
    }
  },
  {
    name: "FOURIER",
    category: "array",
    minArgs: 2,
    maxArgs: 5,
    fn: (ctx) => {
      const data = asRangeValue(arg(ctx, 0));
      const flagRaw = numArg(ctx, 1);
      if (isError(flagRaw)) return flagRaw;
      const inverse = Math.trunc(flagRaw) === 1;
      const nums: number[] = [];
      for (const v of data.values) {
        if (isError(v)) return v;
        if (typeof v === "number") nums.push(v);
        else return new CalcError("#VALUE!");
      }
      if (!nums.length) return new CalcError("#VALUE!");
      const { re, im } = fourierDft(nums, inverse);
      const out: Scalar[][] = [];
      const n = nums.length;
      // Return complex numbers as text pairs in one column (re, im) or two columns.
      const rows: Scalar[][] = [];
      for (let i = 0; i < n; i++) {
        const imVal = im[i]!;
        if (Math.abs(imVal) < 1e-12) rows.push([re[i]!]);
        else rows.push([`${re[i]}+${imVal}i`]);
      }
      void out;
      return rangeFromMatrix(rows);
    }
  },
  {
    name: "MVALUE",
    category: "array",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const source = arg(ctx, 0);
      if (isError(source)) return source;
      if (source === undefined || !isRange(source)) return new CalcError("#VALUE!");
      let row: number;
      let col: number;
      const rowRaw = numArg(ctx, 1);
      const colRaw = numArg(ctx, 2);
      if (isError(rowRaw)) return rowRaw;
      if (isError(colRaw)) return colRaw;
      row = Math.trunc(rowRaw);
      col = Math.trunc(colRaw);
      // Calc's MVALUE uses 0-based row and column indexes:
      // MVALUE(Matrix; Row; Column).
      if (row < 0 || col < 0 || row >= source.rows || col >= source.cols) return new CalcError("#VALUE!");
      const value = source.values[row * source.cols + col] ?? "";
      return isError(value) ? value : value;
    }
  }
]);

