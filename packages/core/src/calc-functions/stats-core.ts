/**
 * Pure statistical helper routines shared by math and statistical functions.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";

export function sum(values: number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

export function mean(values: number[]): number {
  return values.length ? sum(values) / values.length : Number.NaN;
}

export function variance(values: number[], sample: boolean): number {
  if (values.length < (sample ? 2 : 1)) return Number.NaN;
  const m = mean(values);
  let ss = 0;
  for (const v of values) ss += (v - m) * (v - m);
  return ss / (values.length - (sample ? 1 : 0));
}

export function stddev(values: number[], sample: boolean): number {
  return Math.sqrt(variance(values, sample));
}

export function median(values: number[]): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function percentileInc(values: number[], p: number): number {
  if (!values.length || p < 0 || p > 1) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const frac = rank - lo;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * frac;
}

export function percentileExc(values: number[], p: number): number {
  if (!values.length || p <= 0 || p >= 1) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = p * (sorted.length + 1);
  if (rank < 1 || rank > sorted.length) return Number.NaN;
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const frac = rank - lo;
  if (hi > sorted.length) return sorted[lo - 1]!;
  return sorted[lo - 1]! + (sorted[hi - 1]! - sorted[lo - 1]!) * frac;
}

export function quartileInc(values: number[], q: number): number {
  if (q < 0 || q > 4) return Number.NaN;
  return percentileInc(values, q / 4);
}

export function quartileExc(values: number[], q: number): number {
  if (q < 1 || q > 3) return Number.NaN;
  return percentileExc(values, q / 4);
}

export function modeSingle(values: number[]): number | null {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: number | null = null;
  let bestCount = 1;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export function modesMulti(values: number[]): number[] {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let max = 1;
  for (const c of counts.values()) if (c > max) max = c;
  const out: number[] = [];
  for (const [value, count] of counts) if (count === max && max > 1) out.push(value);
  // Stable order by first appearance if tied.
  const order = [...new Set(values)];
  return order.filter((v) => out.includes(v));
}

export function averageDeviation(values: number[]): number {
  if (!values.length) return Number.NaN;
  const m = mean(values);
  return sum(values.map((v) => Math.abs(v - m))) / values.length;
}

export function deviationSquares(values: number[]): number {
  if (!values.length) return Number.NaN;
  const m = mean(values);
  return sum(values.map((v) => (v - m) * (v - m)));
}

export function geometricMean(values: number[]): number {
  if (!values.length || values.some((v) => v <= 0)) return Number.NaN;
  return Math.exp(sum(values.map((v) => Math.log(v))) / values.length);
}

export function harmonicMean(values: number[]): number {
  if (!values.length || values.some((v) => v <= 0)) return Number.NaN;
  return values.length / sum(values.map((v) => 1 / v));
}

export function skewness(values: number[]): number {
  const n = values.length;
  if (n < 3) return Number.NaN;
  const m = mean(values);
  const sd = stddev(values, true);
  if (sd === 0) return Number.NaN;
  const sumCubes = sum(values.map((v) => Math.pow((v - m) / sd, 3)));
  return (n / ((n - 1) * (n - 2))) * sumCubes;
}

export function skewnessP(values: number[]): number {
  const n = values.length;
  if (n < 1) return Number.NaN;
  const m = mean(values);
  const sd = stddev(values, false);
  if (sd === 0) return Number.NaN;
  return sum(values.map((v) => Math.pow((v - m) / sd, 3))) / n;
}

export function kurtosis(values: number[]): number {
  const n = values.length;
  if (n < 4) return Number.NaN;
  const m = mean(values);
  const sd = stddev(values, true);
  if (sd === 0) return Number.NaN;
  const s4 = sum(values.map((v) => Math.pow((v - m) / sd, 4)));
  return (n * (n + 1) / ((n - 1) * (n - 2) * (n - 3))) * s4 - (3 * (n - 1) * (n - 1)) / ((n - 2) * (n - 3));
}

export function covariance(a: number[], b: number[], sample: boolean): number {
  const n = Math.min(a.length, b.length);
  if (a.length !== b.length || n < (sample ? 2 : 1)) return Number.NaN;
  const ma = mean(a);
  const mb = mean(b);
  let total = 0;
  for (let i = 0; i < n; i++) total += (a[i]! - ma) * (b[i]! - mb);
  return total / (n - (sample ? 1 : 0));
}

export function correlation(a: number[], b: number[]): number {
  const n = a.length;
  if (n !== b.length || n < 2) return Number.NaN;
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]! - ma;
    const y = b[i]! - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  if (da === 0 || db === 0) return Number.NaN;
  return num / Math.sqrt(da * db);
}

export function linearRegression(y: number[], x: number[]): { slope: number; intercept: number } {
  const n = y.length;
  if (n !== x.length || n < 2) return { slope: Number.NaN, intercept: Number.NaN };
  const mx = mean(x);
  const my = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (x[i]! - mx) * (y[i]! - my);
    den += (x[i]! - mx) * (x[i]! - mx);
  }
  const slope = den === 0 ? Number.NaN : num / den;
  const intercept = my - slope * mx;
  return { slope, intercept };
}

export function rankNumber(values: number[], value: number, ascending: boolean, averageTies = false): number {
  let less = 0;
  let greater = 0;
  let equal = 0;
  for (const v of values) {
    if (v < value) less++;
    else if (v > value) greater++;
    else equal++;
  }
  if (equal === 0) return Number.NaN;
  if (ascending) {
    return less + 1 + (averageTies ? (equal - 1) / 2 : 0);
  }
  return greater + 1 + (averageTies ? (equal - 1) / 2 : 0);
}

export function safeNumber(n: number): number | CalcError {
  return Number.isFinite(n) ? n : new CalcError("#NUM!");
}
