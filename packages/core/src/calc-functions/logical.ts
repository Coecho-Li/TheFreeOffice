/**
 * Logical functions (IF/IFERROR/IFNA/AND/OR/XOR/NOT/IFS/SWITCH/TRUE/FALSE).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext } from "./types.ts";
import {
  arg,
  argCountError,
  asBool,
  compareValues,
  firstError,
  flatten,
  isError,
  isRange,
  scalarArg,
  scalarOf,
  asNumber
} from "./values.ts";

function logicalValues(ctx: FunctionContext): boolean[] | CalcError {
  const out: boolean[] = [];
  for (const a of ctx.args) {
    if (isError(a)) return a;
    if (isRange(a)) {
      for (const v of a.values) {
        if (isError(v)) return v;
        if (typeof v === "boolean") out.push(v);
        else if (typeof v === "number") out.push(v !== 0);
        // Text and empty cells inside ranges are ignored by AND/OR/XOR.
      }
    } else if (typeof a === "string") {
      const upper = a.trim().toUpperCase();
      if (upper === "TRUE") out.push(true);
      else if (upper === "FALSE") out.push(false);
      else if (a.trim() === "") continue;
      else {
        const n = Number(a.trim());
        if (Number.isFinite(n)) out.push(n !== 0);
        else return new CalcError("#VALUE!");
      }
    } else if (typeof a === "boolean") out.push(a);
    else if (typeof a === "number") out.push(a !== 0);
  }
  return out;
}

registerFunctions([
  {
    name: "IF",
    category: "logical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const err = argCountError(ctx, 2, 3);
      if (err) return err;
      const cond = asBool(arg(ctx, 0));
      if (isError(cond)) return cond;
      if (cond) return arg(ctx, 1) ?? "";
      return arg(ctx, 2) ?? "";
    }
  },
  {
    name: "IFERROR",
    category: "logical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const err = argCountError(ctx, 2, 2);
      if (err) return err;
      const value = arg(ctx, 0);
      if (isError(value)) return arg(ctx, 1) ?? "";
      if (isRange(value) && value.values.some((v) => isError(v))) return arg(ctx, 1) ?? "";
      return value ?? "";
    }
  },
  {
    name: "IFNA",
    category: "logical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const err = argCountError(ctx, 2, 2);
      if (err) return err;
      const value = arg(ctx, 0);
      if (isError(value) && value.code === "#N/A") return arg(ctx, 1) ?? "";
      if (isRange(value) && value.values.some((v) => isError(v) && v.code === "#N/A")) return arg(ctx, 1) ?? "";
      return value ?? "";
    }
  },
  {
    name: "AND",
    category: "logical",
    fn: (ctx) => {
      const err = firstError(ctx.args);
      if (err) return err;
      const vals = logicalValues(ctx);
      if (isError(vals)) return vals;
      if (vals.length === 0) return new CalcError("#VALUE!");
      return vals.every(Boolean);
    }
  },
  {
    name: "OR",
    category: "logical",
    fn: (ctx) => {
      const err = firstError(ctx.args);
      if (err) return err;
      const vals = logicalValues(ctx);
      if (isError(vals)) return vals;
      if (vals.length === 0) return new CalcError("#VALUE!");
      return vals.some(Boolean);
    }
  },
  {
    name: "XOR",
    category: "logical",
    fn: (ctx) => {
      const err = firstError(ctx.args);
      if (err) return err;
      const vals = logicalValues(ctx);
      if (isError(vals)) return vals;
      if (vals.length === 0) return new CalcError("#VALUE!");
      return vals.filter(Boolean).length % 2 === 1;
    }
  },
  {
    name: "NOT",
    category: "logical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      if (!arg(ctx, 0)) return new CalcError("#VALUE!");
      const b = asBool(arg(ctx, 0));
      return isError(b) ? b : !b;
    }
  },
  {
    name: "TRUE",
    category: "logical",
    minArgs: 0,
    maxArgs: 0,
    fn: () => true
  },
  {
    name: "FALSE",
    category: "logical",
    minArgs: 0,
    maxArgs: 0,
    fn: () => false
  },
  {
    name: "IFS",
    category: "logical",
    minArgs: 2,
    fn: (ctx) => {
      if (ctx.args.length < 2 || ctx.args.length % 2 !== 0) return new CalcError("#VALUE!");
      for (let i = 0; i < ctx.args.length; i += 2) {
        const cond = asBool(arg(ctx, i));
        if (isError(cond)) return cond;
        if (cond) return arg(ctx, i + 1) ?? "";
      }
      return new CalcError("#N/A");
    }
  },
  {
    name: "SWITCH",
    category: "logical",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const target = scalarOf(arg(ctx, 0));
      if (isError(target)) return target;
      let i = 1;
      while (i + 1 < ctx.args.length) {
        const candidate = scalarOf(arg(ctx, i));
        if (isError(candidate)) return candidate;
        if (compareValues(target, candidate, "=") === true) return arg(ctx, i + 1) ?? "";
        i += 2;
      }
      return i < ctx.args.length ? arg(ctx, i) ?? "" : new CalcError("#N/A");
    }
  }
]);
