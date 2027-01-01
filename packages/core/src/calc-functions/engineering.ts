/**
 * Engineering functions (base conversions, complex numbers, DELTA/GESTEP,
 * SERIESSUM, CONVERT, Bessel I/J...). Add-in compatibility names from
 * LibreOffice Analysis AddIn are registered here too.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { FunctionContext } from "./types.ts";
import {
  arg,
  asNumber,
  asText,
  collectNumbers,
  formatNumeric,
  isError,
  numArg,
  scalarArg,
  textArg
} from "./values.ts";

interface Complex {
  re: number;
  im: number;
  suffix: "i" | "j";
}

function parseComplex(v: unknown, defaultSuffix: "i" | "j" = "i"): Complex | CalcError {
  if (typeof v === "number") return { re: v, im: 0, suffix: defaultSuffix };
  if (typeof v === "boolean") return { re: v ? 1 : 0, im: 0, suffix: defaultSuffix };
  if (v instanceof CalcError) return v;
  let s = String(v).trim();
  if (s === "") return { re: 0, im: 0, suffix: defaultSuffix };
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s)) return { re: Number(s), im: 0, suffix: defaultSuffix };
  s = s.replace(/\s+/g, "");
  const lower = s.toLowerCase();
  let suffix: "i" | "j" = defaultSuffix;
  if (lower.endsWith("i")) suffix = "i";
  else if (lower.endsWith("j")) suffix = "j";
  else return new CalcError("#NUM!");
  const body = s.slice(0, -1);
  // Find split between real and imaginary parts (not exponent sign).
  let split = -1;
  for (let i = body.length - 1; i > 0; i--) {
    const ch = body[i]!;
    if ((ch === "+" || ch === "-") && body[i - 1] !== "e" && body[i - 1] !== "E") {
      split = i;
      break;
    }
  }
  let rePart = "0";
  let imPart = body;
  if (split >= 0) {
    rePart = body.slice(0, split);
    imPart = body.slice(split);
  }
  const parsePart = (p: string): number | null => {
    if (p === "" || p === "+") return 1;
    if (p === "-") return -1;
    if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(p)) return null;
    const n = Number(p);
    return Number.isFinite(n) ? n : null;
  };
  if (rePart === "") rePart = "0";
  const re = parsePart(rePart);
  const im = parsePart(imPart);
  if (re === null || im === null) return new CalcError("#NUM!");
  return { re, im, suffix };
}

function formatPart(n: number): string {
  if (Math.abs(n) < 1e-14) return "0";
  const rounded = Number(n.toPrecision(15));
  return formatNumeric(rounded);
}

function formatComplex(c: Complex): string {
  const { re, im, suffix } = c;
  if (Math.abs(im) < 1e-14) return formatPart(re);
  if (Math.abs(re) < 1e-14) {
    if (Math.abs(im - 1) < 1e-14) return suffix;
    if (Math.abs(im + 1) < 1e-14) return `-${suffix}`;
    return `${formatPart(im)}${suffix}`;
  }
  const sign = im < 0 ? "-" : "+";
  const absIm = Math.abs(im);
  const imText = Math.abs(absIm - 1) < 1e-14 ? "" : formatPart(absIm);
  return `${formatPart(re)}${sign}${imText}${suffix}`;
}

function cArg(ctx: FunctionContext, index: number, fallback?: Complex): Complex | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return fallback ?? new CalcError("#VALUE!");
  const raw = Array.isArray((v as { values?: unknown[] }).values) ? (v as { values: unknown[] }).values[0] : v;
  if (isError(raw)) return raw;
  return parseComplex(raw);
}

function unaryComplex(ctx: FunctionContext, fn: (z: Complex) => Complex | CalcError): string | CalcError {
  const z = cArg(ctx, 0);
  if (isError(z)) return z;
  const r = fn(z);
  if (isError(r)) return r;
  return formatComplex(r);
}

function parseRadixInteger(text: string, radix: number, bits: number): number | CalcError {
  const s = text.trim().toUpperCase();
  if (s === "") return 0;
  if (s.length > 10) return new CalcError("#NUM!");
  const valid = radix === 2 ? /^[01]+$/ : radix === 8 ? /^[0-7]+$/ : /^[0-9A-F]+$/;
  if (!valid.test(s)) return new CalcError("#NUM!");
  let value = parseInt(s, radix);
  const maxPos = Math.pow(2, bits - 1);
  const full = Math.pow(2, bits);
  if (value >= maxPos) value -= full;
  return value;
}

function formatRadix(value: number, radix: number, bits: number, places: number | null): string | CalcError {
  const n = Math.trunc(value);
  const min = -Math.pow(2, bits - 1);
  const max = Math.pow(2, bits - 1) - 1;
  if (n < min || n > max) return new CalcError("#NUM!");
  let out: string;
  if (n < 0) {
    const twos = Math.pow(2, bits) + n;
    out = twos.toString(radix).toUpperCase();
    // Negative results ignore places in Excel.
  } else {
    out = n.toString(radix).toUpperCase();
  }
  if (places !== null) {
    if (places < 0 || places > 10 || places < out.length) return new CalcError("#NUM!");
    if (n >= 0) out = out.padStart(places, "0");
  }
  return out;
}

// --- Bessel functions ---
function besselJ(n: number, x: number): number {
  // Series expansion: sum_{k>=0} (-1)^k /(k! Gamma(k+n+1)) (x/2)^(2k+n)
  const nn = Math.trunc(n);
  let term = Math.pow(x / 2, nn) / factorial(nn);
  let sum = term;
  for (let k = 1; k < 200; k++) {
    term *= -(x * x) / 4 / (k * (k + nn));
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * 1e-16) break;
  }
  return sum;
}

function besselI(n: number, x: number): number {
  const nn = Math.trunc(n);
  let term = Math.pow(x / 2, nn) / factorial(nn);
  let sum = term;
  for (let k = 1; k < 200; k++) {
    term *= (x * x) / 4 / (k * (k + nn));
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * 1e-16) break;
  }
  return sum;
}

function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function besselK(n: number, x: number): number | CalcError {
  if (x <= 0) return new CalcError("#NUM!");
  const nn = Math.abs(Math.trunc(n));
  // Numerical integral representation K_n(x) = ∫0^∞ e^{-x cosh t} cosh(n t) dt
  // Use Simpson's rule over [0, 20/x] (decays fast).
  const upper = 20 / Math.max(x, 0.1) + 10;
  const steps = 2000;
  const h = upper / steps;
  const f = (t: number): number => Math.exp(-x * Math.cosh(t)) * Math.cosh(nn * t);
  let total = f(0) + f(upper);
  for (let i = 1; i < steps; i++) total += f(i * h) * (i % 2 === 0 ? 2 : 4);
  return (total * h) / 3;
}

function besselY(n: number, x: number): number | CalcError {
  if (x <= 0) return new CalcError("#NUM!");
  const nn = Math.trunc(n);
  // Y_n(x) = (J_n(x) cos(n pi) - J_{-n}(x)) / sin(n pi); for integer n use J limit:
  // approximation via integral/asymptotic for integer n:
  // Y_n(x) ≈ sqrt(2/(pi x)) sin(x - n pi/2 - pi/4) (asymptotic, decent for x>~1)
  // For small x use series relation with harmonic numbers.
  const jn = besselJ(nn, x);
  if (nn === 0) {
    // Y0(x) ~ (2/pi)(ln(x/2)+gamma)J0 + series
    const gamma = 0.5772156649015329;
    let sum = 0;
    let term = 1;
    const y2 = (Math.log(x / 2) + gamma) / Math.PI;
    let out = (2 / Math.PI) * (Math.log(x / 2) + gamma) * jn;
    for (let k = 0; k < 100; k++) {
      const sign = k % 2 === 0 ? 1 : -1;
      const hk = harmonic(k);
      const hk1 = harmonic(k + 1);
      const termk = sign * Math.pow(x / 2, 2 * k) / (factorial(k) * factorial(k)) * (hk + hk1);
      sum += termk;
      term = termk;
      if (Math.abs(term) < 1e-16) break;
    }
    out -= (2 / Math.PI) * sum;
    void y2;
    return out;
  }
  // General using recurrence/asymptotic approximation.
  const asym = Math.sqrt(2 / (Math.PI * x)) * Math.sin(x - (nn * Math.PI) / 2 - Math.PI / 4);
  if (x > 2) return asym;
  // Approximate via J_{-n} derivative limit using finite difference in order:
  const eps = 1e-4;
  const nonIntNeg = (order: number): number => {
    // J_{-order}(x) = (J_order(x) cos(order pi) - Y_order(x) sin(order pi)) ... solve via series with Gamma.
    const s = order;
    let term = Math.pow(x / 2, -s) / gammaFnLocal(-s + 1);
    let sum = term;
    for (let k = 1; k < 100; k++) {
      term *= -(x * x) / 4 / (k * (k - s));
      sum += term;
      if (Math.abs(term) < 1e-16) break;
    }
    return sum;
  };
  const jNeg = (nonIntNeg(nn + eps) - nonIntNeg(nn - eps)) / (2 * eps);
  const y = (jn * Math.cos(nn * Math.PI) - jNeg) / Math.sin(nn * Math.PI + 1e-12);
  return Number.isFinite(y) ? y : asym;
}

function harmonic(n: number): number {
  let s = 0;
  for (let i = 1; i <= n; i++) s += 1 / i;
  return s;
}

function gammaFnLocal(x: number): number {
  if (x <= 0 && x === Math.trunc(x)) return 1e300;
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gammaFnLocal(1 - x));
  const z = x - 1;
  const a = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  let sum = a[0]!;
  for (let i = 1; i < a.length; i++) sum += a[i]! / (z + i);
  const t = z + 7.5;
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * sum;
}

// --- CONVERT ---
interface UnitDef {
  dim: string;
  factor: number;
  prefixable?: boolean;
}
const SI_PREFIXES: Record<string, number> = {
  Y: 1e24, Z: 1e21, E: 1e18, P: 1e15, T: 1e12, G: 1e9, M: 1e6, k: 1e3, h: 1e2,
  da: 1e1, d: 1e-1, c: 1e-2, m: 1e-3, u: 1e-6, "\u00b5": 1e-6, n: 1e-9, p: 1e-12, f: 1e-15,
  a: 1e-18, z: 1e-21, y: 1e-24
};
const BASE_UNITS: Record<string, UnitDef> = {
  // mass base g
  g: { dim: "mass", factor: 1, prefixable: true },
  lbm: { dim: "mass", factor: 453.59237 },
  u: { dim: "mass", factor: 1.66053886e-24 },
  ozm: { dim: "mass", factor: 28.349523125 },
  grain: { dim: "mass", factor: 0.06479891 },
  cwt: { dim: "mass", factor: 45359.237 },
  stone: { dim: "mass", factor: 6350.29318 },
  ton: { dim: "mass", factor: 907184.74 },
  // distance base m
  m: { dim: "length", factor: 1, prefixable: true },
  mi: { dim: "length", factor: 1609.344 },
  Nmi: { dim: "length", factor: 1852 },
  in: { dim: "length", factor: 0.0254 },
  ft: { dim: "length", factor: 0.3048 },
  yd: { dim: "length", factor: 0.9144 },
  ang: { dim: "length", factor: 1e-10 },
  Pica: { dim: "length", factor: 0.0042333333333 },
  picapt: { dim: "length", factor: 0.00035277777778 },
  ly: { dim: "length", factor: 9.4607304725808e15 },
  // time base s
  sec: { dim: "time", factor: 1 },
  s: { dim: "time", factor: 1 },
  min: { dim: "time", factor: 60 },
  mn: { dim: "time", factor: 60 },
  hr: { dim: "time", factor: 3600 },
  day: { dim: "time", factor: 86400 },
  d: { dim: "time", factor: 86400 },
  yr: { dim: "time", factor: 31557600 },
  // pressure base Pa
  Pa: { dim: "pressure", factor: 1, prefixable: true },
  atm: { dim: "pressure", factor: 101325 },
  at: { dim: "pressure", factor: 101325 },
  mmHg: { dim: "pressure", factor: 133.322387415 },
  psi: { dim: "pressure", factor: 6894.757293168 },
  Torr: { dim: "pressure", factor: 133.322368421 },
  // force base N
  N: { dim: "force", factor: 1, prefixable: true },
  dyn: { dim: "force", factor: 1e-5 },
  lbf: { dim: "force", factor: 4.4482216152605 },
  // energy base J
  J: { dim: "energy", factor: 1, prefixable: true },
  e: { dim: "energy", factor: 1e-7 }, // erg
  c: { dim: "energy", factor: 4.1868 }, // calorie
  cal: { dim: "energy", factor: 4.1868 },
  eV: { dim: "energy", factor: 1.602176634e-19 },
  HPh: { dim: "energy", factor: 2684519.5376961727 },
  Wh: { dim: "energy", factor: 3600 },
  flb: { dim: "energy", factor: 1.3558179483314 },
  BTU: { dim: "energy", factor: 1055.05585262 },
  // power base W
  W: { dim: "power", factor: 1, prefixable: true },
  HP: { dim: "power", factor: 745.6998715822702 },
  PS: { dim: "power", factor: 735.49875 },
  // volume base l
  l: { dim: "volume", factor: 1, prefixable: true },
  L: { dim: "volume", factor: 1, prefixable: true },
  tsp: { dim: "volume", factor: 0.00492892159375 },
  tbs: { dim: "volume", factor: 0.01478676478125 },
  oz: { dim: "volume", factor: 0.0295735295625 },
  cup: { dim: "volume", factor: 0.2365882365 },
  pt: { dim: "volume", factor: 0.473176473 },
  qt: { dim: "volume", factor: 0.946352946 },
  gal: { dim: "volume", factor: 3.785411784 },
  m3: { dim: "volume", factor: 1000 },
  // area base m2
  m2: { dim: "area", factor: 1 },
  ha: { dim: "area", factor: 10000 },
  acre: { dim: "area", factor: 4046.8564224 },
  ft2: { dim: "area", factor: 0.09290304 },
  in2: { dim: "area", factor: 0.00064516 },
  // speed base m/s
  mps: { dim: "speed", factor: 1 },
  mph: { dim: "speed", factor: 0.44704 },
  kn: { dim: "speed", factor: 0.514444444444 },
  // information base bit
  bit: { dim: "information", factor: 1, prefixable: true },
  byte: { dim: "information", factor: 8, prefixable: true }
};

function resolveUnit(unit: string): { dim: string; factor: number } | null {
  if (unit === "C" || unit === "cel") return { dim: "temperature", factor: 1 };
  if (unit === "F" || unit === "fah") return { dim: "temperature", factor: 1 };
  if (unit === "K" || unit === "kel") return { dim: "temperature", factor: 1 };
  if (unit === "Rank") return { dim: "temperature", factor: 1 };
  if (unit === "Reau") return { dim: "temperature", factor: 1 };
  const direct = BASE_UNITS[unit];
  if (direct) return { dim: direct.dim, factor: direct.factor };
  // Try SI prefix.
  for (const [prefix, scale] of Object.entries(SI_PREFIXES)) {
    if (unit.startsWith(prefix)) {
      const rest = unit.slice(prefix.length);
      const base = BASE_UNITS[rest];
      if (base && base.prefixable) return { dim: base.dim, factor: base.factor * scale };
    }
  }
  return null;
}

function toKelvin(v: number, unit: string): number {
  switch (unit) {
    case "C":
    case "cel":
      return v + 273.15;
    case "F":
    case "fah":
      return (v - 32) * 5 / 9 + 273.15;
    case "K":
    case "kel":
      return v;
    case "Rank":
      return v * 5 / 9;
    case "Reau":
      return v * 1.25 + 273.15;
    default:
      return v;
  }
}

function fromKelvin(v: number, unit: string): number {
  switch (unit) {
    case "C":
    case "cel":
      return v - 273.15;
    case "F":
    case "fah":
      return (v - 273.15) * 9 / 5 + 32;
    case "K":
    case "kel":
      return v;
    case "Rank":
      return v * 9 / 5;
    case "Reau":
      return (v - 273.15) * 0.8;
    default:
      return v;
  }
}

registerFunctions([
  {
    name: "COMPLEX",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.COMPLEX"],
    category: "engineering",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const re = numArg(ctx, 0);
      const im = numArg(ctx, 1);
      if (isError(re)) return re;
      if (isError(im)) return im;
      let suffix: "i" | "j" = "i";
      if (arg(ctx, 2) !== undefined) {
        const s = textArg(ctx, 2);
        if (isError(s)) return s;
        if (s === "j") suffix = "j";
        else if (s !== "i") return new CalcError("#VALUE!");
      }
      return formatComplex({ re, im, suffix });
    }
  },
  {
    name: "IMREAL",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      return isError(z) ? z : z.re;
    }
  },
  {
    name: "IMAGINARY",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      return isError(z) ? z : z.im;
    }
  },
  {
    name: "IMABS",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      return isError(z) ? z : Math.hypot(z.re, z.im);
    }
  },
  {
    name: "IMARGUMENT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      if (isError(z)) return z;
      if (z.re === 0 && z.im === 0) return new CalcError("#DIV/0!");
      return Math.atan2(z.im, z.re);
    }
  },
  {
    name: "IMCONJUGATE",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ ...z, im: -z.im }))
  },
  {
    name: "IMSUM",
    category: "engineering",
    minArgs: 1,
    fn: (ctx) => {
      let re = 0, im = 0;
      let suffix: "i" | "j" = "i";
      for (const a of ctx.args) {
        const list = Array.isArray((a as { values?: unknown[] }).values) ? (a as { values: unknown[] }).values : [a];
        for (const item of list) {
          const z = parseComplex(isError(item) ? item : item);
          if (isError(z)) return z;
          re += z.re;
          im += z.im;
          suffix = z.suffix;
        }
      }
      return formatComplex({ re, im, suffix });
    }
  },
  {
    name: "IMSUB",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = cArg(ctx, 0);
      const b = cArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return formatComplex({ re: a.re - b.re, im: a.im - b.im, suffix: a.suffix });
    }
  },
  {
    name: "IMPRODUCT",
    category: "engineering",
    minArgs: 1,
    fn: (ctx) => {
      let re = 1, im = 0;
      let suffix: "i" | "j" = "i";
      for (const a of ctx.args) {
        const list = Array.isArray((a as { values?: unknown[] }).values) ? (a as { values: unknown[] }).values : [a];
        for (const item of list) {
          const z = parseComplex(item);
          if (isError(z)) return z;
          const nr = re * z.re - im * z.im;
          const ni = re * z.im + im * z.re;
          re = nr;
          im = ni;
          suffix = z.suffix;
        }
      }
      return formatComplex({ re, im, suffix });
    }
  },
  {
    name: "IMDIV",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = cArg(ctx, 0);
      const b = cArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const den = b.re * b.re + b.im * b.im;
      if (den === 0) return new CalcError("#NUM!");
      return formatComplex({ re: (a.re * b.re + a.im * b.im) / den, im: (a.im * b.re - a.re * b.im) / den, suffix: a.suffix });
    }
  },
  {
    name: "IMPOWER",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      const p = numArg(ctx, 1);
      if (isError(z)) return z;
      if (isError(p)) return p;
      const r = Math.hypot(z.re, z.im);
      const theta = Math.atan2(z.im, z.re);
      if (r === 0 && p <= 0) return new CalcError("#NUM!");
      const nr = Math.pow(r, p) * Math.cos(p * theta);
      const ni = Math.pow(r, p) * Math.sin(p * theta);
      return formatComplex({ re: nr, im: ni, suffix: z.suffix });
    }
  },
  {
    name: "IMSQRT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const z = cArg(ctx, 0);
      if (isError(z)) return z;
      const r = Math.hypot(z.re, z.im);
      const theta = Math.atan2(z.im, z.re);
      const sr = Math.sqrt(r) * Math.cos(theta / 2);
      const si = Math.sqrt(r) * Math.sin(theta / 2);
      return formatComplex({ re: sr, im: si, suffix: z.suffix });
    }
  },
  {
    name: "IMEXP",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ re: Math.exp(z.re) * Math.cos(z.im), im: Math.exp(z.re) * Math.sin(z.im), suffix: z.suffix }))
  },
  {
    name: "IMLN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const r = Math.hypot(z.re, z.im);
        if (r === 0) return new CalcError("#NUM!");
        return { re: Math.log(r), im: Math.atan2(z.im, z.re), suffix: z.suffix };
      })
  },
  {
    name: "IMLOG10",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const r = Math.hypot(z.re, z.im);
        if (r === 0) return new CalcError("#NUM!");
        return { re: Math.log10(r), im: Math.atan2(z.im, z.re) / Math.LN10, suffix: z.suffix };
      })
  },
  {
    name: "IMLOG2",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const r = Math.hypot(z.re, z.im);
        if (r === 0) return new CalcError("#NUM!");
        return { re: Math.log2(r), im: Math.atan2(z.im, z.re) / Math.LN2, suffix: z.suffix };
      })
  },
  {
    name: "IMSIN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ re: Math.sin(z.re) * Math.cosh(z.im), im: Math.cos(z.re) * Math.sinh(z.im), suffix: z.suffix }))
  },
  {
    name: "IMCOS",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ re: Math.cos(z.re) * Math.cosh(z.im), im: -Math.sin(z.re) * Math.sinh(z.im), suffix: z.suffix }))
  },
  {
    name: "IMTAN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const sinr = Math.sin(z.re), cosr = Math.cos(z.re);
        const sinh = Math.sinh(z.im), cosh = Math.cosh(z.im);
        const den = cosr * cosr * cosh * cosh + sinr * sinr * sinh * sinh;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: (sinr * cosr) / den, im: (sinh * cosh) / den, suffix: z.suffix };
      })
  },
  {
    name: "IMSINH",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ re: Math.sinh(z.re) * Math.cos(z.im), im: Math.cosh(z.re) * Math.sin(z.im), suffix: z.suffix }))
  },
  {
    name: "IMCOSH",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => unaryComplex(ctx, (z) => ({ re: Math.cosh(z.re) * Math.cos(z.im), im: Math.sinh(z.re) * Math.sin(z.im), suffix: z.suffix }))
  },
  {
    name: "IMSEC",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const c = { re: Math.cos(z.re) * Math.cosh(z.im), im: -Math.sin(z.re) * Math.sinh(z.im) };
        const den = c.re * c.re + c.im * c.im;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: c.re / den, im: -c.im / den, suffix: z.suffix };
      })
  },
  {
    name: "IMCSC",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const s = { re: Math.sin(z.re) * Math.cosh(z.im), im: Math.cos(z.re) * Math.sinh(z.im) };
        const den = s.re * s.re + s.im * s.im;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: s.re / den, im: -s.im / den, suffix: z.suffix };
      })
  },
  {
    name: "IMCOT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const sinr = Math.sin(z.re), cosr = Math.cos(z.re);
        const sinh = Math.sinh(z.im), cosh = Math.cosh(z.im);
        const den = sinr * sinr * cosh * cosh + cosr * cosr * sinh * sinh;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: (sinr * cosr) / den, im: -(sinh * cosh) / den, suffix: z.suffix };
      })
  },
  {
    name: "IMSECH",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const c = { re: Math.cosh(z.re) * Math.cos(z.im), im: Math.sinh(z.re) * Math.sin(z.im) };
        const den = c.re * c.re + c.im * c.im;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: c.re / den, im: -c.im / den, suffix: z.suffix };
      })
  },
  {
    name: "IMCSCH",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) =>
      unaryComplex(ctx, (z) => {
        const s = { re: Math.sinh(z.re) * Math.cos(z.im), im: Math.cosh(z.re) * Math.sin(z.im) };
        const den = s.re * s.re + s.im * s.im;
        if (den === 0) return new CalcError("#DIV/0!");
        return { re: s.re / den, im: -s.im / den, suffix: z.suffix };
      })
  },
  // Base conversions
  {
    name: "BIN2DEC",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.BIN2DEC"],
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return parseRadixInteger(text as string, 2, 10);
    }
  },
  {
    name: "OCT2DEC",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return parseRadixInteger(text as string, 8, 30);
    }
  },
  {
    name: "HEX2DEC",
    category: "engineering",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return parseRadixInteger(text as string, 16, 40);
    }
  },
  {
    name: "DEC2BIN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(n, 2, 10, places);
    }
  },
  {
    name: "DEC2OCT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(n, 8, 30, places);
    }
  },
  {
    name: "DEC2HEX",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(n, 16, 40, places);
    }
  },
  {
    name: "BIN2HEX",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 2, 10);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 16, 40, places);
    }
  },
  {
    name: "BIN2OCT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 2, 10);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 8, 30, places);
    }
  },
  {
    name: "HEX2BIN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 16, 40);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 2, 10, places);
    }
  },
  {
    name: "HEX2OCT",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 16, 40);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 8, 30, places);
    }
  },
  {
    name: "OCT2BIN",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 8, 30);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 2, 10, places);
    }
  },
  {
    name: "OCT2HEX",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const dec = parseRadixInteger(text as string, 8, 30);
      if (isError(dec)) return dec;
      let places: number | null = null;
      if (arg(ctx, 1) !== undefined) {
        const p = numArg(ctx, 1);
        if (isError(p)) return p;
        places = Math.trunc(p);
      }
      return formatRadix(dec, 16, 40, places);
    }
  },
  {
    name: "DELTA",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const a = numArg(ctx, 0);
      const b = numArg(ctx, 1, 0);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return a === b ? 1 : 0;
    }
  },
  {
    name: "GESTEP",
    category: "engineering",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const a = numArg(ctx, 0);
      const step = numArg(ctx, 1, 0);
      if (isError(a)) return a;
      if (isError(step)) return step;
      return a >= step ? 1 : 0;
    }
  },
  {
    name: "SERIESSUM",
    category: "math",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      const m = numArg(ctx, 2);
      if (isError(x)) return x;
      if (isError(n)) return n;
      if (isError(m)) return m;
      const coeffs = collectNumbers([arg(ctx, 3) ?? ""], { directConvert: true });
      if (isError(coeffs)) return coeffs;
      let total = 0;
      (coeffs as number[]).forEach((c, i) => {
        total += c * Math.pow(x, n + i * m);
      });
      return Number.isFinite(total) ? total : new CalcError("#NUM!");
    }
  },
  {
    name: "ROT13",
    aliases: ["ORG.OPENOFFICE.ROT13"],
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return (text as string).replace(/[A-Za-z]/g, (ch) => {
        const base = ch <= "Z" ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
      });
    }
  },
  {
    name: "BESSELI",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(n)) return n;
      if (n < 0) return new CalcError("#NUM!");
      const r = besselI(n, x);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "BESSELJ",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(n)) return n;
      if (n < 0) return new CalcError("#NUM!");
      const r = besselJ(n, x);
      return Number.isFinite(r) ? r : new CalcError("#NUM!");
    }
  },
  {
    name: "BESSELK",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(n)) return n;
      if (n < 0 || x <= 0) return new CalcError("#NUM!");
      return besselK(n, x);
    }
  },
  {
    name: "BESSELY",
    category: "engineering",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const x = numArg(ctx, 0);
      const n = numArg(ctx, 1);
      if (isError(x)) return x;
      if (isError(n)) return n;
      if (n < 0 || x <= 0) return new CalcError("#NUM!");
      return besselY(n, x);
    }
  },
  {
    name: "CONVERT",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.CONVERT", "CONVERT_OOO"],
    category: "engineering",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const value = numArg(ctx, 0);
      const fromRaw = textArg(ctx, 1);
      const toRaw = textArg(ctx, 2);
      if (isError(value)) return value;
      if (isError(fromRaw)) return fromRaw;
      if (isError(toRaw)) return toRaw;
      const from = fromRaw as string;
      const to = toRaw as string;
      const f = resolveUnit(from);
      const t = resolveUnit(to);
      if (!f || !t) return new CalcError("#N/A");
      if (f.dim !== t.dim) return new CalcError("#N/A");
      if (f.dim === "temperature") return fromKelvin(toKelvin(value, from), to);
      return (value * f.factor) / t.factor;
    }
  }
]);
