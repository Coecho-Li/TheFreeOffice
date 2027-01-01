/**
 * Tests for extra Calc functions BAHTTEXT, COLOR, FILTERXML, WEBSERVICE,
 * MULTIRANGE, MVALUE, STYLE, DDE and GETPIVOTDATA.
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
  type EvalValue,
  type RangeValue,
  type Scalar
} from "../src/calc-functions/index.ts";

function calcDoc(cells: Record<string, string>, title = "Extra functions"): DocData {
  const doc = createDocData("calc", title);
  doc.calc!.sheet.cells = { ...cells };
  return doc;
}

function errorCode(result: EvalValue, label = "result"): string {
  if (!(result instanceof CalcError)) {
    assert.fail(`${label}: expected CalcError, got ${String(result)}`);
  }
  return result.code;
}

function numberResult(result: EvalValue, label: string): number {
  assert.equal(typeof result, "number", `${label}: expected number, got ${String(result)}`);
  return result as number;
}

function stringResult(result: EvalValue, label: string): string {
  assert.equal(typeof result, "string", `${label}: expected string, got ${String(result)}`);
  return result as string;
}

function rangeResult(result: EvalValue, label: string): RangeValue {
  if (result instanceof CalcError || typeof result !== "object" || result === null || !("kind" in result) || result.kind !== "range") {
    assert.fail(`${label}: expected range, got ${String(result)}`);
  }
  return result as RangeValue;
}

function refRange(values: Scalar[], rows: number, cols: number, isRef = true): RangeValue {
  return { kind: "range", values, rows, cols, isRef };
}

test("BAHTTEXT converts positive, negative, zero and decimal amounts", () => {
  const cases: Array<[number, string]> = [
    [0, "ศูนย์บาทถ้วน"],
    [1, "หนึ่งบาทถ้วน"],
    [2.5, "สองบาทห้าสิบสตางค์"],
    [-1, "ลบหนึ่งบาทถ้วน"],
    [123.45, "หนึ่งร้อยยี่สิบสามบาทสี่สิบห้าสตางค์"],
    [0.25, "ยี่สิบห้าสตางค์"],
    [1.999, "สองบาทถ้วน"]
  ];
  for (const [value, expected] of cases) {
    assert.equal(
      stringResult(callFunction("BAHTTEXT", [value]), `BAHTTEXT(${value})`),
      expected,
      `BAHTTEXT(${value})`
    );
  }
});

test("BAHTTEXT propagates errors and rejects invalid input", () => {
  assert.equal(errorCode(callFunction("BAHTTEXT", [new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("BAHTTEXT", [new CalcError("#DIV/0!")])), "#DIV/0!");
  assert.equal(errorCode(callFunction("BAHTTEXT", ["abc"])), "#VALUE!");
  assert.equal(errorCode(callFunction("BAHTTEXT", [Infinity])), "#NUM!");
  assert.equal(errorCode(callFunction("BAHTTEXT", [])), "#VALUE!");
  assert.equal(errorCode(callFunction("BAHTTEXT", [1, 2])), "#VALUE!");
});

test("COLOR packs ARGB channels with floor and validates 0..255 bounds", () => {
  // Three arguments default alpha to 0.
  assert.equal(numberResult(callFunction("COLOR", [255, 0, 128]), "COLOR(255,0,128)"), 16711808);
  assert.equal(numberResult(callFunction("COLOR", [0, 0, 0]), "COLOR(0,0,0)"), 0);
  assert.equal(numberResult(callFunction("COLOR", [255, 255, 255]), "COLOR(255,255,255)"), 16777215);

  // Four arguments include alpha as the most significant byte.
  assert.equal(numberResult(callFunction("COLOR", [255, 0, 128, 255]), "COLOR 4-arg"), 4294901888);
  assert.equal(numberResult(callFunction("COLOR", [255, 255, 255, 255]), "COLOR max"), 4294967295);
  assert.equal(numberResult(callFunction("COLOR", [0, 0, 0, 0]), "COLOR min"), 0);

  // Fractional channels are floored (not rounded half up).
  assert.equal(numberResult(callFunction("COLOR", [10.9, 20.9, 30.9]), "COLOR floor"), 660510);
  assert.equal(numberResult(callFunction("COLOR", [255.9, 0, 0]), "COLOR floor max"), 16711680);
  assert.equal(numberResult(callFunction("COLOR", [0, 0, 0, 1.9]), "COLOR alpha floor"), 16777216);
});

test("COLOR rejects out-of-range channels and propagates errors", () => {
  assert.equal(errorCode(callFunction("COLOR", [256, 0, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [-1, 0, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [0, 256, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, 256])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, 256, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, 0, 256])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, 0, -1])), "#VALUE!");

  assert.equal(errorCode(callFunction("COLOR", [new CalcError("#DIV/0!"), 0, 0])), "#DIV/0!");
  assert.equal(errorCode(callFunction("COLOR", [0, new CalcError("#N/A"), 0])), "#N/A");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, new CalcError("#NUM!")])), "#NUM!");
  assert.equal(errorCode(callFunction("COLOR", [0, 0, 0, new CalcError("#REF!")])), "#REF!");
  assert.equal(errorCode(callFunction("COLOR", ["red", 0, 0])), "#VALUE!");

  assert.equal(errorCode(callFunction("COLOR", [1, 2])), "#VALUE!");
  assert.equal(errorCode(callFunction("COLOR", [1, 2, 3, 4, 5])), "#VALUE!");
});

test("FILTERXML evaluates simple XML with XPath and returns matching text", () => {
  const xml = '<root><item a="1">first</item><item a="2">second</item></root>';
  assert.equal(stringResult(callFunction("FILTERXML", [xml, "/root/item"]), "/root/item"), "first");
  assert.equal(stringResult(callFunction("FILTERXML", [xml, '//item[@a="2"]']), "attribute predicate"), "second");
  assert.equal(stringResult(callFunction("FILTERXML", [xml, "/root/item[2]"]), "position predicate"), "second");
  assert.equal(numberResult(callFunction("FILTERXML", [xml, "count(//item)"]), "count(//item)"), 2);
});

test("FILTERXML reports #N/A for missing matches and #VALUE! for invalid XML or XPath", () => {
  const xml = '<root><item a="1">first</item><item a="2">second</item></root>';
  assert.equal(errorCode(callFunction("FILTERXML", [xml, "/root/missing"])), "#N/A");
  assert.equal(errorCode(callFunction("FILTERXML", [xml, '//item[@a="3"]'])), "#N/A");

  assert.equal(errorCode(callFunction("FILTERXML", ["<root><item></root>", "/root"])), "#VALUE!");
  assert.equal(errorCode(callFunction("FILTERXML", ["", "/root"])), "#VALUE!");
  assert.equal(errorCode(callFunction("FILTERXML", ["<root a=1/>", "/root"])), "#VALUE!");
  assert.equal(errorCode(callFunction("FILTERXML", [xml, "//item["])), "#VALUE!");
  assert.equal(errorCode(callFunction("FILTERXML", [xml, ""])), "#VALUE!");

  assert.equal(errorCode(callFunction("FILTERXML", [new CalcError("#N/A"), "/root"])), "#N/A");
  assert.equal(errorCode(callFunction("FILTERXML", [xml, new CalcError("#DIV/0!")])), "#DIV/0!");
  assert.equal(errorCode(callFunction("FILTERXML", [xml])), "#VALUE!");
  assert.equal(errorCode(callFunction("FILTERXML", [xml, "/root", "extra"])), "#VALUE!");
});

test("WEBSERVICE rejects empty or non-http(s) URLs and propagates errors", () => {
  for (const url of ["", "   ", "ftp://example.com", "file:///etc/passwd", "example.com", "mailto:a@b.c"]) {
    assert.equal(errorCode(callFunction("WEBSERVICE", [url]), `WEBSERVICE(${JSON.stringify(url)})`), "#VALUE!");
  }
  // Network access is disabled in the headless evaluator, so http(s) also yields #VALUE!.
  assert.equal(errorCode(callFunction("WEBSERVICE", ["http://example.com"])), "#VALUE!");
  assert.equal(errorCode(callFunction("WEBSERVICE", ["https://example.com"])), "#VALUE!");

  assert.equal(errorCode(callFunction("WEBSERVICE", [new CalcError("#REF!")])), "#REF!");
  assert.equal(errorCode(callFunction("WEBSERVICE", [new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("WEBSERVICE", [123])), "#VALUE!");
  assert.equal(errorCode(callFunction("WEBSERVICE", [])), "#VALUE!");
  assert.equal(errorCode(callFunction("WEBSERVICE", ["https://a", "https://b"])), "#VALUE!");
});

test("MULTIRANGE combines areas and AREAS counts component areas", () => {
  const r1 = refRange([1, 2], 2, 1);
  const r2 = refRange([3, 4], 1, 2);
  const multi = rangeResult(callFunction("MULTIRANGE", [r1, r2]), "MULTIRANGE(r1,r2)");

  assert.equal(multi.rows, 3);
  assert.equal(multi.cols, 2);
  assert.deepEqual(multi.values, [1, "", 2, "", 3, 4]);
  assert.equal(multi.isRef, true);
  assert.equal(multi.areas?.length, 2);
  assert.equal(numberResult(callFunction("AREAS", [multi]), "AREAS(multi)"), 2);

  const single = rangeResult(callFunction("MULTIRANGE", [r1]), "MULTIRANGE(r1)");
  assert.equal(numberResult(callFunction("AREAS", [single]), "AREAS(single)"), 1);

  // Flattening an existing multirange keeps its component areas.
  const nested = rangeResult(callFunction("MULTIRANGE", [multi]), "MULTIRANGE(multi)");
  assert.equal(nested.areas?.length, 2);
  assert.equal(numberResult(callFunction("AREAS", [nested]), "AREAS(nested)"), 2);
});

test("MULTIRANGE rejects non-ranges and propagates errors", () => {
  const r1 = refRange([1, 2], 2, 1);
  assert.equal(errorCode(callFunction("MULTIRANGE", [1])), "#VALUE!");
  assert.equal(errorCode(callFunction("MULTIRANGE", [r1, "text"])), "#VALUE!");
  assert.equal(errorCode(callFunction("MULTIRANGE", [r1, new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("MULTIRANGE", [])), "#VALUE!");

  assert.equal(errorCode(callFunction("AREAS", [1])), "#VALUE!");
  assert.equal(errorCode(callFunction("AREAS", [refRange([1], 1, 1, false)]), "AREAS non-ref"), "#VALUE!");
  assert.equal(errorCode(callFunction("AREAS", [])), "#VALUE!");
});

test("MVALUE reads matrix cells with 0-based row and column indexes", () => {
  const matrix = refRange([1, 2, 3, 4, 5, 6], 2, 3, false);
  assert.equal(numberResult(callFunction("MVALUE", [matrix, 0, 0]), "MVALUE(0,0)"), 1);
  assert.equal(numberResult(callFunction("MVALUE", [matrix, 0, 2]), "MVALUE(0,2)"), 3);
  assert.equal(numberResult(callFunction("MVALUE", [matrix, 1, 1]), "MVALUE(1,1)"), 5);
  // Row and column indexes are truncated toward zero.
  assert.equal(numberResult(callFunction("MVALUE", [matrix, 1.9, 2.9]), "MVALUE(1.9,2.9)"), 6);
});

test("MVALUE rejects out-of-bounds indexes and propagates errors", () => {
  const matrix = refRange([1, 2, 3, 4, 5, 6], 2, 3, false);
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 2, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 0, 3])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, -1, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 0, -1])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", [1, 0, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", ["matrix", 0, 0])), "#VALUE!");

  assert.equal(errorCode(callFunction("MVALUE", [matrix, new CalcError("#N/A"), 0])), "#N/A");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 0, new CalcError("#DIV/0!")])), "#DIV/0!");
  const errorMatrix = refRange([new CalcError("#DIV/0!"), 2], 1, 2, false);
  assert.equal(errorCode(callFunction("MVALUE", [errorMatrix, 0, 0])), "#DIV/0!");
  assert.equal(errorCode(callFunction("MVALUE", [new CalcError("#N/A"), 0, 0])), "#N/A");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("MVALUE", [matrix, 0, 0, 0])), "#VALUE!");
});

test("STYLE returns 0 and validates optional arguments and errors", () => {
  assert.equal(numberResult(callFunction("STYLE", ["Heading"]), "STYLE 1 arg"), 0);
  assert.equal(numberResult(callFunction("STYLE", ["Heading", 1, "Other"]), "STYLE 3 args"), 0);
  assert.equal(numberResult(callFunction("ORG.OPENOFFICE.STYLE", ["Heading"]), "STYLE alias"), 0);

  assert.equal(errorCode(callFunction("STYLE", [new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("STYLE", ["Heading", new CalcError("#REF!")])), "#REF!");
  assert.equal(errorCode(callFunction("STYLE", ["Heading", "not-a-number"])), "#VALUE!");
  assert.equal(errorCode(callFunction("STYLE", ["Heading", 1, new CalcError("#DIV/0!")])), "#DIV/0!");

  assert.equal(errorCode(callFunction("STYLE", [])), "#VALUE!");
  assert.equal(errorCode(callFunction("STYLE", ["Heading", 1, "Other", "extra"])), "#VALUE!");
});

test("DDE validates mode range and propagates argument errors", () => {
  // Headless evaluation has no link manager, so valid requests still yield #VALUE!.
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item"])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", 255])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", 2.9])), "#VALUE!");

  // Mode outside 0..255 is rejected as #VALUE!.
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", -1])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", 256])), "#VALUE!");

  // Errors propagate once the mode check has passed.
  assert.equal(errorCode(callFunction("DDE", [new CalcError("#DIV/0!"), "topic", "item"])), "#DIV/0!");
  assert.equal(errorCode(callFunction("DDE", ["app", new CalcError("#N/A"), "item"])), "#N/A");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", new CalcError("#REF!")])), "#REF!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("DDE", [new CalcError("#DIV/0!"), "topic", "item", 300])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", [new CalcError("#DIV/0!"), "topic", "item", 1])), "#DIV/0!");

  assert.equal(errorCode(callFunction("DDE", ["app", "topic"])), "#VALUE!");
  assert.equal(errorCode(callFunction("DDE", ["app", "topic", "item", 1, "extra"])), "#VALUE!");
});

test("GETPIVOTDATA enforces even argument pairs and propagates errors", () => {
  // Fewer than two arguments or an odd argument count yields #REF!.
  assert.equal(errorCode(callFunction("GETPIVOTDATA", [])), "#REF!");
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales"])), "#REF!");
  // Odd argument counts and missing pivot model yield #REF!.
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales", "Pivot", "Month"])), "#REF!");
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales", "Pivot", "Month", "Jan", "Extra"])), "#REF!");
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales", "Pivot"])), "#REF!");
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales", "Pivot", "Month", "Jan"])), "#REF!");

  // Error arguments propagate when the argument count is even.
  assert.equal(errorCode(callFunction("GETPIVOTDATA", ["Sales", new CalcError("#N/A")])), "#N/A");
  assert.equal(errorCode(callFunction("GETPIVOTDATA", [new CalcError("#DIV/0!"), "Pivot"])), "#DIV/0!");
  assert.equal(
    errorCode(callFunction("GETPIVOTDATA", ["Sales", "Pivot", "Month", new CalcError("#REF!")])),
    "#REF!"
  );
  // Odd argument count is rejected before scanning for error values.
  assert.equal(
    errorCode(callFunction("GETPIVOTDATA", [new CalcError("#DIV/0!"), "Pivot", "Month"])),
    "#REF!"
  );
});

test("extra Calc functions evaluate in cell formulas and preserve unknown functions", () => {
  const doc = calcDoc({
    "0,0": "=COLOR(255,0,128)",
    "1,0": "=COLOR(255,0,128,255)",
    "2,0": "=BAHTTEXT(1)",
    "3,0": '=STYLE("Heading")',
    "4,0": "=AREAS(MULTIRANGE(A1:A2,C1:C2))",
    "5,0":
      '=FILTERXML("<root><item a=""1"">one</item><item a=""2"">two</item></root>","//item[@a=""2""]")',
    "6,0": "=MVALUE({1,2;3,4},1,1)",
    "7,0": '=WEBSERVICE("ftp://example.com")',
    "8,0": '=DDE("app","topic","item",999)',
    "9,0": '=GETPIVOTDATA("Sales","Pivot")',
    "10,0": "=NO_SUCH_FUNC(1)",
    "11,0": "=ORG.LIBREOFFICE.COLOR(255,0,128)",
    "12,0": "=COLOR(256,0,0)",
    "13,0": "=BAHTTEXT(1/0)"
  });
  const sheet = doc.calc!.sheet;
  const expected = [
    "16711808",
    "4294901888",
    "หนึ่งบาทถ้วน",
    "0",
    "2",
    "two",
    "4",
    "#VALUE!",
    "#VALUE!",
    "#REF!",
    "#NAME?",
    "16711808",
    "#VALUE!",
    "#DIV/0!"
  ];
  expected.forEach((value, row) => {
    assert.equal(evaluatedCellText(sheet, row, 0), value, `row ${row} formula ${sheet.cells[`${row},0`]}`);
  });
  assert.equal(sheet.cells["10,0"], "=NO_SUCH_FUNC(1)", "unknown function formula text is preserved");
});
