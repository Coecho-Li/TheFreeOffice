/**
 * Tests for GROUPBY, PIVOTBY, TABLE (MULTIPLE.OPERATIONS) and GOALSEEK.
 * GROUPBY/PIVOTBY semantics follow LibreOffice Calc's GroupingFunction /
 * GroupByFunction / PivotByFunction (MPL-2.0); TABLE and GOALSEEK are
 * restricted implementations that validate arguments and return #VALUE!
 * instead of #NAME? because this evaluator has no substitution model and
 * LibreOffice has no formula implementation for GOALSEEK.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDocData, evaluatedCellText } from "../src/index.ts";
import {
  CalcError,
  callFunction,
  catalogCoverage,
  getFunction,
  isFunctionImplemented,
  type EvalValue,
  type OmittedValue,
  type RangeValue,
  type Scalar
} from "../src/calc-functions/index.ts";

const OMITTED: OmittedValue = { kind: "omitted" };

function mkRange(matrix: Scalar[][], isRef = true): RangeValue {
  const rows = matrix.length;
  const cols = rows ? matrix[0]!.length : 0;
  const values: Scalar[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) values.push(matrix[r]![c] ?? "");
  }
  return { kind: "range", values, rows, cols, isRef, row0: 0, col0: 0 };
}

function matrixOf(value: EvalValue): Scalar[][] {
  assert.ok(value && typeof value === "object" && (value as RangeValue).kind === "range", `expected range, got ${String(value)}`);
  const rv = value as RangeValue;
  const out: Scalar[][] = [];
  for (let r = 0; r < rv.rows; r++) {
    const row: Scalar[] = [];
    for (let c = 0; c < rv.cols; c++) row.push(rv.values[r * rv.cols + c] ?? "");
    out.push(row);
  }
  return out;
}

function errorCode(value: EvalValue): string {
  assert.ok(value instanceof CalcError, `expected CalcError, got ${String(value)}`);
  return value.code;
}

test("GROUPBY, PIVOTBY, TABLE and GOALSEEK register and resolve aliases", () => {
  for (const name of [
    "GROUPBY",
    "COM.MICROSOFT.GROUPBY",
    "_xlfn.GROUPBY",
    "PIVOTBY",
    "COM.MICROSOFT.PIVOTBY",
    "_xlfn.PIVOTBY",
    "TABLE",
    "MULTIPLE.OPERATIONS",
    "GOALSEEK",
    "ORG.OPENOFFICE.GOALSEEK"
  ]) {
    assert.equal(isFunctionImplemented(name), true, `${name} should be implemented`);
  }
  assert.equal(getFunction("COM.MICROSOFT.GROUPBY"), getFunction("GROUPBY"));
  assert.equal(getFunction("COM.MICROSOFT.PIVOTBY"), getFunction("PIVOTBY"));
  assert.equal(getFunction("MULTIPLE.OPERATIONS"), getFunction("TABLE"));
  assert.equal(getFunction("ORG.OPENOFFICE.GOALSEEK"), getFunction("GOALSEEK"));

  const coverage = catalogCoverage();
  for (const name of ["GROUPBY", "PIVOTBY", "TABLE", "GOALSEEK"]) {
    assert.equal(coverage.missing.includes(name), false, `${name} should not be missing`);
  }
  for (const name of ["GROUPBY", "PIVOTBY", "TABLE", "GOALSEEK"]) {
    assert.ok(coverage.implementedNames.includes(name), `${name} should be in implementedNames`);
  }
});

test("GROUPBY groups by multiple row fields and aggregates value columns", () => {
  const regions = mkRange([
    ["East", "A"],
    ["West", "B"],
    ["East", "C"],
    ["West", "D"],
    ["East", "E"]
  ]);
  const amounts = mkRange([[10], [20], [30], [40], [50]]);

  assert.deepEqual(matrixOf(callFunction("GROUPBY", [regions, amounts, "SUM", 0, 0])), [
    ["East", "A", 10],
    ["East", "C", 30],
    ["East", "E", 50],
    ["West", "B", 20],
    ["West", "D", 40]
  ]);

  assert.deepEqual(matrixOf(callFunction("GROUPBY", [regions, amounts, "SUM"])), [
    ["East", "A", 10],
    ["East", "C", 30],
    ["East", "E", 50],
    ["West", "B", 20],
    ["West", "D", 40],
    ["Total", "", 150]
  ]);

  assert.deepEqual(matrixOf(callFunction("GROUPBY", [regions, amounts, "SUM", 0, 2])), [
    ["East", "A", 10],
    ["East", "C", 30],
    ["East", "E", 50],
    ["East", "", 90],
    ["West", "B", 20],
    ["West", "D", 40],
    ["West", "", 60],
    ["Grand Total", "", 150]
  ]);
});

test("GROUPBY aggregates with function names and 1..13 compatibility numbers", () => {
  const keys = mkRange([["a"], ["a"], ["b"]]);
  const values = mkRange([["x"], [2], [3]]);

  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[1], [2], [3]]), "SUM", 0, 0])), [
    ["a", 3],
    ["b", 3]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[1], [3], [5]]), 2, 0, 0])), [
    ["a", 2],
    ["b", 5]
  ]);
  // Numeric codes follow the compatibility mapping requested for this port:
  // 1 SUM, 2 AVERAGE, 3 COUNT, 4 COUNTA, 5 MAX, 6 MIN, 7 PRODUCT, 12 MEDIAN.
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, values, "COUNT", 0, 0])), [
    ["a", 1],
    ["b", 1]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, values, "COUNTA", 0, 0])), [
    ["a", 2],
    ["b", 1]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[2], [4], [6]]), 5, 0, 0])), [
    ["a", 4],
    ["b", 6]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[2], [4], [6]]), "MIN", 0, 0])), [
    ["a", 2],
    ["b", 6]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[2], [4], [6]]), "PRODUCT", 0, 0])), [
    ["a", 8],
    ["b", 6]
  ]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, mkRange([[1], [3], [10]]), "MEDIAN", 0, 0])), [
    ["a", 2],
    ["b", 10]
  ]);
});

test("GROUPBY handles headers, generated headers, totals, sorting and filters", () => {
  const keys = mkRange([["Region"], ["East"], ["West"], ["East"]]);
  const values = mkRange([["Sales"], [10], [20], [30]]);

  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, values, "SUM", 3])), [
    ["Region", "Sales"],
    ["East", 40],
    ["West", 20],
    ["Total", 60]
  ]);

  // field_headers=2 treats row 1 as data and generates output labels.
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [keys, values, "SUM", 2, 0])), [
    ["Row Field 1", "Value 1"],
    ["East", 40],
    ["Region", 0],
    ["West", 20]
  ]);

  const headerlessKeys = mkRange([["East"], ["West"], ["East"]]);
  const headerlessValues = mkRange([[10], [20], [30]]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [headerlessKeys, headerlessValues, "SUM", 2, 0])), [
    ["Row Field 1", "Value 1"],
    ["East", 40],
    ["West", 20]
  ]);

  // Sort by the value column ascending: West (20) before East (40).
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [headerlessKeys, headerlessValues, "SUM", 0, 1, 2])), [
    ["West", 20],
    ["East", 40],
    ["Total", 60]
  ]);

  const filter = mkRange([[true], [false], [true]]);
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [headerlessKeys, headerlessValues, "SUM", 0, 1, OMITTED, filter])), [
    ["East", 40],
    ["Total", 40]
  ]);

  // field_relationship=1 sorts keys as a table and disallows subtotals.
  assert.deepEqual(matrixOf(callFunction("GROUPBY", [headerlessKeys, headerlessValues, "SUM", 0, 0, OMITTED, OMITTED, 1])), [
    ["East", 40],
    ["West", 20]
  ]);
  assert.equal(errorCode(callFunction("GROUPBY", [headerlessKeys, headerlessValues, "SUM", 0, 2, OMITTED, OMITTED, 1])), "#VALUE!");
});

test("GROUPBY validates arguments and propagates errors", () => {
  const keys = mkRange([["a"], ["b"]]);
  const values = mkRange([[1], [2]]);

  assert.equal(errorCode(callFunction("GROUPBY", [keys, values])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, 0, OMITTED, 0, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [mkRange([["a"], ["b"]]), mkRange([[1], [2], [3]]), "SUM"])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, 14])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "NOPE"])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 4])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 3])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, 5])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, OMITTED, mkRange([[true]])])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, OMITTED, mkRange([["yes"], [true]])])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, "SUM", 0, 0, OMITTED, OMITTED, 2])), "#VALUE!");
  assert.equal(errorCode(callFunction("GROUPBY", [keys, values, new CalcError("#DIV/0!")])), "#DIV/0!");
  const errorGroup = matrixOf(callFunction("GROUPBY", [keys, mkRange([[new CalcError("#N/A")], [2]]), "SUM", 0, 0]));
  assert.equal(errorCode(errorGroup[0]![1] as EvalValue), "#N/A");
  assert.equal(errorGroup[1]![1], 2);
});

test("PIVOTBY builds a basic row/column pivot with totals", () => {
  const rowKeys = mkRange([["R1"], ["R2"], ["R1"], ["R2"], ["R1"]]);
  const colKeys = mkRange([["C1"], ["C1"], ["C2"], ["C2"], ["C1"]]);
  const values = mkRange([[1], [2], [3], [4], [5]]);

  assert.deepEqual(
    matrixOf(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED])),
    [
      ["", "C1", "C2", "Total"],
      ["R1", 6, 3, 9],
      ["R2", 2, 4, 6],
      ["Total", 8, 7, 15]
    ]
  );

  // Multiple value columns get one output column per value column.
  const multiValues = mkRange([[1, 10], [2, 20], [3, 30], [4, 40], [5, 50]]);
  assert.deepEqual(
    matrixOf(callFunction("PIVOTBY", [rowKeys, colKeys, multiValues, "SUM", 0, 1, OMITTED, 1, OMITTED])),
    [
      ["", "C1", "C1", "C2", "C2", "Total", "Total"],
      ["", "Value 1", "Value 2", "Value 1", "Value 2", "Value 1", "Value 2"],
      ["R1", 6, 60, 3, 30, 9, 90],
      ["R2", 2, 20, 4, 40, 6, 60],
      ["Total", 8, 80, 7, 70, 15, 150]
    ]
  );

  // Omitted row fields still produce a column-only pivot.
  const omittedRow = matrixOf(
    callFunction("PIVOTBY", [OMITTED, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED])
  );
  assert.deepEqual(omittedRow, [
    ["C1", "C2", "Total"],
    [8, 7, 15]
  ]);

  // PERCENTOF (relative to column total by default) yields shares.
  const percent = matrixOf(
    callFunction("PIVOTBY", [rowKeys, colKeys, values, "PERCENTOF", 0, 1, OMITTED, 1, OMITTED])
  );
  assert.equal(percent[1]![1], 6 / 8);
  assert.equal(percent[1]![2], 3 / 7);
  assert.equal(percent[2]![1], 2 / 8);
});

test("PIVOTBY validates arguments and propagates errors", () => {
  const rowKeys = mkRange([["R1"], ["R2"]]);
  const colKeys = mkRange([["C1"], ["C1"]]);
  const values = mkRange([[1], [2]]);

  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [OMITTED, OMITTED, values, "SUM"])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [mkRange([["R1"]]), colKeys, values, "SUM"])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "NOPE"])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 4])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 2])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 2])), "#VALUE!");
  assert.equal(
    errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED, OMITTED, 5])),
    "#VALUE!"
  );
  assert.equal(
    errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED, mkRange([[true]])])),
    "#VALUE!"
  );
  assert.equal(
    errorCode(
      callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED, mkRange([["yes"], [true]])])
    ),
    "#VALUE!"
  );
  assert.equal(
    errorCode(
      callFunction("PIVOTBY", [rowKeys, colKeys, values, "SUM", 0, 1, OMITTED, 1, OMITTED, mkRange([[new CalcError("#N/A")], [true]])])
    ),
    "#VALUE!"
  );
  assert.equal(errorCode(callFunction("PIVOTBY", [rowKeys, colKeys, values, new CalcError("#DIV/0!")])), "#DIV/0!");
  const errorPivot = matrixOf(
    callFunction("PIVOTBY", [rowKeys, colKeys, mkRange([[new CalcError("#DIV/0!")], [2]]), "SUM", 0, 1, OMITTED, 1, OMITTED])
  );
  assert.equal(errorCode(errorPivot[1]![1] as EvalValue), "#DIV/0!");
  assert.equal(errorPivot[2]![1], 2);
});

test("TABLE and MULTIPLE.OPERATIONS validate arguments and return #VALUE!", () => {
  const a = mkRange([[1]]);
  const b = mkRange([[2]]);
  const c = mkRange([[3]]);
  const d = mkRange([[4]]);
  const e = mkRange([[5]]);

  assert.equal(errorCode(callFunction("TABLE", [])), "#VALUE!");
  assert.equal(errorCode(callFunction("TABLE", [a])), "#VALUE!");
  assert.equal(errorCode(callFunction("TABLE", [a, b])), "#VALUE!");
  assert.equal(errorCode(callFunction("TABLE", [a, b, c])), "#VALUE!");
  assert.equal(errorCode(callFunction("TABLE", [a, b, c, d, e])), "#VALUE!");
  assert.equal(errorCode(callFunction("MULTIPLE.OPERATIONS", [a, b, c])), "#VALUE!");
  // Array constants and multi-cell ranges are not single references.
  assert.equal(errorCode(callFunction("TABLE", [mkRange([[1]], false), b, c])), "#VALUE!");
  assert.equal(errorCode(callFunction("TABLE", [mkRange([[1], [2]]), b, c])), "#VALUE!");
  // Errors are propagated.
  assert.equal(errorCode(callFunction("TABLE", [a, new CalcError("#NAME?"), c])), "#NAME?");
  assert.equal(errorCode(callFunction("TABLE", [a, b, mkRange([[new CalcError("#DIV/0!")]])])), "#DIV/0!");
});

test("GOALSEEK and ORG.OPENOFFICE.GOALSEEK return #VALUE! and propagate errors", () => {
  assert.equal(errorCode(callFunction("GOALSEEK", [])), "#VALUE!");
  assert.equal(errorCode(callFunction("GOALSEEK", [1, 2, 3])), "#VALUE!");
  assert.equal(errorCode(callFunction("ORG.OPENOFFICE.GOALSEEK", [mkRange([[1]])])), "#VALUE!");
  assert.equal(errorCode(callFunction("GOALSEEK", [new CalcError("#REF!")])), "#REF!");
  assert.equal(errorCode(callFunction("GOALSEEK", [mkRange([[new CalcError("#N/A")]])])), "#N/A");
});

test("GROUPBY, PIVOTBY, TABLE and GOALSEEK evaluate in formulas without #NAME?", () => {
  const doc = createDocData("calc", "GroupBy formulas");
  doc.calc!.sheet.cells = {
    "0,0": "East",
    "0,1": "10",
    "1,0": "West",
    "1,1": "20",
    "2,0": "East",
    "2,1": "30",
    "0,4": '=GROUPBY(A1:A3,B1:B3,"SUM",0,0)',
    "0,6": '=COM.MICROSOFT.GROUPBY(A1:A3,B1:B3,"SUM")',
    "0,8": '=PIVOTBY(A1:A3,,B1:B3,"SUM",0,1)',
    "0,10": '=COM.MICROSOFT.PIVOTBY(A1:A3,,B1:B3,"SUM",0,1)',
    "0,12": "=TABLE(A1,B1,C1)",
    "0,14": "=MULTIPLE.OPERATIONS(A1,B1,C1)",
    "0,16": "=GOALSEEK(A1)",
    "0,18": "=ORG.OPENOFFICE.GOALSEEK(A1,B1)",
    "0,20": "=GROUPBY(A1:A3,B1:B3,1/0)"
  };
  const sheet = doc.calc!.sheet;
  assert.equal(evaluatedCellText(sheet, 0, 4), "East");
  assert.equal(evaluatedCellText(sheet, 0, 6), "East");
  assert.equal(evaluatedCellText(sheet, 0, 8), "East");
  assert.equal(evaluatedCellText(sheet, 0, 10), "East");
  assert.equal(evaluatedCellText(sheet, 0, 12), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 14), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 16), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 18), "#VALUE!");
  assert.equal(evaluatedCellText(sheet, 0, 20), "#DIV/0!");
});

