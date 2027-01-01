/**
 * Information functions (CELL/INFO/FORMULA/IS* /N/TYPE/NA...).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext } from "./types.ts";
import {
  arg,
  asText,
  flatten,
  isError,
  isOmitted,
  isRange,
  scalarOf
} from "./values.ts";

function isRefValue(v: EvalValue | undefined): boolean {
  return isRange(v) && v.isRef === true;
}

function currentCoords(ctx: FunctionContext, index: number): { row: number; col: number } | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) {
    if (ctx.currentRow === undefined || ctx.currentCol === undefined) return new CalcError("#VALUE!");
    return { row: ctx.currentRow, col: ctx.currentCol };
  }
  if (!isRange(v) || !v.isRef) return new CalcError("#VALUE!");
  if (v.row0 === undefined || v.col0 === undefined) return new CalcError("#VALUE!");
  return { row: v.row0, col: v.col0 };
}

function columnName(col: number): string {
  let n = Math.max(0, Math.trunc(col));
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

registerFunctions([
  {
    name: "ISBLANK",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      if (isRange(v)) return v.values.length === 1 && v.values[0] === "";
      return v === "";
    }
  },
  {
    name: "ISERROR",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return flatten(v).some((x) => isError(x));
    }
  },
  {
    name: "ISERR",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return flatten(v).some((x) => isError(x) && x.code !== "#N/A");
    }
  },
  {
    name: "ISNA",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return flatten(v).some((x) => isError(x) && x.code === "#N/A");
    }
  },
  {
    name: "ISNUMBER",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      const s = scalarOf(v);
      return typeof s === "number";
    }
  },
  {
    name: "ISTEXT",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return typeof scalarOf(v) === "string";
    }
  },
  {
    name: "ISNONTEXT",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return typeof scalarOf(v) !== "string";
    }
  },
  {
    name: "ISLOGICAL",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      return typeof scalarOf(v) === "boolean";
    }
  },
  {
    name: "ISEVEN",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = scalarOf(arg(ctx, 0));
      if (isError(s)) return s;
      if (s === "") return true;
      const n = typeof s === "number" ? s : typeof s === "boolean" ? (s ? 1 : 0) : Number(String(s).trim());
      if (!Number.isFinite(n)) return new CalcError("#VALUE!");
      return Math.trunc(n) % 2 === 0;
    }
  },
  {
    name: "ISODD",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = scalarOf(arg(ctx, 0));
      if (isError(s)) return s;
      if (s === "") return false;
      const n = typeof s === "number" ? s : typeof s === "boolean" ? (s ? 1 : 0) : Number(String(s).trim());
      if (!Number.isFinite(n)) return new CalcError("#VALUE!");
      return Math.abs(Math.trunc(n) % 2) === 1;
    }
  },
  {
    name: "ISREF",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => isRefValue(arg(ctx, 0))
  },
  {
    name: "ISFORMULA",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const coords = currentCoords(ctx, 0);
      if (isError(coords)) return coords;
      if (!ctx.sheet) return new CalcError("#REF!");
      if (coords.row < 0 || coords.col < 0 || coords.row >= ctx.sheet.rows || coords.col >= ctx.sheet.cols) return new CalcError("#REF!");
      const raw = ctx.sheet.cells[`${coords.row},${coords.col}`] ?? "";
      return raw.startsWith("=");
    }
  },
  {
    name: "ISOMITTED",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      if (ctx.args.length === 0) return true;
      return isOmitted(ctx.args[0]);
    }
  },
  {
    name: "NA",
    category: "info",
    minArgs: 0,
    maxArgs: 0,
    fn: () => new CalcError("#N/A")
  },
  {
    name: "ERROR.TYPE",
    aliases: ["ERRORTYPE"],
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = scalarOf(arg(ctx, 0));
      if (!isError(v)) return new CalcError("#N/A");
      const map: Record<string, number> = {
        "#NULL!": 1,
        "#DIV/0!": 2,
        "#VALUE!": 3,
        "#REF!": 4,
        "#NAME?": 5,
        "#NUM!": 6,
        "#N/A": 7,
        "#SPILL!": 9,
        "#CALC!": 14,
        "#CIRC!": 15
      };
      return map[v.code] ?? new CalcError("#N/A");
    }
  },
  {
    name: "N",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = scalarOf(arg(ctx, 0));
      if (isError(v)) return v;
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
      }
      return 0;
    }
  },
  {
    name: "TYPE",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return new CalcError("#VALUE!");
      // TYPE() reports the scalar type of a single-cell reference, but 64 for
      // arrays/multi-cell ranges. This mirrors Calc/Excel behaviour.
      if (isRange(v) && (!v.isRef || v.values.length !== 1)) return 64;
      const scalar = scalarOf(v);
      if (isError(scalar)) return 16;
      if (typeof scalar === "number") return 1;
      if (typeof scalar === "string") return 2;
      if (typeof scalar === "boolean") return 4;
      return 1;
    }
  },
  {
    name: "CELL",
    category: "info",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const infoTypeRaw = scalarOf(arg(ctx, 0));
      if (isError(infoTypeRaw)) return infoTypeRaw;
      const infoType = asText(infoTypeRaw).toLowerCase();
      const coords = currentCoords(ctx, 1);
      if (isError(coords)) return coords;
      if (infoType === "address") return `$${columnName(coords.col)}$${coords.row + 1}`;
      if (infoType === "col") return coords.col + 1;
      if (infoType === "row") return coords.row + 1;
      if (infoType === "contents") {
        const ref = arg(ctx, 1);
        if (isRange(ref)) return ref.values[0] ?? "";
        return ref ?? "";
      }
      if (infoType === "filename") return ctx.sheet?.name ?? "";
      if (infoType === "type") {
        const ref = arg(ctx, 1);
        const val = isRange(ref) ? ref.values[0] ?? "" : ref ?? "";
        if (isError(val)) return "e";
        if (val === "") return "b";
        if (typeof val === "string") return "l";
        return "v";
      }
      if (infoType === "format") return "G";
      if (infoType === "width") return 0;
      if (infoType === "protect") return 0;
      if (infoType === "color") return 0;
      if (infoType === "parentheses") return 0;
      if (infoType === "prefix") return "";
      return new CalcError("#VALUE!");
    }
  },
  {
    name: "FORMULA",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const coords = currentCoords(ctx, 0);
      if (isError(coords)) return coords;
      if (!ctx.sheet) return new CalcError("#REF!");
      if (coords.row < 0 || coords.col < 0 || coords.row >= ctx.sheet.rows || coords.col >= ctx.sheet.cols) return new CalcError("#REF!");
      const raw = ctx.sheet.cells[`${coords.row},${coords.col}`] ?? "";
      return raw.startsWith("=") ? raw.slice(1) : raw;
    }
  },
  {
    name: "INFO",
    category: "info",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const raw = scalarOf(arg(ctx, 0));
      if (isError(raw)) return raw;
      const key = asText(raw).toLowerCase();
      switch (key) {
        case "numfile":
          return 1;
        case "recalc":
          return 0; // automatic
        case "system":
          return "LINUX";
        case "release":
          return "1.0";
        case "osversion":
          return "Linux";
        case "directory":
          return "";
        case "origin":
          return "$A$1";
        case "meminfo":
          return 0;
        case "totmem":
          return 0;
        default:
          return new CalcError("#VALUE!");
      }
    }
  },
  {
    name: "CURRENT",
    category: "info",
    minArgs: 0,
    maxArgs: 1,
    fn: (ctx) => {
      if (arg(ctx, 0) !== undefined) return arg(ctx, 0)!;
      if (ctx.currentRow === undefined || ctx.currentCol === undefined) return new CalcError("#VALUE!");
      return 0;
    }
  }
]);
