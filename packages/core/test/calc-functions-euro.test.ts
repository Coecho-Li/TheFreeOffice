/**
 * Tests for legacy euro conversion (EUROCONVERT) and the CONVERT_OOO alias.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createDocData,
  evaluatedCellText,
  type DocData
} from "../src/index.ts";
import {
  CalcError,
  callFunction,
  catalogCoverage,
  getFunction,
  isFunctionImplemented,
  type EvalValue
} from "../src/calc-functions/index.ts";

function calcDoc(cells: Record<string, string>): DocData {
  const doc = createDocData("calc", "Euro");
  doc.calc!.sheet.cells = { ...cells };
  return doc;
}

function euroNumber(args: EvalValue[]): number {
  const result = callFunction("EUROCONVERT", args);
  assert.equal(typeof result, "number", `expected number, got ${String(result)}`);
  return result as number;
}

function euroError(args: EvalValue[]): string {
  const result = callFunction("EUROCONVERT", args);
  assert.ok(result instanceof CalcError, `expected error, got ${String(result)}`);
  return result.code;
}

test("CONVERT_OOO resolves to CONVERT and catalog coverage includes both", () => {
  const convert = getFunction("CONVERT");
  const convertOoo = getFunction("CONVERT_OOO");
  assert.ok(convert);
  assert.ok(convertOoo);
  assert.equal(convertOoo, convert);
  assert.equal(isFunctionImplemented("CONVERT"), true);
  assert.equal(isFunctionImplemented("CONVERT_OOO"), true);
  assert.equal(isFunctionImplemented("convert_ooo"), true);
  assert.equal(isFunctionImplemented("EUROCONVERT"), true);
  assert.ok(getFunction("EUROCONVERT"));

  const coverage = catalogCoverage();
  assert.equal(coverage.total, 534);
  assert.equal(coverage.implemented, 534);
  assert.equal(coverage.missing.length, 0);
  assert.equal(coverage.missing.includes("CONVERT_OOO"), false);
  assert.equal(coverage.missing.includes("EUROCONVERT"), false);
  assert.ok(coverage.implementedNames.includes("CONVERT"));
  assert.ok(coverage.implementedNames.includes("EUROCONVERT"));
});

test("CONVERT_OOO evaluates like CONVERT in formulas", () => {
  const doc = calcDoc({
    "0,0": '=CONVERT_OOO(1,"m","cm")',
    "0,1": '=CONVERT(1,"m","cm")',
    "0,2": '=CONVERT_OOO(1,"km","m")',
    "0,3": '=CONVERT_OOO(1,"g","kg")'
  });
  const sheet = doc.calc!.sheet;
  assert.equal(evaluatedCellText(sheet, 0, 0), "100");
  assert.equal(evaluatedCellText(sheet, 0, 1), "100");
  assert.equal(evaluatedCellText(sheet, 0, 2), "1000");
  const grams = evaluatedCellText(sheet, 0, 3);
  assert.ok(Math.abs(Number(grams) - 0.001) < 1e-9, `expected 0.001, got ${grams}`);
});

test("EUROCONVERT follows fixed euro rates and Full_precision rounding", () => {
  // Default Full_precision is false: EUR->DEM is rounded to DEM's 2 decimals.
  assert.ok(Math.abs(euroNumber([1, "EUR", "DEM"]) - 1.96) < 1e-9);
  // Full_precision TRUE returns the exact fixed-rate amount.
  assert.ok(Math.abs(euroNumber([1, "EUR", "DEM", true]) - 1.95583) < 1e-9);
  // DEM->EUR triangulates through EUR: 1.95583 / 1.95583 = 1, rounded to 2 decimals.
  assert.ok(Math.abs(euroNumber([1.95583, "DEM", "EUR"]) - 1) < 1e-9);
  assert.ok(Math.abs(euroNumber([1.5, "EUR", "DEM", false]) - 2.93) < 1e-9);
  assert.ok(Math.abs(euroNumber([1.5, "EUR", "DEM", true]) - 2.933745) < 1e-9);
  // Currency codes are case-insensitive.
  assert.ok(Math.abs(euroNumber([1, "eur", "dem", false]) - 1.96) < 1e-9);
  // Zero-decimal currencies (ITL) round to whole lira unless Full_precision is TRUE.
  assert.ok(Math.abs(euroNumber([1, "EUR", "ITL"]) - 1936) < 1e-9);
  assert.ok(Math.abs(euroNumber([1, "EUR", "ITL", true]) - 1936.27) < 1e-9);
  // Same currency returns the input unchanged (LibreOffice behavior), even without Full_precision.
  assert.equal(euroNumber([1.2345, "EUR", "EUR"]), 1.2345);
  assert.equal(euroNumber([1.2345, "DEM", "DEM", false]), 1.2345);
});

test("EUROCONVERT triangulation precision rounds the intermediate EUR amount", () => {
  // 100 DEM -> EUR = 100 / 1.95583 = 51.129188...; triangulation 3 rounds to 51.129.
  const rounded = euroNumber([100, "DEM", "EUR", true, 3]);
  assert.ok(Math.abs(rounded - 51.129) < 1e-9, `expected 51.129, got ${rounded}`);
  const unrounded = euroNumber([100, "DEM", "EUR", true]);
  assert.ok(Math.abs(unrounded - 100 / 1.95583) < 1e-12);
  // Triangulation precision is floored to an integer.
  const floored = euroNumber([100, "DEM", "EUR", true, 3.9]);
  assert.ok(Math.abs(floored - 51.129) < 1e-9);
  // Precision below 3 (including 0) is rejected by LibreOffice semantics.
  assert.equal(euroError([100, "DEM", "EUR", true, 2]), "#VALUE!");
  assert.equal(euroError([100, "DEM", "EUR", true, 0]), "#VALUE!");
});

test("EUROCONVERT rejects unknown currencies and invalid arguments with errors", () => {
  assert.equal(euroError([1, "EUR", "XYZ"]), "#VALUE!");
  assert.equal(euroError([1, "XYZ", "EUR"]), "#VALUE!");
  assert.equal(euroError([1, "XYZ", "XYZ"]), "#VALUE!");
  // Too few / too many arguments.
  assert.equal(euroError([1, "EUR"]), "#VALUE!");
  assert.equal(euroError([1, "EUR", "DEM", true, 3, "extra"]), "#VALUE!");
  // Error values propagate instead of throwing.
  assert.equal(euroError([new CalcError("#DIV/0!"), "EUR", "DEM"]), "#DIV/0!");
  assert.equal(euroError([1, new CalcError("#N/A"), "DEM"]), "#N/A");
  assert.equal(euroError([1, "EUR", new CalcError("#REF!")]), "#REF!");
});

test("EUROCONVERT evaluates in Calc cells with expected display text", () => {
  const doc = calcDoc({
    "0,0": '=EUROCONVERT(1,"EUR","DEM")',
    "0,1": '=EUROCONVERT(1,"EUR","DEM",TRUE)',
    "0,2": '=EUROCONVERT(1.95583,"DEM","EUR")',
    "0,3": '=EUROCONVERT(1.2345,"EUR","EUR")',
    "0,4": '=EUROCONVERT(1,"EUR","XYZ")',
    "0,5": '=EUROCONVERT(1,"EUR")',
    "0,6": '=EUROCONVERT(1/0,"EUR","DEM")',
    "0,7": '=EUROCONVERT(1,"eur","dem",FALSE)',
    "0,8": '=EUROCONVERT(1,"EUR","ITL")',
    "0,9": '=EUROCONVERT(1,"EUR","ITL",TRUE)',
    "0,10": '=EUROCONVERT(1,"EUR","DEM",TRUE,0)',
    "0,11": '=EUROCONVERT(100,"DEM","EUR",TRUE,3)'
  });
  const sheet = doc.calc!.sheet;
  assert.equal(evaluatedCellText(sheet, 0, 0), "1.96");
  assert.equal(evaluatedCellText(sheet, 0, 1), "1.95583");
  assert.equal(evaluatedCellText(sheet, 0, 2), "1");
  assert.equal(evaluatedCellText(sheet, 0, 3), "1.2345");
  assert.equal(evaluatedCellText(sheet, 0, 4), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 5), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 6), "#DIV/0!");
  assert.equal(evaluatedCellText(sheet, 0, 7), "1.96");
  assert.equal(evaluatedCellText(sheet, 0, 8), "1936");
  assert.equal(evaluatedCellText(sheet, 0, 9), "1936.27");
  assert.equal(evaluatedCellText(sheet, 0, 10), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 11), "51.129");
});
