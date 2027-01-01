/**
 * Numerical probability distributions for statistical Calc functions.
 * Implemented in TypeScript using standard series/continued-fraction
 * approximations (clean-room, no copied source bodies).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

const SQRT2 = Math.SQRT2;
const SQRT2PI = Math.sqrt(2 * Math.PI);

export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  // Abramowitz & Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

export function erfc(x: number): number {
  return 1 - erf(x);
}

export function normalPdf(x: number, mean = 0, sd = 1): number {
  const z = (x - mean) / sd;
  return Math.exp(-0.5 * z * z) / (sd * SQRT2PI);
}

export function normalCdf(x: number, mean = 0, sd = 1): number {
  return 0.5 * (1 + erf((x - mean) / (sd * SQRT2)));
}

export function normalInv(p: number, mean = 0, sd = 1): number {
  if (p <= 0 || p >= 1) return Number.NaN;
  // Acklam's rational approximation, refined by one Halley step.
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let x: number;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (p <= phigh) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  // One Newton refinement.
  const e = normalCdf(x) - p;
  const u = e * SQRT2PI * Math.exp((x * x) / 2);
  x = x - u / (1 + (x * u) / 2);
  return mean + sd * x;
}

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7
];

export function logGamma(x: number): number {
  if (x <= 0) {
    if (x === Math.trunc(x)) return Number.NaN;
    return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - logGamma(1 - x);
  }
  if (x < 0.5) return logGamma(x + 1) - Math.log(x);
  const z = x - 1;
  let a = LANCZOS[0]!;
  for (let i = 1; i < LANCZOS.length; i++) a += LANCZOS[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

export function gammaFn(x: number): number {
  if (x <= 0 && x === Math.trunc(x)) return Number.NaN;
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gammaFn(1 - x));
  return Math.exp(logGamma(x));
}

/** Regularized lower incomplete gamma P(a,x). */
export function gammaP(a: number, x: number): number {
  if (x < 0 || a <= 0) return Number.NaN;
  if (x === 0) return 0;
  if (x < a + 1) {
    // Series representation.
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 1000; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  // Continued fraction for Q(a,x).
  return 1 - gammaQcf(a, x);
}

function gammaQcf(a: number, x: number): number {
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** Regularized incomplete beta I_x(a,b). */
export function betaRegularized(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (a <= 0 || b <= 0) return Number.NaN;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betaContinuedFraction(x, a, b)) / a;
  return 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 1000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = -((a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

export function betaInv(p: number, a: number, b: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const cdf = betaRegularized(mid, a, b);
    if (cdf < p) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-12) break;
  }
  return (lo + hi) / 2;
}

export function bisectInverse(target: number, lo: number, hi: number, fn: (x: number) => number): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 200; i++) {
    const mid = (a + b) / 2;
    const val = fn(mid);
    if (val < target) a = mid;
    else b = mid;
    if (Math.abs(b - a) < 1e-12) break;
  }
  return (a + b) / 2;
}

export function gammaPdf(x: number, alpha: number, beta: number): number {
  if (x < 0 || alpha <= 0 || beta <= 0) return 0;
  if (x === 0) return alpha === 1 ? 1 / beta : alpha < 1 ? Infinity : 0;
  return Math.exp((alpha - 1) * Math.log(x) - x / beta - alpha * Math.log(beta) - logGamma(alpha));
}

export function gammaCdf(x: number, alpha: number, beta: number): number {
  if (x < 0) return 0;
  return gammaP(alpha, x / beta);
}

export function gammaInv(p: number, alpha: number, beta: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return Number.POSITIVE_INFINITY;
  const hi = Math.max(beta * alpha * 4, 1);
  let upper = hi;
  while (gammaCdf(upper, alpha, beta) < p && upper < 1e12) upper *= 2;
  return bisectInverse(p, 0, upper, (x) => gammaCdf(x, alpha, beta));
}

export function chiSquareCdf(x: number, df: number): number {
  if (x < 0 || df <= 0) return Number.NaN;
  return gammaP(df / 2, x / 2);
}

export function chiSquareInv(p: number, df: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return Number.POSITIVE_INFINITY;
  return gammaInv(p, df / 2, 2);
}

export function tCdf(x: number, df: number): number {
  if (df <= 0) return Number.NaN;
  const t = betaRegularized(df / (df + x * x), df / 2, 0.5);
  return x >= 0 ? 1 - t / 2 : t / 2;
}

export function tInv(p: number, df: number): number {
  if (p <= 0 || p >= 1) return Number.NaN;
  const hi = 1e6;
  return bisectInverse(p, -hi, hi, (x) => tCdf(x, df));
}

export function fCdf(x: number, df1: number, df2: number): number {
  if (x < 0 || df1 <= 0 || df2 <= 0) return Number.NaN;
  return betaRegularized((df1 * x) / (df1 * x + df2), df1 / 2, df2 / 2);
}

export function fInv(p: number, df1: number, df2: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return Number.POSITIVE_INFINITY;
  const hi = Math.max(10, df2 * 10);
  let upper = hi;
  while (fCdf(upper, df1, df2) < p && upper < 1e12) upper *= 2;
  return bisectInverse(p, 0, upper, (x) => fCdf(x, df1, df2));
}

export function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

export function binomialPmf(k: number, n: number, p: number): number {
  if (k < 0 || k > n || p < 0 || p > 1) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

export function binomialCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  let total = 0;
  for (let i = 0; i <= Math.floor(k); i++) total += binomialPmf(i, n, p);
  return Math.min(1, total);
}

export function binomialRange(n: number, p: number, lo: number, hi: number): number {
  let total = 0;
  for (let k = Math.max(0, Math.ceil(lo)); k <= Math.min(n, Math.floor(hi)); k++) total += binomialPmf(k, n, p);
  return total;
}

export function poissonPmf(k: number, mean: number): number {
  if (k < 0 || mean < 0) return 0;
  if (mean === 0) return k === 0 ? 1 : 0;
  return Math.exp(k * Math.log(mean) - mean - logGamma(k + 1));
}

export function poissonCdf(k: number, mean: number): number {
  if (k < 0) return 0;
  let total = 0;
  for (let i = 0; i <= Math.floor(k); i++) total += poissonPmf(i, mean);
  return Math.min(1, total);
}

export function negBinomialPmf(k: number, r: number, p: number): number {
  if (k < 0 || r <= 0 || p <= 0 || p >= 1) return 0;
  return Math.exp(logGamma(k + r) - logGamma(r) - logGamma(k + 1) + r * Math.log(1 - p) + k * Math.log(p));
}

export function hypergeomPmf(k: number, n: number, m: number, N: number): number {
  if (k < 0 || k > m || k > n || n - k > N - m) return 0;
  return Math.exp(logChoose(m, k) + logChoose(N - m, n - k) - logChoose(N, n));
}
