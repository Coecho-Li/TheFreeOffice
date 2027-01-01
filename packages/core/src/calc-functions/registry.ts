/**
 * Function registry and name/alias resolution for the Calc evaluator.
 * Unknown functions resolve to #NAME?; resolution is case-insensitive and
 * understands LibreOffice/ODF/OOXML prefixes (_xlfn., _xlws., COM.MICROSOFT.,
 * ORG.OPENOFFICE., ORG.LIBREOFFICE. and COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { LIBREOFFICE_FUNCTION_CATALOG } from "./catalog.ts";
import { LIBREOFFICE_ADDIN_FUNCTIONS } from "./addin-catalog.ts";
import type { CalcFunction, EvalValue, FunctionContext, FunctionDefinition } from "./types.ts";

const functions = new Map<string, FunctionDefinition>();
const aliases = new Map<string, string>();

const catalogByName = new Map<string, (typeof LIBREOFFICE_FUNCTION_CATALOG)[number]>();
for (const entry of LIBREOFFICE_FUNCTION_CATALOG) catalogByName.set(entry.name.toUpperCase(), entry);
for (const entry of LIBREOFFICE_ADDIN_FUNCTIONS) {
  if (!catalogByName.has(entry.name.toUpperCase())) {
    catalogByName.set(entry.name.toUpperCase(), entry);
  }
}

// Build factual alias map first; canonical names take precedence over aliases.
for (const entry of catalogByName.values()) {
  const canonical = entry.name.toUpperCase();
  if (!aliases.has(canonical)) aliases.set(canonical, canonical);
}
for (const entry of catalogByName.values()) {
  const canonical = entry.name.toUpperCase();
  for (const alias of entry.aliases) {
    const key = alias.toUpperCase();
    if (!aliases.has(key)) aliases.set(key, canonical);
  }
}

const PREFIXES = [
  "_XLFN.",
  "_XLWS.",
  "_XLOP.",
  "_XLPM.",
  "COM.MICROSOFT.",
  "ORG.OPENOFFICE.",
  "ORG.LIBREOFFICE.",
  "COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.",
  "COM.SUN.STAR.SHEET.ADDIN.DATEFUNCTIONS.",
  "COM.SUN.STAR.SHEET.ADDIN.PRICINGFUNCTIONS."
];

export function stripFunctionPrefixes(name: string): string {
  let out = name.trim().toUpperCase();
  for (;;) {
    let changed = false;
    for (const prefix of PREFIXES) {
      if (out.startsWith(prefix)) {
        out = out.slice(prefix.length);
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return out;
}

export function normalizeFunctionName(name: string): string {
  return stripFunctionPrefixes(name);
}

/** Resolve any supported alias/prefix to the registered canonical name, or null. */
export function resolveFunctionName(rawName: string): string | null {
  const upper = rawName.trim().toUpperCase();
  if (functions.has(upper)) return upper;
  const catalogTarget = aliases.get(upper);
  if (catalogTarget && functions.has(catalogTarget)) return catalogTarget;
  const stripped = stripFunctionPrefixes(upper);
  if (functions.has(stripped)) return stripped;
  const strippedTarget = aliases.get(stripped);
  if (strippedTarget && functions.has(strippedTarget)) return strippedTarget;
  // Handle names such as ORG.OPENOFFICE.ISLEAPYEAR -> ISLEAPYEAR after stripping
  // when the add-in implementation is registered under the stripped name.
  const lastDot = stripped.lastIndexOf(".");
  if (lastDot >= 0) {
    const tail = stripped.slice(lastDot + 1);
    if (functions.has(tail)) return tail;
  }
  // Some add-in programmatic names end with GET<FUNC>.
  if (upper.startsWith("COM.SUN.STAR.SHEET.ADDIN.")) {
    const tail = stripped;
    if (functions.has(tail)) return tail;
  }
  return null;
}

export function registerFunction(def: FunctionDefinition): void {
  const name = def.name.trim().toUpperCase();
  if (!name) throw new Error("Calc function name must not be empty");
  const normalized: FunctionDefinition = { ...def, name };
  functions.set(name, normalized);
  aliases.set(name, name);
  for (const alias of def.aliases ?? []) {
    const key = alias.trim().toUpperCase();
    if (key && key !== name) aliases.set(key, name);
  }
}

export function registerFunctions(defs: FunctionDefinition[]): void {
  for (const def of defs) registerFunction(def);
}

export function getFunction(name: string): FunctionDefinition | null {
  const resolved = resolveFunctionName(name);
  return resolved ? functions.get(resolved) ?? null : null;
}

export function isFunctionImplemented(name: string): boolean {
  return getFunction(name) !== null;
}

export function implementedFunctionNames(): string[] {
  return [...functions.keys()].sort();
}

export interface CatalogCoverage {
  total: number;
  implemented: number;
  missing: string[];
  implementedNames: string[];
}

/** Compare the LibreOffice catalog with registered implementations. */
export function catalogCoverage(): CatalogCoverage {
  const implementedNames = implementedFunctionNames();
  const implementedSet = new Set(implementedNames);
  // A catalog function counts as implemented if any alias resolves to a registered function.
  const missing: string[] = [];
  let implemented = 0;
  for (const entry of catalogByName.values()) {
    const resolved = resolveFunctionName(entry.name);
    if (resolved && implementedSet.has(resolved)) implemented++;
    else missing.push(entry.name);
    // Also count functions that only match via additional aliases from the catalog.
  }
  missing.sort();
  return {
    total: catalogByName.size,
    implemented,
    missing,
    implementedNames
  };
}

export function callFunction(name: string, args: EvalValue[], sheet?: FunctionContext["sheet"], evaluateCell?: FunctionContext["evaluateCell"], currentRow?: number, currentCol?: number): EvalValue {
  const resolved = resolveFunctionName(name);
  if (!resolved) return new CalcError("#NAME?");
  const def = functions.get(resolved);
  if (!def) return new CalcError("#NAME?");
  if (def.minArgs !== undefined && args.length < def.minArgs) return new CalcError("#VALUE!");
  if (def.maxArgs !== undefined && def.maxArgs !== null && args.length > def.maxArgs) return new CalcError("#VALUE!");
  const ctx: FunctionContext = { args, sheet, evaluateCell, currentRow, currentCol };
  try {
    const result = def.fn(ctx);
    return result;
  } catch {
    // Formula evaluation must never throw into the caller/render loop.
    return new CalcError("#VALUE!");
  }
}

export function catalogEntries() {
  return [...catalogByName.values()];
}
