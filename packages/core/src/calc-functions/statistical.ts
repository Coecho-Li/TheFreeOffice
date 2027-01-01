/**
 * Statistical, aggregation and regression functions.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext, RangeValue, Scalar } from "./types.ts";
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
  makeRange,
  numArg,
  pairedNumbers,
  parseLocaleNumber,
  scalarOf
} from "./values.ts";
import {
  averageDeviation,
  correlation,
  covariance,
  deviationSquares,
  geometricMean,
  harmonicMean,
  kurtosis,
  linearRegression,
  mean,
  median,
  modeSingle,
  modesMulti,
  percentileExc,
  percentileInc,
  quartileExc,
  quartileInc,
  rankNumber,
  skewness,
  skewnessP,
  stddev,
  sum as sumList,
  variance
} from "./stats-core.ts";
import {
  betaInv,
  betaRegularized,
  binomialCdf,
  binomialPmf,
  binomialRange,
  chiSquareCdf,
  chiSquareInv,
  erf,
  erfc,
  fCdf,
  fInv,
  gammaCdf,
  gammaFn,
  gammaInv,
  gammaPdf,
  hypergeomPmf,
  logGamma,
  negBinomialPmf,
  normalCdf,
  normalInv,
  normalPdf,
  poissonCdf,
  poissonPmf,
  tCdf,
  tInv
} from "./distributions.ts";

function numberList(ctx: FunctionContext, start = 0, includeA = false): number[] | CalcError {
  return collectNumbers(ctx.args.slice(start), { includeA, directConvert: true });
}

function statValue(fn: (nums: number[]) => number): (ctx: FunctionContext) => EvalValue {
  return (ctx) => {
    const nums = numberList(ctx);
    if (isError(nums)) return nums;
    const list = nums as number[];
    if (!list.length) return new CalcError("#DIV/0!");
    const result = fn(list);
    return Number.isFinite(result) ? result : new CalcError("#NUM!");
  };
}

interface CriteriaPair {
  range: RangeValue;
  match: (v: Scalar) => boolean;
}

function criteriaPairs(ctx: FunctionContext, start: number): CriteriaPair[] | CalcError {
  if ((ctx.args.length - start) % 2 !== 0) return new CalcError("#VALUE!");
  const pairs: CriteriaPair[] = [];
  for (let i = start; i < ctx.args.length; i += 2) {
    const range = asRangeValue(arg(ctx, i));
    const predicate = criteriaMatcher(scalarOf(arg(ctx, i + 1)));
    pairs.push({ range, match: predicate });
  }
  return pairs;
}

function withPairs(pairs: CriteriaPair[], index: number): boolean {
  return pairs.every((p) => p.match(p.range.values[index] ?? ""));
}

function pairVectors(ctx: FunctionContext, yIdx: number, xIdx: number): { y: number[]; x: number[] } | CalcError {
  const yv = asRangeValue(arg(ctx, yIdx));
  const xv = asRangeValue(arg(ctx, xIdx));
  const y: number[] = [];
  const x: number[] = [];
  if (yv.values.length !== xv.values.length) return new CalcError("#N/A");
  for (let i = 0; i < yv.values.length; i++) {
    const a = yv.values[i]!;
    const b = xv.values[i]!;
    if (isError(a)) return a;
    if (isError(b)) return b;
    const na = typeof a === "number" ? a : typeof a === "string" && a.trim() !== "" && Number.isFinite(Number(a)) ? Number(a) : null;
    const nb = typeof b === "number" ? b : typeof b === "string" && b.trim() !== "" && Number.isFinite(Number(b)) ? Number(b) : null;
    if (na !== null && nb !== null) {
      y.push(na);
      x.push(nb);
    }
  }
  return { y, x };
}

function vectorFromArg(v: EvalValue | undefined): number[] | CalcError {
  const range = asRangeValue(v);
  const out: number[] = [];
  for (const item of range.values) {
    if (isError(item)) return item;
    if (typeof item === "number") out.push(item);
    else if (typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item))) out.push(Number(item));
  }
  return out;
}

function twoVectors(ctx: FunctionContext): { a: number[]; b: number[] } | CalcError {
  const a = vectorFromArg(arg(ctx, 0));
  if (isError(a)) return a;
  const b = vectorFromArg(arg(ctx, 1));
  if (isError(b)) return b;
  if (a.length !== b.length) return new CalcError("#N/A");
  return { a, b };
}

function distArgs(ctx: FunctionContext, min: number, max?: number): number[] | CalcError {
  const err = argCountError(ctx, min, max);
  if (err) return err;
  const out: number[] = [];
  for (let i = 0; i < ctx.args.length; i++) {
    const v = asRangeValue(arg(ctx, i));
    const scalar = v.values[0] ?? "";
    if (isError(scalar)) return scalar;
    const n = asNumber(scalar);
    if (isError(n)) return n;
    out.push(n);
  }
  return out;
}

function boolFromScalar(v: Scalar): boolean | CalcError {
  if (isError(v)) return v;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = v.trim().toUpperCase();
  return s === "TRUE" || (s !== "FALSE" && s !== "" && Number(s) !== 0);
}

function cumulativeArg(ctx: FunctionContext, index: number, fallback = true): boolean | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback;
  const scalar = scalarOf(v);
  return boolFromScalar(scalar);
}

function distributionFn(impl: (nums: number[]) => number): (ctx: FunctionContext) => EvalValue {
  return (ctx) => {
    const args = distArgs(ctx, 1);
    if (isError(args)) return args;
    const result = impl(args as number[]);
    return Number.isFinite(result) ? result : new CalcError("#NUM!");
  };
}

interface EtsPoint {
  x: number;
  y: number;
}

interface EtsModel {
  points: EtsPoint[];
  rawMin: number;
  rawMax: number;
  monthMode: boolean;
  monthDay: number;
  eds: boolean;
  additive: boolean;
  k: number;
  samplesInPeriod: number;
  step: number;
  n: number;
  base: number[];
  trend: number[];
  perIdx: number[];
  seasonalInit: number[];
  forecast: number[];
  alpha: number;
  beta: number;
  gamma: number;
  mae: number;
  mase: number;
  mse: number;
  rmse: number;
  smape: number;
  error: CalcError | null;
}

const ETS_MAX_INPUT_POINTS = 10000;
const ETS_MAX_POINTS = 5000;
const ETS_MIN_ABC_RESOLUTION = 0.001;
const ETS_MAX_SEASONALITY = 8760;
const ETS_MAX_OPT_STEPS = 48;

function etsCellNumber(v: Scalar): number | CalcError {
  if (isError(v)) return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : new CalcError("#NUM!");
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return 0;
    const n = parseLocaleNumber(s);
    return n !== null ? n : new CalcError("#VALUE!");
  }
  return new CalcError("#VALUE!");
}

function etsSerialDate(serial: number): { year: number; month: number; day: number } | null {
  if (!Number.isFinite(serial) || serial < -1000000 || serial > 2958465) return null;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
  if (!Number.isFinite(d.getTime())) return null;
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function etsDetectMonthDay(xs: number[]): number {
  if (!xs.length) return 0;
  const first = etsSerialDate(xs[0]!);
  if (!first) return 0;
  const day = first.day;
  for (let i = 1; i < xs.length; i++) {
    const cur = etsSerialDate(xs[i]!);
    if (!cur || cur.day !== day) return 0;
  }
  return day;
}

function etsConvertXToMonths(serial: number, monthDay: number): number {
  const d = etsSerialDate(serial);
  if (!d) return serial;
  const monthLength = new Date(Date.UTC(d.year, d.month, 0)).getUTCDate();
  return 12 * d.year + d.month + (d.day - monthDay) / monthLength;
}

function etsExtractSeries(valuesArg: EvalValue | undefined, timelineArg: EvalValue | undefined): { xs: number[]; ys: number[] } | CalcError {
  const va = asRangeValue(valuesArg);
  const ta = asRangeValue(timelineArg);
  const sameShape = va.rows === ta.rows && va.cols === ta.cols;
  const bothVectors = (va.rows === 1 || va.cols === 1) && (ta.rows === 1 || ta.cols === 1);
  if (!sameShape && !(bothVectors && va.values.length === ta.values.length)) {
    return new CalcError("#VALUE!");
  }
  if (va.values.length !== ta.values.length) return new CalcError("#VALUE!");
  for (const v of va.values) if (isError(v)) return v;
  for (const v of ta.values) if (isError(v)) return v;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < va.values.length; i++) {
    const y = etsCellNumber(va.values[i]!);
    if (isError(y)) return y;
    const x = etsCellNumber(ta.values[i]!);
    if (isError(x)) return x;
    ys.push(y as number);
    xs.push(x as number);
  }
  return { xs, ys };
}

interface EtsTargets {
  numbers: number[];
  rows: number;
  cols: number;
  scalar: boolean;
}

function etsReadTargets(v: EvalValue | undefined): EtsTargets | CalcError {
  if (v === undefined) return new CalcError("#VALUE!");
  const range = asRangeValue(v);
  for (const item of range.values) if (isError(item)) return item;
  const numbers: number[] = [];
  for (const item of range.values) {
    const n = etsCellNumber(item);
    if (isError(n)) return n;
    numbers.push(n as number);
  }
  return {
    numbers,
    rows: range.rows,
    cols: range.cols,
    scalar: !isRange(v) || range.values.length === 1
  };
}

function etsAggregateValues(values: number[], aggregation: number): number {
  if (values.length === 1) return values[0]!;
  switch (aggregation) {
    case 1: {
      let s = 0;
      for (const v of values) s += v;
      return s / values.length;
    }
    case 2:
    case 3:
      return values.length;
    case 4: {
      let m = values[0]!;
      for (const v of values) if (v > m) m = v;
      return m;
    }
    case 5: {
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      if (sorted.length % 2 === 1) return sorted[mid]!;
      return (sorted[mid - 1]! + sorted[mid]!) / 2;
    }
    case 6: {
      let m = values[0]!;
      for (const v of values) if (v < m) m = v;
      return m;
    }
    case 7: {
      let s = 0;
      for (const v of values) s += v;
      return s;
    }
    default:
      return values[0]!;
  }
}

function etsCalcPeriodLen(points: EtsPoint[]): number {
  const n = points.length;
  if (n < 2) return 1;
  let bestVal = n;
  let bestME = Number.POSITIVE_INFINITY;
  for (let periodLen = Math.floor(n / 2); periodLen >= 1; periodLen--) {
    const periods = Math.floor(n / periodLen);
    const start = n - periods * periodLen + 1;
    let meanError = 0;
    for (let i = start; i < n - periodLen; i++) {
      const p = points[i]!;
      const pm1 = points[i - 1]!;
      const pn = points[i + periodLen]!;
      const pnm1 = points[i + periodLen - 1]!;
      meanError += Math.abs((p.y - pm1.y) - (pn.y - pnm1.y));
    }
    const denom = (periods - 1) * periodLen - 1;
    const meanErrorGet = denom > 0 ? meanError / denom : 0;
    if (meanErrorGet <= bestME || meanErrorGet === 0) {
      bestVal = periodLen;
      bestME = meanErrorGet;
    }
  }
  return bestVal < 1 ? 1 : bestVal;
}

function etsPrepare(
  xsIn: number[],
  ysIn: number[],
  additive: boolean,
  seasonality: number,
  completion: boolean,
  aggregation: number,
  detectOnly: boolean
): EtsModel | CalcError {
  if (xsIn.length !== ysIn.length || xsIn.length < 2) return new CalcError("#N/A");
  if (xsIn.length > ETS_MAX_INPUT_POINTS) return new CalcError("#NUM!");
  let rawMin = xsIn[0]!;
  let rawMax = xsIn[0]!;
  for (const x of xsIn) {
    if (x < rawMin) rawMin = x;
    if (x > rawMax) rawMax = x;
  }
  const monthDay = etsDetectMonthDay(xsIn);
  const monthMode = monthDay > 0;
  const points: EtsPoint[] = xsIn.map((x, i) => ({
    x: monthMode ? etsConvertXToMonths(x, monthDay) : x,
    y: ysIn[i]!
  }));
  points.sort((a, b) => a.x - b.x);

  const groups: Array<{ x: number; ys: number[] }> = [];
  for (const p of points) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(p.x - last.x) <= 1e-12 * Math.max(1, Math.abs(last.x), Math.abs(p.x))) {
      last.ys.push(p.y);
    } else {
      groups.push({ x: p.x, ys: [p.y] });
    }
  }
  const aggregated: EtsPoint[] = groups.map((g) => ({ x: g.x, y: etsAggregateValues(g.ys, aggregation) }));
  for (const p of aggregated) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return new CalcError("#NUM!");
  }
  if (aggregated.length < 2) return new CalcError("#N/A");

  let step = Number.POSITIVE_INFINITY;
  for (let i = 1; i < aggregated.length; i++) {
    const diff = aggregated[i]!.x - aggregated[i - 1]!.x;
    if (diff > 0 && diff < step) step = diff;
  }
  if (!Number.isFinite(step) || step <= 0) return new CalcError("#N/A");
  for (let i = 1; i < aggregated.length; i++) {
    const ratio = (aggregated[i]!.x - aggregated[i - 1]!.x) / step;
    const rounded = Math.round(ratio);
    if (rounded < 1 || Math.abs(ratio - rounded) > 1e-6 * Math.max(1, Math.abs(ratio))) {
      return new CalcError("#N/A");
    }
  }

  const originalCount = aggregated.length;
  let missingCount = 0;
  const filled: EtsPoint[] = [aggregated[0]!];
  for (let i = 1; i < aggregated.length; i++) {
    const prev = aggregated[i - 1]!;
    const cur = aggregated[i]!;
    const ratio = Math.max(1, Math.round((cur.x - prev.x) / step));
    const gap = ratio - 1;
    if (gap > 0) {
      missingCount += gap;
      if (missingCount / originalCount > 0.3 + 1e-12) return new CalcError("#N/A");
      if (filled.length + gap + (originalCount - i) > ETS_MAX_POINTS) return new CalcError("#NUM!");
      const yGap = completion ? (prev.y + cur.y) / 2 : 0;
      for (let j = 1; j <= gap; j++) filled.push({ x: prev.x + step * j, y: yGap });
    }
    filled.push(cur);
  }
  if (filled.length > ETS_MAX_POINTS) return new CalcError("#NUM!");
  const n = filled.length;
  if (n < 2) return new CalcError("#N/A");

  let k = 1;
  let eds = true;
  let samplesInPeriod = 1;
  if (detectOnly || seasonality === 1) {
    k = etsCalcPeriodLen(filled);
    if (!Number.isFinite(k) || k < 1) k = 1;
    samplesInPeriod = k;
    eds = k <= 1;
  } else if (seasonality === 0) {
    // Explicitly disabled periodicity: double exponential smoothing (EDS).
    k = 1;
    samplesInPeriod = 0;
    eds = true;
  } else {
    if (!Number.isFinite(seasonality) || !Number.isInteger(seasonality) || seasonality < 0 || seasonality > ETS_MAX_SEASONALITY) {
      return new CalcError("#NUM!");
    }
    k = seasonality;
    samplesInPeriod = k;
    if (k <= 1) {
      k = 1;
      eds = true;
    } else {
      if (n < 2 * k) return new CalcError("#N/A");
      eds = false;
    }
  }

  const model: EtsModel = {
    points: filled,
    rawMin,
    rawMax,
    monthMode,
    monthDay,
    eds,
    additive,
    k,
    samplesInPeriod,
    step,
    n,
    base: [],
    trend: [],
    perIdx: [],
    seasonalInit: [],
    forecast: [],
    alpha: 0,
    beta: 0,
    gamma: 0,
    mae: 0,
    mase: 0,
    mse: 0,
    rmse: 0,
    smape: 0,
    error: null
  };
  if (detectOnly) return model;

  const prefillErr = etsPrefill(model);
  if (prefillErr) return prefillErr;
  etsOptimize(model);
  if (model.error) return model.error;
  const indicatorErr = etsCalcIndicators(model);
  if (indicatorErr) return indicatorErr;
  return model;
}

function etsPrefill(model: EtsModel): CalcError | null {
  const { points, n, k, eds, additive } = model;
  const base = new Array<number>(n).fill(0);
  const trend = new Array<number>(n).fill(0);
  const perIdx = new Array<number>(n).fill(0);
  const forecast = new Array<number>(n).fill(0);
  forecast[0] = points[0]!.y;

  if (eds) {
    trend[0] = (points[n - 1]!.y - points[0]!.y) / (n - 1);
    base[0] = points[0]!.y;
  } else {
    if (n < 2 * k) return new CalcError("#N/A");
    let sum = 0;
    for (let i = 0; i < k; i++) sum += points[i + k]!.y - points[i]!.y;
    trend[0] = sum / (k * k);
    const periods = Math.floor(n / k);
    const avgs = new Array<number>(periods).fill(0);
    for (let p = 0; p < periods; p++) {
      let s = 0;
      for (let j = 0; j < k; j++) s += points[p * k + j]!.y;
      const avg = s / k;
      if (!Number.isFinite(avg)) return new CalcError("#NUM!");
      if (!additive && avg === 0) return new CalcError("#DIV/0!");
      avgs[p] = avg;
    }
    for (let j = 0; j < k; j++) {
      let fI = 0;
      for (let p = 0; p < periods; p++) {
        const denom = avgs[p]! + (j - 0.5 * (k - 1)) * trend[0]!;
        const y = points[p * k + j]!.y;
        if (additive) {
          fI += y - denom;
        } else {
          if (denom === 0) return new CalcError("#DIV/0!");
          fI += y / denom;
        }
      }
      const idxVal = fI / periods;
      if (!Number.isFinite(idxVal)) return new CalcError("#NUM!");
      perIdx[j] = idxVal;
    }
    if (k < n) perIdx[k] = 0;
    if (additive) {
      base[0] = points[0]!.y - perIdx[0]!;
    } else {
      if (perIdx[0] === 0) return new CalcError("#DIV/0!");
      base[0] = points[0]!.y / perIdx[0]!;
    }
  }
  if (!Number.isFinite(base[0]!) || !Number.isFinite(trend[0]!)) return new CalcError("#NUM!");
  model.base = base;
  model.trend = trend;
  model.perIdx = perIdx;
  model.forecast = forecast;
  model.seasonalInit = eds ? [] : perIdx.slice(0, k);
  return null;
}

function etsRefill(model: EtsModel): CalcError | null {
  const { points, n, k, eds, additive, base, trend, perIdx, forecast, alpha, beta, gamma, seasonalInit } = model;
  forecast[0] = points[0]!.y;
  for (let i = 1; i < n; i++) {
    const y = points[i]!.y;
    if (eds) {
      base[i] = alpha * y + (1 - alpha) * (base[i - 1]! + trend[i - 1]!);
      trend[i] = gamma * (base[i]! - base[i - 1]!) + (1 - gamma) * trend[i - 1]!;
      forecast[i] = base[i - 1]! + trend[i - 1]!;
    } else {
      const nIdx = i >= k ? i - k : i;
      if (i < k) perIdx[i] = seasonalInit[i]!;
      const sIdx = perIdx[nIdx]!;
      const prevLevel = base[i - 1]! + trend[i - 1]!;
      if (additive) {
        base[i] = alpha * (y - sIdx) + (1 - alpha) * prevLevel;
        perIdx[i] = beta * (y - base[i]!) + (1 - beta) * sIdx;
      } else {
        if (sIdx === 0) return new CalcError("#DIV/0!");
        base[i] = alpha * (y / sIdx) + (1 - alpha) * prevLevel;
        if (base[i] === 0) return new CalcError("#DIV/0!");
        perIdx[i] = beta * (y / base[i]!) + (1 - beta) * sIdx;
      }
      trend[i] = gamma * (base[i]! - base[i - 1]!) + (1 - gamma) * trend[i - 1]!;
      forecast[i] = additive ? base[i - 1]! + trend[i - 1]! + sIdx : (base[i - 1]! + trend[i - 1]!) * sIdx;
    }
    if (
      !Number.isFinite(base[i]!) ||
      !Number.isFinite(trend[i]!) ||
      !Number.isFinite(forecast[i]!) ||
      (!eds && !Number.isFinite(perIdx[i]!))
    ) {
      return new CalcError("#NUM!");
    }
  }
  return null;
}

function etsMse(model: EtsModel): number {
  let sum = 0;
  for (let i = 1; i < model.n; i++) {
    const err = model.forecast[i]! - model.points[i]!.y;
    sum += err * err;
  }
  return sum / (model.n - 1);
}

function etsOptimize(model: EtsModel): void {
  const evalRefill = (): number => {
    if (model.error) return Number.NaN;
    const err = etsRefill(model);
    if (err) {
      model.error = err;
      return Number.NaN;
    }
    const mse = etsMse(model);
    if (!Number.isFinite(mse)) {
      model.error = new CalcError("#NUM!");
      return Number.NaN;
    }
    return mse;
  };

  const calcGamma = (): number => {
    let f0 = 0;
    model.gamma = f0;
    let e0 = evalRefill();
    let f2 = 1;
    model.gamma = f2;
    let e2 = evalRefill();
    let f1 = 0.5;
    model.gamma = f1;
    let e1 = evalRefill();
    if (e0 === e1 && e1 === e2) {
      model.gamma = 0;
      return evalRefill();
    }
    let iter = 0;
    while (!model.error && f2 - f1 > ETS_MIN_ABC_RESOLUTION && iter++ < ETS_MAX_OPT_STEPS) {
      if (e2 > e0) {
        f2 = f1;
        e2 = e1;
        f1 = (f0 + f1) / 2;
      } else {
        f0 = f1;
        e0 = e1;
        f1 = (f1 + f2) / 2;
      }
      model.gamma = f1;
      e1 = evalRefill();
    }
    if (!model.error) {
      if (e2 > e0) {
        if (e0 < e1) {
          model.gamma = f0;
          e1 = evalRefill();
        }
      } else if (e2 < e1) {
        model.gamma = f2;
        e1 = evalRefill();
      }
    }
    return e1;
  };

  const calcBetaGamma = (): number => {
    let f0 = 0;
    model.beta = f0;
    let e0 = calcGamma();
    let f2 = 1;
    model.beta = f2;
    let e2 = calcGamma();
    let f1 = 0.5;
    model.beta = f1;
    let e1 = calcGamma();
    if (e0 === e1 && e1 === e2) {
      model.beta = 0;
      return calcGamma();
    }
    let iter = 0;
    while (!model.error && f2 - f1 > ETS_MIN_ABC_RESOLUTION && iter++ < ETS_MAX_OPT_STEPS) {
      if (e2 > e0) {
        f2 = f1;
        e2 = e1;
        f1 = (f0 + f1) / 2;
      } else {
        f0 = f1;
        e0 = e1;
        f1 = (f1 + f2) / 2;
      }
      model.beta = f1;
      e1 = calcGamma();
    }
    if (!model.error) {
      if (e2 > e0) {
        if (e0 < e1) {
          model.beta = f0;
          e1 = calcGamma();
        }
      } else if (e2 < e1) {
        model.beta = f2;
        e1 = calcGamma();
      }
    }
    return e1;
  };

  const calcAlpha = (): number => {
    let f0 = 0;
    model.alpha = f0;
    if (model.eds) model.beta = 0;
    let e0 = model.eds ? calcGamma() : calcBetaGamma();
    let f2 = 1;
    model.alpha = f2;
    let e2 = model.eds ? calcGamma() : calcBetaGamma();
    let f1 = 0.5;
    model.alpha = f1;
    let e1 = model.eds ? calcGamma() : calcBetaGamma();
    if (e0 === e1 && e1 === e2) {
      model.alpha = 0;
      return model.eds ? calcGamma() : calcBetaGamma();
    }
    let iter = 0;
    while (!model.error && f2 - f1 > ETS_MIN_ABC_RESOLUTION && iter++ < ETS_MAX_OPT_STEPS) {
      if (e2 > e0) {
        f2 = f1;
        e2 = e1;
        f1 = (f0 + f1) / 2;
      } else {
        f0 = f1;
        e0 = e1;
        f1 = (f1 + f2) / 2;
      }
      model.alpha = f1;
      e1 = model.eds ? calcGamma() : calcBetaGamma();
    }
    if (!model.error) {
      if (e2 > e0) {
        if (e0 < e1) {
          model.alpha = f0;
          e1 = model.eds ? calcGamma() : calcBetaGamma();
        }
      } else if (e2 < e1) {
        model.alpha = f2;
        e1 = model.eds ? calcGamma() : calcBetaGamma();
      }
    }
    return e1;
  };

  calcAlpha();
  if (model.eds) model.beta = 0;
  if (!model.error) {
    const err = etsRefill(model);
    if (err) model.error = err;
  }
}

function etsCalcIndicators(model: EtsModel): CalcError | null {
  const { points, forecast, n } = model;
  const count = n - 1;
  if (count <= 0) return new CalcError("#N/A");
  let sumAbsErr = 0;
  let sumErrSq = 0;
  let sumAbsPercErr = 0;
  for (let i = 1; i < n; i++) {
    const err = forecast[i]! - points[i]!.y;
    sumAbsErr += Math.abs(err);
    sumErrSq += err * err;
    const denom = Math.abs(forecast[i]!) + Math.abs(points[i]!.y);
    if (denom > 0) sumAbsPercErr += Math.abs(err) / denom;
  }
  let sumDivisor = 0;
  for (let i = 1; i < n; i++) sumDivisor += Math.abs(points[i]!.y - points[i - 1]!.y);
  model.mae = sumAbsErr / count;
  model.mse = sumErrSq / count;
  model.rmse = Math.sqrt(model.mse);
  model.smape = (sumAbsPercErr * 2) / count;
  if (sumDivisor > 0) model.mase = model.mae / (sumDivisor / count);
  else model.mase = 0;
  if (
    !Number.isFinite(model.mae) ||
    !Number.isFinite(model.mse) ||
    !Number.isFinite(model.rmse) ||
    !Number.isFinite(model.smape) ||
    !Number.isFinite(model.mase)
  ) {
    return new CalcError("#NUM!");
  }
  return null;
}

function etsForecastTarget(model: EtsModel, targetRaw: number): number | CalcError {
  const target = model.monthMode ? etsConvertXToMonths(targetRaw, model.monthDay) : targetRaw;
  if (!Number.isFinite(target)) return new CalcError("#NUM!");
  const { points, n, step } = model;
  const firstX = points[0]!.x;
  const lastX = points[n - 1]!.x;
  const eps = 1e-9 * Math.max(1, Math.abs(step));
  if (target < firstX - eps) return new CalcError("#NUM!");
  let result: number;
  if (target <= lastX + eps) {
    const pos = (target - firstX) / step;
    let idx = Math.floor(pos + 1e-9);
    if (idx < 0) idx = 0;
    if (idx >= n) idx = n - 1;
    const rem = pos - idx;
    result = points[idx]!.y;
    if (rem > 1e-9 && idx + 1 < n) {
      const nextFc = model.forecast[idx + 1]!;
      result += rem * (nextFc - result);
    }
  } else {
    const rawSteps = (target - lastX) / step;
    let steps = Math.floor(rawSteps);
    if (Math.abs(rawSteps - Math.round(rawSteps)) < 1e-9) steps = Math.round(rawSteps);
    let frac = rawSteps - steps;
    if (frac < 1e-9) frac = 0;
    if (frac > 1 - 1e-9) {
      steps += 1;
      frac = 0;
    }
    const compute = (h: number): number => {
      const level = model.base[n - 1]! + h * model.trend[n - 1]!;
      if (model.eds) return level;
      const phase = ((h % model.k) + model.k) % model.k;
      const idx = n - 1 - model.k + phase;
      const s = model.perIdx[idx] ?? 0;
      return model.additive ? level + s : level * s;
    };
    result = compute(steps);
    if (frac > 0) result += frac * (compute(steps + 1) - result);
  }
  return Number.isFinite(result) ? result : new CalcError("#NUM!");
}

function etsOptionalAggregation(ctx: FunctionContext, index: number): number | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return 1;
  const n = asNumber(v);
  if (isError(n)) return n;
  const agg = Math.trunc(n);
  if (agg < 1 || agg > 7) return new CalcError("#VALUE!");
  return agg;
}

function etsOptionalCompletion(ctx: FunctionContext, index: number): boolean | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return true;
  const n = asNumber(v);
  if (isError(n)) return n;
  const flag = Math.trunc(n);
  if (flag !== 0 && flag !== 1) return new CalcError("#VALUE!");
  return flag === 1;
}

function etsOptionalSeasonality(ctx: FunctionContext, index: number): number | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return 1;
  const n = asNumber(v);
  if (isError(n)) return n;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > ETS_MAX_SEASONALITY) {
    return new CalcError("#NUM!");
  }
  return n;
}

function etsForecastResult(ctx: FunctionContext, additive: boolean, predictionInterval: boolean): EvalValue {
  const seasonality = etsOptionalSeasonality(ctx, predictionInterval ? 4 : 3);
  if (isError(seasonality)) return seasonality;
  const completion = etsOptionalCompletion(ctx, predictionInterval ? 5 : 4);
  if (isError(completion)) return completion;
  const aggregation = etsOptionalAggregation(ctx, predictionInterval ? 6 : 5);
  if (isError(aggregation)) return aggregation;

  let level = 0.95;
  if (predictionInterval) {
    const lv = arg(ctx, 3);
    if (lv !== undefined) {
      const parsed = asNumber(lv);
      if (isError(parsed)) return parsed;
      if (parsed < 0 || parsed > 1) return new CalcError("#VALUE!");
      level = parsed;
    }
  }

  const series = etsExtractSeries(arg(ctx, 1), arg(ctx, 2));
  if (isError(series)) return series;
  const { xs, ys } = series as { xs: number[]; ys: number[] };
  const targets = etsReadTargets(arg(ctx, 0));
  if (isError(targets)) return targets;
  const tgt = targets as EtsTargets;
  if (!tgt.numbers.length) return new CalcError("#VALUE!");

  let minX = xs[0]!;
  let maxX = xs[0]!;
  for (const x of xs) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  if (predictionInterval) {
    for (const t of tgt.numbers) {
      if (t < maxX) return new CalcError("#NUM!");
      if (t === maxX) return new CalcError("#VALUE!");
    }
  } else {
    for (const t of tgt.numbers) {
      if (t < minX) return new CalcError("#NUM!");
    }
  }

  const model = etsPrepare(xs, ys, additive, seasonality as number, completion as boolean, aggregation as number, false);
  if (isError(model)) return model;
  const m = model as EtsModel;

  const results: number[] = [];
  if (predictionInterval) {
    const p = (1 + level) / 2;
    const z = level <= 0 ? 0 : normalInv(p);
    if (!Number.isFinite(z)) return new CalcError("#NUM!");
    const lastX = m.points[m.n - 1]!.x;
    for (const rawTarget of tgt.numbers) {
      const target = m.monthMode ? etsConvertXToMonths(rawTarget, m.monthDay) : rawTarget;
      const steps = (target - lastX) / m.step;
      if (!(steps > 0) || !Number.isFinite(steps)) return new CalcError("#NUM!");
      const halfWidth = z * m.rmse * Math.sqrt(steps);
      if (!Number.isFinite(halfWidth)) return new CalcError("#NUM!");
      results.push(halfWidth);
    }
  } else {
    for (const rawTarget of tgt.numbers) {
      const fc = etsForecastTarget(m, rawTarget);
      if (isError(fc)) return fc;
      results.push(fc as number);
    }
  }
  if (tgt.scalar) return results[0]!;
  return makeRange(results, tgt.rows, tgt.cols);
}

function etsStatResult(ctx: FunctionContext, additive: boolean): EvalValue {
  const seasonality = etsOptionalSeasonality(ctx, 3);
  if (isError(seasonality)) return seasonality;
  const completion = etsOptionalCompletion(ctx, 4);
  if (isError(completion)) return completion;
  const aggregation = etsOptionalAggregation(ctx, 5);
  if (isError(aggregation)) return aggregation;

  const types = etsReadTargets(arg(ctx, 2));
  if (isError(types)) return types;
  const typeInfo = types as EtsTargets;
  if (!typeInfo.numbers.length) return new CalcError("#VALUE!");
  for (const t of typeInfo.numbers) {
    const idx = Math.trunc(t);
    if (idx < 1 || idx > 9) return new CalcError("#VALUE!");
  }

  const series = etsExtractSeries(arg(ctx, 0), arg(ctx, 1));
  if (isError(series)) return series;
  const { xs, ys } = series as { xs: number[]; ys: number[] };
  const model = etsPrepare(xs, ys, additive, seasonality as number, completion as boolean, aggregation as number, false);
  if (isError(model)) return model;
  const m = model as EtsModel;
  const results: number[] = [];
  for (const t of typeInfo.numbers) {
    const idx = Math.trunc(t);
    let value: number;
    switch (idx) {
      case 1: value = m.alpha; break;
      case 2: value = m.gamma; break;
      case 3: value = m.beta; break;
      case 4: value = m.mase; break;
      case 5: value = m.smape; break;
      case 6: value = m.mae; break;
      case 7: value = m.rmse; break;
      case 8: value = m.step; break;
      case 9: value = m.samplesInPeriod; break;
      default: return new CalcError("#VALUE!");
    }
    if (!Number.isFinite(value)) return new CalcError("#NUM!");
    results.push(value);
  }
  if (typeInfo.scalar) return results[0]!;
  return makeRange(results, typeInfo.rows, typeInfo.cols);
}

function etsSeasonalityResult(ctx: FunctionContext): EvalValue {
  const completion = etsOptionalCompletion(ctx, 2);
  if (isError(completion)) return completion;
  const aggregation = etsOptionalAggregation(ctx, 3);
  if (isError(aggregation)) return aggregation;
  const series = etsExtractSeries(arg(ctx, 0), arg(ctx, 1));
  if (isError(series)) return series;
  const { xs, ys } = series as { xs: number[]; ys: number[] };
  // SEASONALITY always runs automatic period detection (period_length = 1).
  const model = etsPrepare(xs, ys, false, 1, completion as boolean, aggregation as number, true);
  if (isError(model)) return model;
  return (model as EtsModel).k;
}

registerFunctions([
  {
    name: "AVERAGE",
    aliases: ["AVG"],
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const list = nums as number[];
      return list.length ? sumList(list) / list.length : new CalcError("#DIV/0!");
    }
  },
  {
    name: "AVERAGEA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      const list = nums as number[];
      return list.length ? sumList(list) / list.length : new CalcError("#DIV/0!");
    }
  },
  {
    name: "AVERAGEIF",
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 2 || ctx.args.length > 3) return new CalcError("#VALUE!");
      const range = asRangeValue(arg(ctx, 0));
      const match = criteriaMatcher(scalarOf(arg(ctx, 1)));
      const avgRange = arg(ctx, 2) !== undefined ? asRangeValue(arg(ctx, 2)) : range;
      if (avgRange.values.length !== range.values.length) return new CalcError("#VALUE!");
      let total = 0;
      let count = 0;
      for (let i = 0; i < range.values.length; i++) {
        if (!match(range.values[i]!)) continue;
        const v = avgRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") {
          total += v;
          count++;
        }
      }
      return count > 0 ? total / count : new CalcError("#DIV/0!");
    }
  },
  {
    name: "AVERAGEIFS",
    category: "statistical",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const avgRange = asRangeValue(arg(ctx, 0));
      const pairs = criteriaPairs(ctx, 1);
      if (isError(pairs)) return pairs;
      const list = pairs as CriteriaPair[];
      if (!list.length || list.some((p) => p.range.values.length !== avgRange.values.length)) return new CalcError("#VALUE!");
      let total = 0;
      let count = 0;
      for (let i = 0; i < avgRange.values.length; i++) {
        if (!withPairs(list, i)) continue;
        const v = avgRange.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") {
          total += v;
          count++;
        }
      }
      return count > 0 ? total / count : new CalcError("#DIV/0!");
    }
  },
  {
    name: "COUNT",
    category: "statistical",
    fn: (ctx) => {
      // collectNumbers counts numbers in ranges, plus direct numeric strings
      // and booleans; non-numeric direct text is ignored by COUNT().
      const nums = collectNumbers(ctx.args, { directConvert: false });
      return isError(nums) ? nums : (nums as number[]).length;
    }
  },
  {
    name: "COUNTA",
    category: "statistical",
    fn: (ctx) => {
      const err = firstError(ctx.args);
      if (err) return err;
      let count = 0;
      for (const a of ctx.args) {
        if (isRange(a)) {
          for (const v of a.values) if (v !== "") count++;
        } else if (a !== "") count++;
      }
      return count;
    }
  },
  {
    name: "COUNTBLANK",
    category: "statistical",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      let count = 0;
      for (const a of ctx.args) {
        if (!isRange(a)) continue;
        for (const v of a.values) if (v === "") count++;
      }
      return count;
    }
  },
  {
    name: "COUNTIF",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const range = asRangeValue(arg(ctx, 0));
      const match = criteriaMatcher(scalarOf(arg(ctx, 1)));
      return range.values.filter((v) => match(v)).length;
    }
  },
  {
    name: "COUNTIFS",
    category: "statistical",
    minArgs: 2,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const pairs = criteriaPairs(ctx, 0);
      if (isError(pairs)) return pairs;
      const list = pairs as CriteriaPair[];
      const length = list[0]!.range.values.length;
      if (list.some((p) => p.range.values.length !== length)) return new CalcError("#VALUE!");
      let count = 0;
      for (let i = 0; i < length; i++) if (withPairs(list, i)) count++;
      return count;
    }
  },
  {
    name: "MIN",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.min(...(nums as number[])) : 0;
    }
  },
  {
    name: "MINA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.min(...(nums as number[])) : 0;
    }
  },
  {
    name: "MAX",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.max(...(nums as number[])) : 0;
    }
  },
  {
    name: "MAXA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      return (nums as number[]).length ? Math.max(...(nums as number[])) : 0;
    }
  },
  {
    name: "MINIFS",
    category: "statistical",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const values = asRangeValue(arg(ctx, 0));
      const pairs = criteriaPairs(ctx, 1);
      if (isError(pairs)) return pairs;
      const list = pairs as CriteriaPair[];
      if (!list.length || list.some((p) => p.range.values.length !== values.values.length)) return new CalcError("#VALUE!");
      const nums: number[] = [];
      for (let i = 0; i < values.values.length; i++) {
        if (!withPairs(list, i)) continue;
        const v = values.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") nums.push(v);
      }
      return nums.length ? Math.min(...nums) : 0;
    }
  },
  {
    name: "MAXIFS",
    category: "statistical",
    minArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 3) return new CalcError("#VALUE!");
      const values = asRangeValue(arg(ctx, 0));
      const pairs = criteriaPairs(ctx, 1);
      if (isError(pairs)) return pairs;
      const list = pairs as CriteriaPair[];
      if (!list.length || list.some((p) => p.range.values.length !== values.values.length)) return new CalcError("#VALUE!");
      const nums: number[] = [];
      for (let i = 0; i < values.values.length; i++) {
        if (!withPairs(list, i)) continue;
        const v = values.values[i]!;
        if (isError(v)) return v;
        if (typeof v === "number") nums.push(v);
      }
      return nums.length ? Math.max(...nums) : 0;
    }
  },
  {
    name: "MEDIAN",
    category: "statistical",
    fn: statValue((list) => median(list))
  },
  {
    name: "MODE",
    aliases: ["MODE.SNGL"],
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const m = modeSingle(nums as number[]);
      return m === null ? new CalcError("#N/A") : m;
    }
  },
  {
    name: "MODE.MULT",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const modes = modesMulti(nums as number[]);
      if (!modes.length) return new CalcError("#N/A");
      return { kind: "range", values: modes, rows: modes.length, cols: 1 };
    }
  },
  ...(["STDEV", "STDEV.S"].map((name) => ({
    name,
    category: "statistical",
    fn: (ctx: FunctionContext) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (list.length < 2) return new CalcError("#DIV/0!");
      return stddev(list, true);
    }
  }))),
  {
    name: "STDEV.P",
    aliases: ["STDEVP"],
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (!list.length) return new CalcError("#DIV/0!");
      return stddev(list, false);
    }
  },
  {
    name: "STDEVA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (list.length < 2) return new CalcError("#DIV/0!");
      return stddev(list, true);
    }
  },
  {
    name: "STDEVPA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (!list.length) return new CalcError("#DIV/0!");
      return stddev(list, false);
    }
  },
  {
    name: "VAR",
    aliases: ["VAR.S"],
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (list.length < 2) return new CalcError("#DIV/0!");
      return variance(list, true);
    }
  },
  {
    name: "VAR.P",
    aliases: ["VARP"],
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (!list.length) return new CalcError("#DIV/0!");
      return variance(list, false);
    }
  },
  {
    name: "VARA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (list.length < 2) return new CalcError("#DIV/0!");
      return variance(list, true);
    }
  },
  {
    name: "VARPA",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx, 0, true);
      if (isError(nums)) return nums;
      const list = nums as number[];
      if (!list.length) return new CalcError("#DIV/0!");
      return variance(list, false);
    }
  },
  {
    name: "LARGE",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const kRaw = numArg(ctx, 1);
      if (isError(kRaw)) return kRaw;
      const k = Math.trunc(kRaw);
      const list = nums as number[];
      if (k < 1 || k > list.length) return new CalcError("#NUM!");
      return [...list].sort((a, b) => a - b)[list.length - k]!;
    }
  },
  {
    name: "SMALL",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const kRaw = numArg(ctx, 1);
      if (isError(kRaw)) return kRaw;
      const k = Math.trunc(kRaw);
      const list = nums as number[];
      if (k < 1 || k > list.length) return new CalcError("#NUM!");
      return [...list].sort((a, b) => a - b)[k - 1]!;
    }
  },
  {
    name: "RANK",
    aliases: ["RANK.EQ"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const lookupRaw = scalarOf(arg(ctx, 0));
      if (isError(lookupRaw)) return lookupRaw;
      const lookup = asNumber(lookupRaw);
      if (isError(lookup)) return lookup;
      const nums = vectorFromArg(arg(ctx, 1));
      if (isError(nums)) return nums;
      let order = 0;
      if (arg(ctx, 2) !== undefined) {
        const o = numArg(ctx, 2, 0);
        if (isError(o)) return o;
        order = Math.trunc(o);
      }
      const rank = rankNumber(nums as number[], lookup, order !== 0, false);
      return Number.isFinite(rank) ? rank : new CalcError("#N/A");
    }
  },
  {
    name: "RANK.AVG",
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      if (ctx.args.length < 2) return new CalcError("#VALUE!");
      const lookupRaw = scalarOf(arg(ctx, 0));
      if (isError(lookupRaw)) return lookupRaw;
      const lookup = asNumber(lookupRaw);
      if (isError(lookup)) return lookup;
      const nums = vectorFromArg(arg(ctx, 1));
      if (isError(nums)) return nums;
      let order = 0;
      if (arg(ctx, 2) !== undefined) {
        const o = numArg(ctx, 2, 0);
        if (isError(o)) return o;
        order = Math.trunc(o);
      }
      const rank = rankNumber(nums as number[], lookup, order !== 0, true);
      return Number.isFinite(rank) ? rank : new CalcError("#N/A");
    }
  },
  {
    name: "AVEDEV",
    category: "statistical",
    fn: statValue((list) => averageDeviation(list))
  },
  {
    name: "DEVSQ",
    category: "statistical",
    fn: statValue((list) => deviationSquares(list))
  },
  {
    name: "GEOMEAN",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const result = geometricMean(nums as number[]);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "HARMEAN",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const result = harmonicMean(nums as number[]);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "SKEW",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const result = skewness(nums as number[]);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "SKEWP",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const result = skewnessP(nums as number[]);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "KURT",
    category: "statistical",
    fn: (ctx) => {
      const nums = numberList(ctx);
      if (isError(nums)) return nums;
      const result = kurtosis(nums as number[]);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  ...(["PERCENTILE", "PERCENTILE.INC"].map((name) => ({
    name,
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx: FunctionContext) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const p = numArg(ctx, 1);
      if (isError(p)) return p;
      if (p < 0 || p > 1) return new CalcError("#NUM!");
      const result = percentileInc(nums as number[], p);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  }))),
  {
    name: "PERCENTILE.EXC",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const p = numArg(ctx, 1);
      if (isError(p)) return p;
      if (p <= 0 || p >= 1) return new CalcError("#NUM!");
      const result = percentileExc(nums as number[], p);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  ...(["QUARTILE", "QUARTILE.INC"].map((name) => ({
    name,
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx: FunctionContext) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const q = numArg(ctx, 1);
      if (isError(q)) return q;
      if (q < 0 || q > 4) return new CalcError("#NUM!");
      return quartileInc(nums as number[], Math.trunc(q));
    }
  }))),
  {
    name: "QUARTILE.EXC",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const q = numArg(ctx, 1);
      if (isError(q)) return q;
      if (q < 1 || q > 3) return new CalcError("#NUM!");
      return quartileExc(nums as number[], Math.trunc(q));
    }
  },
  {
    name: "PERCENTRANK",
    aliases: ["PERCENTRANK.INC"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const list = nums as number[];
      const xRaw = numArg(ctx, 1);
      if (isError(xRaw)) return xRaw;
      if (!list.length) return new CalcError("#NUM!");
      const sorted = [...list].sort((a, b) => a - b);
      const min = sorted[0]!;
      const max = sorted[sorted.length - 1]!;
      if (xRaw < min || xRaw > max) return new CalcError("#N/A");
      if (sorted.length === 1) return 1;
      let less = 0;
      let equal = 0;
      let greaterValue: number | null = null;
      let lastLess: number | null = null;
      for (const v of sorted) {
        if (v < xRaw) {
          less++;
          lastLess = v;
        } else if (v === xRaw) equal++;
        else if (greaterValue === null) greaterValue = v;
      }
      let rank: number;
      if (equal > 0) rank = less / (sorted.length - 1);
      else if (lastLess !== null && greaterValue !== null) {
        const frac = (xRaw - lastLess) / (greaterValue - lastLess);
        rank = (less - 1 + frac) / (sorted.length - 1);
      } else return new CalcError("#N/A");
      const sigRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 3) : 3;
      if (isError(sigRaw)) return sigRaw;
      const sig = Math.max(0, Math.trunc(sigRaw));
      const factor = Math.pow(10, sig);
      return Math.trunc(rank * factor) / factor;
    }
  },
  {
    name: "PERCENTRANK.EXC",
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const list = nums as number[];
      const xRaw = numArg(ctx, 1);
      if (isError(xRaw)) return xRaw;
      if (!list.length) return new CalcError("#NUM!");
      const sorted = [...list].sort((a, b) => a - b);
      if (xRaw < sorted[0]! || xRaw > sorted[sorted.length - 1]!) return new CalcError("#N/A");
      let less = 0;
      let greaterValue: number | null = null;
      let lastLess: number | null = null;
      let equal = false;
      for (const v of sorted) {
        if (v < xRaw) {
          less++;
          lastLess = v;
        } else if (v === xRaw) equal = true;
        else if (greaterValue === null) greaterValue = v;
      }
      let rank: number;
      if (equal) rank = (less + 1) / (sorted.length + 1);
      else if (lastLess !== null && greaterValue !== null) {
        const frac = (xRaw - lastLess) / (greaterValue - lastLess);
        rank = (less + frac) / (sorted.length + 1);
      } else return new CalcError("#N/A");
      const sigRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 3) : 3;
      if (isError(sigRaw)) return sigRaw;
      const sig = Math.max(0, Math.trunc(sigRaw));
      const factor = Math.pow(10, sig);
      return Math.trunc(rank * factor) / factor;
    }
  },
  {
    name: "TRIMMEAN",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const p = numArg(ctx, 1);
      if (isError(p)) return p;
      if (p < 0 || p >= 1) return new CalcError("#NUM!");
      const list = [...(nums as number[])].sort((a, b) => a - b);
      const trim = Math.floor((list.length * p) / 2);
      const kept = list.slice(trim, list.length - trim);
      return kept.length ? sumList(kept) / kept.length : new CalcError("#NUM!");
    }
  },
  {
    name: "CORREL",
    aliases: ["PEARSON"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 2) return new CalcError("#DIV/0!");
      const result = correlation(a, b);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "COVARIANCE.P",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 1) return new CalcError("#DIV/0!");
      const result = covariance(a, b, false);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "COVARIANCE.S",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 2) return new CalcError("#DIV/0!");
      const result = covariance(a, b, true);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "COVAR",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 1) return new CalcError("#DIV/0!");
      const result = covariance(a, b, false);
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "SLOPE",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = pairVectors(ctx, 0, 1);
      if (isError(vectors)) return vectors;
      const { y, x } = vectors as { y: number[]; x: number[] };
      if (y.length < 2) return new CalcError("#DIV/0!");
      const { slope } = linearRegression(y, x);
      return Number.isFinite(slope) ? slope : new CalcError("#DIV/0!");
    }
  },
  {
    name: "INTERCEPT",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = pairVectors(ctx, 0, 1);
      if (isError(vectors)) return vectors;
      const { y, x } = vectors as { y: number[]; x: number[] };
      if (y.length < 2) return new CalcError("#DIV/0!");
      const { intercept } = linearRegression(y, x);
      return Number.isFinite(intercept) ? intercept : new CalcError("#DIV/0!");
    }
  },
  ...(["FORECAST", "FORECAST.LINEAR"].map((name) => ({
    name,
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx: FunctionContext) => {
      const xTarget = numArg(ctx, 0);
      if (isError(xTarget)) return xTarget;
      const vectors = pairVectors(ctx, 1, 2);
      if (isError(vectors)) return vectors;
      const { y, x } = vectors as { y: number[]; x: number[] };
      if (y.length < 2) return new CalcError("#N/A");
      const { slope, intercept } = linearRegression(y, x);
      const result = intercept + slope * xTarget;
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  }))),
  {
    name: "FORECAST.ETS.ADD",
    aliases: ["COM.MICROSOFT.FORECAST.ETS"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => etsForecastResult(ctx, true, false)
  },
  {
    name: "FORECAST.ETS.MULT",
    aliases: ["ORG.LIBREOFFICE.FORECAST.ETS.MULT"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => etsForecastResult(ctx, false, false)
  },
  {
    name: "FORECAST.ETS.PI.ADD",
    aliases: ["COM.MICROSOFT.FORECAST.ETS.CONFINT"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 7,
    fn: (ctx) => etsForecastResult(ctx, true, true)
  },
  {
    name: "FORECAST.ETS.PI.MULT",
    aliases: ["ORG.LIBREOFFICE.FORECAST.ETS.PI.MULT"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 7,
    fn: (ctx) => etsForecastResult(ctx, false, true)
  },
  {
    name: "FORECAST.ETS.SEASONALITY",
    aliases: ["COM.MICROSOFT.FORECAST.ETS.SEASONALITY"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => etsSeasonalityResult(ctx)
  },
  {
    name: "FORECAST.ETS.STAT.ADD",
    aliases: ["COM.MICROSOFT.FORECAST.ETS.STAT"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => etsStatResult(ctx, true)
  },
  {
    name: "FORECAST.ETS.STAT.MULT",
    aliases: ["ORG.LIBREOFFICE.FORECAST.ETS.STAT.MULT"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 6,
    fn: (ctx) => etsStatResult(ctx, false)
  },
  {
    name: "RSQ",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 2) return new CalcError("#DIV/0!");
      const r = correlation(a, b);
      return Number.isFinite(r) ? r * r : new CalcError("#DIV/0!");
    }
  },
  {
    name: "STEYX",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = pairVectors(ctx, 0, 1);
      if (isError(vectors)) return vectors;
      const { y, x } = vectors as { y: number[]; x: number[] };
      if (y.length < 3) return new CalcError("#DIV/0!");
      const { slope, intercept } = linearRegression(y, x);
      let ss = 0;
      for (let i = 0; i < y.length; i++) {
        const residual = y[i]! - (intercept + slope * x[i]!);
        ss += residual * residual;
      }
      const result = Math.sqrt(ss / (y.length - 2));
      return Number.isFinite(result) ? result : new CalcError("#DIV/0!");
    }
  },
  {
    name: "STANDARDIZE",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const meanV = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(meanV)) return meanV;
      if (isError(sd)) return sd;
      if (sd <= 0) return new CalcError("#NUM!");
      return (x - meanV) / sd;
    }
  },
  {
    name: "PROB",
    category: "statistical",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const xs = vectorFromArg(arg(ctx, 0));
      const ps = vectorFromArg(arg(ctx, 1));
      if (isError(xs)) return xs;
      if (isError(ps)) return ps;
      const xlist = xs as number[];
      const plist = ps as number[];
      if (xlist.length !== plist.length) return new CalcError("#N/A");
      const lower = numArg(ctx, 2);
      if (isError(lower)) return lower;
      const upperRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3) : lower;
      if (isError(upperRaw)) return upperRaw;
      if (lower > upperRaw) return new CalcError("#NUM!");
      const totalP = sumList(plist);
      if (Math.abs(totalP - 1) > 1e-9) return new CalcError("#NUM!");
      let total = 0;
      for (let i = 0; i < xlist.length; i++) {
        if (xlist[i]! >= lower && xlist[i]! <= upperRaw) total += plist[i]!;
      }
      return total;
    }
  },
  {
    name: "ERF.PRECISE",
    aliases: ["ERF"],
    category: "statistical",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      if (isError(x)) return x;
      if (arg(ctx, 1) !== undefined) {
        const upper = numArg(ctx, 1);
        if (isError(upper)) return upper;
        return erf(upper) - erf(x);
      }
      return erf(x);
    }
  },
  {
    name: "ERFC.PRECISE",
    aliases: ["ERFC"],
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      return isError(x) ? x : erfc(x);
    }
  },
  {
    name: "PHI",
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      return isError(x) ? x : normalPdf(x);
    }
  },
  {
    name: "GAUSS",
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      return isError(x) ? x : normalCdf(x) - 0.5;
    }
  },
  {
    name: "FISHER",
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      if (isError(x)) return x;
      if (x <= -1 || x >= 1) return new CalcError("#NUM!");
      return 0.5 * Math.log((1 + x) / (1 - x));
    }
  },
  {
    name: "FISHERINV",
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const y = numArg(ctx, 0);
      if (isError(y)) return y;
      const e = Math.exp(2 * y);
      return (e - 1) / (e + 1);
    }
  },
  {
    name: "GAMMA",
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      if (isError(x)) return x;
      const result = gammaFn(x);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "GAMMALN",
    aliases: ["GAMMALN.PRECISE"],
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      if (isError(x)) return x;
      if (x <= 0) return new CalcError("#NUM!");
      return logGamma(x);
    }
  },
  {
    name: "NORMDIST",
    aliases: ["NORM.DIST"],
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(x)) return x;
      if (isError(m)) return m;
      if (isError(sd)) return sd;
      if (isError(cum)) return cum;
      if (sd <= 0) return new CalcError("#NUM!");
      return cum ? normalCdf(x, m, sd) : normalPdf(x, m, sd);
    }
  },
  {
    name: "NORM.S.DIST",
    aliases: ["NORMSDIST"],
    category: "statistical",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const z = numArg(ctx, 0);
      if (isError(z)) return z;
      const cum = cumulativeArg(ctx, 1, true);
      if (isError(cum)) return cum;
      return cum ? normalCdf(z) : normalPdf(z);
    }
  },
  {
    name: "NORMINV",
    aliases: ["NORM.INV"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      if (isError(p)) return p;
      if (isError(m)) return m;
      if (isError(sd)) return sd;
      if (p <= 0 || p >= 1 || sd <= 0) return new CalcError("#NUM!");
      const result = normalInv(p, m, sd);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "NORM.S.INV",
    aliases: ["NORMSINV"],
    category: "statistical",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      if (isError(p)) return p;
      if (p <= 0 || p >= 1) return new CalcError("#NUM!");
      const result = normalInv(p);
      return Number.isFinite(result) ? result : new CalcError("#NUM!");
    }
  },
  {
    name: "LOGNORM.DIST",
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(x)) return x;
      if (isError(m)) return m;
      if (isError(sd)) return sd;
      if (isError(cum)) return cum;
      if (x <= 0 || sd <= 0) return new CalcError("#NUM!");
      if (cum) return normalCdf(Math.log(x), m, sd);
      return Math.exp(-((Math.log(x) - m) ** 2) / (2 * sd * sd)) / (x * sd * Math.sqrt(2 * Math.PI));
    }
  },
  {
    name: "LOGNORMDIST",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(m)) return m;
      if (isError(sd)) return sd;
      if (x <= 0 || sd <= 0) return new CalcError("#NUM!");
      return normalCdf(Math.log(x), m, sd);
    }
  },
  {
    name: "LOGNORM.INV",
    aliases: ["LOGINV"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const sd = numArg(ctx, 2);
      if (isError(p)) return p;
      if (isError(m)) return m;
      if (isError(sd)) return sd;
      if (p <= 0 || p >= 1 || sd <= 0) return new CalcError("#NUM!");
      return Math.exp(normalInv(p, m, sd));
    }
  },
  {
    name: "CONFIDENCE",
    aliases: ["CONFIDENCE.NORM"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const alpha = numArg(ctx, 0);
      const sd = numArg(ctx, 1);
      const size = numArg(ctx, 2);
      if (isError(alpha)) return alpha;
      if (isError(sd)) return sd;
      if (isError(size)) return size;
      if (alpha <= 0 || alpha >= 1 || sd <= 0 || size < 1) return new CalcError("#NUM!");
      return normalInv(1 - alpha / 2) * sd / Math.sqrt(Math.trunc(size));
    }
  },
  {
    name: "CONFIDENCE.T",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const alpha = numArg(ctx, 0);
      const sd = numArg(ctx, 1);
      const size = numArg(ctx, 2);
      if (isError(alpha)) return alpha;
      if (isError(sd)) return sd;
      if (isError(size)) return size;
      if (alpha <= 0 || alpha >= 1 || sd <= 0 || size <= 1) return new CalcError("#NUM!");
      return tInv(1 - alpha / 2, Math.trunc(size) - 1) * sd / Math.sqrt(Math.trunc(size));
    }
  },
  {
    name: "BETA.DIST",
    category: "statistical",
    minArgs: 4,
    maxArgs: 6,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const a = numArg(ctx, 1);
      const b = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      const lo = numArg(ctx, 4, 0);
      const hi = numArg(ctx, 5, 1);
      if (isError(x)) return x;
      if (isError(a)) return a;
      if (isError(b)) return b;
      if (isError(cum)) return cum;
      if (isError(lo)) return lo;
      if (isError(hi)) return hi;
      if (a <= 0 || b <= 0 || lo >= hi || x < lo || x > hi) return new CalcError("#NUM!");
      const t = (x - lo) / (hi - lo);
      if (cum) return betaRegularized(t, a, b);
      const logPdf = (a - 1) * Math.log(t) + (b - 1) * Math.log(1 - t) - (logGamma(a) + logGamma(b) - logGamma(a + b));
      return Math.exp(logPdf) / (hi - lo);
    }
  },
  {
    name: "BETADIST",
    category: "statistical",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const a = numArg(ctx, 1);
      const b = numArg(ctx, 2);
      const lo = numArg(ctx, 3, 0);
      const hi = numArg(ctx, 4, 1);
      if (isError(x)) return x;
      if (isError(a)) return a;
      if (isError(b)) return b;
      if (isError(lo)) return lo;
      if (isError(hi)) return hi;
      if (a <= 0 || b <= 0 || lo >= hi || x < lo || x > hi) return new CalcError("#NUM!");
      return betaRegularized((x - lo) / (hi - lo), a, b);
    }
  },
  {
    name: "BETA.INV",
    aliases: ["BETAINV"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 5,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const a = numArg(ctx, 1);
      const b = numArg(ctx, 2);
      const lo = numArg(ctx, 3, 0);
      const hi = numArg(ctx, 4, 1);
      if (isError(p)) return p;
      if (isError(a)) return a;
      if (isError(b)) return b;
      if (isError(lo)) return lo;
      if (isError(hi)) return hi;
      if (p <= 0 || p > 1 || a <= 0 || b <= 0 || lo >= hi) return new CalcError("#NUM!");
      return lo + (hi - lo) * betaInv(p, a, b);
    }
  },
  {
    name: "GAMMA.DIST",
    aliases: ["GAMMADIST"],
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const alpha = numArg(ctx, 1);
      const beta = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(x)) return x;
      if (isError(alpha)) return alpha;
      if (isError(beta)) return beta;
      if (isError(cum)) return cum;
      if (x < 0 || alpha <= 0 || beta <= 0) return new CalcError("#NUM!");
      return cum ? gammaCdf(x, alpha, beta) : gammaPdf(x, alpha, beta);
    }
  },
  {
    name: "GAMMA.INV",
    aliases: ["GAMMAINV"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const alpha = numArg(ctx, 1);
      const beta = numArg(ctx, 2);
      if (isError(p)) return p;
      if (isError(alpha)) return alpha;
      if (isError(beta)) return beta;
      if (p <= 0 || p >= 1 || alpha <= 0 || beta <= 0) return new CalcError("#NUM!");
      return gammaInv(p, alpha, beta);
    }
  },
  {
    name: "CHISQ.DIST",
    aliases: ["CHISQDIST"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      const cum = cumulativeArg(ctx, 2, true);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (isError(cum)) return cum;
      if (x < 0 || df <= 0) return new CalcError("#NUM!");
      if (cum) return chiSquareCdf(x, df);
      const k = df / 2;
      return gammaPdf(x, k, 2);
    }
  },
  {
    name: "CHISQ.DIST.RT",
    aliases: ["CHIDIST"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (x < 0 || df <= 0) return new CalcError("#NUM!");
      if (x === 0) return 1;
      return 1 - chiSquareCdf(x, df);
    }
  },
  {
    name: "CHISQ.INV",
    aliases: ["CHISQINV"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(p)) return p;
      if (isError(df)) return df;
      if (p <= 0 || p > 1 || df <= 0) return new CalcError("#NUM!");
      return chiSquareInv(p, df);
    }
  },
  {
    name: "CHISQ.INV.RT",
    aliases: ["CHIINV"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(p)) return p;
      if (isError(df)) return df;
      if (p <= 0 || p > 1 || df <= 0) return new CalcError("#NUM!");
      return chiSquareInv(1 - p, df);
    }
  },
  {
    name: "CHISQ.TEST",
    aliases: ["CHITEST"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const actual = vectorFromArg(arg(ctx, 0));
      const expected = vectorFromArg(arg(ctx, 1));
      if (isError(actual)) return actual;
      if (isError(expected)) return expected;
      const a = actual as number[];
      const e = expected as number[];
      if (a.length !== e.length || !a.length) return new CalcError("#N/A");
      let chi = 0;
      for (let i = 0; i < a.length; i++) {
        if (e[i]! <= 0) return new CalcError("#DIV/0!");
        chi += ((a[i]! - e[i]!) ** 2) / e[i]!;
      }
      const df = a.length - 1;
      return 1 - chiSquareCdf(chi, df);
    }
  },
  {
    name: "T.DIST",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      const cum = cumulativeArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (isError(cum)) return cum;
      if (df <= 0) return new CalcError("#NUM!");
      if (cum) return tCdf(x, df);
      return Math.exp(logGamma((df + 1) / 2) - logGamma(df / 2)) / Math.sqrt(df * Math.PI) * Math.pow(1 + (x * x) / df, -(df + 1) / 2);
    }
  },
  {
    name: "T.DIST.2T",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (x < 0 || df <= 0) return new CalcError("#NUM!");
      return 2 * (1 - tCdf(x, df));
    }
  },
  {
    name: "T.DIST.RT",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (df <= 0) return new CalcError("#NUM!");
      return 1 - tCdf(x, df);
    }
  },
  {
    name: "TDIST",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      const tails = numArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(df)) return df;
      if (isError(tails)) return tails;
      if (x < 0 || df <= 0 || (tails !== 1 && tails !== 2)) return new CalcError("#NUM!");
      return tails === 1 ? 1 - tCdf(x, df) : 2 * (1 - tCdf(x, df));
    }
  },
  {
    name: "T.INV",
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(p)) return p;
      if (isError(df)) return df;
      if (p <= 0 || p >= 1 || df <= 0) return new CalcError("#NUM!");
      return tInv(p, df);
    }
  },
  {
    name: "T.INV.2T",
    aliases: ["TINV"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df = numArg(ctx, 1);
      if (isError(p)) return p;
      if (isError(df)) return df;
      if (p <= 0 || p > 1 || df <= 0) return new CalcError("#NUM!");
      return tInv(1 - p / 2, df);
    }
  },
  {
    name: "F.DIST",
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df1 = numArg(ctx, 1);
      const df2 = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(x)) return x;
      if (isError(df1)) return df1;
      if (isError(df2)) return df2;
      if (isError(cum)) return cum;
      if (x < 0 || df1 <= 0 || df2 <= 0) return new CalcError("#NUM!");
      if (cum) return fCdf(x, df1, df2);
      const logPdf = (df1 / 2) * Math.log(df1) + (df2 / 2) * Math.log(df2) + (df1 / 2 - 1) * Math.log(x) -
        ((df1 + df2) / 2) * Math.log(df1 * x + df2) - logGamma(df1 / 2) - logGamma(df2 / 2) + logGamma((df1 + df2) / 2);
      return Math.exp(logPdf);
    }
  },
  {
    name: "F.DIST.RT",
    aliases: ["FDIST"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const df1 = numArg(ctx, 1);
      const df2 = numArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(df1)) return df1;
      if (isError(df2)) return df2;
      if (x < 0 || df1 <= 0 || df2 <= 0) return new CalcError("#NUM!");
      if (x === 0) return 1;
      return 1 - fCdf(x, df1, df2);
    }
  },
  {
    name: "F.INV",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df1 = numArg(ctx, 1);
      const df2 = numArg(ctx, 2);
      if (isError(p)) return p;
      if (isError(df1)) return df1;
      if (isError(df2)) return df2;
      if (p <= 0 || p >= 1 || df1 <= 0 || df2 <= 0) return new CalcError("#NUM!");
      return fInv(p, df1, df2);
    }
  },
  {
    name: "F.INV.RT",
    aliases: ["FINV"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const p = numArg(ctx, 0);
      const df1 = numArg(ctx, 1);
      const df2 = numArg(ctx, 2);
      if (isError(p)) return p;
      if (isError(df1)) return df1;
      if (isError(df2)) return df2;
      if (p <= 0 || p >= 1 || df1 <= 0 || df2 <= 0) return new CalcError("#NUM!");
      return fInv(1 - p, df1, df2);
    }
  },
  {
    name: "F.TEST",
    aliases: ["FTEST"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      if (a.length < 2 || b.length < 2) return new CalcError("#DIV/0!");
      const va = variance(a, true);
      const vb = variance(b, true);
      if (va === 0 || vb === 0) return new CalcError("#DIV/0!");
      const f = va / vb;
      const df1 = a.length - 1;
      const df2 = b.length - 1;
      const p = fCdf(f, df1, df2);
      return 2 * Math.min(p, 1 - p);
    }
  },
  {
    name: "B",
    aliases: ["BINOM.DIST.RANGE"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      const p = numArg(ctx, 1);
      const lo = numArg(ctx, 2);
      const hiRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3) : lo;
      if (isError(n)) return n;
      if (isError(p)) return p;
      if (isError(lo)) return lo;
      if (isError(hiRaw)) return hiRaw;
      const trials = Math.trunc(n);
      if (trials < 0 || p < 0 || p > 1 || lo < 0 || lo > trials || hiRaw < lo || hiRaw > trials) return new CalcError("#NUM!");
      return binomialRange(trials, p, lo, hiRaw);
    }
  },
  {
    name: "BINOM.DIST",
    aliases: ["BINOMDIST"],
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const k = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      const p = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(k)) return k;
      if (isError(n)) return n;
      if (isError(p)) return p;
      if (isError(cum)) return cum;
      const trials = Math.trunc(n);
      const succ = Math.trunc(k);
      if (trials < 0 || succ < 0 || succ > trials || p < 0 || p > 1) return new CalcError("#NUM!");
      return cum ? binomialCdf(succ, trials, p) : binomialPmf(succ, trials, p);
    }
  },
  {
    name: "BINOM.INV",
    aliases: ["CRITBINOM"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      const p = numArg(ctx, 1);
      const alpha = numArg(ctx, 2);
      if (isError(n)) return n;
      if (isError(p)) return p;
      if (isError(alpha)) return alpha;
      const trials = Math.trunc(n);
      if (trials < 0 || p < 0 || p > 1 || alpha < 0 || alpha > 1) return new CalcError("#NUM!");
      for (let k = 0; k <= trials; k++) {
        if (binomialCdf(k, trials, p) >= alpha) return k;
      }
      return trials;
    }
  },
  {
    name: "NEGBINOM.DIST",
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const k = numArg(ctx, 0);
      const r = numArg(ctx, 1);
      const p = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(k)) return k;
      if (isError(r)) return r;
      if (isError(p)) return p;
      if (isError(cum)) return cum;
      if (k < 0 || r <= 0 || p <= 0 || p >= 1) return new CalcError("#NUM!");
      if (!cum) return negBinomialPmf(Math.trunc(k), Math.trunc(r), p);
      let total = 0;
      for (let i = 0; i <= Math.trunc(k); i++) total += negBinomialPmf(i, Math.trunc(r), p);
      return total;
    }
  },
  {
    name: "NEGBINOMDIST",
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const k = numArg(ctx, 0);
      const r = numArg(ctx, 1);
      const p = numArg(ctx, 2);
      if (isError(k)) return k;
      if (isError(r)) return r;
      if (isError(p)) return p;
      if (k < 0 || r <= 0 || p <= 0 || p >= 1) return new CalcError("#NUM!");
      return negBinomialPmf(Math.trunc(k), Math.trunc(r), p);
    }
  },
  {
    name: "POISSON",
    aliases: ["POISSON.DIST"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const meanV = numArg(ctx, 1);
      const cum = cumulativeArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(meanV)) return meanV;
      if (isError(cum)) return cum;
      if (x < 0 || meanV < 0) return new CalcError("#NUM!");
      return cum ? poissonCdf(Math.trunc(x), meanV) : poissonPmf(Math.trunc(x), meanV);
    }
  },
  {
    name: "EXPON.DIST",
    aliases: ["EXPONDIST"],
    category: "statistical",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const lambda = numArg(ctx, 1);
      const cum = cumulativeArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(lambda)) return lambda;
      if (isError(cum)) return cum;
      if (x < 0 || lambda <= 0) return new CalcError("#NUM!");
      return cum ? 1 - Math.exp(-lambda * x) : lambda * Math.exp(-lambda * x);
    }
  },
  {
    name: "WEIBULL",
    aliases: ["WEIBULL.DIST"],
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const alpha = numArg(ctx, 1);
      const beta = numArg(ctx, 2);
      const cum = cumulativeArg(ctx, 3);
      if (isError(x)) return x;
      if (isError(alpha)) return alpha;
      if (isError(beta)) return beta;
      if (isError(cum)) return cum;
      if (x < 0 || alpha <= 0 || beta <= 0) return new CalcError("#NUM!");
      if (cum) return 1 - Math.exp(-Math.pow(x / beta, alpha));
      return (alpha / Math.pow(beta, alpha)) * Math.pow(x, alpha - 1) * Math.exp(-Math.pow(x / beta, alpha));
    }
  },
  {
    name: "HYPGEOM.DIST",
    category: "statistical",
    minArgs: 5,
    maxArgs: 5,
    fn: (ctx) => {
      const sampleS = numArg(ctx, 0);
      const sampleN = numArg(ctx, 1);
      const popS = numArg(ctx, 2);
      const popN = numArg(ctx, 3);
      const cum = cumulativeArg(ctx, 4);
      if (isError(sampleS)) return sampleS;
      if (isError(sampleN)) return sampleN;
      if (isError(popS)) return popS;
      if (isError(popN)) return popN;
      if (isError(cum)) return cum;
      if (sampleN <= 0 || popN <= 0 || sampleS < 0 || popS < 0 || sampleN > popN || popS > popN) return new CalcError("#NUM!");
      if (!cum) return hypergeomPmf(Math.trunc(sampleS), Math.trunc(sampleN), Math.trunc(popS), Math.trunc(popN));
      let total = 0;
      for (let k = 0; k <= Math.trunc(sampleS); k++) total += hypergeomPmf(k, Math.trunc(sampleN), Math.trunc(popS), Math.trunc(popN));
      return total;
    }
  },
  {
    name: "HYPGEOMDIST",
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const sampleS = numArg(ctx, 0);
      const sampleN = numArg(ctx, 1);
      const popS = numArg(ctx, 2);
      const popN = numArg(ctx, 3);
      if (isError(sampleS)) return sampleS;
      if (isError(sampleN)) return sampleN;
      if (isError(popS)) return popS;
      if (isError(popN)) return popN;
      return hypergeomPmf(Math.trunc(sampleS), Math.trunc(sampleN), Math.trunc(popS), Math.trunc(popN));
    }
  },
  {
    name: "T.TEST",
    aliases: ["TTEST"],
    category: "statistical",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const vectors = twoVectors(ctx);
      if (isError(vectors)) return vectors;
      const { a, b } = vectors as { a: number[]; b: number[] };
      const tails = numArg(ctx, 2);
      const type = numArg(ctx, 3);
      if (isError(tails)) return tails;
      if (isError(type)) return type;
      if ((tails !== 1 && tails !== 2) || ![1, 2, 3].includes(Math.trunc(type))) return new CalcError("#NUM!");
      if (a.length < 2 || b.length < 2) return new CalcError("#DIV/0!");
      const n = a.length;
      let t = 0;
      let df = 0;
      if (type === 1) {
        if (a.length !== b.length) return new CalcError("#N/A");
        const diff = a.map((v, i) => v - b[i]!);
        const m = mean(diff);
        const sd = stddev(diff, true);
        if (sd === 0) return new CalcError("#DIV/0!");
        t = Math.abs(m / (sd / Math.sqrt(n)));
        df = n - 1;
      } else {
        const ma = mean(a);
        const mb = mean(b);
        const va = variance(a, true);
        const vb = variance(b, true);
        if (type === 2) {
          df = a.length + b.length - 2;
          const pooled = ((a.length - 1) * va + (b.length - 1) * vb) / df;
          t = Math.abs((ma - mb) / Math.sqrt(pooled * (1 / a.length + 1 / b.length)));
        } else {
          const se = Math.sqrt(va / a.length + vb / b.length);
          t = Math.abs((ma - mb) / se);
          const num = (va / a.length + vb / b.length) ** 2;
          const den = (va / a.length) ** 2 / (a.length - 1) + (vb / b.length) ** 2 / (b.length - 1);
          df = num / den;
        }
      }
      const p = 1 - tCdf(t, df);
      return tails === 2 ? 2 * p : p;
    }
  },
  {
    name: "Z.TEST",
    aliases: ["ZTEST"],
    category: "statistical",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const nums = vectorFromArg(arg(ctx, 0));
      if (isError(nums)) return nums;
      const list = nums as number[];
      const x = numArg(ctx, 1);
      if (isError(x)) return x;
      if (!list.length) return new CalcError("#N/A");
      let sigma: number;
      if (arg(ctx, 2) !== undefined) {
        const s = numArg(ctx, 2);
        if (isError(s)) return s;
        sigma = s;
      } else {
        sigma = stddev(list, true);
      }
      if (sigma <= 0) return new CalcError("#DIV/0!");
      return 1 - normalCdf((mean(list) - x) / (sigma / Math.sqrt(list.length)));
    }
  }
]);
