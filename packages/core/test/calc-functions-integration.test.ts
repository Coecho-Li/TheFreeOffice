/**
 * Calc formula parser/evaluator integration and robustness tests.
 * Covers:
 * - basic parsing: multi-arg functions, optional/omitted arguments, array
 *   constants, booleans, string escaping/concatenation, comparisons, unary
 *   operators, percentages, parentheses, cross-sheet and range references
 * - error propagation and error-code mapping (never exposing "#ERROR!")
 * - unknown functions, case-insensitive names, function prefixes, and
 *   formula preservation across XLSX/ODS round-trips
 * - resource limits: formula length (8192 body chars), token count (2048),
 *   parser recursion depth (128), cell recursion depth (64), cycle detection
 *   (#CIRC!) and range expansion (100000 cells)
 * - deterministic date/time functions evaluated from fixed arguments
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CalcError,
  createDocData,
  evaluateCellValue,
  evaluatedCellText,
  exportStandardDocument,
  importDocumentFile,
  type CalcSheet,
  type DocData
} from "../src/index.ts";

const FORMULA_ROW = 0;
const FORMULA_COL = 4; // E1

function calcSheet(cells: Record<string, string>, dimensions: { rows?: number; cols?: number } = {}): CalcSheet {
  const doc = createDocData("calc", "Calc integration");
  const sheet = doc.calc!.sheet;
  sheet.cells = { ...cells };
  if (dimensions.rows !== undefined) sheet.rows = dimensions.rows;
  if (dimensions.cols !== undefined) sheet.cols = dimensions.cols;
  return sheet;
}

function calcDoc(cells: Record<string, string>, title = "Calc integration"): DocData {
  const doc = createDocData("calc", title);
  doc.calc!.sheet.cells = { ...cells };
  return doc;
}

function formulaSheet(formula: string, inputs: Record<string, string> = {}): CalcSheet {
  return calcSheet({ ...inputs, [`${FORMULA_ROW},${FORMULA_COL}`]: formula });
}

function evalFormula(formula: string, inputs: Record<string, string> = {}): string {
  return evaluatedCellText(formulaSheet(formula, inputs), FORMULA_ROW, FORMULA_COL);
}

function assertFormulaError(sheet: CalcSheet, row: number, col: number, code = "#VALUE!"): void {
  const value = evaluateCellValue(sheet, row, col);
  if (!(value instanceof CalcError)) {
    assert.fail(`expected CalcError ${code}, got ${String(value)}`);
  }
  assert.equal(value.code, code);
  const text = evaluatedCellText(sheet, row, col);
  assert.equal(text, code);
  assert.notEqual(text, "#ERROR!");
}

test("Calc parser evaluates functions, arrays, operators and references", () => {
  const inputs: Record<string, string> = {
    "0,0": "10", // A1
    "1,0": "20", // A2
    "0,1": "3", // B1
    "1,1": "4", // B2
    "0,2": "hello" // C1
  };

  const cases: Array<[string, string]> = [
    // Multi-argument and optional/omitted arguments.
    ["=SUM(1,2,3,4)", "10"],
    ["=ROUND(1.25,1)", "1.3"],
    ["=SUBSTITUTE(\"a-b-c\",\"-\",\"+\")", "a+b+c"],
    ["=IF(TRUE,,2)", ""],
    ["=IF(FALSE,,2)", "2"],
    ["=IF(TRUE,7)", "7"],
    ["=ROUND(1.5)", "2"],
    ["=LEFT(\"hello\")", "h"],
    // Array constants.
    ["=SUM({1,2;3,4})", "10"],
    ["=INDEX({1,2;3,4},2,2)", "4"],
    ["={1,2;3,4}", "1"],
    // Booleans and logical functions.
    ["=TRUE", "TRUE"],
    ["=FALSE", "FALSE"],
    ["=TRUE()", "TRUE"],
    ["=AND(TRUE,TRUE,FALSE)", "FALSE"],
    ["=OR(FALSE,TRUE)", "TRUE"],
    ["=NOT(TRUE)", "FALSE"],
    // String escaping, concatenation and text functions.
    ["=\"a\"\"b\"&\"c\"", "a\"bc"],
    ["=\"he said \"\"hi\"\"\"", "he said \"hi\""],
    ["=\"n=\"&42", "n=42"],
    ["=\"x\"&TRUE", "xTRUE"],
    ["=LEN(\"hello\")", "5"],
    ["=UPPER(C1)", "HELLO"],
    ["=CONCAT(\"a\",1,TRUE)", "a1TRUE"],
    // Comparison operators (string comparisons are case-insensitive).
    ["=1<2", "TRUE"],
    ["=2<=2", "TRUE"],
    ["=3>4", "FALSE"],
    ["=3>=3", "TRUE"],
    ["=1=1", "TRUE"],
    ["=1<>2", "TRUE"],
    ["=\"a\"=\"a\"", "TRUE"],
    ["=\"A\"=\"a\"", "TRUE"],
    ["=\"a\"<\"b\"", "TRUE"],
    // Unary operators, percentages and parentheses.
    ["=-5", "-5"],
    ["=--5", "5"],
    ["=+3", "3"],
    ["=-(2+3)", "-5"],
    ["=50%", "0.5"],
    ["=200%", "2"],
    ["=1+50%", "1.5"],
    ["=25%*4", "1"],
    ["=((1+2)*3)", "9"],
    ["=2*(3+4)", "14"],
    // Cross-sheet references (own sheet works, unknown sheet is #REF!).
    ["=Sheet1!A1", "10"],
    ["=sheet1!a1", "10"],
    ["='Sheet1'!A1", "10"],
    ["=Sheet1!A1+Sheet1!B1", "13"],
    ["=SheetN!A1", "#REF!"],
    // Range references and aggregations.
    ["=SUM(A1:B2)", "37"],
    ["=AVERAGE(A1:B2)", "9.25"],
    ["=MAX(A1:B2)", "20"],
    ["=MIN(A1:B2)", "3"],
    ["=COUNT(A1:C2)", "4"],
    ["=COUNTA(A1:C2)", "5"],
    // Nested function results.
    ["=SUM(ABS(-2),LEN(\"abc\"))", "5"],
    ["=IF(SUM(A1:B1)>10,\"big\",\"small\")", "big"],
    ["=ROUND(SUM(1,2,3)/4,2)", "1.5"],
    // Empty cells in arithmetic, concatenation, ranges and comparisons.
    ["=C2+5", "5"],
    ["=C2&\"x\"", "x"],
    ["=SUM(A1:A3)", "30"],
    ["=SUM(A1:C2)", "37"],
    ["=C2=\"\"", "TRUE"],
    ["=ISBLANK(C2)", "TRUE"]
  ];

  for (const [formula, expected] of cases) {
    assert.equal(evalFormula(formula, inputs), expected, formula);
  }
});

test("Calc evaluator propagates errors and never exposes internal #ERROR!", () => {
  const cases: Array<{ formula: string; expected: string; isError: boolean }> = [
    { formula: "=1/0", expected: "#DIV/0!", isError: true },
    { formula: "=SQRT(-1)", expected: "#NUM!", isError: true },
    { formula: "=1+\"abc\"", expected: "#VALUE!", isError: true },
    { formula: "=1+", expected: "#VALUE!", isError: true },
    { formula: "=NOPE_FUNC_X(1)", expected: "#NAME?", isError: true },
    { formula: "=#N/A", expected: "#N/A", isError: true },
    { formula: "=NA()", expected: "#N/A", isError: true },
    { formula: "=#REF!", expected: "#REF!", isError: true },
    { formula: "=#NAME?", expected: "#NAME?", isError: true },
    { formula: "=#VALUE!", expected: "#VALUE!", isError: true },
    { formula: "=#NUM!", expected: "#NUM!", isError: true },
    { formula: "=#NULL!", expected: "#NULL!", isError: true },
    { formula: "=ERROR.TYPE(#NULL!)", expected: "1", isError: false },
    { formula: "=ERROR.TYPE(1/0)", expected: "2", isError: false },
    { formula: "=ERROR.TYPE(#VALUE!)", expected: "3", isError: false },
    { formula: "=ERROR.TYPE(SheetN!A1)", expected: "4", isError: false },
    { formula: "=ERROR.TYPE(NOPE_FUNC_X(1))", expected: "5", isError: false },
    { formula: "=ERROR.TYPE(SQRT(-1))", expected: "6", isError: false },
    { formula: "=ERROR.TYPE(NA())", expected: "7", isError: false },
    { formula: "=ERROR.TYPE(1)", expected: "#N/A", isError: true },
    // Error values propagate through function arguments and operators.
    { formula: "=SUM(1,NA())", expected: "#N/A", isError: true },
    { formula: "=SUM(#DIV/0!,1)", expected: "#DIV/0!", isError: true },
    { formula: "=ABS(#N/A)", expected: "#N/A", isError: true },
    { formula: "=1+#N/A", expected: "#N/A", isError: true },
    { formula: "=#N/A&\"x\"", expected: "#N/A", isError: true },
    { formula: "=CONCAT(\"x\",NA())", expected: "#N/A", isError: true },
    // Error handling functions contain or inspect errors.
    { formula: "=IFERROR(NA(),\"recovered\")", expected: "recovered", isError: false },
    { formula: "=IFERROR(1/0,0)", expected: "0", isError: false },
    { formula: "=ISNA(NA())", expected: "TRUE", isError: false },
    { formula: "=ISERROR(1/0)", expected: "TRUE", isError: false },
    { formula: "=IF(TRUE,1,NA())", expected: "1", isError: false }
  ];

  const cells: Record<string, string> = {};
  cases.forEach((entry, index) => {
    cells[`${index},0`] = entry.formula;
  });
  const sheet = calcSheet(cells);

  cases.forEach((entry, index) => {
    const raw = sheet.cells[`${index},0`];
    assert.equal(raw, entry.formula, "raw formula text is preserved");
    const value = evaluateCellValue(sheet, index, 0);
    const text = evaluatedCellText(sheet, index, 0);
    assert.notEqual(text, "#ERROR!", `${entry.formula} must not display #ERROR!`);
    assert.equal(text, entry.expected, `${entry.formula} display value`);
    if (entry.isError) {
      if (!(value instanceof CalcError)) {
        assert.fail(`expected CalcError for ${entry.formula}, got ${String(value)}`);
      }
      assert.equal(value.code, entry.expected, `${entry.formula} error code`);
    } else {
      assert.equal(value instanceof CalcError, false, `${entry.formula} should not be an error`);
      assert.equal(evaluatedCellText(sheet, index, 0), entry.expected, `${entry.formula} re-evaluation`);
    }
  });
});

test("Unknown, case-insensitive and prefixed functions survive XLSX/ODS round-trips", async () => {
  const doc = calcDoc({
    "0,0": "1",
    "1,0": "2",
    "2,0": "3",
    "0,1": "one",
    "1,1": "two",
    "2,1": "three",
    "0,2": "=foo_bar(1)",
    "1,2": "=FoO_BaR(2)",
    "2,2": "=sum(1,2)",
    "3,2": "=_xlfn.XLOOKUP(2,A1:A3,B1:B3)",
    "4,2": "=_xlfn.CONCAT(\"a\",\"b\")"
  });
  const sheet = doc.calc!.sheet;

  assert.equal(sheet.cells["0,2"], "=foo_bar(1)");
  assert.equal(sheet.cells["1,2"], "=FoO_BaR(2)");
  assert.equal(sheet.cells["2,2"], "=sum(1,2)");
  assert.equal(sheet.cells["3,2"], "=_xlfn.XLOOKUP(2,A1:A3,B1:B3)");
  assert.equal(sheet.cells["4,2"], "=_xlfn.CONCAT(\"a\",\"b\")");

  assert.equal(evaluatedCellText(sheet, 0, 2), "#NAME?");
  assert.equal(sheet.cells["0,2"], "=foo_bar(1)");
  assert.equal(evaluatedCellText(sheet, 1, 2), "#NAME?");
  assert.equal(sheet.cells["1,2"], "=FoO_BaR(2)");
  assert.equal(evaluatedCellText(sheet, 2, 2), "3");
  assert.equal(evaluatedCellText(sheet, 3, 2), "two");
  assert.equal(evaluatedCellText(sheet, 4, 2), "ab");

  for (const format of ["xlsx", "ods"] as const) {
    const bytes = exportStandardDocument(doc, format);
    const roundTrip = await importDocumentFile(`calc-roundtrip.${format}`, bytes);
    const roundTripSheet = roundTrip.calc!.sheet;

    assert.equal(roundTripSheet.cells["0,2"], "=foo_bar(1)", `${format} preserves unknown formula text`);
    assert.equal(
      roundTripSheet.cells["3,2"],
      "=_xlfn.XLOOKUP(2,A1:A3,B1:B3)",
      `${format} preserves prefixed function formula text`
    );
    assert.equal(evaluatedCellText(roundTripSheet, 0, 2), "#NAME?", `${format} unknown function evaluates to #NAME?`);
    assert.equal(evaluatedCellText(roundTripSheet, 3, 2), "two", `${format} XLOOKUP evaluates`);
  }
});

test("Calc enforces formula length and token limits with #VALUE!", () => {
  // Body length 8202 exceeds MAX_FORMULA_LENGTH = 8192.
  const oversized = '="' + "a".repeat(8200) + '"';
  assert.ok(oversized.length - 1 > 8192);
  const oversizedSheet = formulaSheet(oversized);
  assertFormulaError(oversizedSheet, FORMULA_ROW, FORMULA_COL, "#VALUE!");
  assert.equal(oversizedSheet.cells["0,4"], oversized, "oversized formula text is preserved");

  // Body length exactly 8192 is not over the limit.
  const atLimit = '="' + "a".repeat(8190) + '"';
  assert.equal(atLimit.length - 1, 8192);
  assert.equal(evalFormula(atLimit), "a".repeat(8190));

  // 1100 numbers + 1099 "+" operators = 2199 tokens, over MAX_FORMULA_TOKENS = 2048.
  const overToken = "=" + Array(1100).fill("1").join("+");
  assert.ok(overToken.length - 1 < 8192);
  assertFormulaError(formulaSheet(overToken), FORMULA_ROW, FORMULA_COL, "#VALUE!");

  const withinToken = "=" + Array(100).fill("1").join("+");
  assert.equal(evalFormula(withinToken), "100");
});

test("Calc enforces parser recursion depth for parentheses, unary signs and powers", () => {
  const deepParens = "=" + "(".repeat(200) + "1" + ")".repeat(200);
  assertFormulaError(formulaSheet(deepParens), FORMULA_ROW, FORMULA_COL, "#VALUE!");

  const deepUnary = "=" + "-".repeat(200) + "1";
  assertFormulaError(formulaSheet(deepUnary), FORMULA_ROW, FORMULA_COL, "#VALUE!");

  const deepPower = "=" + "2^".repeat(150) + "2";
  assertFormulaError(formulaSheet(deepPower), FORMULA_ROW, FORMULA_COL, "#VALUE!");

  assert.equal(evalFormula("=((1+2)*3)"), "9");
  assert.equal(evalFormula("=" + "(".repeat(10) + "1" + ")".repeat(10)), "1");
  assert.equal(evalFormula("=----1"), "1");
  assert.equal(evalFormula("=2^3"), "8");
  assert.equal(evalFormula("=2^2^2"), "16");
});

test("Calc enforces cell recursion depth and range expansion limits, and reports cycles", () => {
  // 79 chained cells (A1 -> A2 -> ... -> A79 -> A80) exceed MAX_CELL_RECURSION_DEPTH = 64.
  const chainCells: Record<string, string> = {};
  for (let row = 0; row < 79; row++) {
    chainCells[`${row},0`] = `=A${row + 2}`;
  }
  chainCells["79,0"] = "1";
  const chainSheet = calcSheet(chainCells, { rows: 100 });
  assertFormulaError(chainSheet, 0, 0, "#VALUE!");
  assert.equal(chainSheet.cells["0,0"], "=A2", "chain formula text is preserved");

  const shortChain = calcSheet({ "0,0": "=A2", "1,0": "1" });
  assert.equal(evaluatedCellText(shortChain, 0, 0), "1");

  // Circular references remain #CIRC!.
  const cycle = calcSheet({ "0,0": "=B1", "0,1": "=A1" });
  assertFormulaError(cycle, 0, 0, "#CIRC!");
  assertFormulaError(cycle, 0, 1, "#CIRC!");
  const threeCycle = calcSheet({ "0,0": "=B1", "0,1": "=C1", "0,2": "=A1" });
  assertFormulaError(threeCycle, 0, 0, "#CIRC!");

  // Clipped A1:ZZ1000 on a 1000x300 sheet expands 300000 cells > MAX_RANGE_CELLS = 100000.
  const huge = calcSheet(
    {
      "0,0": "1",
      "1,1": "2",
      "2,2": "3",
      "0,4": "=SUM(A1:ZZ1000)",
      "1,4": "=SUM(A1:C3)"
    },
    { rows: 1000, cols: 300 }
  );
  assertFormulaError(huge, 0, 4, "#VALUE!");
  assert.equal(evaluatedCellText(huge, 1, 4), "6");

  // A whole-column range on the default blank sheet clips to 50 rows and stays within the cap.
  const blankWholeColumn = calcSheet({ "0,4": "=SUM(A:A)" });
  assert.equal(evaluatedCellText(blankWholeColumn, 0, 4), "0");
});

test("Deterministic date and time functions evaluate from fixed arguments", () => {
  const cases: Array<[string, string]> = [
    ["=YEAR(DATE(2024,2,29))", "2024"],
    ["=MONTH(DATE(2024,2,29))", "2"],
    ["=DAY(DATE(2024,2,29))", "29"],
    ["=DAYS(DATE(2024,3,1),DATE(2024,2,28))", "2"],
    ["=DAYS(DATE(2024,1,1),DATE(2023,1,1))", "365"],
    ["=DATE(2024,1,1)-DATE(2023,12,31)", "1"],
    ["=YEAR(DATE(2024,13,1))", "2025"],
    ["=WEEKDAY(DATE(2024,2,29),2)", "4"],
    ["=TIME(6,0,0)", "0.25"],
    ["=TIME(12,0,0)", "0.5"]
  ];

  for (const [formula, expected] of cases) {
    assert.equal(evalFormula(formula), expected, formula);
  }
});
