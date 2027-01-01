/**
 * Financial functions (TVM, cash-flow, depreciation, interest-rate conversion,
 * securities/bond calculations). SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext } from "./types.ts";
import {
  arg,
  argCountError,
  asBool,
  asNumber,
  asRangeValue,
  flatten,
  isError,
  numArg,
  scalarOf,
  collectNumbers,
  roundToDigits,
  textArg
} from "./values.ts";
import {
  addMonthsSerial,
  dateToSerial,
  daysInMonth,
  isLeapYear,
  scalarToSerial,
  serialFromYMD,
  serialToParts
} from "./date.ts";

function isNum(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

function yearFracFin(start: number, end: number, basis: number): number | CalcError {
  let s = Math.floor(start);
  let e = Math.floor(end);
  if (s > e) {
    const t = s;
    s = e;
    e = t;
  }
  const ps = serialToParts(s);
  const pe = serialToParts(e);
  const days = e - s;
  switch (basis) {
    case 0: {
      let y1 = ps.year, m1 = ps.month, d1 = ps.day;
      let y2 = pe.year, m2 = pe.month, d2 = pe.day;
      if (d1 === 31) d1 = 30;
      if (d2 === 31 && d1 >= 30) d2 = 30;
      if (m1 === 2 && d1 === daysInMonth(y1, 2)) {
        if (m2 === 2 && d2 === daysInMonth(y2, 2)) d2 = 30;
        d1 = 30;
      }
      return ((y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1)) / 360;
    }
    case 1: {
      if (ps.year === pe.year) return days / (isLeapYear(ps.year) ? 366 : 365);
      // Actual/Actual: use average year length over calendar years spanned.
      let total = 0;
      let count = 0;
      for (let y = ps.year; y <= pe.year; y++) {
        total += isLeapYear(y) ? 366 : 365;
        count++;
      }
      return days / (total / count);
    }
    case 2:
      return days / 360;
    case 3:
      return days / 365;
    case 4: {
      let d1 = ps.day === 31 ? 30 : ps.day;
      let d2 = pe.day === 31 ? 30 : pe.day;
      return ((pe.year - ps.year) * 360 + (pe.month - ps.month) * 30 + (d2 - d1)) / 360;
    }
    default:
      return new CalcError("#NUM!");
  }
}

function serialArg(ctx: FunctionContext, i: number): number | CalcError {
  const v = arg(ctx, i);
  if (v === undefined) return new CalcError("#VALUE!");
  const s = scalarOf(v);
  if (isError(s)) return s;
  const serial = scalarToSerial(s);
  return serial === null ? new CalcError("#VALUE!") : serial;
}

function tvmType(ctx: FunctionContext, index: number): number | CalcError {
  if (arg(ctx, index) === undefined) return 0;
  const b = asBool(arg(ctx, index));
  if (isError(b)) return b;
  return b ? 1 : 0;
}

function fvValue(rate: number, nper: number, pmt: number, pv: number, type: number): number {
  if (rate === 0) return -(pv + pmt * nper);
  const pow = Math.pow(1 + rate, nper);
  return -(pv * pow + pmt * (1 + rate * type) * ((pow - 1) / rate));
}

function pvValue(rate: number, nper: number, pmt: number, fv: number, type: number): number {
  if (rate === 0) return -(fv + pmt * nper);
  const pow = Math.pow(1 + rate, nper);
  return -(fv + pmt * (1 + rate * type) * ((pow - 1) / rate)) / pow;
}

function pmtValue(rate: number, nper: number, pv: number, fv: number, type: number): number {
  if (nper === 0) return Number.NaN;
  if (rate === 0) return -(pv + fv) / nper;
  const pow = Math.pow(1 + rate, nper);
  return -(pv * pow + fv) * rate / ((1 + rate * type) * (pow - 1));
}

function nperValue(rate: number, pmt: number, pv: number, fv: number, type: number): number {
  if (rate === 0) return -(pv + fv) / pmt;
  const num = pmt * (1 + rate * type) - fv * rate;
  const den = pv * rate + pmt * (1 + rate * type);
  if (num / den <= 0) return Number.NaN;
  return Math.log(num / den) / Math.log(1 + rate);
}

function rateValue(nper: number, pmt: number, pv: number, fv: number, type: number, guess = 0.1): number {
  if (nper <= 0) return Number.NaN;
  let r = guess;
  for (let i = 0; i < 200; i++) {
    const f = pvValue(r, nper, pmt, fv, type) - pv; // solve pvValue(r) = pv
    // Use direct TVM equation: pv*(1+r)^n + pmt*(1+r*type)*((1+r)^n-1)/r + fv = 0
    const pow = Math.pow(1 + r, nper);
    const eq = pv * pow + pmt * (1 + r * type) * ((pow - 1) / r) + fv;
    void f;
    const eps = 1e-7;
    const pow2 = Math.pow(1 + r + eps, nper);
    const eq2 = pv * pow2 + pmt * (1 + (r + eps) * type) * ((pow2 - 1) / (r + eps)) + fv;
    const deriv = (eq2 - eq) / eps;
    if (Math.abs(deriv) < 1e-14) break;
    const next = r - eq / deriv;
    if (!Number.isFinite(next)) return Number.NaN;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  return r;
}

function irrFromCashflows(values: number[], guess = 0.1): number {
  let r = guess;
  for (let iter = 0; iter < 300; iter++) {
    let f = 0;
    let df = 0;
    for (let i = 0; i < values.length; i++) {
      const t = i;
      if (t === 0) {
        f += values[i]!;
      } else {
        const denom = Math.pow(1 + r, t);
        f += values[i]! / denom;
        df -= (t * values[i]!) / (denom * (1 + r));
      }
    }
    if (Math.abs(f) < 1e-10) return r;
    if (df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next) || next <= -1) return Number.NaN;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  // Bisection fallback over (-0.9999, 10)
  const evalNpv = (rate: number): number => {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[i]! / Math.pow(1 + rate, i);
    return total;
  };
  let lo = -0.9999;
  let hi = 10;
  let flo = evalNpv(lo);
  let fhi = evalNpv(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return Number.NaN;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = evalNpv(mid);
    if (Math.abs(fm) < 1e-10) return mid;
    if (flo * fm <= 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

function dbDepreciation(cost: number, salvage: number, life: number, period: number, month: number): number {
  if (cost <= 0 || salvage < 0 || life <= 0 || period <= 0 || period > life + 1 || month < 1 || month > 12) return Number.NaN;
  if (cost < salvage) return Number.NaN;
  const rate = Math.round((1 - Math.pow(salvage / cost, 1 / life)) * 1000) / 1000;
  let total = 0;
  let dep = 0;
  for (let p = 1; p <= period; p++) {
    if (p === 1) dep = (cost * rate * month) / 12;
    else if (p === life + 1) dep = ((cost - total) * rate * (12 - month)) / 12;
    else dep = (cost - total) * rate;
    if (dep > cost - total) dep = cost - total;
    total += dep;
  }
  return period === life + 1 ? dep : dep;
}

function ddbDepreciation(cost: number, salvage: number, life: number, period: number, factor: number): number {
  if (cost <= 0 || salvage < 0 || life <= 0 || period <= 0 || factor <= 0) return Number.NaN;
  let book = cost;
  let dep = 0;
  const rate = Math.min(1, factor / life);
  for (let p = 1; p <= Math.floor(period); p++) {
    dep = book * rate;
    if (dep > book - salvage) dep = Math.max(0, book - salvage);
    book -= dep;
  }
  return dep;
}

function vdbDepreciation(cost: number, salvage: number, life: number, start: number, end: number, factor: number, noSwitch: boolean): number {
  if (cost < 0 || salvage < 0 || life <= 0 || start < 0 || end < start || factor <= 0) return Number.NaN;
  let book = cost;
  let total = 0;
  const maxPeriod = Math.ceil(end);
  const rate = Math.min(1, factor / life);
  let straight = false;
  for (let p = 1; p <= maxPeriod; p++) {
    let dep: number;
    const fracRemaining = life - (p - 1);
    const straightDep = fracRemaining > 0 ? (book - salvage) / fracRemaining : 0;
    if (!noSwitch && straight) dep = straightDep;
    else {
      dep = book * rate;
      if (dep > book - salvage) dep = Math.max(0, book - salvage);
      if (!noSwitch && straightDep > dep && p > 1) {
        straight = true;
        dep = straightDep;
      }
    }
    if (p > start) total += dep;
    book -= dep;
  }
  return total;
}

function couponDates(settlement: number, maturity: number, frequency: number): { prev: number; next: number; num: number; periodMonths: number } | CalcError {
  if (frequency !== 1 && frequency !== 2 && frequency !== 4) return new CalcError("#NUM!");
  if (settlement >= maturity) return new CalcError("#NUM!");
  const periodMonths = 12 / frequency;
  let k = 1;
  let next = maturity;
  let prev = addMonthsSerial(maturity, -periodMonths);
  // Find the coupon interval containing settlement.
  let guard = 0;
  while (settlement < prev && guard < 10000) {
    next = prev;
    prev = addMonthsSerial(maturity, -(k + 1) * periodMonths);
    k++;
    guard++;
  }
  let num = 0;
  let cursor = next;
  while (cursor > settlement) {
    num++;
    cursor = addMonthsSerial(cursor, -periodMonths);
  }
  return { prev, next, num, periodMonths };
}

function bondPrice(settlement: number, maturity: number, rate: number, yld: number, redemption: number, frequency: number, basis: number): number | CalcError {
  const coupon = couponDates(settlement, maturity, frequency);
  if (isError(coupon)) return coupon;
  const { prev, next, num, periodMonths } = coupon;
  const e = next - prev;
  const a = next - settlement;
  const dsc = yearFracFin(settlement, next, basis);
  if (isError(dsc)) return dsc;
  const eFrac = yearFracFin(prev, next, basis);
  if (isError(eFrac)) return eFrac;
  void e;
  void periodMonths;
  const couponAmount = (redemption * rate) / frequency;
  let price = 0;
  for (let k = 1; k <= num; k++) {
    const t = (k - 1) + (a / (next - prev));
    price += couponAmount / Math.pow(1 + yld / frequency, t);
  }
  price += redemption / Math.pow(1 + yld / frequency, num - 1 + a / (next - prev));
  return price;
}

function bondYield(settlement: number, maturity: number, rate: number, price: number, redemption: number, frequency: number, basis: number): number | CalcError {
  if (price <= 0) return new CalcError("#NUM!");
  let lo = -0.99;
  let hi = 10;
  const f = (y: number): number => {
    const p = bondPrice(settlement, maturity, rate, y, redemption, frequency, basis);
    return isError(p) ? Number.NaN : p - price;
  };
  let flo = f(lo);
  let fhi = f(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi)) return new CalcError("#NUM!");
  if (flo * fhi > 0) {
    for (let i = 0; i < 100; i++) {
      hi *= 2;
      fhi = f(hi);
      if (flo * fhi <= 0) break;
    }
    if (flo * fhi > 0) return new CalcError("#NUM!");
  }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < 1e-10) return mid;
    if (flo * fm <= 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

registerFunctions([
  {
    name: "FV",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const rate = numArg(ctx, 0);
      const nper = numArg(ctx, 1);
      const pmt = numArg(ctx, 2);
      const pv = numArg(ctx, 3, 0);
      const type = tvmType(ctx, 4);
      if (isError(rate)) return rate;
      if (isError(nper)) return nper;
      if (isError(pmt)) return pmt;
      if (isError(pv)) return pv;
      if (isError(type)) return type;
      const r = fvValue(rate, nper, pmt, pv, type);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "PV",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const rate = numArg(ctx, 0);
      const nper = numArg(ctx, 1);
      const pmt = numArg(ctx, 2);
      const fv = numArg(ctx, 3, 0);
      const type = tvmType(ctx, 4);
      if (isError(rate)) return rate;
      if (isError(nper)) return nper;
      if (isError(pmt)) return pmt;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      const r = pvValue(rate, nper, pmt, fv, type);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "PMT",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const rate = numArg(ctx, 0);
      const nper = numArg(ctx, 1);
      const pv = numArg(ctx, 2);
      const fv = numArg(ctx, 3, 0);
      const type = tvmType(ctx, 4);
      if (isError(rate)) return rate;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      const r = pmtValue(rate, nper, pv, fv, type);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "NPER",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const rate = numArg(ctx, 0);
      const pmt = numArg(ctx, 1);
      const pv = numArg(ctx, 2);
      const fv = numArg(ctx, 3, 0);
      const type = tvmType(ctx, 4);
      if (isError(rate)) return rate;
      if (isError(pmt)) return pmt;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      if (rate === 0 && pmt === 0) return new CalcError("#DIV/0!");
      const r = nperValue(rate, pmt, pv, fv, type);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "RATE",
    category: "financial",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const nper = numArg(ctx, 0);
      const pmt = numArg(ctx, 1);
      const pv = numArg(ctx, 2);
      const fv = numArg(ctx, 3, 0);
      const type = tvmType(ctx, 4);
      const guessRaw = arg(ctx, 5) !== undefined ? numArg(ctx, 5, 0.1) : 0.1;
      if (isError(nper)) return nper;
      if (isError(pmt)) return pmt;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      if (isError(guessRaw)) return guessRaw;
      const r = rateValue(nper, pmt, pv, fv, type, guessRaw);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "IPMT",
    category: "financial",
    minArgs: 4,
    maxArgs: 6,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const per = numArg(ctx, 1);
      const nper = numArg(ctx, 2);
      const pv = numArg(ctx, 3);
      const fv = numArg(ctx, 4, 0);
      const type = tvmType(ctx, 5);
      if (isError(rate)) return rate;
      if (isError(per)) return per;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      if (per < 1 || per > nper) return new CalcError("#NUM!");
      const pmt = pmtValue(rate, nper, pv, fv, type);
      if (!Number.isFinite(pmt)) return new CalcError("#NUM!");
      if (rate === 0) return 0;
      if (type === 1 && per === 1) return 0;
      const balance = type === 1 ? pvValue(rate, per - 1, pmt, -fv, 1) : pvValue(rate, per - 1, pmt, -fv, 0);
      const interest = balance * rate;
      return -interest;
    }
  },
  {
    name: "PPMT",
    category: "financial",
    minArgs: 4,
    maxArgs: 6,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const per = numArg(ctx, 1);
      const nper = numArg(ctx, 2);
      const pv = numArg(ctx, 3);
      const fv = numArg(ctx, 4, 0);
      const type = tvmType(ctx, 5);
      if (isError(rate)) return rate;
      if (isError(per)) return per;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (isError(type)) return type;
      if (per < 1 || per > nper) return new CalcError("#NUM!");
      const pmt = pmtValue(rate, nper, pv, fv, type);
      if (rate === 0) return pmt;
      if (type === 1 && per === 1) return pmt;
      const balance = type === 1 ? pvValue(rate, per - 1, pmt, -fv, 1) : pvValue(rate, per - 1, pmt, -fv, 0);
      const interest = balance * rate;
      return pmt + interest;
    }
  },
  {
    name: "ISPMT",
    category: "financial",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const per = numArg(ctx, 1);
      const nper = numArg(ctx, 2);
      const pv = numArg(ctx, 3);
      if (isError(rate)) return rate;
      if (isError(per)) return per;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (nper === 0) return new CalcError("#DIV/0!");
      return pv * rate * (1 - per / nper);
    }
  },
  {
    name: "CUMIPMT",
    category: "financial",
    minArgs: 6,
    maxArgs: 6,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const nper = numArg(ctx, 1);
      const pv = numArg(ctx, 2);
      const start = numArg(ctx, 3);
      const end = numArg(ctx, 4);
      const type = numArg(ctx, 5);
      if (isError(rate)) return rate;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(type)) return type;
      if (rate <= 0 || nper <= 0 || pv <= 0 || start < 1 || end < start || end > nper || (type !== 0 && type !== 1)) return new CalcError("#NUM!");
      const pmt = pmtValue(rate, nper, pv, 0, type);
      let total = 0;
      for (let per = Math.trunc(start); per <= Math.trunc(end); per++) {
        if (type === 1 && per === 1) continue;
        const balance = pvValue(rate, per - 1, pmt, 0, type);
        total += -balance * rate;
      }
      return total;
    }
  },
  {
    name: "CUMPRINC",
    category: "financial",
    minArgs: 6,
    maxArgs: 6,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const nper = numArg(ctx, 1);
      const pv = numArg(ctx, 2);
      const start = numArg(ctx, 3);
      const end = numArg(ctx, 4);
      const type = numArg(ctx, 5);
      if (isError(rate)) return rate;
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(type)) return type;
      if (rate <= 0 || nper <= 0 || pv <= 0 || start < 1 || end < start || end > nper || (type !== 0 && type !== 1)) return new CalcError("#NUM!");
      const pmt = pmtValue(rate, nper, pv, 0, type);
      let total = 0;
      for (let per = Math.trunc(start); per <= Math.trunc(end); per++) {
        if (type === 1 && per === 1) {
          total += pmt;
          continue;
        }
        const balance = pvValue(rate, per - 1, pmt, 0, type);
        total += pmt + balance * rate;
      }
      return total;
    }
  },
  {
    name: "PDURATION",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      const pv = numArg(ctx, 1);
      const fv = numArg(ctx, 2);
      if (isError(rate)) return rate;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (rate <= 0 || pv <= 0 || fv <= 0) return new CalcError("#NUM!");
      return Math.log(fv / pv) / Math.log(1 + rate);
    }
  },
  {
    name: "RRI",
    aliases: ["ZGZ"],
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const nper = numArg(ctx, 0);
      const pv = numArg(ctx, 1);
      const fv = numArg(ctx, 2);
      if (isError(nper)) return nper;
      if (isError(pv)) return pv;
      if (isError(fv)) return fv;
      if (nper <= 0 || pv === 0) return new CalcError("#NUM!");
      const ratio = fv / pv;
      if (ratio <= 0) return new CalcError("#NUM!");
      const result = Math.pow(ratio, 1 / nper) - 1;
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "NPV",
    category: "financial",
    minArgs: 2,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      if (isError(rate)) return rate;
      if (rate === -1) return new CalcError("#DIV/0!");
      const nums = collectNumbers(ctx.args.slice(1), { directConvert: true });
      if (isError(nums)) return nums;
      const list = nums as number[];
      let total = 0;
      list.forEach((v, i) => {
        total += v / Math.pow(1 + rate, i + 1);
      });
      return total;
    }
  },
  {
    name: "IRR",
    category: "financial",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const range = asRangeValue(arg(ctx, 0));
      const values: number[] = [];
      for (const v of range.values) {
        if (isError(v)) return v;
        if (typeof v === "number") values.push(v);
      }
      if (values.length < 2) return new CalcError("#NUM!");
      let hasPos = false, hasNeg = false;
      for (const v of values) {
        if (v > 0) hasPos = true;
        if (v < 0) hasNeg = true;
      }
      if (!hasPos || !hasNeg) return new CalcError("#NUM!");
      let guess = 0.1;
      if (arg(ctx, 1) !== undefined) {
        const g = numArg(ctx, 1, 0.1);
        if (isError(g)) return g;
        guess = g;
      }
      const r = irrFromCashflows(values, guess);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "MIRR",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const range = asRangeValue(arg(ctx, 0));
      const financeRaw = numArg(ctx, 1);
      const reinvestRaw = numArg(ctx, 2);
      if (isError(financeRaw)) return financeRaw;
      if (isError(reinvestRaw)) return reinvestRaw;
      const values: number[] = [];
      for (const v of range.values) {
        if (isError(v)) return v;
        if (typeof v === "number") values.push(v);
      }
      if (values.length < 2) return new CalcError("#DIV/0!");
      const n = values.length;
      let pvNeg = 0;
      let fvPos = 0;
      let hasPos = false, hasNeg = false;
      values.forEach((v, i) => {
        if (v < 0) {
          hasNeg = true;
          pvNeg += v / Math.pow(1 + financeRaw, i);
        } else if (v > 0) {
          hasPos = true;
          fvPos += v * Math.pow(1 + reinvestRaw, n - 1 - i);
        }
      });
      if (!hasNeg || !hasPos) return new CalcError("#DIV/0!");
      if (pvNeg === 0) return new CalcError("#DIV/0!");
      const ratio = -fvPos / pvNeg;
      if (ratio < 0) return new CalcError("#NUM!");
      return Math.pow(ratio, 1 / (n - 1)) - 1;
    }
  },
  {
    name: "XNPV",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const rate = numArg(ctx, 0);
      if (isError(rate)) return rate;
      const valuesRange = asRangeValue(arg(ctx, 1));
      const datesRange = asRangeValue(arg(ctx, 2));
      if (valuesRange.values.length !== datesRange.values.length) return new CalcError("#NUM!");
      const values = valuesRange.values;
      const dates = datesRange.values;
      let d0: number | null = null;
      let total = 0;
      for (let i = 0; i < values.length; i++) {
        const v = values[i]!;
        if (isError(v)) return v;
        if (typeof v !== "number") continue;
        const dRaw = dates[i]!;
        if (isError(dRaw)) return dRaw;
        const serial = scalarToSerial(dRaw);
        if (serial === null) return new CalcError("#VALUE!");
        if (d0 === null) d0 = serial;
        total += v / Math.pow(1 + rate, (serial - d0) / 365);
      }
      return total;
    }
  },
  {
    name: "XIRR",
    category: "financial",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const valuesRange = asRangeValue(arg(ctx, 0));
      const datesRange = asRangeValue(arg(ctx, 1));
      if (valuesRange.values.length !== datesRange.values.length) return new CalcError("#NUM!");
      const pairs: Array<{ v: number; d: number }> = [];
      for (let i = 0; i < valuesRange.values.length; i++) {
        const v = valuesRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v !== "number") continue;
        const dRaw = datesRange.values[i]!;
        if (isError(dRaw)) return dRaw;
        const serial = scalarToSerial(dRaw);
        if (serial === null) return new CalcError("#VALUE!");
        pairs.push({ v, d: serial });
      }
      if (pairs.length < 2) return new CalcError("#NUM!");
      const d0 = pairs[0]!.d;
      const f = (rate: number): number => {
        let total = 0;
        for (const p of pairs) total += p.v / Math.pow(1 + rate, (p.d - d0) / 365);
        return total;
      };
      let guess = 0.1;
      if (arg(ctx, 2) !== undefined) {
        const g = numArg(ctx, 2, 0.1);
        if (isError(g)) return g;
        guess = g;
      }
      let r = guess;
      for (let i = 0; i < 200; i++) {
        const fr = f(r);
        if (Math.abs(fr) < 1e-10) return r;
        const eps = 1e-7;
        const deriv = (f(r + eps) - fr) / eps;
        if (Math.abs(deriv) < 1e-14) break;
        const next = r - fr / deriv;
        if (!Number.isFinite(next) || next <= -1) return new CalcError("#NUM!");
        if (Math.abs(next - r) < 1e-10) return next;
        r = next;
      }
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "FVSCHEDULE",
    category: "financial",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const principal = numArg(ctx, 0);
      if (isError(principal)) return principal;
      const nums = collectNumbers([arg(ctx, 1) ?? ""], { directConvert: true });
      if (isError(nums)) return nums;
      let total = principal;
      for (const r of nums as number[]) total *= 1 + r;
      return total;
    }
  },
  {
    name: "SLN",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const salvage = numArg(ctx, 1);
      const life = numArg(ctx, 2);
      if (isError(cost)) return cost;
      if (isError(salvage)) return salvage;
      if (isError(life)) return life;
      if (life === 0) return new CalcError("#DIV/0!");
      return (cost - salvage) / life;
    }
  },
  {
    name: "SYD",
    category: "financial",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const salvage = numArg(ctx, 1);
      const life = numArg(ctx, 2);
      const per = numArg(ctx, 3);
      if (isError(cost)) return cost;
      if (isError(salvage)) return salvage;
      if (isError(life)) return life;
      if (isError(per)) return per;
      if (life <= 0 || per < 1 || per > life || cost < 0) return new CalcError("#NUM!");
      return ((cost - salvage) * (life - per + 1) * 2) / (life * (life + 1));
    }
  },
  {
    name: "DB",
    category: "financial",
    minArgs: 4,
    maxArgs: 5,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const salvage = numArg(ctx, 1);
      const life = numArg(ctx, 2);
      const period = numArg(ctx, 3);
      const month = numArg(ctx, 4, 12);
      if (isError(cost)) return cost;
      if (isError(salvage)) return salvage;
      if (isError(life)) return life;
      if (isError(period)) return period;
      if (isError(month)) return month;
      const result = dbDepreciation(cost, salvage, life, period, month);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "DDB",
    category: "financial",
    minArgs: 4,
    maxArgs: 5,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const salvage = numArg(ctx, 1);
      const life = numArg(ctx, 2);
      const period = numArg(ctx, 3);
      const factor = numArg(ctx, 4, 2);
      if (isError(cost)) return cost;
      if (isError(salvage)) return salvage;
      if (isError(life)) return life;
      if (isError(period)) return period;
      if (isError(factor)) return factor;
      const result = ddbDepreciation(cost, salvage, life, period, factor);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "VDB",
    category: "financial",
    minArgs: 5,
    maxArgs: 7,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const salvage = numArg(ctx, 1);
      const life = numArg(ctx, 2);
      const start = numArg(ctx, 3);
      const end = numArg(ctx, 4);
      const factor = numArg(ctx, 5, 2);
      const noSwitch = arg(ctx, 6) !== undefined ? asBool(arg(ctx, 6)) : false;
      if (isError(cost)) return cost;
      if (isError(salvage)) return salvage;
      if (isError(life)) return life;
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(factor)) return factor;
      if (isError(noSwitch)) return noSwitch;
      const result = vdbDepreciation(cost, salvage, life, start, end, factor, noSwitch as boolean);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "EFFECT",
    aliases: ["EFFECTIVE"],
    category: "financial",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const nominal = numArg(ctx, 0);
      const npery = numArg(ctx, 1);
      if (isError(nominal)) return nominal;
      if (isError(npery)) return npery;
      const n = Math.trunc(npery);
      if (nominal <= 0 || n < 1) return new CalcError("#NUM!");
      return Math.pow(1 + nominal / n, n) - 1;
    }
  },
  {
    name: "NOMINAL",
    category: "financial",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const effect = numArg(ctx, 0);
      const npery = numArg(ctx, 1);
      if (isError(effect)) return effect;
      if (isError(npery)) return npery;
      const n = Math.trunc(npery);
      if (effect <= 0 || n < 1) return new CalcError("#NUM!");
      return n * (Math.pow(1 + effect, 1 / n) - 1);
    }
  },
  {
    name: "DOLLARDE",
    category: "financial",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const fractional = numArg(ctx, 0);
      const fraction = numArg(ctx, 1);
      if (isError(fractional)) return fractional;
      if (isError(fraction)) return fraction;
      const f = Math.trunc(fraction);
      if (f < 1) return new CalcError("#NUM!");
      const sign = Math.sign(fractional);
      const abs = Math.abs(fractional);
      const whole = Math.trunc(abs);
      const frac = abs - whole;
      return sign * (whole + (frac * Math.pow(10, Math.ceil(Math.log10(f)))) / f);
    }
  },
  {
    name: "DOLLARFR",
    category: "financial",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const decimal = numArg(ctx, 0);
      const fraction = numArg(ctx, 1);
      if (isError(decimal)) return decimal;
      if (isError(fraction)) return fraction;
      const f = Math.trunc(fraction);
      if (f < 1) return new CalcError("#NUM!");
      const sign = Math.sign(decimal);
      const abs = Math.abs(decimal);
      const whole = Math.trunc(abs);
      const frac = abs - whole;
      return sign * (whole + (frac * f) / Math.pow(10, Math.ceil(Math.log10(f))));
    }
  },
  {
    name: "COUPDAYBS",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      const basis = numArg(ctx, 3, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      if (isError(basis)) return basis;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      if (isError(c)) return c;
      return settlement - c.prev;
    }
  },
  {
    name: "COUPDAYS",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      const basis = numArg(ctx, 3, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      if (isError(basis)) return basis;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      if (isError(c)) return c;
      const b = Math.trunc(basis);
      if (b === 0 || b === 4) return 360 / Math.trunc(freq);
      if (b === 1) return c.next - c.prev;
      if (b === 2) return 360 / Math.trunc(freq);
      if (b === 3) return 365 / Math.trunc(freq);
      return new CalcError("#NUM!");
    }
  },
  {
    name: "COUPDAYSNC",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      const basis = numArg(ctx, 3, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      if (isError(basis)) return basis;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      if (isError(c)) return c;
      return c.next - settlement;
    }
  },
  {
    name: "COUPNCD",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      return isError(c) ? c : c.next;
    }
  },
  {
    name: "COUPPCD",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      return isError(c) ? c : c.prev;
    }
  },
  {
    name: "COUPNUM",
    category: "financial",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const freq = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(freq)) return freq;
      const c = couponDates(settlement, maturity, Math.trunc(freq));
      return isError(c) ? c : c.num;
    }
  },
  {
    name: "DISC",
    category: "financial",
    minArgs: 5,
    maxArgs: 5,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const price = numArg(ctx, 2);
      const redemption = numArg(ctx, 3);
      const basisRaw = numArg(ctx, 4, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(price)) return price;
      if (isError(redemption)) return redemption;
      if (isError(basisRaw)) return basisRaw;
      if (price <= 0 || redemption <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const yf = yearFracFin(settlement, maturity, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      if (yf === 0) return new CalcError("#DIV/0!");
      return ((redemption - price) / redemption) / yf;
    }
  },
  {
    name: "INTRATE",
    category: "financial",
    minArgs: 5,
    maxArgs: 5,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const investment = numArg(ctx, 2);
      const redemption = numArg(ctx, 3);
      const basisRaw = numArg(ctx, 4, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(investment)) return investment;
      if (isError(redemption)) return redemption;
      if (isError(basisRaw)) return basisRaw;
      if (investment <= 0 || redemption <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const yf = yearFracFin(settlement, maturity, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      if (yf === 0) return new CalcError("#DIV/0!");
      return ((redemption - investment) / investment) / yf;
    }
  },
  {
    name: "RECEIVED",
    category: "financial",
    minArgs: 5,
    maxArgs: 5,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const investment = numArg(ctx, 2);
      const discount = numArg(ctx, 3);
      const basisRaw = numArg(ctx, 4, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(investment)) return investment;
      if (isError(discount)) return discount;
      if (isError(basisRaw)) return basisRaw;
      if (investment <= 0 || discount <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const yf = yearFracFin(settlement, maturity, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      const denom = 1 - discount * yf;
      if (denom <= 0) return new CalcError("#NUM!");
      return investment / denom;
    }
  },
  {
    name: "PRICEDISC",
    category: "financial",
    minArgs: 4,
    maxArgs: 5,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const discount = numArg(ctx, 2);
      const redemption = numArg(ctx, 3);
      const basisRaw = numArg(ctx, 4, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(discount)) return discount;
      if (isError(redemption)) return redemption;
      if (isError(basisRaw)) return basisRaw;
      if (discount <= 0 || redemption <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const yf = yearFracFin(settlement, maturity, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      return redemption - discount * redemption * yf;
    }
  },
  {
    name: "YIELDDISC",
    category: "financial",
    minArgs: 4,
    maxArgs: 5,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const price = numArg(ctx, 2);
      const redemption = numArg(ctx, 3);
      const basisRaw = numArg(ctx, 4, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(price)) return price;
      if (isError(redemption)) return redemption;
      if (isError(basisRaw)) return basisRaw;
      if (price <= 0 || redemption <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const yf = yearFracFin(settlement, maturity, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      if (yf === 0) return new CalcError("#DIV/0!");
      return ((redemption / price) - 1) / yf;
    }
  },
  {
    name: "TBILLPRICE",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const discount = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(discount)) return discount;
      const days = maturity - settlement;
      if (days <= 0 || days > 365 || discount <= 0) return new CalcError("#NUM!");
      return 100 * (1 - (discount * days) / 360);
    }
  },
  {
    name: "TBILLYIELD",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const price = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(price)) return price;
      const days = maturity - settlement;
      if (days <= 0 || days > 365 || price <= 0) return new CalcError("#NUM!");
      return ((100 - price) / price) * (360 / days);
    }
  },
  {
    name: "TBILLEQ",
    category: "financial",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const discount = numArg(ctx, 2);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(discount)) return discount;
      const days = maturity - settlement;
      if (days <= 0 || days > 365 || discount <= 0) return new CalcError("#NUM!");
      const denom = 360 - discount * days;
      if (denom <= 0) return new CalcError("#NUM!");
      return (365 * discount) / denom;
    }
  },
  {
    name: "PRICE",
    category: "financial",
    minArgs: 6,
    maxArgs: 7,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const rate = numArg(ctx, 2);
      const yld = numArg(ctx, 3);
      const redemption = numArg(ctx, 4);
      const freq = numArg(ctx, 5);
      const basisRaw = numArg(ctx, 6, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(rate)) return rate;
      if (isError(yld)) return yld;
      if (isError(redemption)) return redemption;
      if (isError(freq)) return freq;
      if (isError(basisRaw)) return basisRaw;
      if (rate < 0 || yld < 0 || redemption <= 0) return new CalcError("#NUM!");
      const r = bondPrice(settlement, maturity, rate, yld, redemption, Math.trunc(freq), Math.trunc(basisRaw));
      return isError(r) ? r : r;
    }
  },
  {
    name: "YIELD",
    category: "financial",
    minArgs: 6,
    maxArgs: 7,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const rate = numArg(ctx, 2);
      const price = numArg(ctx, 3);
      const redemption = numArg(ctx, 4);
      const freq = numArg(ctx, 5);
      const basisRaw = numArg(ctx, 6, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(rate)) return rate;
      if (isError(price)) return price;
      if (isError(redemption)) return redemption;
      if (isError(freq)) return freq;
      if (isError(basisRaw)) return basisRaw;
      if (rate < 0 || price <= 0 || redemption <= 0) return new CalcError("#NUM!");
      return bondYield(settlement, maturity, rate, price, redemption, Math.trunc(freq), Math.trunc(basisRaw));
    }
  },
  {
    name: "PRICEMAT",
    category: "financial",
    minArgs: 5,
    maxArgs: 6,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const issue = serialArg(ctx, 2);
      const rate = numArg(ctx, 3);
      const yld = numArg(ctx, 4);
      const basisRaw = numArg(ctx, 5, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(issue)) return issue;
      if (isError(rate)) return rate;
      if (isError(yld)) return yld;
      if (isError(basisRaw)) return basisRaw;
      if (rate < 0 || yld < 0 || settlement >= maturity) return new CalcError("#NUM!");
      const b = Math.trunc(basisRaw);
      const dsm = yearFracFin(settlement, maturity, b);
      const dim = yearFracFin(issue, maturity, b);
      const dis = yearFracFin(issue, settlement, b);
      if (isError(dsm)) return dsm;
      if (isError(dim)) return dim;
      if (isError(dis)) return dis;
      return (100 + dim * rate * 100) / (1 + dsm * yld) - dis * rate * 100;
    }
  },
  {
    name: "YIELDMAT",
    category: "financial",
    minArgs: 5,
    maxArgs: 6,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const issue = serialArg(ctx, 2);
      const rate = numArg(ctx, 3);
      const price = numArg(ctx, 4);
      const basisRaw = numArg(ctx, 5, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(issue)) return issue;
      if (isError(rate)) return rate;
      if (isError(price)) return price;
      if (isError(basisRaw)) return basisRaw;
      if (rate < 0 || price <= 0 || settlement >= maturity) return new CalcError("#NUM!");
      const b = Math.trunc(basisRaw);
      const dsm = yearFracFin(settlement, maturity, b);
      const dim = yearFracFin(issue, maturity, b);
      const dis = yearFracFin(issue, settlement, b);
      if (isError(dsm)) return dsm;
      if (isError(dim)) return dim;
      if (isError(dis)) return dis;
      const num = (100 + dim * rate * 100) / price - 1 - dis * rate * 100 / price;
      return num / dsm;
    }
  },
  {
    name: "ACCRINTM",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      const issue = serialArg(ctx, 0);
      const settlement = serialArg(ctx, 1);
      const rate = numArg(ctx, 2);
      const par = numArg(ctx, 3, 1000);
      const basisRaw = arg(ctx, 4) !== undefined ? numArg(ctx, 4, 0) : 0;
      if (isError(issue)) return issue;
      if (isError(settlement)) return settlement;
      if (isError(rate)) return rate;
      if (isError(par)) return par;
      if (isError(basisRaw)) return basisRaw;
      if (rate <= 0 || par <= 0 || issue >= settlement) return new CalcError("#NUM!");
      const yf = yearFracFin(issue, settlement, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      return par * rate * yf;
    }
  },
  {
    name: "ACCRINT",
    category: "financial",
    minArgs: 6,
    maxArgs: 8,
    fn: (ctx) => {
      const issue = serialArg(ctx, 0);
      const first = serialArg(ctx, 1);
      const settlement = serialArg(ctx, 2);
      const rate = numArg(ctx, 3);
      const par = numArg(ctx, 4);
      const freq = numArg(ctx, 5);
      const basisRaw = arg(ctx, 6) !== undefined ? numArg(ctx, 6, 0) : 0;
      if (isError(issue)) return issue;
      if (isError(first)) return first;
      if (isError(settlement)) return settlement;
      if (isError(rate)) return rate;
      if (isError(par)) return par;
      if (isError(freq)) return freq;
      if (isError(basisRaw)) return basisRaw;
      if (rate <= 0 || par <= 0 || issue >= settlement || (Math.trunc(freq) !== 1 && Math.trunc(freq) !== 2 && Math.trunc(freq) !== 4)) return new CalcError("#NUM!");
      const yf = yearFracFin(issue, settlement, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      return par * rate * yf;
    }
  },
  {
    name: "DURATION",
    category: "financial",
    minArgs: 5,
    maxArgs: 6,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const coupon = numArg(ctx, 2);
      const yld = numArg(ctx, 3);
      const freq = numArg(ctx, 4);
      const basisRaw = numArg(ctx, 5, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(coupon)) return coupon;
      if (isError(yld)) return yld;
      if (isError(freq)) return freq;
      if (isError(basisRaw)) return basisRaw;
      if (coupon < 0 || yld < 0) return new CalcError("#NUM!");
      return bondDuration(settlement, maturity, coupon, yld, Math.trunc(freq), Math.trunc(basisRaw), false);
    }
  },
  {
    name: "MDURATION",
    category: "financial",
    minArgs: 5,
    maxArgs: 6,
    fn: (ctx) => {
      const settlement = serialArg(ctx, 0);
      const maturity = serialArg(ctx, 1);
      const coupon = numArg(ctx, 2);
      const yld = numArg(ctx, 3);
      const freq = numArg(ctx, 4);
      const basisRaw = numArg(ctx, 5, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(coupon)) return coupon;
      if (isError(yld)) return yld;
      if (isError(freq)) return freq;
      if (isError(basisRaw)) return basisRaw;
      if (coupon < 0 || yld < 0) return new CalcError("#NUM!");
      return bondDuration(settlement, maturity, coupon, yld, Math.trunc(freq), Math.trunc(basisRaw), true);
    }
  },
  {
    name: "AMORLINC",
    category: "financial",
    minArgs: 6,
    maxArgs: 7,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const datePurchased = serialArg(ctx, 1);
      const firstPeriod = serialArg(ctx, 2);
      const salvage = numArg(ctx, 3);
      const period = numArg(ctx, 4);
      const rate = numArg(ctx, 5);
      const basisRaw = numArg(ctx, 6, 0);
      if (isError(cost)) return cost;
      if (isError(datePurchased)) return datePurchased;
      if (isError(firstPeriod)) return firstPeriod;
      if (isError(salvage)) return salvage;
      if (isError(period)) return period;
      if (isError(rate)) return rate;
      if (isError(basisRaw)) return basisRaw;
      if (cost < 0 || salvage < 0 || rate <= 0 || period < 0 || datePurchased > firstPeriod) return new CalcError("#NUM!");
      const yf = yearFracFin(datePurchased, firstPeriod, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      const fullDep = cost * rate;
      if (Math.trunc(period) === 0) return fullDep * yf;
      const totalPeriods = Math.ceil((cost - salvage) / fullDep);
      if (Math.trunc(period) > totalPeriods + 1) return 0;
      let dep = fullDep;
      if (Math.trunc(period) === totalPeriods + 1) {
        dep = cost - salvage - fullDep * totalPeriods;
      }
      return Math.max(0, Math.min(dep, cost - salvage - fullDep * (Math.trunc(period) - 1)));
    }
  }
]);

/** Legacy euro-zone currency fixed rates and result decimal places (per LibreOffice). */
interface EuroCurrencyInfo {
  rate: number;
  decimals: number;
}

const EURO_CURRENCIES: Record<string, EuroCurrencyInfo> = {
  EUR: { rate: 1, decimals: 2 },
  ATS: { rate: 13.7603, decimals: 2 },
  BEF: { rate: 40.3399, decimals: 0 },
  DEM: { rate: 1.95583, decimals: 2 },
  ESP: { rate: 166.386, decimals: 0 },
  FIM: { rate: 5.94573, decimals: 2 },
  FRF: { rate: 6.55957, decimals: 2 },
  IEP: { rate: 0.787564, decimals: 2 },
  ITL: { rate: 1936.27, decimals: 0 },
  LUF: { rate: 40.3399, decimals: 0 },
  NLG: { rate: 2.20371, decimals: 2 },
  PTE: { rate: 200.482, decimals: 2 },
  GRD: { rate: 340.75, decimals: 2 },
  SIT: { rate: 239.64, decimals: 2 },
  MTL: { rate: 0.4293, decimals: 2 },
  CYP: { rate: 0.585274, decimals: 2 },
  SKK: { rate: 30.126, decimals: 2 },
  EEK: { rate: 15.6466, decimals: 2 },
  LVL: { rate: 0.702804, decimals: 2 },
  LTL: { rate: 3.4528, decimals: 2 },
  HRK: { rate: 7.5345, decimals: 2 },
  BGN: { rate: 1.95583, decimals: 2 }
};

function euroCurrencyInfo(code: string): EuroCurrencyInfo | null {
  const key = code.toUpperCase();
  return Object.prototype.hasOwnProperty.call(EURO_CURRENCIES, key) ? EURO_CURRENCIES[key]! : null;
}

registerFunctions([
  {
    name: "EUROCONVERT",
    category: "financial",
    minArgs: 3,
    maxArgs: 5,
    // EUROCONVERT(Value; From_currency; To_currency; Full_precision [optional]; Triangulation_precision [optional])
    // Mirrors LibreOffice ScEuroConvert semantics: currencies are converted through EUR
    // (divide by the source fixed rate, multiply by the target fixed rate). When the
    // source is EUR no intermediate step is taken. With Full_precision FALSE/omitted the
    // result is rounded to the target currency's decimal places (0 for BEF/ESP/ITL/LUF,
    // otherwise 2); with TRUE and no triangulation precision the full result is returned.
    // Triangulation_precision, when supplied, rounds the intermediate EUR amount to that
    // many decimal places and must be >= 3 (values below 3, including 0, yield #VALUE!,
    // matching LibreOffice). A same-currency conversion returns the value unchanged,
    // as in LibreOffice. Unknown currencies/illegal precision return #VALUE!.
    fn: (ctx) => {
      if (ctx.args.length < 3 || ctx.args.length > 5) return new CalcError("#VALUE!");
      let triangulationPrecision = 0;
      if (ctx.args.length === 5) {
        const rawPrecision = numArg(ctx, 4);
        if (isError(rawPrecision)) return rawPrecision;
        triangulationPrecision = Math.floor(rawPrecision);
        if (triangulationPrecision < 3) return new CalcError("#VALUE!");
      }
      let fullPrecision = false;
      if (ctx.args.length >= 4) {
        const b = asBool(arg(ctx, 3));
        if (isError(b)) return b;
        fullPrecision = b;
      }
      const value = numArg(ctx, 0);
      const fromRaw = textArg(ctx, 1);
      const toRaw = textArg(ctx, 2);
      if (isError(value)) return value;
      if (isError(fromRaw)) return fromRaw;
      if (isError(toRaw)) return toRaw;
      const fromCode = (fromRaw as string).toUpperCase();
      const toCode = (toRaw as string).toUpperCase();
      const fromInfo = euroCurrencyInfo(fromCode);
      const toInfo = euroCurrencyInfo(toCode);
      if (!fromInfo || !toInfo) return new CalcError("#VALUE!");
      if (fromCode === toCode) return value;
      let result: number;
      if (fromCode === "EUR") {
        result = value * toInfo.rate;
      } else {
        let intermediate = value / fromInfo.rate;
        if (triangulationPrecision !== 0) {
          intermediate = roundToDigits(intermediate, triangulationPrecision);
        }
        result = intermediate * toInfo.rate;
      }
      if (!fullPrecision) result = roundToDigits(result, toInfo.decimals);
      return result;
    }
  },
  {
    name: "AMORDEGRC",
    category: "financial",
    minArgs: 6,
    maxArgs: 7,
    fn: (ctx) => {
      const cost = numArg(ctx, 0);
      const datePurchased = serialArg(ctx, 1);
      const firstPeriod = serialArg(ctx, 2);
      const salvage = numArg(ctx, 3);
      const period = numArg(ctx, 4);
      const rate = numArg(ctx, 5);
      const basisRaw = numArg(ctx, 6, 0);
      if (isError(cost)) return cost;
      if (isError(datePurchased)) return datePurchased;
      if (isError(firstPeriod)) return firstPeriod;
      if (isError(salvage)) return salvage;
      if (isError(period)) return period;
      if (isError(rate)) return rate;
      if (isError(basisRaw)) return basisRaw;
      if (cost < 0 || salvage < 0 || rate <= 0 || period < 0 || datePurchased > firstPeriod) return new CalcError("#NUM!");
      // French coefficient based on asset life.
      let coeff = 1;
      if (rate < 0.05) coeff = 1.5;
      else if (rate < 0.1) coeff = 2;
      else if (rate < 0.2) coeff = 2.5;
      else coeff = 3;
      const effRate = rate * coeff;
      const yf = yearFracFin(datePurchased, firstPeriod, Math.trunc(basisRaw));
      if (isError(yf)) return yf;
      let book = cost;
      let dep = 0;
      const p = Math.trunc(period);
      for (let i = 0; i <= p; i++) {
        if (i === 0) dep = Math.round(book * effRate * yf);
        else dep = Math.round(book * effRate);
        if (book - dep < salvage) dep = Math.max(0, book - salvage);
        if (i < p) book -= dep;
      }
      return dep;
    }
  }
]);

function bondDuration(settlement: number, maturity: number, coupon: number, yld: number, freq: number, basis: number, modified: boolean): number | CalcError {
  const c = couponDates(settlement, maturity, freq);
  if (isError(c)) return c;
  const { prev, next, num } = c;
  const a = next - settlement;
  const frac = a / (next - prev);
  const y = yld / freq;
  let price = 0;
  let weighted = 0;
  for (let k = 1; k <= num; k++) {
    const t = k - 1 + frac;
    const cf = (100 * coupon) / freq + (k === num ? 100 : 0);
    const pv = cf / Math.pow(1 + y, t);
    price += pv;
    weighted += (t / freq) * pv;
  }
  if (price === 0) return new CalcError("#DIV/0!");
  const macaulay = weighted / price;
  return modified ? macaulay / (1 + y) : macaulay;
}

/**
 * Odd first/last coupon securities: ODDFPRICE, ODDFYIELD, ODDLPRICE, ODDLYIELD.
 *
 * Parameter validation and the odd-last formulas follow LibreOffice Calc's
 * Analysis add-in behaviour (scaddins/source/analysis/financial.cxx and
 * analysishelper.cxx in LibreOffice/core, MPL-2.0) as a behavioural reference;
 * this is an original TypeScript implementation. LibreOffice's own
 * GetOddfprice/GetOddfyield helpers are unimplemented (they throw), so the
 * odd-first price uses the standard OpenFormula/Excel odd-first-coupon formula
 * for short and long first periods; ODDFYIELD solves that price equation with
 * a bracketed bisection solver. No OnlyOffice code was used.
 */
function truncDateArg(ctx: FunctionContext, index: number): number | CalcError {
  const serial = serialArg(ctx, index);
  if (isError(serial)) return serial;
  return Math.floor(serial);
}

/** Day-count numerator (days) used by the odd-first-coupon formulas. */
function oddDayCount(start: number, end: number, basis: number): number {
  let s = Math.floor(start);
  let e = Math.floor(end);
  if (s > e) {
    const t = s;
    s = e;
    e = t;
  }
  const ps = serialToParts(s);
  const pe = serialToParts(e);
  switch (basis) {
    case 0: {
      // US (NASD) 30/360.
      let d1 = ps.day;
      let d2 = pe.day;
      if (d1 === 31) d1 = 30;
      if (d1 === 30 && d2 === 31) {
        d2 = 30;
      } else if (ps.month === 2 && d1 === daysInMonth(ps.year, 2)) {
        d1 = 30;
        if (pe.month === 2 && d2 === daysInMonth(pe.year, 2)) d2 = 30;
      }
      return (pe.year - ps.year) * 360 + (pe.month - ps.month) * 30 + (d2 - d1);
    }
    case 4: {
      // European 30/360.
      const d1 = ps.day === 31 ? 30 : ps.day;
      const d2 = pe.day === 31 ? 30 : pe.day;
      return (pe.year - ps.year) * 360 + (pe.month - ps.month) * 30 + (d2 - d1);
    }
    default:
      // Actual/actual, actual/360 and actual/365 all count actual days here.
      return e - s;
  }
}

/** Normal length in days of a coupon (or quasi-coupon) period, per COUPDAYS. */
function oddCouponPeriodDays(start: number, end: number, basis: number, freq: number): number {
  if (basis === 1) return oddDayCount(start, end, 1);
  return (basis === 3 ? 365 : 360) / freq;
}

interface OddFirstCouponSchedule {
  coupon: number;
  /** Fraction of a regular coupon paid at the first coupon date. */
  firstFraction: number;
  /** Accrued fraction subtracted from the clean price. */
  accruedFraction: number;
  /** Discount exponent (in coupon periods) from settlement to first_coupon. */
  periodsToFirst: number;
  /** Number of regular coupon periods after first_coupon through maturity. */
  regularPeriods: number;
}

function buildOddFirstSchedule(
  settlement: number,
  maturity: number,
  issue: number,
  firstCoupon: number,
  rate: number,
  freq: number,
  basis: number
): OddFirstCouponSchedule | CalcError {
  const periodMonths = 12 / freq;
  const pcd = addMonthsSerial(firstCoupon, -periodMonths);
  const coupon = (100 * rate) / freq;

  // Count regular coupon periods after first_coupon through maturity (rounded up).
  let regularPeriods = 0;
  let previous = firstCoupon;
  let guard = 0;
  while (guard < 10000) {
    const next = addMonthsSerial(firstCoupon, (regularPeriods + 1) * periodMonths);
    if (next <= maturity) {
      regularPeriods++;
      previous = next;
      if (next === maturity) break;
    } else {
      if (previous < maturity) regularPeriods++;
      break;
    }
    guard++;
  }
  if (guard >= 10000) return new CalcError("#NUM!");

  if (issue >= pcd) {
    // Odd short first coupon (issue falls in the regular period before first_coupon).
    const eDays = oddCouponPeriodDays(pcd, firstCoupon, basis, freq);
    if (!(eDays > 0)) return new CalcError("#NUM!");
    const dfc = oddDayCount(issue, firstCoupon, basis);
    const accrued = oddDayCount(issue, settlement, basis);
    const dsc = oddDayCount(settlement, firstCoupon, basis);
    return {
      coupon,
      firstFraction: dfc / eDays,
      accruedFraction: accrued / eDays,
      periodsToFirst: dsc / eDays,
      regularPeriods
    };
  }

  // Odd long first coupon: count quasi-coupon periods backwards from first_coupon.
  const quasi: number[] = [firstCoupon];
  let step = 1;
  while (quasi[quasi.length - 1]! > issue && step < 10000) {
    quasi.push(addMonthsSerial(firstCoupon, -step * periodMonths));
    step++;
  }
  if (quasi[quasi.length - 1]! > issue || quasi.length < 3) return new CalcError("#NUM!");
  const nc = quasi.length - 1;
  let sumDc = 0;
  let sumAccrued = 0;
  for (let i = nc; i >= 1; i--) {
    const start = quasi[i]!;
    const end = quasi[i - 1]!;
    const normalLength = oddCouponPeriodDays(start, end, basis, freq);
    if (!(normalLength > 0)) return new CalcError("#NUM!");
    const from = Math.max(issue, start);
    const full = from === start;
    // A full quasi-coupon period counts as exactly one period.
    const fraction = full ? 1 : oddDayCount(from, end, basis) / normalLength;
    sumDc += fraction;
    if (settlement >= end) {
      sumAccrued += fraction;
    } else if (settlement > from) {
      sumAccrued += oddDayCount(from, settlement, basis) / normalLength;
    }
  }
  // Locate the quasi-coupon period containing settlement: quasi[j] <= settlement < quasi[j-1].
  let j = 1;
  while (j < quasi.length && quasi[j]! > settlement) j++;
  if (j >= quasi.length) return new CalcError("#NUM!");
  const periodStart = quasi[j]!;
  const periodEnd = quasi[j - 1]!;
  const settlePeriodLength = oddCouponPeriodDays(periodStart, periodEnd, basis, freq);
  if (!(settlePeriodLength > 0)) return new CalcError("#NUM!");
  const dsc = oddDayCount(settlement, periodEnd, basis);
  const nq = j - 1;
  return {
    coupon,
    firstFraction: sumDc,
    accruedFraction: sumAccrued,
    periodsToFirst: nq + dsc / settlePeriodLength,
    regularPeriods
  };
}

function oddFirstPriceAtYield(
  schedule: OddFirstCouponSchedule,
  yld: number,
  freq: number,
  redemption: number
): number | CalcError {
  const base = 1 + yld / freq;
  if (!(base > 0) || !Number.isFinite(base)) return new CalcError("#NUM!");
  const firstDenom = Math.pow(base, schedule.periodsToFirst);
  if (!Number.isFinite(firstDenom) || firstDenom <= 0) return new CalcError("#NUM!");
  let price = (schedule.coupon * schedule.firstFraction) / firstDenom;
  for (let k = 1; k <= schedule.regularPeriods; k++) {
    const denom = Math.pow(base, schedule.periodsToFirst + k);
    if (!Number.isFinite(denom) || denom <= 0) return new CalcError("#NUM!");
    price += schedule.coupon / denom;
  }
  const redemptionDenom = Math.pow(base, schedule.periodsToFirst + schedule.regularPeriods);
  if (!Number.isFinite(redemptionDenom) || redemptionDenom <= 0) return new CalcError("#NUM!");
  price += redemption / redemptionDenom;
  price -= schedule.coupon * schedule.accruedFraction;
  return Number.isFinite(price) ? price : new CalcError("#NUM!");
}

function oddFirstYieldFromPrice(
  schedule: OddFirstCouponSchedule,
  targetPrice: number,
  freq: number,
  redemption: number
): number | CalcError {
  const priceAt = (y: number): number | CalcError => oddFirstPriceAtYield(schedule, y, freq, redemption);
  const p0 = priceAt(0);
  if (isError(p0)) return p0;
  if (Math.abs(p0 - targetPrice) < 1e-12) return 0;
  let lower: number;
  let upper: number;
  if (p0 > targetPrice) {
    lower = 0;
    upper = 1;
    let guard = 0;
    for (;;) {
      const p = priceAt(upper);
      if (isError(p) || p <= targetPrice) break;
      upper *= 2;
      guard++;
      if (guard > 200 || upper > 1e12) return new CalcError("#NUM!");
    }
  } else {
    lower = -freq;
    upper = 0;
  }
  for (let i = 0; i < 200; i++) {
    const mid = (lower + upper) / 2;
    if (!Number.isFinite(mid)) return new CalcError("#NUM!");
    const p = priceAt(mid);
    if (isError(p)) {
      // Near the lower bound (base -> 0) price overflows towards +infinity;
      // on the positive-yield side an error behaves like a very small price.
      if (mid < 0) lower = mid;
      else upper = mid;
      continue;
    }
    if (p > targetPrice) lower = mid;
    else if (p < targetPrice) upper = mid;
    else return mid;
    if (Math.abs(upper - lower) <= 1e-12 * Math.max(1, Math.abs(mid))) break;
  }
  const result = (lower + upper) / 2;
  return Number.isFinite(result) ? result : new CalcError("#NUM!");
}

registerFunctions([
  {
    name: "ODDLPRICE",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDLPRICE"],
    category: "financial",
    minArgs: 7,
    maxArgs: 8,
    fn: (ctx) => {
      const settlement = truncDateArg(ctx, 0);
      const maturity = truncDateArg(ctx, 1);
      const lastInterest = truncDateArg(ctx, 2);
      const rate = numArg(ctx, 3);
      const yld = numArg(ctx, 4);
      const redemption = numArg(ctx, 5);
      const freqRaw = numArg(ctx, 6);
      const basisRaw = numArg(ctx, 7, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(lastInterest)) return lastInterest;
      if (isError(rate)) return rate;
      if (isError(yld)) return yld;
      if (isError(redemption)) return redemption;
      if (isError(freqRaw)) return freqRaw;
      if (isError(basisRaw)) return basisRaw;
      const freq = Math.trunc(freqRaw);
      const basis = Math.trunc(basisRaw);
      if (freq !== 1 && freq !== 2 && freq !== 4) return new CalcError("#NUM!");
      if (basis < 0 || basis > 4) return new CalcError("#NUM!");
      if (rate <= 0 || yld < 0 || redemption <= 0 || maturity <= settlement || settlement <= lastInterest) {
        return new CalcError("#NUM!");
      }
      const yfDc = yearFracFin(lastInterest, maturity, basis);
      const yfDsc = yearFracFin(settlement, maturity, basis);
      const yfAi = yearFracFin(lastInterest, settlement, basis);
      if (isError(yfDc)) return yfDc;
      if (isError(yfDsc)) return yfDsc;
      if (isError(yfAi)) return yfAi;
      const fFreq = freq;
      const dCi = yfDc * fFreq;
      const dSc = yfDsc * fFreq;
      const aI = yfAi * fFreq;
      const denom = (dSc * yld) / fFreq + 1;
      if (!(denom > 0)) return new CalcError("#NUM!");
      let price = redemption + (dCi * 100 * rate) / fFreq;
      price /= denom;
      price -= (aI * 100 * rate) / fFreq;
      return Number.isFinite(price) ? price : new CalcError("#NUM!");
    }
  },
  {
    name: "ODDLYIELD",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDLYIELD"],
    category: "financial",
    minArgs: 7,
    maxArgs: 8,
    fn: (ctx) => {
      const settlement = truncDateArg(ctx, 0);
      const maturity = truncDateArg(ctx, 1);
      const lastInterest = truncDateArg(ctx, 2);
      const rate = numArg(ctx, 3);
      const priceIn = numArg(ctx, 4);
      const redemption = numArg(ctx, 5);
      const freqRaw = numArg(ctx, 6);
      const basisRaw = numArg(ctx, 7, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(lastInterest)) return lastInterest;
      if (isError(rate)) return rate;
      if (isError(priceIn)) return priceIn;
      if (isError(redemption)) return redemption;
      if (isError(freqRaw)) return freqRaw;
      if (isError(basisRaw)) return basisRaw;
      const freq = Math.trunc(freqRaw);
      const basis = Math.trunc(basisRaw);
      if (freq !== 1 && freq !== 2 && freq !== 4) return new CalcError("#NUM!");
      if (basis < 0 || basis > 4) return new CalcError("#NUM!");
      if (rate <= 0 || priceIn <= 0 || redemption <= 0 || maturity <= settlement || settlement <= lastInterest) {
        return new CalcError("#NUM!");
      }
      const yfDc = yearFracFin(lastInterest, maturity, basis);
      const yfDsc = yearFracFin(settlement, maturity, basis);
      const yfAi = yearFracFin(lastInterest, settlement, basis);
      if (isError(yfDc)) return yfDc;
      if (isError(yfDsc)) return yfDsc;
      if (isError(yfAi)) return yfAi;
      const fFreq = freq;
      const dCi = yfDc * fFreq;
      const dSc = yfDsc * fFreq;
      const aI = yfAi * fFreq;
      if (dSc === 0) return new CalcError("#NUM!");
      const accrued = (aI * 100 * rate) / fFreq;
      const base = priceIn + accrued;
      if (!(base > 0)) return new CalcError("#NUM!");
      const ratio = (redemption + (dCi * 100 * rate) / fFreq) / base - 1;
      const result = (ratio * fFreq) / dSc;
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "ODDFPRICE",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDFPRICE"],
    category: "financial",
    minArgs: 8,
    maxArgs: 9,
    fn: (ctx) => {
      const settlement = truncDateArg(ctx, 0);
      const maturity = truncDateArg(ctx, 1);
      const issue = truncDateArg(ctx, 2);
      const firstCoupon = truncDateArg(ctx, 3);
      const rate = numArg(ctx, 4);
      const yld = numArg(ctx, 5);
      const redemption = numArg(ctx, 6);
      const freqRaw = numArg(ctx, 7);
      const basisRaw = numArg(ctx, 8, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(issue)) return issue;
      if (isError(firstCoupon)) return firstCoupon;
      if (isError(rate)) return rate;
      if (isError(yld)) return yld;
      if (isError(redemption)) return redemption;
      if (isError(freqRaw)) return freqRaw;
      if (isError(basisRaw)) return basisRaw;
      const freq = Math.trunc(freqRaw);
      const basis = Math.trunc(basisRaw);
      if (freq !== 1 && freq !== 2 && freq !== 4) return new CalcError("#NUM!");
      if (basis < 0 || basis > 4) return new CalcError("#NUM!");
      if (
        rate < 0 ||
        yld < 0 ||
        redemption <= 0 ||
        maturity <= firstCoupon ||
        firstCoupon <= settlement ||
        settlement <= issue
      ) {
        return new CalcError("#NUM!");
      }
      const schedule = buildOddFirstSchedule(settlement, maturity, issue, firstCoupon, rate, freq, basis);
      if (isError(schedule)) return schedule;
      return oddFirstPriceAtYield(schedule, yld, freq, redemption);
    }
  },
  {
    name: "ODDFYIELD",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDFYIELD"],
    category: "financial",
    minArgs: 8,
    maxArgs: 9,
    fn: (ctx) => {
      const settlement = truncDateArg(ctx, 0);
      const maturity = truncDateArg(ctx, 1);
      const issue = truncDateArg(ctx, 2);
      const firstCoupon = truncDateArg(ctx, 3);
      const rate = numArg(ctx, 4);
      const priceIn = numArg(ctx, 5);
      const redemption = numArg(ctx, 6);
      const freqRaw = numArg(ctx, 7);
      const basisRaw = numArg(ctx, 8, 0);
      if (isError(settlement)) return settlement;
      if (isError(maturity)) return maturity;
      if (isError(issue)) return issue;
      if (isError(firstCoupon)) return firstCoupon;
      if (isError(rate)) return rate;
      if (isError(priceIn)) return priceIn;
      if (isError(redemption)) return redemption;
      if (isError(freqRaw)) return freqRaw;
      if (isError(basisRaw)) return basisRaw;
      const freq = Math.trunc(freqRaw);
      const basis = Math.trunc(basisRaw);
      if (freq !== 1 && freq !== 2 && freq !== 4) return new CalcError("#NUM!");
      if (basis < 0 || basis > 4) return new CalcError("#NUM!");
      if (
        rate < 0 ||
        priceIn <= 0 ||
        redemption <= 0 ||
        maturity <= firstCoupon ||
        firstCoupon <= settlement ||
        settlement <= issue
      ) {
        return new CalcError("#NUM!");
      }
      const schedule = buildOddFirstSchedule(settlement, maturity, issue, firstCoupon, rate, freq, basis);
      if (isError(schedule)) return schedule;
      return oddFirstYieldFromPrice(schedule, priceIn, freq, redemption);
    }
  }
]);
