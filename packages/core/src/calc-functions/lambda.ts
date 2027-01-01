/**
 * Lambda / LET / MAP / REDUCE / SCAN / BYROW / BYCOL / MAKEARRAY support.
 *
 * LAMBDA and LET are parsed lazily by ../calc.ts (which creates and invokes
 * LambdaValue closures); the remaining functions consume closures through the
 * registry.  This module deliberately does not import ../calc.ts, so the
 * dependency direction stays acyclic: calc.ts -> index.ts -> lambda.ts.
 * Behaviour follows LibreOffice Calc / OpenFormula semantics (MPL-2.0
 * reference, clean-room TypeScript implementation).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext, FunctionDefinition, RangeValue, Scalar } from "./types.ts";
import { asNumber, asRangeValue, isError, isOmitted, isRange } from "./values.ts";

export interface LambdaValue {
  readonly kind: "lambda";
  /** Parameter names in upper case, in declaration order. */
  readonly params: string[];
  /** Evaluate the body with already-evaluated argument values. */
  readonly invoke: (args: LambdaEvalValue[]) => LambdaEvalValue;
}

/** A lambda body may produce either a regular value or another closure. */
export type LambdaEvalValue = EvalValue | LambdaValue;

/** Maximum nested LAMBDA invocations in one formula evaluation. */
export const MAX_LAMBDA_DEPTH = 64;
/** Maximum parameters per LAMBDA (and bindings per LET). */
export const MAX_LAMBDA_PARAMS = 255;
/** Maximum cells produced/consumed by array-lambda functions. */
export const MAX_LAMBDA_ARRAY_CELLS = 100000;
/** Maximum LAMBDA invocations per formula evaluation. */
export const MAX_LAMBDA_CALLS = 1000000;

export function isLambdaValue(value: unknown): value is LambdaValue {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "lambda" &&
    typeof (value as { invoke?: unknown }).invoke === "function"
  );
}

function fail(code = "#VALUE!"): CalcError {
  return new CalcError(code);
}

function lambdaArg(args: readonly LambdaEvalValue[], index: number): LambdaValue | CalcError {
  const value = args[index];
  if (isError(value)) return value;
  if (isLambdaValue(value)) return value;
  return fail();
}

function arrayArg(value: EvalValue | undefined): RangeValue | CalcError {
  if (value === undefined || isOmitted(value)) {
    return { kind: "range", values: [""], rows: 1, cols: 1 };
  }
  if (isError(value)) return value;
  if (isLambdaValue(value)) return fail();
  return asRangeValue(value);
}

function withinCellLimit(rows: number, cols: number): boolean {
  if (!Number.isFinite(rows) || !Number.isFinite(cols)) return false;
  if (rows < 0 || cols < 0) return false;
  if (rows > MAX_LAMBDA_ARRAY_CELLS || cols > MAX_LAMBDA_ARRAY_CELLS) return false;
  return rows * cols <= MAX_LAMBDA_ARRAY_CELLS;
}

function scalarResult(value: LambdaEvalValue): Scalar {
  if (isLambdaValue(value)) return new CalcError("#CALC!");
  const ev = value as EvalValue;
  if (isOmitted(ev)) return "";
  if (isRange(ev)) return ev.values[0] ?? "";
  return ev;
}

function positiveDimension(value: EvalValue | undefined): number | CalcError {
  if (value === undefined || isOmitted(value)) return fail();
  const n = asNumber(value);
  if (isError(n)) return n;
  if (!Number.isFinite(n)) return fail("#NUM!");
  const i = Math.trunc(n);
  if (i <= 0) return fail();
  return i;
}

function makeMatrix(values: Scalar[], rows: number, cols: number): RangeValue {
  return { kind: "range", values, rows, cols };
}

function lambdaFunction(
  name: string,
  category: string,
  minArgs: number,
  maxArgs: number | null,
  alias: string,
  fn: (ctx: FunctionContext) => EvalValue
): FunctionDefinition {
  return {
    name,
    category,
    minArgs,
    maxArgs,
    aliases: [alias],
    fn
  };
}

registerFunctions([
  // LAMBDA and LET are special forms handled by the parser (they need lazy
  // evaluation); these registrations provide catalog coverage and metadata.
  lambdaFunction("LAMBDA", "lookup", 1, null, "COM.MICROSOFT.LAMBDA", () => fail()),
  lambdaFunction("LET", "lookup", 3, null, "COM.MICROSOFT.LET", () => fail()),
  lambdaFunction("MAP", "array", 2, null, "COM.MICROSOFT.MAP", (ctx) => {
    if (ctx.args.length < 2) return fail();
    const callable = lambdaArg(ctx.args, ctx.args.length - 1);
    if (isError(callable)) return callable;
    const arrays = ctx.args.slice(0, -1);
    if (!arrays.length || arrays.length > MAX_LAMBDA_PARAMS) return fail();
    if (callable.params.length !== arrays.length) return fail();
    const ranges: RangeValue[] = [];
    let rows = 0;
    let cols = 0;
    for (const a of arrays) {
      const range = arrayArg(a);
      if (isError(range)) return range;
      ranges.push(range);
      rows = Math.max(rows, range.rows);
      cols = Math.max(cols, range.cols);
    }
    if (!withinCellLimit(rows, cols)) return fail();
    const out: Scalar[] = new Array(rows * cols);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const elements: EvalValue[] = [];
        let missing = false;
        for (const range of ranges) {
          if (row >= range.rows || col >= range.cols) {
            missing = true;
            break;
          }
          elements.push(range.values[row * range.cols + col] ?? "");
        }
        // LibreOffice MAP replaces positions absent from a shorter array with #N/A.
        out[row * cols + col] = missing ? new CalcError("#N/A") : scalarResult(callable.invoke(elements));
      }
    }
    return makeMatrix(out, rows, cols);
  }),
  lambdaFunction("REDUCE", "array", 2, 3, "COM.MICROSOFT.REDUCE", (ctx) => {
    const count = ctx.args.length;
    if (count !== 2 && count !== 3) return fail();
    const callable = lambdaArg(ctx.args, count - 1);
    if (isError(callable)) return callable;
    const range = arrayArg(ctx.args[count - 2]);
    if (isError(range)) return range;
    if (callable.params.length !== 2) return fail();
    if (!withinCellLimit(range.rows, range.cols)) return fail();
    // When initial_value is omitted (two-argument form or omitted argument),
    // the first array element seeds the accumulator and iteration starts at
    // the second element (Excel / ODF behaviour).
    const initialArg = count === 3 ? ctx.args[0] : undefined;
    let accumulator: EvalValue;
    let start = 0;
    if (count === 3 && initialArg !== undefined && !isOmitted(initialArg)) {
      accumulator = initialArg;
    } else {
      if (range.values.length === 0) return 0;
      accumulator = range.values[0] ?? "";
      start = 1;
    }
    for (let i = start; i < range.values.length; i++) {
      const element = range.values[i] ?? "";
      const next = callable.invoke([accumulator, element]);
      if (isLambdaValue(next)) return fail("#CALC!");
      accumulator = scalarResult(next);
    }
    if (isLambdaValue(accumulator)) return fail("#CALC!");
    return accumulator;
  }),
  lambdaFunction("SCAN", "array", 2, 3, "COM.MICROSOFT.SCAN", (ctx) => {
    const count = ctx.args.length;
    if (count !== 2 && count !== 3) return fail();
    const callable = lambdaArg(ctx.args, count - 1);
    if (isError(callable)) return callable;
    const range = arrayArg(ctx.args[count - 2]);
    if (isError(range)) return range;
    if (callable.params.length !== 2) return fail();
    if (!withinCellLimit(range.rows, range.cols)) return fail();
    const out: Scalar[] = new Array(range.rows * range.cols);
    const initialArg = count === 3 ? ctx.args[0] : undefined;
    let accumulator: EvalValue;
    let start = 0;
    if (count === 3 && initialArg !== undefined && !isOmitted(initialArg)) {
      accumulator = initialArg;
    } else {
      if (range.values.length === 0) return makeMatrix(out, range.rows, range.cols);
      // Omitted initial value: the first element is returned unchanged and
      // seeds the accumulator for the remaining elements.
      const first = range.values[0] ?? "";
      const stored = scalarResult(first);
      out[0] = stored;
      accumulator = stored;
      start = 1;
    }
    for (let i = start; i < range.values.length; i++) {
      const element = range.values[i] ?? "";
      const next = callable.invoke([accumulator, element]);
      const stored = scalarResult(next);
      out[i] = stored;
      accumulator = stored;
    }
    return makeMatrix(out, range.rows, range.cols);
  }),
  lambdaFunction("BYROW", "array", 2, 2, "COM.MICROSOFT.BYROW", (ctx) => {
    if (ctx.args.length !== 2) return fail();
    const range = arrayArg(ctx.args[0]);
    if (isError(range)) return range;
    const callable = lambdaArg(ctx.args, 1);
    if (isError(callable)) return callable;
    if (callable.params.length !== 1) return fail();
    if (!withinCellLimit(range.rows, range.cols)) return fail();
    const out: Scalar[] = new Array(range.rows);
    for (let row = 0; row < range.rows; row++) {
      const values = range.values.slice(row * range.cols, (row + 1) * range.cols);
      const rowRange = makeMatrix(values, 1, range.cols);
      out[row] = scalarResult(callable.invoke([rowRange]));
    }
    return makeMatrix(out, range.rows, 1);
  }),
  lambdaFunction("BYCOL", "array", 2, 2, "COM.MICROSOFT.BYCOL", (ctx) => {
    if (ctx.args.length !== 2) return fail();
    const range = arrayArg(ctx.args[0]);
    if (isError(range)) return range;
    const callable = lambdaArg(ctx.args, 1);
    if (isError(callable)) return callable;
    if (callable.params.length !== 1) return fail();
    if (!withinCellLimit(range.rows, range.cols)) return fail();
    const out: Scalar[] = new Array(range.cols);
    for (let col = 0; col < range.cols; col++) {
      const values: Scalar[] = [];
      for (let row = 0; row < range.rows; row++) {
        values.push(range.values[row * range.cols + col] ?? "");
      }
      const colRange = makeMatrix(values, range.rows, 1);
      out[col] = scalarResult(callable.invoke([colRange]));
    }
    return makeMatrix(out, 1, range.cols);
  }),
  lambdaFunction("MAKEARRAY", "array", 3, 3, "COM.MICROSOFT.MAKEARRAY", (ctx) => {
    if (ctx.args.length !== 3) return fail();
    const rows = positiveDimension(ctx.args[0]);
    if (isError(rows)) return rows;
    const cols = positiveDimension(ctx.args[1]);
    if (isError(cols)) return cols;
    const callable = lambdaArg(ctx.args, 2);
    if (isError(callable)) return callable;
    if (callable.params.length !== 2) return fail();
    if (!withinCellLimit(rows, cols)) return fail();
    const out: Scalar[] = new Array(rows * cols);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        out[row * cols + col] = scalarResult(callable.invoke([row + 1, col + 1]));
      }
    }
    return makeMatrix(out, rows, cols);
  })
]);
