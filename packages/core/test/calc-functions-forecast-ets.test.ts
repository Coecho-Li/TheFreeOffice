/**
 * Tests for the FORECAST.ETS function family (additive/multiplicative
 * exponential triple smoothing, prediction intervals, seasonality detection
 * and model statistics) including aliases and error handling.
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
  type EvalValue,
  type RangeValue,
  type Scalar
} from "../src/calc-functions/index.ts";

function range(values: Scalar[], rows = values.length, cols = 1): RangeValue {
  return { kind: "range", values, rows, cols, isRef: true };
}

function calcDoc(cells: Record<string, string>): DocData {
  const doc = createDocData("calc", "Forecast ETS");
  doc.calc!.sheet.cells = { ...cells };
  return doc;
}

function numberResult(result: EvalValue, label: string): number {
  assert.equal(typeof result, "number", `${label}: expected number, got ${String(result)}`);
  assert.ok(Number.isFinite(result as number), `${label}: expected finite number`);
  return result as number;
}

function rangeResult(result: EvalValue, label: string): RangeValue {
  if (result instanceof CalcError || typeof result !== "object" || result === null || !("kind" in result) || result.kind !== "range") {
    assert.fail(`${label}: expected range, got ${String(result)}`);
  }
  return result as RangeValue;
}

function errorCode(result: EvalValue, label = "result"): string {
  if (!(result instanceof CalcError)) {
    assert.fail(`${label}: expected CalcError, got ${String(result)}`);
  }
  return result.code;
}

test("FORECAST.ETS functions are registered with aliases and catalog coverage", () => {
  const expected: Array<[string, string]> = [
    ["FORECAST.ETS.ADD", "COM.MICROSOFT.FORECAST.ETS"],
    ["FORECAST.ETS.MULT", "ORG.LIBREOFFICE.FORECAST.ETS.MULT"],
    ["FORECAST.ETS.PI.ADD", "COM.MICROSOFT.FORECAST.ETS.CONFINT"],
    ["FORECAST.ETS.PI.MULT", "ORG.LIBREOFFICE.FORECAST.ETS.PI.MULT"],
    ["FORECAST.ETS.SEASONALITY", "COM.MICROSOFT.FORECAST.ETS.SEASONALITY"],
    ["FORECAST.ETS.STAT.ADD", "COM.MICROSOFT.FORECAST.ETS.STAT"],
    ["FORECAST.ETS.STAT.MULT", "ORG.LIBREOFFICE.FORECAST.ETS.STAT.MULT"]
  ];
  for (const [name, alias] of expected) {
    const fn = getFunction(name);
    assert.ok(fn, `missing ${name}`);
    assert.equal(getFunction(alias), fn, `${alias} should resolve to ${name}`);
    assert.equal(isFunctionImplemented(name), true);
    assert.equal(isFunctionImplemented(alias.toLowerCase()), true);
  }
  const coverage = catalogCoverage();
  assert.equal(coverage.total, 534);
  for (const [name] of expected) {
    assert.equal(coverage.missing.includes(name), false, `${name} should be implemented`);
    assert.ok(coverage.implementedNames.includes(name));
  }
});

test("FORECAST.ETS.ADD predicts linear series and supports interpolation/matrices", () => {
  const xs = range([1, 2, 3, 4]);
  const ys = range([10, 20, 30, 40]);
  // Default seasonality is automatic; a linear series has no seasonal cycle.
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [5, ys, xs]), "linear") - 50) < 1e-6);
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [6, ys, xs, 1]), "linear far") - 60) < 1e-6);
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [3.5, ys, xs, 0]), "interpolate") - 35) < 1e-6);
  assert.equal(numberResult(callFunction("FORECAST.ETS.SEASONALITY", [ys, xs]), "linear seasonality"), 1);

  // Row-vector inputs and numeric strings are accepted.
  assert.ok(
    Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [5, range([10, 20, 30, 40], 1, 4), range([1, 2, 3, 4], 1, 4), 1]), "row vectors") - 50) < 1e-6
  );
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [5, range(["10", "20", "30", "40"]), range(["1", "2", "3", "4"]), 1]), "numeric strings") - 50) < 1e-6);

  // Target matrix returns a range with the same shape.
  const targets = rangeResult(callFunction("FORECAST.ETS.ADD", [range([5, 6], 1, 2), ys, xs, 1]), "target matrix");
  assert.equal(targets.rows, 1);
  assert.equal(targets.cols, 2);
  assert.ok(Math.abs((targets.values[0] as number) - 50) < 1e-6);
  assert.ok(Math.abs((targets.values[1] as number) - 60) < 1e-6);
});

test("FORECAST.ETS.ADD and MULT model seasonal additive/multiplicative series", () => {
  const xs = range(Array.from({ length: 12 }, (_, i) => i + 1));
  const additive = range([10, 20, 30, 40, 15, 25, 35, 45, 20, 30, 40, 50]);
  assert.equal(numberResult(callFunction("FORECAST.ETS.SEASONALITY", [additive, xs]), "additive seasonality"), 4);
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [13, additive, xs, 4]), "additive forecast") - 25) < 1e-6);
  // Omitted (default 1) and explicit 1 both use automatic detection, matching period 4 here.
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [13, additive, xs, 1]), "auto seasonality") - 25) < 1e-6);
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [13, additive, xs]), "default auto seasonality") - 25) < 1e-6);
  // 0 disables periodicity and forces EDS (double exponential smoothing).
  const disabled = numberResult(callFunction("FORECAST.ETS.ADD", [13, additive, xs, 0]), "disabled seasonality");
  assert.ok(Math.abs(disabled - 25) > 1);

  const mult = range([10, 20, 15, 25, 20, 40, 30, 50, 40, 80, 60, 100]);
  const multForecast = numberResult(callFunction("FORECAST.ETS.MULT", [13, mult, xs, 4]), "mult forecast");
  const addForecast = numberResult(callFunction("FORECAST.ETS.ADD", [13, mult, xs, 4]), "add forecast on mult data");
  assert.ok(multForecast > 0 && addForecast > 0);
  assert.notEqual(multForecast, addForecast);
  assert.ok(numberResult(callFunction("FORECAST.ETS.MULT", [14, mult, xs, 4]), "mult next") > multForecast);
});

test("FORECAST.ETS handles month date serials, sorting, duplicates, gaps and completion", () => {
  const dates = range([45292, 45323, 45352, 45383, 45413, 45444, 45474, 45505]); // first of month 2024-01..08
  const vals = range([10, 20, 30, 40, 11, 21, 31, 41]);
  assert.equal(numberResult(callFunction("FORECAST.ETS.SEASONALITY", [vals, dates]), "monthly seasonality"), 4);
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [45536, vals, dates, 4]), "monthly forecast") - 12) < 1e-6);

  // Unsorted timeline is sorted implicitly.
  assert.ok(
    Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [5, range([40, 10, 30, 20]), range([4, 1, 3, 2]), 1]), "unsorted") - 50) < 1e-6
  );

  // Duplicate timestamps: default AVERAGE vs SUM produce different forecasts.
  const avg = numberResult(callFunction("FORECAST.ETS.ADD", [4, range([10, 20, 30, 40]), range([1, 1, 2, 3]), 1, 1, 1]), "duplicate average");
  const sum = numberResult(callFunction("FORECAST.ETS.ADD", [4, range([10, 20, 30, 40]), range([1, 1, 2, 3]), 1, 1, 7]), "duplicate sum");
  assert.notEqual(avg, sum);

  // One missing point out of four (25%) is interpolated by default.
  assert.ok(
    Math.abs(numberResult(callFunction("FORECAST.ETS.ADD", [6, range([10, 20, 40, 50]), range([1, 2, 4, 5]), 1]), "gap completion") - 60) < 1e-6
  );
  // Missing data above 30% is rejected.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, range([10, 20, 40]), range([1, 3, 4]), 1])), "#N/A");
});

test("FORECAST.ETS.PI.ADD/MULT and CONFINT return positive half-widths", () => {
  const xs = range(Array.from({ length: 12 }, (_, i) => i + 1));
  const noisy = range([10, 22, 29, 41, 12, 20, 33, 39, 9, 24, 30, 44]);
  const pi95 = numberResult(callFunction("FORECAST.ETS.PI.ADD", [13, noisy, xs, 0.95, 4]), "PI ADD 95%");
  const pi50 = numberResult(callFunction("FORECAST.ETS.PI.ADD", [13, noisy, xs, 0.5, 4]), "PI ADD 50%");
  assert.ok(pi95 > 0);
  assert.ok(pi95 > pi50);
  assert.ok(pi50 > 0);
  const confint = numberResult(callFunction("COM.MICROSOFT.FORECAST.ETS.CONFINT", [13, noisy, xs, 0.95, 4]), "CONFINT alias");
  assert.ok(Math.abs(confint - pi95) < 1e-9);

  const mult = range([10, 20, 15, 25, 20, 40, 30, 50, 40, 80, 60, 100]);
  const piMult = numberResult(callFunction("FORECAST.ETS.PI.MULT", [13, mult, xs, 0.95, 4]), "PI MULT");
  assert.ok(piMult > 0);
  // Zero confidence gives zero width; one is not finite.
  assert.ok(Math.abs(numberResult(callFunction("FORECAST.ETS.PI.ADD", [13, noisy, xs, 0, 4]), "PI 0%")) < 1e-6);
  assert.equal(errorCode(callFunction("FORECAST.ETS.PI.ADD", [13, noisy, xs, 1, 4])), "#NUM!");
});

test("FORECAST.ETS.STAT returns LibreOffice statistics and validates type", () => {
  const xs = range(Array.from({ length: 12 }, (_, i) => i + 1));
  const mult = range([10, 20, 15, 25, 20, 40, 30, 50, 40, 80, 60, 100]);
  // LibreOffice order: 1 alpha, 2 gamma, 3 beta, 4 MASE, 5 SMAPE, 6 MAE, 7 RMSE, 8 step size, 9 samples/period.
  for (const type of [1, 2, 3]) {
    const v = numberResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, type, 4]), `stat ${type}`);
    assert.ok(v >= 0 && v <= 1);
  }
  for (const type of [4, 5, 6, 7]) {
    const v = numberResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, type, 4]), `stat ${type}`);
    assert.ok(v >= 0);
  }
  assert.equal(numberResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, 8, 4]), "step size"), 1);
  assert.equal(numberResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, 9, 4]), "samples in period"), 4);
  assert.equal(numberResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, 9, 0]), "samples in period disabled"), 0);
  const additive = range([10, 20, 30, 40, 15, 25, 35, 45, 20, 30, 40, 50]);
  assert.equal(numberResult(callFunction("FORECAST.ETS.STAT.ADD", [additive, xs, 9, 1]), "samples in period auto"), 4);

  const stats = rangeResult(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, range([1, 6, 7], 1, 3), 4]), "stat matrix");
  assert.equal(stats.rows, 1);
  assert.equal(stats.cols, 3);
  assert.equal(stats.values.length, 3);
  const multStat = numberResult(callFunction("FORECAST.ETS.STAT.MULT", [mult, xs, 6, 4]), "stat mult MAE");
  assert.ok(multStat >= 0);
  // Invalid statistic types and errors propagate.
  assert.equal(errorCode(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, 0, 4])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, 10, 4])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.STAT.ADD", [mult, xs, new CalcError("#N/A"), 4])), "#N/A");
});

test("FORECAST.ETS propagates errors and rejects invalid arguments", () => {
  const xs = range([1, 2, 3, 4]);
  const ys = range([10, 20, 30, 40]);
  // Too few arguments.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys])), "#VALUE!");
  // Errors in values, timeline or target propagate.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, range([10, new CalcError("#DIV/0!")]), range([1, 2]), 1])), "#DIV/0!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, range([1, new CalcError("#REF!"), 3, 4]), 1])), "#REF!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [range([new CalcError("#N/A")]), ys, xs, 1])), "#N/A");
  // Non-numeric strings and mismatched sizes.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, range([10, "bad"]), range([1, 2]), 1])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, range([1, 2, 3]), 1])), "#VALUE!");
  // Target before the timeline start is rejected.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [0, ys, xs, 1])), "#NUM!");
  // Invalid seasonality, data completion, aggregation and confidence level.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, xs, -1])), "#NUM!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, xs, 1.5])), "#NUM!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, xs, 1, 2])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, xs, 1, 1, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [5, ys, xs, 1, 1, 8])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.PI.ADD", [5, ys, xs, -0.1, 1])), "#VALUE!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.PI.ADD", [5, ys, xs, 1.1, 1])), "#VALUE!");
  // PI target must be after the historical timeline.
  assert.equal(errorCode(callFunction("FORECAST.ETS.PI.ADD", [3, ys, xs, 0.95, 1])), "#NUM!");
  assert.equal(errorCode(callFunction("FORECAST.ETS.PI.ADD", [4, ys, xs, 0.95, 1])), "#VALUE!");
  // Inconsistent timeline steps.
  assert.equal(errorCode(callFunction("FORECAST.ETS.ADD", [8, range([10, 20, 30, 40]), range([1, 2, 4, 6]), 1])), "#N/A");
});

test("FORECAST.ETS family evaluates through formula aliases", () => {
  const doc = calcDoc({
    "0,0": "1",
    "1,0": "2",
    "2,0": "3",
    "3,0": "4",
    "0,1": "10",
    "1,1": "20",
    "2,1": "30",
    "3,1": "40",
    "0,4": "=FORECAST.ETS.ADD(5,B1:B4,A1:A4)",
    "1,4": "=COM.MICROSOFT.FORECAST.ETS(5,B2:B4,A2:A4)",
    "2,4": "=FORECAST.ETS.SEASONALITY(B1:B4,A1:A4)",
    "3,4": "=FORECAST.ETS.STAT.ADD(B1:B4,A1:A4,6)",
    "4,4": "=FORECAST.ETS.PI.ADD(5,B1:B4,A1:A4,0.95,1)"
  });
  const sheet = doc.calc!.sheet;
  assert.equal(evaluatedCellText(sheet, 0, 4), "50");
  assert.equal(evaluatedCellText(sheet, 1, 4), "50");
  assert.equal(evaluatedCellText(sheet, 2, 4), "1");
  assert.equal(evaluatedCellText(sheet, 3, 4), "0");
  assert.equal(evaluatedCellText(sheet, 4, 4), "0");
});
