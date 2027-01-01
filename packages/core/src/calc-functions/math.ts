/**
 * Mathematical and trigonometric functions.
 * Behaviour follows LibreOffice Calc / Excel conventions; clean-room
 * TypeScript implementations informed by LibreOffice's function catalogue.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext, RangeValue } from "./types.ts";
import {
  arg,
  argCountError,
  asNumber,
  asRangeValue,
  collectNumbers,
  criteriaMatcher,
  firstError,
  flatten,
  isError,
  isRange,
  numArg,
  scalarOf,
  roundHalfAwayFromZero
} from "./values.ts";
import { median, percentileExc, percentileInc, quartileExc, quartileInc, variance, stddev, modeSingle } from "./stats-core.ts";

function n(ctx: FunctionContext, i: number, fallback?: number): number | CalcError {
  return numArg(ctx, i, fallback);
}

function unary(ctx: FunctionContext, fn: (x: number) => number | CalcError): number | CalcError {
  const x = n(ctx, 0);
  if (isError(x)) return x;
  const result = fn(x);
  return typeof result === "number" ? (Number.isFinite(result) ? result : new CalcError("#NUM!")) : result;
}

function binary(ctx: FunctionContext, fn: (a: number, b: number) => number | CalcError): number | CalcError {
  const a = n(ctx, 0);
  const b = n(ctx, 1);
  if (isError(a)) return a;
  if (isError(b)) return b;
  const result = fn(a, b);
  return typeof result === "number" ? (Number.isFinite(result) ? result : new CalcError("#NUM!")) : result;
}

function floorTo(x: number, sig: number): number {
  if (sig === 0) return 0;
  return Math.floor(x / sig) * sig;
}

function ceilTo(x: number, sig: number): number {
  if (sig === 0) return 0;
  return Math.ceil(x / sig) * sig;
}

function roundAway(x: number): number {
  return Math.sign(x) * Math.ceil(Math.abs(x));
}

function truncTowardZero(x: number): number {
  return Math.trunc(x);
}

interface CriteriaPair {
  range: RangeValue;
  match: (v: EvalValue) => boolean;
}

function criteriaPairs(ctx: FunctionContext, start: number): CriteriaPair[] | CalcError {
  if ((ctx.args.length - start) % 2 !== 0) return new CalcError("#VALUE!");
  const pairs: CriteriaPair[] = [];
  for (let i = start; i < ctx.args.length; i += 2) {
    const range = asRangeValue(arg(ctx, i));
    const criteria = scalarOf(arg(ctx, i + 1));
    pairs.push({ range, match: (v) => criteriaMatcher(criteria)(v as never) });
  }
  return pairs;
}

function allPairsMatch(pairs: CriteriaPair[], index: number): boolean {
  return pairs.every((p) => p.match(p.range.values[index] ?? ""));
}

function numericList(args: EvalValue[]): number[] | CalcError {
  return collectNumbers(args, { directConvert: true });
}

function aggregateByNumber(funcNum: number, nums: number[], extra: number | null): number | CalcError {
  switch (funcNum) {
    case 1:
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : new CalcError("#DIV/0!");
    case 2:
      return nums.length;
    case 4:
      return nums.length ? Math.max(...nums) : 0;
    case 5:
      return nums.length ? Math.min(...nums) : 0;
    case 6:
      return nums.length ? nums.reduce((a, b) => a * b, 1) : 0;
    case 7:
      return nums.length >= 2 ? stddev(nums, true) : new CalcError("#DIV/0!");
    case 8:
      return nums.length >= 1 ? stddev(nums, false) : new CalcError("#DIV/0!");
    case 9:
      return nums.reduce((a, b) => a + b, 0);
    case 10:
      return nums.length >= 2 ? variance(nums, true) : new CalcError("#DIV/0!");
    case 11:
      return nums.length >= 1 ? variance(nums, false) : new CalcError("#DIV/0!");
    case 12:
      return nums.length ? median(nums) : new CalcError("#NUM!");
    case 13: {
      const m = modeSingle(nums);
      return m === null ? new CalcError("#N/A") : m;
    }
    case 14: {
      const k = Math.trunc(extra ?? Number.NaN);
      if (!Number.isFinite(k) || k < 1 || k > nums.length) return new CalcError("#NUM!");
      return [...nums].sort((a, b) => a - b)[nums.length - k]!;
    }
    case 15: {
      const k = Math.trunc(extra ?? Number.NaN);
      if (!Number.isFinite(k) || k < 1 || k > nums.length) return new CalcError("#NUM!");
      return [...nums].sort((a, b) => a - b)[k - 1]!;
    }
    case 16: {
      const p = extra ?? Number.NaN;
      if (!Number.isFinite(p) || p < 0 || p > 1) return new CalcError("#NUM!");
      return percentileInc(nums, p);
    }
    case 17: {
      const q = extra ?? Number.NaN;
      if (!Number.isFinite(q) || q < 0 || q > 4) return new CalcError("#NUM!");
      return quartileInc(nums, q);
    }
    case 18: {
      const p = extra ?? Number.NaN;
      if (!Number.isFinite(p) || p <= 0 || p >= 1) return new CalcError("#NUM!");
      return percentileExc(nums, p);
    }
    case 19: {
      const q = extra ?? Number.NaN;
      if (!Number.isFinite(q) || q < 1 || q > 3) return new CalcError("#NUM!");
      return quartileExc(nums, q);
    }
    default:
      return new CalcError("#VALUE!");
  }
}

function countNonEmpty(args: EvalValue[]): number {
  let count = 0;
  for (const a of args) {
    if (isRange(a)) {
      for (const v of a.values) if (v !== "" && !isError(v)) count++;
    } else if (a !== "") {
      count++;
    }
  }
  return count;
}

function filterErrors(args: EvalValue[]): EvalValue[] {
  return args.map((a) => {
    if (isRange(a)) {
      return {
        ...a,
        values: a.values.map((v) => (isError(v) ? "" : v))
      };
    }
    return isError(a) ? "" : a;
  });
}

function bitArg(ctx: FunctionContext, i: number): number | CalcError {
  const x = n(ctx, i);
  if (isError(x)) return x;
  if (x < 0 || x > 281474976710655 || !Number.isInteger(x)) return new CalcError("#NUM!");
  return x;
}

registerFunctions([
  {
    name: "SUM",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      return isError(nums) ? nums : (nums as number[]).reduce((a, b) => a + b, 0);
    }
  },
  {
    name: "PRODUCT",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      if (isError(nums)) return nums;
      const list = nums as number[];
      return list.length ? list.reduce((a, b) => a * b, 1) : 0;
    }
  },
  {
    name: "SUMSQ",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      if (isError(nums)) return nums;
      return (nums as number[]).reduce((a, b) => a + b * b, 0);
    }
  },
  {
    name: "SUMIF",
    category: "math",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 2 || ctx.args.length > 3) return new CalcError("#VALUE!");
      const range = asRangeValue(arg(ctx, 0));
      const match = criteriaMatcher(scalarOf(arg(ctx, 1)));
      const sumRange = arg(ctx, 2) !== undefined ? asRangeValue(arg(ctx, 2)) : range;
      if (sumRange.values.length !== range.values.length) return new CalcError("#VALUE!");
      let total = 0;
      for (let i = 0; i < range.values.length; i++) {
        if (!match(range.values[i]!)) continue;
        const v = sumRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") total += v;
      }
      return total;
    }
  },
  {
    name: "SUMIFS",
    category: "math",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const sumRange = asRangeValue(arg(ctx, 0));
      const pairs = criteriaPairs(ctx, 1);
      if (isError(pairs)) return pairs;
      const list = pairs as CriteriaPair[];
      if (list.length === 0) return new CalcError("#VALUE!");
      if (list.some((p) => p.range.values.length !== sumRange.values.length)) return new CalcError("#VALUE!");
      let total = 0;
      for (let i = 0; i < sumRange.values.length; i++) {
        if (!allPairsMatch(list, i)) continue;
        const v = sumRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") total += v;
      }
      return total;
    }
  },
  {
    name: "PERCENTOF",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const err = argCountError(ctx, 2, 2);
      if (err) return err;
      const a = numericList([arg(ctx, 0) ?? ""]);
      const b = numericList([arg(ctx, 1) ?? ""]);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const total = (b as number[]).reduce((x, y) => x + y, 0);
      if (total === 0) return new CalcError("#DIV/0!");
      return (a as number[]).reduce((x, y) => x + y, 0) / total;
    }
  },
  {
    name: "RAWSUBTRACT",
    category: "math",
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const first = asNumber(arg(ctx, 0));
      if (isError(first)) return first;
      let total = first;
      for (let i = 1; i < ctx.args.length; i++) {
        const x = asNumber(arg(ctx, i));
        if (isError(x)) return x;
        total -= x;
      }
      return total;
    }
  },
  {
    name: "SUBTOTAL",
    category: "math",
    minArgs: 2,
    fn: (ctx) => {
      const fnRaw = n(ctx, 0);
      if (isError(fnRaw)) return fnRaw;
      const fnNum = Math.trunc(fnRaw);
      const code = fnNum > 100 ? fnNum - 100 : fnNum;
      if (code < 1 || code > 11) return new CalcError("#VALUE!");
      const refs = ctx.args.slice(1);
      if (code === 3) return countNonEmpty(refs);
      const nums = numericList(refs);
      if (isError(nums)) return nums;
      const list = nums as number[];
      switch (code) {
        case 1:
          return list.length ? list.reduce((a, b) => a + b, 0) / list.length : new CalcError("#DIV/0!");
        case 2:
          return list.length;
        case 3:
          return countNonEmpty(refs);
        case 4:
          return list.length ? Math.max(...list) : 0;
        case 5:
          return list.length ? Math.min(...list) : 0;
        case 6:
          return list.length ? list.reduce((a, b) => a * b, 1) : 0;
        case 7:
          return list.length >= 2 ? stddev(list, true) : new CalcError("#DIV/0!");
        case 8:
          return list.length >= 1 ? stddev(list, false) : new CalcError("#DIV/0!");
        case 9:
          return list.reduce((a, b) => a + b, 0);
        case 10:
          return list.length >= 2 ? variance(list, true) : new CalcError("#DIV/0!");
        case 11:
          return list.length >= 1 ? variance(list, false) : new CalcError("#DIV/0!");
        default:
          return new CalcError("#VALUE!");
      }
    }
  },
  {
    name: "AGGREGATE",
    category: "math",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const fnRaw = n(ctx, 0);
      const optionRaw = n(ctx, 1);
      if (isError(fnRaw)) return fnRaw;
      if (isError(optionRaw)) return optionRaw;
      const fnNum = Math.trunc(fnRaw);
      const option = Math.trunc(optionRaw);
      if (fnNum < 1 || fnNum > 19 || option < 0 || option > 7) return new CalcError("#VALUE!");
      const ignoreErrors = [2, 3, 6, 7].includes(option);
      let refs = ctx.args.slice(2);
      let k: number | null = null;
      if (fnNum >= 14 && fnNum <= 19) {
        if (refs.length < 2) return new CalcError("#VALUE!");
        const kArg = refs[refs.length - 1];
        refs = refs.slice(0, -1);
        const kk = asNumber(kArg);
        if (isError(kk)) return kk;
        k = kk;
      }
      if (ignoreErrors) refs = filterErrors(refs);
      if (fnNum === 3) return countNonEmpty(refs);
      const nums = numericList(refs);
      if (isError(nums)) return nums;
      if (fnNum === 2) return (nums as number[]).length;
      return aggregateByNumber(fnNum, nums as number[], k);
    }
  },
  {
    name: "ROUND",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const d = n(ctx, 1, 0);
      if (isError(x)) return x;
      if (isError(d)) return d;
      return roundHalfAwayFromZero((x as number) * Math.pow(10, Math.trunc(d as number))) / Math.pow(10, Math.trunc(d as number));
    }
  },
  {
    name: "ROUNDUP",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const d = n(ctx, 1, 0);
      if (isError(x)) return x;
      if (isError(d)) return d;
      const factor = Math.pow(10, Math.trunc(d as number));
      return (Math.sign(x as number) * Math.ceil(Math.abs((x as number) * factor))) / factor;
    }
  },
  {
    name: "ROUNDDOWN",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const d = n(ctx, 1, 0);
      if (isError(x)) return x;
      if (isError(d)) return d;
      const factor = Math.pow(10, Math.trunc(d as number));
      return Math.trunc((x as number) * factor) / factor;
    }
  },
  {
    name: "ROUNDSIG",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const digitsRaw = n(ctx, 1);
      if (isError(x)) return x;
      if (isError(digitsRaw)) return digitsRaw;
      const digits = Math.trunc(digitsRaw);
      if (x === 0) return 0;
      const exp = Math.floor(Math.log10(Math.abs(x)));
      const factor = Math.pow(10, digits - exp - 1);
      return roundHalfAwayFromZero(x * factor) / factor;
    }
  },
  {
    name: "TRUNC",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const d = n(ctx, 1, 0);
      if (isError(x)) return x;
      if (isError(d)) return d;
      const factor = Math.pow(10, Math.trunc(d as number));
      return Math.trunc((x as number) * factor) / factor;
    }
  },
  {
    name: "INT",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = n(ctx, 0);
      return isError(x) ? x : Math.floor(x);
    }
  },
  {
    name: "EVEN",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = n(ctx, 0);
      if (isError(x)) return x;
      if (x === 0) return 0;
      const sign = Math.sign(x);
      const abs = Math.ceil(Math.abs(x) / 2) * 2;
      return sign * abs;
    }
  },
  {
    name: "ODD",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = n(ctx, 0);
      if (isError(x)) return x;
      if (x === 0) return 1;
      const sign = Math.sign(x);
      let abs = Math.ceil(Math.abs(x));
      if (abs % 2 === 0) abs += 1;
      return sign * abs;
    }
  },
  {
    name: "MROUND",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const m = n(ctx, 1);
      if (isError(x)) return x;
      if (isError(m)) return m;
      if (m === 0) return 0;
      if (x !== 0 && Math.sign(x) !== Math.sign(m)) return new CalcError("#NUM!");
      const q = x / m;
      return roundHalfAwayFromZero(q) * m;
    }
  },
  {
    name: "CEILING",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      if (sig === 0) return 0;
      return ceilTo(x, sig);
    }
  },
  {
    name: "CEILING.MATH",
    aliases: ["CEILING.XCL"],
    category: "math",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      const mode = n(ctx, 2, 0);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      if (isError(mode)) return mode;
      const magnitude = Math.abs(sig);
      if (magnitude === 0) return 0;
      if (x < 0 && mode !== 0) return -Math.ceil(Math.abs(x) / magnitude) * magnitude;
      return Math.ceil(x / magnitude) * magnitude;
    }
  },
  {
    name: "CEILING.PRECISE",
    aliases: ["ISO.CEILING"],
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      const magnitude = Math.abs(sig);
      if (magnitude === 0) return 0;
      return Math.ceil(x / magnitude) * magnitude;
    }
  },
  {
    name: "FLOOR",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      if (sig === 0) return 0;
      return floorTo(x, sig);
    }
  },
  {
    name: "FLOOR.MATH",
    aliases: ["FLOOR.XCL"],
    category: "math",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      const mode = n(ctx, 2, 0);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      if (isError(mode)) return mode;
      const magnitude = Math.abs(sig);
      if (magnitude === 0) return 0;
      if (x < 0 && mode !== 0) return -Math.floor(Math.abs(x) / magnitude) * magnitude;
      return Math.floor(x / magnitude) * magnitude;
    }
  },
  {
    name: "FLOOR.PRECISE",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const sig = n(ctx, 1, 1);
      if (isError(x)) return x;
      if (isError(sig)) return sig;
      const magnitude = Math.abs(sig);
      if (magnitude === 0) return 0;
      return Math.floor(x / magnitude) * magnitude;
    }
  },
  {
    name: "ABS",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, Math.abs)
  },
  {
    name: "SIGN",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, Math.sign)
  },
  {
    name: "SQRT",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x < 0 ? new CalcError("#NUM!") : Math.sqrt(x)))
  },
  {
    name: "SQRTPI",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x < 0 ? new CalcError("#NUM!") : Math.sqrt(x * Math.PI)))
  },
  {
    name: "POWER",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        if (a === 0 && b < 0) return new CalcError("#DIV/0!");
        const r = Math.pow(a, b);
        return Number.isFinite(r) ? r : new CalcError("#NUM!");
      })
  },
  {
    name: "EXP",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, Math.exp)
  },
  {
    name: "LN",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x <= 0 ? new CalcError("#NUM!") : Math.log(x)))
  },
  {
    name: "LOG10",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x <= 0 ? new CalcError("#NUM!") : Math.log10(x)))
  },
  {
    name: "LOG",
    category: "math",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = n(ctx, 0);
      const base = n(ctx, 1, 10);
      if (isError(x)) return x;
      if (isError(base)) return base;
      if (x <= 0 || base <= 0 || base === 1) return new CalcError("#NUM!");
      return Math.log(x) / Math.log(base);
    }
  },
  {
    name: "MOD",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        if (b === 0) return new CalcError("#DIV/0!");
        return a - b * Math.floor(a / b);
      })
  },
  {
    name: "QUOTIENT",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        if (b === 0) return new CalcError("#DIV/0!");
        return Math.trunc(a / b);
      })
  },
  {
    name: "FACT",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unary(ctx, (x) => {
        if (x < 0) return new CalcError("#NUM!");
        const nInt = Math.trunc(x);
        if (nInt > 170) return new CalcError("#NUM!");
        let r = 1;
        for (let i = 2; i <= nInt; i++) r *= i;
        return r;
      })
  },
  {
    name: "FACTDOUBLE",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unary(ctx, (x) => {
        if (x < 0) return new CalcError("#NUM!");
        const nInt = Math.trunc(x);
        if (nInt > 300) return new CalcError("#NUM!");
        let r = 1;
        for (let i = nInt; i >= 2; i -= 2) r *= i;
        return r;
      })
  },
  {
    name: "COMBIN",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        const nInt = Math.trunc(a);
        const k = Math.trunc(b);
        if (nInt < 0 || k < 0 || k > nInt) return new CalcError("#NUM!");
        if (k === 0 || k === nInt) return 1;
        let r = 1;
        const kk = Math.min(k, nInt - k);
        for (let i = 1; i <= kk; i++) r = (r * (nInt - kk + i)) / i;
        return r;
      })
  },
  {
    name: "COMBINA",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        const nInt = Math.trunc(a);
        const k = Math.trunc(b);
        if (nInt < 0 || k < 0) return new CalcError("#NUM!");
        if (nInt === 0 && k === 0) return 1;
        if (nInt === 0) return 0;
        const total = nInt + k - 1;
        if (k === 0 || k === total) return 1;
        let r = 1;
        const kk = Math.min(k, total - k);
        for (let i = 1; i <= kk; i++) r = (r * (total - kk + i)) / i;
        return r;
      })
  },
  {
    name: "PERMUT",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        const nInt = Math.trunc(a);
        const k = Math.trunc(b);
        if (nInt < 0 || k < 0 || k > nInt) return new CalcError("#NUM!");
        let r = 1;
        for (let i = 0; i < k; i++) r *= nInt - i;
        return r;
      })
  },
  {
    name: "PERMUTATIONA",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (a, b) => {
        const nInt = Math.trunc(a);
        const k = Math.trunc(b);
        if (nInt < 0 || k < 0) return new CalcError("#NUM!");
        return Math.pow(nInt, k);
      })
  },
  {
    name: "MULTINOMIAL",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      if (isError(nums)) return nums;
      const ints = (nums as number[]).map((x) => Math.trunc(x));
      if (ints.some((x) => x < 0)) return new CalcError("#NUM!");
      const total = ints.reduce((a, b) => a + b, 0);
      if (total > 170) return new CalcError("#NUM!");
      let factorials = 1;
      for (const x of ints) {
        let f = 1;
        for (let i = 2; i <= x; i++) f *= i;
        factorials *= f;
      }
      let tf = 1;
      for (let i = 2; i <= total; i++) tf *= i;
      return tf / factorials;
    }
  },
  {
    name: "GCD",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      if (isError(nums)) return nums;
      if (!(nums as number[]).length) return 0;
      if ((nums as number[]).some((x) => x < 0)) return new CalcError("#NUM!");
      const ints = (nums as number[]).map((x) => Math.abs(Math.trunc(x)));
      let g = ints[0] ?? 0;
      for (let i = 1; i < ints.length; i++) {
        let a = g;
        let b = ints[i]!;
        while (b !== 0) {
          const t = a % b;
          a = b;
          b = t;
        }
        g = a;
      }
      return g;
    }
  },
  {
    name: "LCM",
    category: "math",
    fn: (ctx) => {
      const nums = numericList(ctx.args);
      if (isError(nums)) return nums;
      if (!(nums as number[]).length) return 1;
      if ((nums as number[]).some((x) => x < 0)) return new CalcError("#NUM!");
      const ints = (nums as number[]).map((x) => Math.abs(Math.trunc(x)));
      let l = ints[0] ?? 1;
      for (let i = 1; i < ints.length; i++) {
        const b = ints[i]!;
        if (l === 0 || b === 0) return 0;
        let a = l;
        let bb = b;
        while (bb !== 0) {
          const t = a % bb;
          a = bb;
          bb = t;
        }
        l = (l / a) * b;
      }
      return l;
    }
  },
  {
    name: "PI",
    category: "math",
    minArgs: 0,
    maxArgs: 0,
    fn: () => Math.PI
  },
  {
    name: "DEGREES",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x * 180) / Math.PI)
  },
  {
    name: "RADIANS",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unary(ctx, (x) => (x * Math.PI) / 180)
  },
  { name: "SIN", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.sin) },
  { name: "COS", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.cos) },
  { name: "TAN", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.tan) },
  {
    name: "COT",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unary(ctx, (x) => {
        const t = Math.tan(x);
        return t === 0 ? new CalcError("#DIV/0!") : 1 / t;
      })
  },
  {
    name: "SEC",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unary(ctx, (x) => {
        const c = Math.cos(x);
        return c === 0 ? new CalcError("#DIV/0!") : 1 / c;
      })
  },
  {
    name: "CSC",
    category: "math",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unary(ctx, (x) => {
        const s = Math.sin(x);
        return s === 0 ? new CalcError("#DIV/0!") : 1 / s;
      })
  },
  { name: "SINH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.sinh) },
  { name: "COSH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.cosh) },
  { name: "TANH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.tanh) },
  { name: "COTH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.tanh(x) === 0 ? new CalcError("#DIV/0!") : 1 / Math.tanh(x))) },
  { name: "SECH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => 1 / Math.cosh(x)) },
  { name: "CSCH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.sinh(x) === 0 ? new CalcError("#DIV/0!") : 1 / Math.sinh(x))) },
  { name: "ASIN", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.abs(x) > 1 ? new CalcError("#NUM!") : Math.asin(x))) },
  { name: "ACOS", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.abs(x) > 1 ? new CalcError("#NUM!") : Math.acos(x))) },
  { name: "ATAN", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.atan) },
  {
    name: "ATAN2",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) =>
      binary(ctx, (x, y) => {
        if (x === 0 && y === 0) return new CalcError("#DIV/0!");
        return Math.atan2(y, x);
      })
  },
  { name: "ACOT", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (x === 0 ? Math.PI / 2 : Math.atan(1 / x))) },
  { name: "ACOTH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.abs(x) <= 1 ? new CalcError("#NUM!") : 0.5 * Math.log((x + 1) / (x - 1)))) },
  { name: "ASINH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, Math.asinh) },
  { name: "ACOSH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (x < 1 ? new CalcError("#NUM!") : Math.acosh(x))) },
  { name: "ATANH", category: "math", minArgs: 1, maxArgs: 1, fn: (ctx) => unary(ctx, (x) => (Math.abs(x) >= 1 ? new CalcError("#NUM!") : Math.atanh(x))) },
  {
    name: "RAND",
    aliases: ["RAND.NV"],
    category: "math",
    minArgs: 0,
    maxArgs: 0,
    fn: () => Math.random()
  },
  {
    name: "RANDBETWEEN.NV",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const bottom = n(ctx, 0);
      const top = n(ctx, 1);
      if (isError(bottom)) return bottom;
      if (isError(top)) return top;
      const lo = Math.ceil(bottom);
      const hi = Math.floor(top);
      if (lo > hi) return new CalcError("#NUM!");
      return lo + Math.floor(Math.random() * (hi - lo + 1));
    }
  },
  {
    name: "RANDBETWEEN",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const bottom = n(ctx, 0);
      const top = n(ctx, 1);
      if (isError(bottom)) return bottom;
      if (isError(top)) return top;
      const lo = Math.ceil(bottom);
      const hi = Math.floor(top);
      if (lo > hi) return new CalcError("#NUM!");
      return lo + Math.floor(Math.random() * (hi - lo + 1));
    }
  },
  {
    name: "RANDARRAY",
    category: "math",
    minArgs: 0,
    maxArgs: 5,
    fn: (ctx) => {
      const rowsRaw = n(ctx, 0, 1);
      const colsRaw = n(ctx, 1, 1);
      if (isError(rowsRaw)) return rowsRaw;
      if (isError(colsRaw)) return colsRaw;
      const rows = Math.trunc(rowsRaw);
      const cols = Math.trunc(colsRaw);
      const min = n(ctx, 2, 0);
      const max = n(ctx, 3, 1);
      const whole = n(ctx, 4, 0);
      if (isError(min)) return min as CalcError;
      if (isError(max)) return max as CalcError;
      if (isError(whole)) return whole as CalcError;
      if (rows < 1 || cols < 1 || max < min) return new CalcError("#VALUE!");
      const values: number[] = [];
      for (let i = 0; i < rows * cols; i++) {
        let v = min + Math.random() * (max - min);
        if (whole) v = Math.floor(v);
        values.push(v);
      }
      return { kind: "range", values, rows, cols };
    }
  },
  {
    name: "BITAND",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = bitArg(ctx, 0);
      const b = bitArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return (a as number) & (b as number);
    }
  },
  {
    name: "BITOR",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = bitArg(ctx, 0);
      const b = bitArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return (a as number) | (b as number);
    }
  },
  {
    name: "BITXOR",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = bitArg(ctx, 0);
      const b = bitArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return (a as number) ^ (b as number);
    }
  },
  {
    name: "BITLSHIFT",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = bitArg(ctx, 0);
      const shiftRaw = n(ctx, 1);
      if (isError(a)) return a;
      if (isError(shiftRaw)) return shiftRaw;
      const shift = Math.trunc(shiftRaw);
      if (Math.abs(shift) > 53) return new CalcError("#NUM!");
      const result = shift >= 0 ? (a as number) * Math.pow(2, shift) : Math.floor((a as number) / Math.pow(2, -shift));
      if (result > 281474976710655) return new CalcError("#NUM!");
      return result;
    }
  },
  {
    name: "BITRSHIFT",
    category: "math",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = bitArg(ctx, 0);
      const shiftRaw = n(ctx, 1);
      if (isError(a)) return a;
      if (isError(shiftRaw)) return shiftRaw;
      const shift = Math.trunc(shiftRaw);
      if (Math.abs(shift) > 53) return new CalcError("#NUM!");
      const result = shift >= 0 ? Math.floor((a as number) / Math.pow(2, shift)) : (a as number) * Math.pow(2, -shift);
      if (result > 281474976710655) return new CalcError("#NUM!");
      return result;
    }
  },
  {
    name: "COLOR",
    aliases: ["ORG.LIBREOFFICE.COLOR"],
    category: "math",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const redRaw = numArg(ctx, 0);
      const greenRaw = numArg(ctx, 1);
      const blueRaw = numArg(ctx, 2);
      const alphaRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3, 0) : 0;
      if (isError(redRaw)) return redRaw;
      if (isError(greenRaw)) return greenRaw;
      if (isError(blueRaw)) return blueRaw;
      if (isError(alphaRaw)) return alphaRaw;
      const approxFloor = (x: number): number => Math.floor(x + 1e-10);
      const alpha = approxFloor(alphaRaw);
      const blue = approxFloor(blueRaw);
      const green = approxFloor(greenRaw);
      const red = approxFloor(redRaw);
      for (const c of [alpha, red, green, blue]) {
        if (c < 0 || c > 255) return new CalcError("#VALUE!");
      }
      return 256 * 256 * 256 * alpha + 256 * 256 * red + 256 * green + blue;
    }
  }
]);

