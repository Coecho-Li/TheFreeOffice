/**
 * Tests for the odd-coupon financial add-in functions ODDFPRICE, ODDFYIELD,
 * ODDLPRICE and ODDLYIELD.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createDocData,
  evaluateCellValue
} from "../src/index.ts";
import {
  CalcError,
  callFunction,
  catalogCoverage,
  getFunction,
  isFunctionImplemented,
  resolveFunctionName,
  serialFromYMD,
  type EvalValue
} from "../src/calc-functions/index.ts";

const D = (year: number, month: number, day: number): number => serialFromYMD(year, month, day);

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

function assertClose(result: EvalValue, expected: number, tolerance: number, label: string): number {
  const value = numberResult(result, label);
  assert.ok(
    Math.abs(value - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${value}`
  );
  return value;
}

const ODDL_BASE = [D(2008, 2, 7), D(2008, 6, 15), D(2007, 10, 15), 0.0375] as const;
const ODDF_BASE = [
  D(2008, 11, 11),
  D(2021, 3, 1),
  D(2008, 10, 15),
  D(2009, 3, 1),
  0.0785
] as const;

test("ODDLPRICE and ODDLYIELD match the standard odd-last coupon examples", () => {
  const price = assertClose(
    callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2, 0]),
    99.87828601472134,
    1e-9,
    "ODDLPRICE basis 0"
  );
  assertClose(
    callFunction("ODDLYIELD", [...ODDL_BASE, price, 100, 2, 0]),
    0.0405,
    1e-9,
    "ODDLYIELD round-trip"
  );
  assertClose(
    callFunction("ODDLYIELD", [...ODDL_BASE, 99.8783, 100, 2, 0]),
    0.040499605126298674,
    1e-9,
    "ODDLYIELD published price"
  );

  // Basis is optional and defaults to 0 (US 30/360).
  assertClose(
    callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2]),
    99.87828601472134,
    1e-9,
    "ODDLPRICE default basis"
  );
  assertClose(
    callFunction("ODDLYIELD", [...ODDL_BASE, 99.8783, 100, 2]),
    0.040499605126298674,
    1e-9,
    "ODDLYIELD default basis"
  );

  // All five day-count bases are supported and produce plausible prices.
  const pricesByBasis = [0, 1, 2, 3, 4].map((basis) =>
    numberResult(
      callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2, basis]),
      `ODDLPRICE basis ${basis}`
    )
  );
  for (const [basis, value] of pricesByBasis.entries()) {
    assert.ok(Number.isFinite(value), `basis ${basis}: expected finite price`);
    assert.ok(value > 90 && value < 110, `basis ${basis}: unexpected price ${value}`);
  }
  assertClose(callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2, 0]), pricesByBasis[4]!, 1e-12, "basis 4 equals 30/360 for this schedule");

  // Frequencies 1, 2 and 4 are accepted; date text is converted to serials.
  for (const frequency of [1, 2, 4]) {
    assertClose(
      callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, frequency, 0]),
      99.87828601472134,
      1e-9,
      `ODDLPRICE frequency ${frequency}`
    );
  }
  assertClose(
    callFunction("ODDLPRICE", ["2008-02-07", "2008-06-15", "2007-10-15", 0.0375, 0.0405, 100, 2, 0]),
    99.87828601472134,
    1e-9,
    "ODDLPRICE text dates"
  );
});

test("ODDFPRICE and ODDFYIELD match short and long odd-first coupon examples", () => {
  const shortPrice = assertClose(
    callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2, 1]),
    113.59771747407882,
    1e-8,
    "ODDFPRICE short first coupon"
  );
  assertClose(
    callFunction("ODDFYIELD", [...ODDF_BASE, shortPrice, 100, 2, 1]),
    0.0625,
    1e-9,
    "ODDFYIELD short round-trip"
  );
  assertClose(
    callFunction("ODDFYIELD", [...ODDF_BASE, 113.5977, 100, 2, 1]),
    0.06250001891430657,
    1e-8,
    "ODDFYIELD published price"
  );
  assertClose(
    callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2]),
    113.59920582823825,
    1e-8,
    "ODDFPRICE default basis"
  );
  assertClose(
    callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2, 0]),
    113.59920582823825,
    1e-8,
    "ODDFPRICE explicit basis 0"
  );

  // Long odd first coupon: issue is more than one regular coupon period
  // before first_coupon.
  const longFirst = [
    D(2008, 11, 11),
    D(2021, 3, 1),
    D(2007, 6, 15),
    D(2009, 3, 1),
    0.0785
  ] as const;
  const longPrice = assertClose(
    callFunction("ODDFPRICE", [...longFirst, 0.0625, 100, 2, 1]),
    113.40377439599648,
    1e-8,
    "ODDFPRICE long first coupon"
  );
  assertClose(
    callFunction("ODDFYIELD", [...longFirst, longPrice, 100, 2, 1]),
    0.0625,
    1e-9,
    "ODDFYIELD long first round-trip"
  );

  // All five bases produce finite prices for the short odd-first schedule.
  for (const basis of [0, 1, 2, 3, 4]) {
    const value = numberResult(
      callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2, basis]),
      `ODDFPRICE basis ${basis}`
    );
    assert.ok(Number.isFinite(value) && value > 100 && value < 130, `ODDFPRICE basis ${basis}: ${value}`);
  }

  // A zero coupon rate leaves only the discounted redemption.
  assertClose(
    callFunction("ODDFPRICE", [D(2008, 11, 11), D(2021, 3, 1), D(2008, 10, 15), D(2009, 3, 1), 0, 0.0625, 100, 2, 1]),
    46.896796581656126,
    1e-8,
    "ODDFPRICE zero rate"
  );
  assertClose(
    callFunction("ODDFYIELD", [D(2008, 11, 11), D(2021, 3, 1), D(2008, 10, 15), D(2009, 3, 1), 0, 100, 100, 2, 1]),
    0,
    1e-9,
    "ODDFYIELD zero rate par bond"
  );
});

test("odd-last functions reject invalid frequencies, bases, dates and values", () => {
  const lprice = (overrides: { [index: number]: unknown }): EvalValue => {
    const args: EvalValue[] = [...ODDL_BASE, 0.0405, 100, 2, 0];
    for (const [index, value] of Object.entries(overrides)) args[Number(index)] = value as EvalValue;
    return callFunction("ODDLPRICE", args);
  };
  const lyield = (overrides: { [index: number]: unknown }): EvalValue => {
    const args: EvalValue[] = [...ODDL_BASE, 99.8783, 100, 2, 0];
    for (const [index, value] of Object.entries(overrides)) args[Number(index)] = value as EvalValue;
    return callFunction("ODDLYIELD", args);
  };

  for (const fn of [lprice, lyield]) {
    assert.equal(errorCode(fn({ 6: 0 }), "frequency 0"), "#NUM!");
    assert.equal(errorCode(fn({ 6: 3 }), "frequency 3"), "#NUM!");
    assert.equal(errorCode(fn({ 6: 6 }), "frequency 6"), "#NUM!");
    assert.equal(errorCode(fn({ 7: -1 }), "basis -1"), "#NUM!");
    assert.equal(errorCode(fn({ 7: 5 }), "basis 5"), "#NUM!");
    assert.equal(errorCode(fn({ 1: ODDL_BASE[0] }), "settlement equals maturity"), "#NUM!");
    assert.equal(errorCode(fn({ 1: D(2008, 2, 1) }), "maturity before settlement"), "#NUM!");
    assert.equal(errorCode(fn({ 2: ODDL_BASE[0] }), "settlement equals last interest"), "#NUM!");
    assert.equal(errorCode(fn({ 2: D(2008, 3, 1) }), "last interest after settlement"), "#NUM!");
    assert.equal(errorCode(fn({ 3: 0 }), "zero rate"), "#NUM!");
    assert.equal(errorCode(fn({ 3: -0.01 }), "negative rate"), "#NUM!");
    assert.equal(errorCode(fn({ 5: 0 }), "zero redemption"), "#NUM!");
    assert.equal(errorCode(fn({ 5: -100 }), "negative redemption"), "#NUM!");
    assert.equal(errorCode(fn({ 0: "not-a-date" }), "bad settlement text"), "#VALUE!");
    assert.equal(errorCode(fn({ 3: "rate" }), "bad rate text"), "#VALUE!");
  }

  assert.equal(errorCode(lprice({ 4: -0.01 }), "negative yield"), "#NUM!");
  assert.equal(errorCode(lyield({ 4: 0 }), "zero price"), "#NUM!");
  assert.equal(errorCode(lyield({ 4: -99 }), "negative price"), "#NUM!");

  // Argument count is 7..8 (basis optional).
  assertClose(
    callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2]),
    99.87828601472134,
    1e-9,
    "ODDLPRICE 7 arguments"
  );
  assertClose(
    callFunction("ODDLYIELD", [...ODDL_BASE, 99.8783, 100, 2]),
    0.040499605126298674,
    1e-9,
    "ODDLYIELD 7 arguments"
  );
  assert.equal(errorCode(callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDLPRICE", [...ODDL_BASE, 0.0405, 100, 2, 0, 1])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDLYIELD", [...ODDL_BASE, 99.8783, 100])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDLYIELD", [...ODDL_BASE, 99.8783, 100, 2, 0, 1])), "#VALUE!");
});

test("odd-first functions reject invalid frequencies, bases, dates and values", () => {
  const fprice = (overrides: { [index: number]: unknown }): EvalValue => {
    const args: EvalValue[] = [...ODDF_BASE, 0.0625, 100, 2, 1];
    for (const [index, value] of Object.entries(overrides)) args[Number(index)] = value as EvalValue;
    return callFunction("ODDFPRICE", args);
  };
  const fyield = (overrides: { [index: number]: unknown }): EvalValue => {
    const args: EvalValue[] = [...ODDF_BASE, 113.5977, 100, 2, 1];
    for (const [index, value] of Object.entries(overrides)) args[Number(index)] = value as EvalValue;
    return callFunction("ODDFYIELD", args);
  };

  for (const fn of [fprice, fyield]) {
    assert.equal(errorCode(fn({ 7: 0 }), "frequency 0"), "#NUM!");
    assert.equal(errorCode(fn({ 7: 3 }), "frequency 3"), "#NUM!");
    assert.equal(errorCode(fn({ 7: 5 }), "frequency 5"), "#NUM!");
    assert.equal(errorCode(fn({ 8: -1 }), "basis -1"), "#NUM!");
    assert.equal(errorCode(fn({ 8: 5 }), "basis 5"), "#NUM!");
    assert.equal(errorCode(fn({ 1: ODDF_BASE[3] }), "maturity equals first coupon"), "#NUM!");
    assert.equal(errorCode(fn({ 1: D(2009, 1, 1) }), "maturity before first coupon"), "#NUM!");
    assert.equal(errorCode(fn({ 3: ODDF_BASE[0] }), "first coupon equals settlement"), "#NUM!");
    assert.equal(errorCode(fn({ 3: D(2008, 10, 20) }), "first coupon before settlement"), "#NUM!");
    assert.equal(errorCode(fn({ 0: ODDF_BASE[2] }), "settlement equals issue"), "#NUM!");
    assert.equal(errorCode(fn({ 0: D(2008, 10, 1) }), "settlement before issue"), "#NUM!");
    assert.equal(errorCode(fn({ 4: -0.01 }), "negative rate"), "#NUM!");
    assert.equal(errorCode(fn({ 6: 0 }), "zero redemption"), "#NUM!");
    assert.equal(errorCode(fn({ 6: -100 }), "negative redemption"), "#NUM!");
    assert.equal(errorCode(fn({ 2: "not-a-date" }), "bad issue text"), "#VALUE!");
    assert.equal(errorCode(fn({ 4: "rate" }), "bad rate text"), "#VALUE!");
  }

  assert.equal(errorCode(fprice({ 5: -0.01 }), "negative yield"), "#NUM!");
  assert.equal(errorCode(fyield({ 5: 0 }), "zero price"), "#NUM!");
  assert.equal(errorCode(fyield({ 5: -10 }), "negative price"), "#NUM!");

  // Argument count is 8..9 (basis optional).
  assertClose(
    callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2]),
    113.59920582823825,
    1e-8,
    "ODDFPRICE 8 arguments"
  );
  assertClose(
    callFunction("ODDFYIELD", [...ODDF_BASE, 113.5977, 100, 2]),
    0.06250001891430657,
    1e-8,
    "ODDFYIELD 8 arguments"
  );
  assert.equal(errorCode(callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDFPRICE", [...ODDF_BASE, 0.0625, 100, 2, 1, 0])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDFYIELD", [...ODDF_BASE, 113.5977, 100])), "#VALUE!");
  assert.equal(errorCode(callFunction("ODDFYIELD", [...ODDF_BASE, 113.5977, 100, 2, 1, 0])), "#VALUE!");
});

test("odd coupon functions propagate error arguments unchanged", () => {
  const lpriceArgs: EvalValue[] = [...ODDL_BASE, 0.0405, 100, 2, 0];
  const lyieldArgs: EvalValue[] = [...ODDL_BASE, 99.8783, 100, 2, 0];
  const fpriceArgs: EvalValue[] = [...ODDF_BASE, 0.0625, 100, 2, 1];
  const fyieldArgs: EvalValue[] = [...ODDF_BASE, 113.5977, 100, 2, 1];

  const cases: Array<{ name: string; args: EvalValue[]; index: number; code: string }> = [
    { name: "ODDLPRICE", args: lpriceArgs, index: 0, code: "#N/A" },
    { name: "ODDLPRICE", args: lpriceArgs, index: 4, code: "#DIV/0!" },
    { name: "ODDLPRICE", args: lpriceArgs, index: 7, code: "#REF!" },
    { name: "ODDLYIELD", args: lyieldArgs, index: 1, code: "#NUM!" },
    { name: "ODDLYIELD", args: lyieldArgs, index: 4, code: "#VALUE!" },
    { name: "ODDLYIELD", args: lyieldArgs, index: 6, code: "#N/A" },
    { name: "ODDFPRICE", args: fpriceArgs, index: 2, code: "#DIV/0!" },
    { name: "ODDFPRICE", args: fpriceArgs, index: 5, code: "#N/A" },
    { name: "ODDFPRICE", args: fpriceArgs, index: 8, code: "#REF!" },
    { name: "ODDFYIELD", args: fyieldArgs, index: 3, code: "#VALUE!" },
    { name: "ODDFYIELD", args: fyieldArgs, index: 5, code: "#NUM!" },
    { name: "ODDFYIELD", args: fyieldArgs, index: 7, code: "#N/A" }
  ];

  for (const { name, args, index, code } of cases) {
    const withError = args.slice();
    withError[index] = new CalcError(code);
    assert.equal(errorCode(callFunction(name, withError), `${name} error at ${index}`), code);
  }
});

test("odd coupon functions resolve aliases, prefixes and metadata", () => {
  const entries: Array<{
    name: string;
    alias: string;
    minArgs: number;
    maxArgs: number;
    args: EvalValue[];
    expected: number;
    tolerance: number;
  }> = [
    {
      name: "ODDLPRICE",
      alias: "COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDLPRICE",
      minArgs: 7,
      maxArgs: 8,
      args: [...ODDL_BASE, 0.0405, 100, 2, 0],
      expected: 99.87828601472134,
      tolerance: 1e-9
    },
    {
      name: "ODDLYIELD",
      alias: "COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDLYIELD",
      minArgs: 7,
      maxArgs: 8,
      args: [...ODDL_BASE, 99.8783, 100, 2, 0],
      expected: 0.040499605126298674,
      tolerance: 1e-9
    },
    {
      name: "ODDFPRICE",
      alias: "COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDFPRICE",
      minArgs: 8,
      maxArgs: 9,
      args: [...ODDF_BASE, 0.0625, 100, 2, 1],
      expected: 113.59771747407882,
      tolerance: 1e-8
    },
    {
      name: "ODDFYIELD",
      alias: "COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDFYIELD",
      minArgs: 8,
      maxArgs: 9,
      args: [...ODDF_BASE, 113.5977, 100, 2, 1],
      expected: 0.06250001891430657,
      tolerance: 1e-8
    }
  ];

  for (const entry of entries) {
    const def = getFunction(entry.name);
    assert.ok(def, `${entry.name} should be registered`);
    assert.equal(def.category, "financial", `${entry.name} category`);
    assert.equal(def.minArgs, entry.minArgs, `${entry.name} minArgs`);
    assert.equal(def.maxArgs, entry.maxArgs, `${entry.name} maxArgs`);
    assert.ok(isFunctionImplemented(entry.name));
    assert.ok(def.aliases?.includes(entry.alias), `${entry.name} alias metadata`);
    assert.equal(resolveFunctionName(entry.name), entry.name);
    assert.equal(resolveFunctionName(entry.name.toLowerCase()), entry.name);
    assert.equal(resolveFunctionName(entry.alias), entry.name);
    assert.equal(resolveFunctionName(entry.alias.toLowerCase()), entry.name);
    assert.equal(resolveFunctionName(`_xlfn.${entry.name}`), entry.name);
    assert.equal(resolveFunctionName(`_xlws.${entry.name}`), entry.name);
    assert.equal(resolveFunctionName(`ORG.OPENOFFICE.${entry.name}`), entry.name);
    assert.equal(resolveFunctionName(`ORG.LIBREOFFICE.${entry.name}`), entry.name);
    assert.ok(getFunction(entry.alias), `${entry.name} alias resolves`);
    assertClose(callFunction(entry.alias, entry.args), entry.expected, entry.tolerance, `${entry.name} alias call`);
    assertClose(callFunction(entry.alias.toLowerCase(), entry.args), entry.expected, entry.tolerance, `${entry.name} lower-case alias call`);
    assertClose(callFunction(`_xlfn.${entry.name}`, entry.args), entry.expected, entry.tolerance, `${entry.name} _xlfn call`);
  }

  const coverage = catalogCoverage();
  for (const name of ["ODDFPRICE", "ODDFYIELD", "ODDLPRICE", "ODDLYIELD"]) {
    assert.ok(coverage.implementedNames.includes(name), `${name} should be implemented`);
    assert.ok(!coverage.missing.includes(name), `${name} should not be missing`);
  }
  assert.ok(coverage.total >= 4);
  assert.ok(coverage.implemented >= 4);
});

test("odd coupon functions evaluate through Calc formulas and prefixed names", () => {
  const doc = createDocData("calc", "Odd coupon formulas");
  doc.calc!.sheet.cells = {
    "0,1": String(D(2008, 2, 7)),
    "1,1": String(D(2008, 6, 15)),
    "2,1": String(D(2007, 10, 15)),
    "3,1": String(D(2008, 11, 11)),
    "4,1": String(D(2021, 3, 1)),
    "5,1": String(D(2008, 10, 15)),
    "6,1": String(D(2009, 3, 1)),
    "0,0": "=ODDLPRICE(B1,B2,B3,0.0375,0.0405,100,2,0)",
    "1,0": "=COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETODDLYIELD(B1,B2,B3,0.0375,99.8783,100,2,0)",
    "2,0": "=_xlfn.ODDFPRICE(B4,B5,B6,B7,0.0785,0.0625,100,2,1)",
    "3,0": "=ORG.OPENOFFICE.ODDFYIELD(B4,B5,B6,B7,0.0785,113.5977,100,2,1)"
  };

  const sheet = doc.calc!.sheet;
  assertClose(evaluateCellValue(sheet, 0, 0), 99.87828601472134, 1e-9, "formula ODDLPRICE");
  assertClose(evaluateCellValue(sheet, 1, 0), 0.040499605126298674, 1e-9, "formula prefixed ODDLYIELD");
  assertClose(evaluateCellValue(sheet, 2, 0), 113.59771747407882, 1e-8, "formula _xlfn.ODDFPRICE");
  assertClose(evaluateCellValue(sheet, 3, 0), 0.06250001891430657, 1e-8, "formula prefixed ODDFYIELD");
});
