/**
 * Calc formula import/export and evaluator regression tests.
 * Covers XLSX shared formulas, ODS OpenFormula conversion, formula round-trips,
 * common function evaluation and explicit rejection of legacy .xls files.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createDocData,
  evaluatedCellText,
  exportStandardDocument,
  importDocumentFile,
  t,
  TfoError,
  type DocData
} from "../src/index.ts";
import { createZip, readZip, zipText } from "../src/zip.ts";

function calcDoc(cells: Record<string, string>, title = "Formulas"): DocData {
  const doc = createDocData("calc", title);
  doc.calc!.sheet.cells = { ...cells };
  return doc;
}

function xlsxFixture(sheetRows: string): Uint8Array {
  const workbook =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
  const worksheet =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${sheetRows}</sheetData></worksheet>`;
  return createZip([
    { name: "xl/workbook.xml", data: workbook },
    { name: "xl/worksheets/sheet1.xml", data: worksheet }
  ]);
}

test("XLSX import expands shared formulas with relative reference translation", async () => {
  const rows =
    '<row r="1">' +
    '<c r="A1"><v>1</v></c><c r="B1"><v>2</v></c>' +
    '<c r="C1"><f t="shared" ref="C1:C3" si="0">SUM(A1:B1)</f><v>3</v></c>' +
    '<c r="D1"><f t="shared" ref="D1:D3" si="1">$A$1+A1+$B1*B$1+SUM(A$1:B1)+"A1"</f><v>9</v></c>' +
    '<c r="E1"><f t="shared" ref="E1:F2" si="2">SUM(A:A)+SUM(1:1)+A1</f><v>3</v></c>' +
    "</row>" +
    '<row r="2">' +
    '<c r="A2"><v>2</v></c><c r="B2"><v>3</v></c>' +
    '<c r="C2"><f t="shared" si="0"/><v>5</v></c>' +
    '<c r="D2"><f t="shared" si="1"/><v>19</v></c>' +
    '<c r="E2"><f t="shared" si="2"/><v>5</v></c>' +
    '<c r="F2"><f t="shared" si="2"/><v>7</v></c>' +
    "</row>" +
    '<row r="3">' +
    '<c r="A3"><v>4</v></c><c r="B3"><v>5</v></c>' +
    '<c r="C3"><f t="shared" si="0"/><v>9</v></c>' +
    '<c r="D3"><f t="shared" si="1"/><v>29</v></c>' +
    "</row>" +
    '<row r="4">' +
    '<c r="F1"><f t="shared" si="2"/><v>4</v></c>' +
    "</row>" +
    '<row r="5">' +
    '<c r="A5"><f>=A1+B1</f><v>3</v></c>' +
    '<c r="B5"><f t="array" ref="B5:C5">A1*B1</f><v>2</v></c>' +
    '<c r="D5"><f>_xlfn.XLOOKUP(2,A1:A3,C1:C3)</f><v>5</v></c>' +
    "</row>";

  const doc = await importDocumentFile("shared.xlsx", xlsxFixture(rows));
  const sheet = doc.calc!.sheet;
  assert.equal(sheet.cells["0,2"], "=SUM(A1:B1)");
  assert.equal(sheet.cells["1,2"], "=SUM(A2:B2)");
  assert.equal(sheet.cells["2,2"], "=SUM(A3:B3)");
  assert.equal(sheet.cells["0,3"], '=$A$1+A1+$B1*B$1+SUM(A$1:B1)+"A1"');
  assert.equal(sheet.cells["1,3"], '=$A$1+A2+$B2*B$1+SUM(A$1:B2)+"A1"');
  assert.equal(sheet.cells["2,3"], '=$A$1+A3+$B3*B$1+SUM(A$1:B3)+"A1"');
  assert.equal(sheet.cells["0,4"], "=SUM(A:A)+SUM(1:1)+A1");
  assert.equal(sheet.cells["1,4"], "=SUM(A:A)+SUM(2:2)+A2");
  assert.equal(sheet.cells["0,5"], "=SUM(B:B)+SUM(1:1)+B1");
  assert.equal(sheet.cells["1,5"], "=SUM(B:B)+SUM(2:2)+B2");
  assert.equal(sheet.cells["4,0"], "=A1+B1");
  assert.equal(sheet.cells["4,1"], "=A1*B1");
  assert.equal(sheet.cells["4,3"], "=_xlfn.XLOOKUP(2,A1:A3,C1:C3)");

  assert.equal(evaluatedCellText(sheet, 1, 2), "5");
  assert.equal(evaluatedCellText(sheet, 2, 2), "9");
  assert.equal(evaluatedCellText(sheet, 4, 0), "3");
  assert.equal(evaluatedCellText(sheet, 4, 1), "2");
  assert.equal(evaluatedCellText(sheet, 4, 3), "5");
});

test("XLSX export writes formulas and cached values, preserving unknown functions", async () => {
  const doc = calcDoc({
    "0,0": "10",
    "0,1": "20",
    "0,2": "=SUM(A1:B1)",
    "0,3": "=FOOBAR(A1)",
    "0,4": '=IF(A1>5,"big","small")',
    "0,5": "=1/0"
  });
  const bytes = exportStandardDocument(doc, "xlsx");
  const entries = await readZip(bytes);
  const sheetXml = zipText(entries, "xl/worksheets/sheet1.xml") ?? "";
  assert.match(sheetXml, /<f>SUM\(A1:B1\)<\/f><v>30<\/v>/);
  assert.match(sheetXml, /<c r="D1" t="e"><f>FOOBAR\(A1\)<\/f><v>#NAME\?<\/v><\/c>/);
  assert.match(sheetXml, /<c r="E1" t="str"><f>IF\(A1&gt;5,"big","small"\)<\/f><v>big<\/v><\/c>/);
  assert.match(sheetXml, /<c r="F1" t="e"><f>1\/0<\/f><v>#DIV\/0!<\/v><\/c>/);

  const roundTrip = await importDocumentFile("formulas.xlsx", bytes);
  assert.equal(roundTrip.calc!.sheet.cells["0,2"], "=SUM(A1:B1)");
  assert.equal(roundTrip.calc!.sheet.cells["0,3"], "=FOOBAR(A1)");
  assert.equal(roundTrip.calc!.sheet.cells["0,4"], '=IF(A1>5,"big","small")');
  assert.equal(evaluatedCellText(roundTrip.calc!.sheet, 0, 2), "30");
  assert.equal(evaluatedCellText(roundTrip.calc!.sheet, 0, 3), "#NAME?");
  assert.equal(evaluatedCellText(roundTrip.calc!.sheet, 0, 4), "big");
});

test("ODS export/import converts OpenFormula references safely", async () => {
  const formulas = {
    "0,2": "=SUM($A$1:B1)",
    "0,3": '=IF(A1>0,"a,b;c","x")',
    "0,4": "=SUM('Sheet 2'!A1:B2)+Sheet3!$A$1",
    "0,5": "={1,2;3,4}",
    "0,6": "=FOOBAR(A1)"
  };
  const doc = calcDoc({
    "0,0": "1",
    "0,1": "2",
    ...formulas
  });
  const bytes = exportStandardDocument(doc, "ods");
  const entries = await readZip(bytes);
  const content = zipText(entries, "content.xml") ?? "";
  assert.ok(content.includes("of:=SUM([.$A$1:.B1])"));
  assert.ok(content.includes("of:=IF([.A1]&gt;0;&quot;a,b;c&quot;;&quot;x&quot;)"));
  assert.ok(content.includes("of:=SUM([$'Sheet 2'.A1:.B2])+[$Sheet3.$A$1]"));
  assert.ok(content.includes("of:={1;2|3;4}"));
  assert.ok(content.includes("of:=FOOBAR([.A1])"));

  const roundTrip = await importDocumentFile("formulas.ods", bytes);
  for (const [key, expected] of Object.entries(formulas)) {
    assert.equal(roundTrip.calc!.sheet.cells[key], expected);
  }
});

test("ODS import handles quoted sheet names, strings, arrays and semicolons", async () => {
  const contentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">' +
    "<office:body><office:spreadsheet>" +
    '<table:table table:name="Sheet1">' +
    "<table:table-row>" +
    '<table:table-cell table:formula="of:=SUM([.$A$1:.B2])" office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell>' +
    '<table:table-cell table:formula="of:=IF([.A1]&gt;0;&quot;a,b;c&quot;;&quot;x&quot;)" office:value-type="string" office:string-value="a,b;c"><text:p>a,b;c</text:p></table:table-cell>' +
    '<table:table-cell table:formula="of:=SUM([$\'Sheet 2\'.A1:.B2])+[$Sheet3.$A$1]" office:value-type="float" office:value="0"><text:p>0</text:p></table:table-cell>' +
    '<table:table-cell table:formula="of:={1;2|3;4}" office:value-type="string" office:string-value=""><text:p></text:p></table:table-cell>' +
    '<table:table-cell table:formula="of:=SUM([.A1];[.B1])" office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell>' +
    '<table:table-cell table:formula="of:=[$\'Sheet]X\'.A1]" office:value-type="float" office:value="0"><text:p>0</text:p></table:table-cell>' +
    "</table:table-row>" +
    "</table:table></office:spreadsheet></office:body></office:document-content>";
  const bytes = createZip([{ name: "content.xml", data: contentXml }]);
  const doc = await importDocumentFile("fixture.ods", bytes);
  const cells = doc.calc!.sheet.cells;
  assert.equal(cells["0,0"], "=SUM($A$1:B2)");
  assert.equal(cells["0,1"], '=IF(A1>0,"a,b;c","x")');
  assert.equal(cells["0,2"], "=SUM('Sheet 2'!A1:B2)+Sheet3!$A$1");
  assert.equal(cells["0,3"], "={1,2;3,4}");
  assert.equal(cells["0,4"], "=SUM(A1,B1)");
  assert.equal(cells["0,5"], "='Sheet]X'!A1");
});

test("Calc evaluator supports common lookup, conditional, aggregation and text functions", () => {
  const doc = calcDoc({
    "0,0": "10",
    "1,0": "20",
    "2,0": "30",
    "0,1": "1",
    "1,1": "2",
    "2,1": "3",
    "0,2": "apple",
    "1,2": "banana",
    "2,2": "apricot",
    "0,3": "100",
    "1,3": "200",
    "2,3": "300",
    "0,4": '=IFERROR(1/0,"fallback")',
    "1,4": '=IFNA(VLOOKUP("missing",$A$1:$B$3,2,FALSE),"na")',
    "2,4": '=IFERROR(VLOOKUP("missing",$A$1:$B$3,2,FALSE),"ok")',
    "0,5": "=VLOOKUP(20,$A$1:$B$3,2,FALSE)",
    "1,5": "=INDEX($D$1:$D$3,MATCH(30,$A$1:$A$3,0))",
    "2,5": "=HLOOKUP(10,$A$1:$B$3,2,FALSE)",
    "3,5": "=XLOOKUP(30,$A$1:$A$3,$D$1:$D$3)",
    "0,6": '=COUNTIF($C$1:$C$3,"ap*")',
    "1,6": '=SUMIF($C$1:$C$3,"ap*",$D$1:$D$3)',
    "2,6": '=SUMIFS($D$1:$D$3,$A$1:$A$3,">=20",$C$1:$C$3,"b*")',
    "3,6": '=AVERAGEIF($A$1:$A$3,">10",$D$1:$D$3)',
    "4,6": '=COUNTIFS($A$1:$A$3,">=20",$B$1:$B$3,"<3")',
    "0,7": '=IFS(A1>20,"high",A1>5,"low",TRUE,"none")',
    "1,7": '=SWITCH(A1,10,"ten",20,"twenty","other")',
    "2,7": "=SUMPRODUCT($A$1:$A$3,$B$1:$B$3)",
    "3,7": '=IF(FALSE,FOOBAR(1),2)',
    "0,8": "=ROUNDUP(1.21,1)",
    "1,8": "=ROUNDDOWN(1.29,1)",
    "2,8": '=TEXT(1234.5,"#,##0.00")',
    "3,8": '=LEFT("hello",2)',
    "4,8": '=RIGHT("hello",2)',
    "5,8": '=MID("hello",2,3)',
    "6,8": '=TRIM("  a   b ")',
    "0,9": "=ISERROR(1/0)",
    "1,9": "=ISNUMBER(A1)",
    "2,9": "=ISTEXT(C1)",
    "3,9": '=IFERROR(FOOBAR(A1),"unknown")',
    "4,9": "=FOOBAR(A1)",
    "5,9": "=_xlfn.XLOOKUP(10,$A$1:$A$3,$D$1:$D$3)",
    "6,9": "=ERROR.TYPE(NA())"
  });
  const sheet = doc.calc!.sheet;
  const at = (ref: string): string => {
    const m = /^([A-Z]+)(\d+)$/.exec(ref)!;
    let col = 0;
    for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
    return evaluatedCellText(sheet, Number(m[2]) - 1, col - 1);
  };
  const expected: Record<string, string> = {
    E1: "fallback",
    E2: "na",
    E3: "ok",
    F1: "2",
    F2: "300",
    F3: "20",
    F4: "300",
    G1: "2",
    G2: "400",
    G3: "200",
    G4: "250",
    G5: "1",
    H1: "low",
    H2: "ten",
    H3: "140",
    H4: "2",
    I1: "1.3",
    I2: "1.2",
    I3: "1,234.50",
    I4: "he",
    I5: "lo",
    I6: "ell",
    I7: "a b",
    J1: "TRUE",
    J2: "TRUE",
    J3: "TRUE",
    J4: "unknown",
    J5: "#NAME?",
    J6: "100",
    J7: "7"
  };
  for (const [ref, value] of Object.entries(expected)) {
    assert.equal(at(ref), value, `${ref} should evaluate to ${value}`);
  }
});

test("legacy .xls is explicitly rejected with clear localized guidance", async () => {
  await assert.rejects(
    () => importDocumentFile("legacy.xls", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_UNSUPPORTED"
  );
  assert.match(t("zh-CN", "authErrorImportUnsupported"), /\.xls/);
  assert.match(t("zh-CN", "authErrorImportUnsupported"), /不支持旧版/);
  assert.match(t("en", "authErrorImportUnsupported"), /\.xls/);
  assert.match(t("en", "authErrorImportUnsupported"), /not supported/);
});
