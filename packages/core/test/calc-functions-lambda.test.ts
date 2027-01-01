/**
 * Lambda / LET / MAP / REDUCE / SCAN / BYROW / BYCOL / MAKEARRAY tests.
 * Covers lazy LAMBDA/LET evaluation, closures, higher-order array functions,
 * error propagation, aliases, case-insensitive names and resource limits.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CalcError,
  catalogCoverage,
  createDocData,
  evaluateCellValue,
  evaluatedCellText,
  getFunction,
  isFunctionImplemented,
  type CalcSheet
} from "../src/index.ts";

const FORMULA_ROW = 0;
const FORMULA_COL = 4; // E1

function calcSheet(formula: string, inputs: Record<string, string> = {}): CalcSheet {
  const doc = createDocData("calc", "Lambda");
  const sheet = doc.calc!.sheet;
  sheet.cells = { ...inputs, [`${FORMULA_ROW},${FORMULA_COL}`]: formula };
  return sheet;
}

function formulaText(formula: string, inputs: Record<string, string> = {}): string {
  return evaluatedCellText(calcSheet(formula, inputs), FORMULA_ROW, FORMULA_COL);
}

function assertFormula(formula: string, expected: string, inputs: Record<string, string> = {}): void {
  assert.equal(formulaText(formula, inputs), expected, formula);
}

function assertFormulaError(formula: string, code: string, inputs: Record<string, string> = {}): void {
  const sheet = calcSheet(formula, inputs);
  const value = evaluateCellValue(sheet, FORMULA_ROW, FORMULA_COL);
  assert.ok(value instanceof CalcError, `${formula}: expected CalcError ${code}, got ${String(value)}`);
  assert.equal(value.code, code, formula);
  assert.equal(evaluatedCellText(sheet, FORMULA_ROW, FORMULA_COL), code, formula);
  assert.notEqual(evaluatedCellText(sheet, FORMULA_ROW, FORMULA_COL), "#ERROR!");
}

test("LET binds values sequentially, case-insensitively and with semicolon separators", () => {
  assertFormula("=LET(x,5,x*2)", "10");
  assertFormula("=let(X, 5, x+1)", "6");
  assertFormula("=LET(x,1,y,x+1,y*2)", "4");
  assertFormula("=LET(x,2;y,3;x*y)", "6");
  assertFormula("=COM.MICROSOFT.LET(x,3,x+4)", "7");
  assertFormula("=LET(r,{1,2;3,4},SUM(r))", "10");
  assertFormula("=LET(a,2,LET(b,3,a*b))", "6");
  // Cell references bound in a LET keep range semantics.
  assertFormula("=LET(r,A1:A3,SUM(r))", "6", { "0,0": "1", "1,0": "2", "2,0": "3" });
});

test("LET validates bindings and only propagates errors from used names", () => {
  assertFormula("=LET(x,1/0,7)", "7");
  assertFormulaError("=LET(x,1/0,x)", "#DIV/0!");
  assertFormulaError("=LET(x,1)", "#VALUE!");
  assertFormulaError("=LET(x,1,x,2)", "#VALUE!");
  assertFormulaError("=LET()", "#VALUE!");
  assertFormulaError("=LET(1,2,3)", "#VALUE!");
  assertFormulaError("=LET(TRUE,1,2)", "#VALUE!");
  assertFormulaError("=LET(x,1,x,2,x)", "#VALUE!");
  const doc = createDocData("calc", "LET scope");
  doc.calc!.sheet.cells = { "0,0": "=LET(x,5,x)", "1,0": "=x" };
  assert.equal(evaluatedCellText(doc.calc!.sheet, 0, 0), "5");
  assert.equal(evaluatedCellText(doc.calc!.sheet, 1, 0), "#NAME?");
});

test("LAMBDA creates closures and supports immediate and named invocation", () => {
  assertFormula("=LAMBDA(x,x+1)(4)", "5");
  assertFormula("=COM.MICROSOFT.LAMBDA(x,x*3)(4)", "12");
  assertFormula("=LAMBDA(42)()", "42");
  assertFormula("=LAMBDA(x;x+1)(2)", "3");
  assertFormula("=LET(f,LAMBDA(x,x+1),f(4))", "5");
  assertFormula("=LET(f,LAMBDA(x,x*2),f(f(3)))", "12");
  assertFormula("=LET(n,4,LAMBDA(x,x+n))(3)", "7");
  assertFormula("=IF(TRUE,LAMBDA(x,x+1),0)(2)", "3");
  assertFormula("=LET(make,LAMBDA(n,LAMBDA(x,x+n)),add,LAMBDA(x,x+1),f,make(5),f(add(2)))", "8");
  assertFormula("=LET(make,LAMBDA(n,LAMBDA(x,x+n)),MAP({1,2,3},make(10)))", "11");
  // Recursive LET-bound lambda works within the depth limit.
  assertFormula("=LET(f,LAMBDA(x,IF(x<=1,1,x*f(x-1))),f(5))", "120");
});

test("LAMBDA rejects invalid parameters, arity and standalone display", () => {
  assertFormulaError("=LAMBDA()", "#VALUE!");
  assertFormulaError("=LAMBDA(1,x)", "#VALUE!");
  assertFormulaError("=LAMBDA(x,x,x+1)", "#VALUE!");
  assertFormulaError("=LAMBDA(TRUE,1)", "#VALUE!");
  assertFormulaError("=LAMBDA(x,x+1)(1,2)", "#VALUE!");
  assertFormulaError("=LAMBDA(x,x+1)()", "#VALUE!");
  assertFormulaError("=LAMBDA(x,x,x+1)(1)", "#VALUE!");
  assertFormulaError("=LET(f,LAMBDA(x,x),f(1,2))", "#VALUE!");
  assertFormulaError("=LAMBDA(x,x)", "#CALC!");
});

test("MAP applies a lambda over arrays element by element", () => {
  assertFormula("=SUM(MAP({1,2,3},LAMBDA(x,x*2)))", "12");
  assertFormula("=MAP({1,2,3},LAMBDA(x,x*2))", "2");
  assertFormula("=SUM(MAP({1,2;3,4},LAMBDA(x,x*x)))", "30");
  assertFormula("=SUM(MAP({1,2;3,4},{10,20;30,40},LAMBDA(a,b,a+b)))", "110");
  assertFormula("=MAP({1,2;3,4},{10,20},LAMBDA(a,b,a+b))", "11");
  assertFormula("=SUM(MAP({1,2;3,4},{10,20},LAMBDA(a,b,a+b)))", "#N/A");
  assertFormula("=MAP(5,LAMBDA(x,x+1))", "6");
  assertFormula("=SUM(MAP(A1:A3,LAMBDA(x,x*x)))", "14", { "0,0": "1", "1,0": "2", "2,0": "3" });
  assertFormula("=SUM(COM.MICROSOFT.MAP({1,2},LAMBDA(x,x+1)))", "5");
  assertFormulaError("=MAP({1},LAMBDA(x,y,x+y))", "#VALUE!");
  assertFormulaError("=MAP({1,2},5)", "#VALUE!");
});

test("REDUCE folds arrays with initial value, omitted initial and two-argument form", () => {
  assertFormula("=REDUCE(0,{1,2,3,4},LAMBDA(a,b,a+b))", "10");
  assertFormula("=REDUCE(1,{1,2,3,4},LAMBDA(a,b,a*b))", "24");
  assertFormula("=REDUCE(,{1,2,3},LAMBDA(a,b,a+b))", "6");
  assertFormula("=REDUCE({1,2,3},LAMBDA(a,b,a+b))", "6");
  assertFormula("=REDUCE({1,2,3,4},LAMBDA(a,b,a*b))", "24");
  assertFormula("=REDUCE(\"\",{\"a\",\"b\",\"c\"},LAMBDA(a,b,a&b))", "abc");
  assertFormula("=COM.MICROSOFT.REDUCE(0,{1,2,3},LAMBDA(a,b,a+b))", "6");
  assertFormulaError("=REDUCE(0,{1,2},LAMBDA(a,b,a/0))", "#DIV/0!");
  assertFormulaError("=REDUCE(0,{1,2},LAMBDA(a,a))", "#VALUE!");
  assertFormulaError("=REDUCE(0,{1,2})", "#VALUE!");
});

test("SCAN returns cumulative intermediate results", () => {
  assertFormula("=SCAN(0,{1,2,3},LAMBDA(a,b,a+b))", "1");
  assertFormula("=SUM(SCAN(0,{1,2,3},LAMBDA(a,b,a+b)))", "10");
  assertFormula("=SUM(SCAN({1,2,3},LAMBDA(a,b,a+b)))", "10");
  assertFormula("=SUM(SCAN({1,2,3},LAMBDA(a,b,a+1)))", "6");
  assertFormula("=SCAN({5},LAMBDA(a,b,a+1))", "5");
  assertFormula("=SCAN(10,{1,2},LAMBDA(a,b,a-b))", "9");
  assertFormula("=SUM(SCAN(10,{1,2},LAMBDA(a,b,a-b)))", "16");
  assertFormula("=SUM(COM.MICROSOFT.SCAN(0,{1,2},LAMBDA(a,b,a+b)))", "4");
  assertFormulaError("=SCAN(0,{1,2},LAMBDA(a,a))", "#VALUE!");
  assertFormulaError("=SCAN(0,{1,2},LAMBDA(a,b,a/0))", "#DIV/0!");
});

test("BYROW and BYCOL pass row/column vectors to the lambda", () => {
  assertFormula("=BYROW({1,2;3,4},LAMBDA(r,SUM(r)))", "3");
  assertFormula("=SUM(BYROW({1,2;3,4},LAMBDA(r,SUM(r))))", "10");
  assertFormula("=SUM(BYROW({1,2;3,4},LAMBDA(r,MAX(r))))", "6");
  assertFormula("=BYCOL({1,2;3,4},LAMBDA(c,SUM(c)))", "4");
  assertFormula("=SUM(BYCOL({1,2;3,4},LAMBDA(c,SUM(c))))", "10");
  assertFormula("=SUM(BYCOL({1,2;3,4},LAMBDA(c,MAX(c))))", "7");
  assertFormula("=SUM(COM.MICROSOFT.BYROW({1,2;3,4},LAMBDA(r,SUM(r))))", "10");
  assertFormula("=SUM(COM.MICROSOFT.BYCOL({1,2;3,4},LAMBDA(c,SUM(c))))", "10");
  assertFormulaError("=BYROW({1,2;3,4},LAMBDA(r,c,1))", "#VALUE!");
  assertFormulaError("=BYCOL({1,2;3,4},LAMBDA(c,1/0))", "#DIV/0!");
});

test("MAKEARRAY builds a matrix from row and column indices", () => {
  assertFormula("=MAKEARRAY(2,3,LAMBDA(r,c,r*10+c))", "11");
  assertFormula("=SUM(MAKEARRAY(2,3,LAMBDA(r,c,r*10+c)))", "102");
  assertFormula("=MAKEARRAY(1,1,LAMBDA(r,c,r*c))", "1");
  assertFormula("=SUM(MAKEARRAY(2,2,LAMBDA(r,c,IF(r=c,1,0))))", "2");
  assertFormula("=SUM(COM.MICROSOFT.MAKEARRAY(2,2,LAMBDA(r,c,r+c)))", "12");
  assertFormulaError("=MAKEARRAY(0,2,LAMBDA(r,c,1))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(-1,2,LAMBDA(r,c,1))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(\"a\",2,LAMBDA(r,c,1))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(2,2,LAMBDA(r,1))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(2,2,5)", "#VALUE!");
  assertFormulaError("=MAKEARRAY(2,2,LAMBDA(r,c,1/0))", "#DIV/0!");
});

test("lambda functions propagate errors through nested calls", () => {
  assertFormula("=SUM(MAP({1,2},LAMBDA(x,IFERROR(x/0,-1))))", "-2");
  assertFormulaError("=MAP({1,2},LAMBDA(x,x/0))", "#DIV/0!");
  assertFormulaError("=SUM(MAP({1,2},LAMBDA(x,x/0)))", "#DIV/0!");
  assertFormulaError("=LET(f,LAMBDA(x,x/0),f(1))", "#DIV/0!");
  assertFormulaError("=LAMBDA(x,x+1)+1", "#VALUE!");
  // A closure passed to a non-lambda-aware function is a safe error, never "[object Object]".
  assertFormulaError("=CONCAT(LAMBDA(x,x))", "#VALUE!");
  assertFormulaError("=LEN(LAMBDA(x,x))", "#VALUE!");
  assertFormulaError("=SUM(LAMBDA(x,x))", "#VALUE!");
  // IF/IFERROR still pass a closure result through so it can be invoked.
  assertFormula("=IF(TRUE,LAMBDA(x,x+1),0)(2)", "3");
  assertFormula("=IFERROR(LAMBDA(x,x+1),0)(2)", "3");
  assertFormulaError("=LET(x,1,UNKNOWN(x))", "#NAME?");
  const doc = createDocData("calc", "Unknown");
  doc.calc!.sheet.cells = { "0,0": "=FOOBAR(LAMBDA(x,x))" };
  assert.equal(evaluatedCellText(doc.calc!.sheet, 0, 0), "#NAME?");
  assert.equal(doc.calc!.sheet.cells["0,0"], "=FOOBAR(LAMBDA(x,x))");
});

test("lambda functions enforce recursion, parameter and array-size limits", () => {
  assertFormulaError("=LET(f,LAMBDA(x,IF(x=0,0,f(x-1))),f(1000))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(1000,101,LAMBDA(r,c,1))", "#VALUE!");
  assertFormulaError("=MAKEARRAY(100001,1,LAMBDA(r,c,1))", "#VALUE!");
  const names = Array.from({ length: 256 }, (_, i) => {
    const first = String.fromCharCode(97 + Math.floor(i / 26));
    const second = String.fromCharCode(97 + (i % 26));
    return `${first}${second}`;
  });
  assertFormulaError(`=LAMBDA(${names.join(",")},1)()`, "#VALUE!");
});

test("lambda implementation registers all eight names and aliases", () => {
  const names = ["LAMBDA", "LET", "MAP", "REDUCE", "SCAN", "BYROW", "BYCOL", "MAKEARRAY"];
  for (const name of names) {
    assert.equal(isFunctionImplemented(name), true, name);
    assert.ok(getFunction(name), name);
    assert.equal(isFunctionImplemented(`COM.MICROSOFT.${name}`), true, name);
  }
  const coverage = catalogCoverage();
  for (const name of names) {
    assert.ok(!coverage.missing.includes(name), `${name} should not be missing`);
  }
});
