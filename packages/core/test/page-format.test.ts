/**
 * Writer page format model tests: unit conversions, presets/defaults,
 * legacy bridges, extended page setup, header/footer slots, breaks/sections,
 * inverse/undo-redo integrity, AI allowlist/guide and permissions.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_DOCUMENT_COMMAND_GUIDE,
  AI_DOCUMENT_COMMAND_KINDS,
  DOCUMENT_COMMAND_KINDS,
  DocSession,
  PAPER_PRESET_MM,
  TfoError,
  applyCommand,
  buildAgentSystemPrompt,
  can,
  cmToMm,
  createDocData,
  defaultPageSetup,
  emuToMm,
  inchToMm,
  isReadOnly,
  matchPaperPreset,
  mm100ToMm,
  mmToCm,
  mmToEmu,
  mmToInch,
  mmToMm100,
  mmToPt,
  mmToTwip,
  normalizePageSetup,
  parseAiAgentReply,
  plainText,
  ptToMm,
  quantizeMm,
  resolvePageSetup,
  twipToMm,
  validateInputCommand,
  validateHeaderFooter,
  type PageSetupWarning,
  type WriterPageSetup
} from "../src/index.ts";

function throwsCode(fn: () => unknown, code = "E_INVALID_PAYLOAD"): void {
  assert.throws(fn, (err: unknown) => err instanceof TfoError && err.code === code);
}

function last<T>(items: T[]): T {
  return items[items.length - 1]!;
}

test("page format units convert and round-trip within 0.001 mm", () => {
  assert.equal(mmToTwip(25.4), 1440);
  assert.equal(twipToMm(1440), 25.4);
  for (const twips of [1, 20, 144, 567, 720, 1234, 1440, 9999]) {
    assert.equal(mmToTwip(twipToMm(twips)), twips);
  }
  assert.equal(mmToMm100(12.34), 1234);
  assert.equal(mm100ToMm(1234), 12.34);
  assert.equal(mmToMm100(21), 2100);
  assert.equal(mm100ToMm(2100), 21);
  assert.equal(mmToCm(25.4), 2.54);
  assert.equal(cmToMm(2.54), 25.4);
  assert.equal(inchToMm(1), 25.4);
  assert.equal(mmToInch(25.4), 1);
  assert.ok(Math.abs(ptToMm(72) - 25.4) < 1e-9);
  assert.ok(Math.abs(mmToPt(25.4) - 72) < 1e-9);
  assert.equal(mmToEmu(1), 36000);
  assert.equal(emuToMm(36000), 1);

  assert.equal(quantizeMm(12.3456), 12.346);
  assert.equal(quantizeMm(12.3444), 12.344);
  assert.equal(Object.is(quantizeMm(-0), 0), true);
  assert.equal(Object.is(quantizeMm(-0.0004), 0), true);
  assert.equal(quantizeMm(0.0004), 0);
});

test("page setup defaults, presets, orientation geometry and import degradation", () => {
  const defaults = defaultPageSetup();
  assert.equal(defaults.size, "a4");
  assert.equal(defaults.orientation, "portrait");
  assert.equal(defaults.widthMm, 210);
  assert.equal(defaults.heightMm, 297);
  assert.equal(defaults.margin, 20);
  assert.equal(defaults.header, "");
  assert.equal(defaults.footer, "");
  assert.deepEqual(defaults.margins, { top: 20, right: 20, bottom: 20, left: 20 });
  assert.equal(defaults.gutter, 0);
  assert.equal(defaults.gutterPosition, "left");
  assert.equal(defaults.headerDistance, 12.7);
  assert.equal(defaults.footerDistance, 12.7);
  assert.equal(defaults.differentFirstPage, false);
  assert.equal(defaults.oddEven, false);
  assert.deepEqual(defaults.headers!.default, { enabled: false, paragraphs: [] });
  assert.deepEqual(defaults.footers!.even, { enabled: false, paragraphs: [] });
  assert.deepEqual(defaults.columns, { count: 1, equalWidth: true, gapMm: 10, separator: false });
  assert.deepEqual(defaults.pageNumbering, { format: "decimal" });
  assert.equal(defaults.pageBorder, null);
  assert.equal(defaults.pageBackground, null);

  assert.deepEqual(PAPER_PRESET_MM.a3, { widthMm: 297, heightMm: 420 });
  assert.deepEqual(PAPER_PRESET_MM["16k"], { widthMm: 184, heightMm: 260 });
  assert.deepEqual(PAPER_PRESET_MM["32k"], { widthMm: 130, heightMm: 184 });
  assert.equal(matchPaperPreset(297, 420), "a3");
  assert.equal(matchPaperPreset(420, 297), "a3");
  assert.equal(matchPaperPreset(215.7, 279.6), "letter");
  assert.equal(matchPaperPreset(100, 100), undefined);

  const a3 = normalizePageSetup({ size: "a3", orientation: "portrait", margin: 20, header: "", footer: "" }, { mode: "command" });
  assert.equal(a3.size, "a3");
  assert.equal(a3.orientation, "portrait");
  assert.equal(a3.widthMm, 297);
  assert.equal(a3.heightMm, 420);

  const base = createDocData("writer", "Geometry");
  const landscapeResult = applyCommand(base, "writer.setPageSetup", { orientation: "landscape" });
  const landscape = landscapeResult.doc.writer!.page!;
  assert.equal(landscape.size, "a4");
  assert.equal(landscape.orientation, "landscape");
  assert.equal(landscape.widthMm, 297);
  assert.equal(landscape.heightMm, 210);

  const b5 = applyCommand(landscapeResult.doc, "writer.setPageSetup", { size: "b5" }).doc.writer!.page!;
  assert.equal(b5.size, "b5");
  assert.equal(b5.orientation, "landscape");
  assert.equal(b5.widthMm, 250);
  assert.equal(b5.heightMm, 176);

  const custom = applyCommand(base, "writer.setPageSetup", { widthMm: 200, heightMm: 300 }).doc.writer!.page!;
  assert.equal(custom.size, "custom");
  assert.equal(custom.orientation, "portrait");
  assert.equal(custom.widthMm, 200);
  assert.equal(custom.heightMm, 300);

  const square = applyCommand(base, "writer.setPageSetup", { widthMm: 200, heightMm: 200, orientation: "portrait" });
  const squarePage = square.doc.writer!.page!;
  assert.equal(squarePage.orientation, "portrait");
  const squareRotated = applyCommand(square.doc, "writer.setPageSetup", { orientation: "landscape" }).doc.writer!.page!;
  assert.equal(squareRotated.orientation, "landscape");
  assert.equal(squareRotated.widthMm, 200);
  assert.equal(squareRotated.heightMm, 200);

  const warnings: PageSetupWarning[] = [];
  const degraded = normalizePageSetup(
    {
      size: "custom",
      widthMm: 100,
      heightMm: 100,
      margins: { left: 60, right: 60 },
      columns: { count: 99, equalWidth: true, gapMm: 10, separator: false }
    },
    { mode: "import", warnings }
  );
  assert.equal(degraded.columns!.count, 12);
  assert.ok((degraded.margins!.left + degraded.margins!.right) <= 90);
  assert.ok(warnings.some((w) => w.code === "E_PAGE_VALUE_CLAMPED"));
});

test("legacy page setup bridge, projection and legacy payload compatibility", () => {
  const legacyPage: WriterPageSetup = {
    size: "letter",
    orientation: "landscape",
    margin: 25,
    header: "H1\nH2",
    footer: "{PAGE}"
  };
  const resolved = resolvePageSetup(legacyPage);
  assert.equal(resolved.size, "letter");
  assert.equal(resolved.orientation, "landscape");
  assert.equal(resolved.widthMm, 279.4);
  assert.equal(resolved.heightMm, 215.9);
  assert.equal(resolved.margin, 25);
  assert.deepEqual(resolved.margins, { top: 25, right: 25, bottom: 25, left: 25 });
  assert.equal(resolved.header, "H1\nH2");
  assert.equal(resolved.headers!.default.enabled, true);
  assert.equal(resolved.headers!.default.paragraphs.length, 2);
  assert.deepEqual(resolved.headers!.default.paragraphs[0]!.runs, [{ text: "H1" }]);
  assert.equal(resolved.footer, "{PAGE}");
  assert.equal(resolved.footers!.default.enabled, true);
  assert.deepEqual(resolved.footers!.default.paragraphs[0]!.runs, [{ text: "{PAGE}" }]);

  const base = createDocData("writer", "Legacy");
  const set = applyCommand(base, "writer.setPageSetup", {
    size: "letter",
    orientation: "landscape",
    margin: 25,
    header: "H1\nH2",
    footer: "{PAGE}"
  });
  assert.equal(set.inverse, "writer.setPageSetup");
  assert.equal(set.changed.targetId, "page");
  const page = set.doc.writer!.page!;
  assert.equal(page.size, "letter");
  assert.equal(page.orientation, "landscape");
  assert.equal(page.widthMm, 279.4);
  assert.equal(page.heightMm, 215.9);
  assert.equal(page.margin, 25);
  assert.deepEqual(page.margins, { top: 25, right: 25, bottom: 25, left: 25 });
  assert.equal(page.header, "H1\nH2");
  assert.equal(page.footer, "{PAGE}");
  assert.deepEqual(page.headers!.default.paragraphs[1]!.runs, [{ text: "H2" }]);
  // Legacy payload writes literal text, not field nodes.
  assert.deepEqual(page.footers!.default.paragraphs[0]!.runs, [{ text: "{PAGE}" }]);

  const undone = applyCommand(set.doc, set.inverse, set.inversePayload).doc.writer!.page!;
  assert.equal(undone.size, "a4");
  assert.equal(undone.orientation, "portrait");
  assert.equal(undone.widthMm, 210);
  assert.equal(undone.heightMm, 297);
  assert.equal(undone.margin, 20);
  assert.deepEqual(undone.margins, { top: 20, right: 20, bottom: 20, left: 20 });
  assert.equal(undone.header, "");
  assert.equal(undone.footer, "");
  assert.deepEqual(undone.headers!.default, { enabled: false, paragraphs: [] });

  const clamped = applyCommand(base, "writer.setPageSetup", { margin: 2, header: "x".repeat(250), footer: "" });
  assert.equal(clamped.doc.writer!.page!.margin, 5);
  assert.deepEqual(clamped.doc.writer!.page!.margins, { top: 5, right: 5, bottom: 5, left: 5 });
  assert.equal(clamped.doc.writer!.page!.header.length, 200);
  const clampedHigh = applyCommand(base, "writer.setPageSetup", { margin: 99 });
  assert.equal(clampedHigh.doc.writer!.page!.margin, 40);
  assert.deepEqual(clampedHigh.doc.writer!.page!.margins, { top: 40, right: 40, bottom: 40, left: 40 });
});

test("extended writer.setPageSetup applies new fields and resets optional groups", () => {
  const base = createDocData("writer", "Extended");
  const ext = applyCommand(base, "writer.setPageSetup", {
    size: "b5",
    orientation: "landscape",
    margins: { top: 10, right: 15, bottom: 12, left: 18 },
    gutter: 5,
    gutterPosition: "right",
    headerDistance: 8,
    footerDistance: 9,
    differentFirstPage: true,
    oddEven: true,
    columns: { count: 2, equalWidth: false, gapMm: 8, separator: true, relativeWidths: [1, 3] },
    pageNumbering: { format: "upperRoman", start: 3 }
  });
  assert.equal(ext.inverse, "writer.setPageSetup");
  assert.equal(ext.changed.targetId, "page");
  const page = ext.doc.writer!.page!;
  assert.equal(page.size, "b5");
  assert.equal(page.orientation, "landscape");
  assert.equal(page.widthMm, 250);
  assert.equal(page.heightMm, 176);
  assert.deepEqual(page.margins, { top: 10, right: 15, bottom: 12, left: 18 });
  assert.equal(page.margin, 10);
  assert.equal(page.gutter, 5);
  assert.equal(page.gutterPosition, "right");
  assert.equal(page.headerDistance, 8);
  assert.equal(page.footerDistance, 9);
  assert.equal(page.differentFirstPage, true);
  assert.equal(page.oddEven, true);
  assert.deepEqual(page.columns, {
    count: 2,
    equalWidth: false,
    gapMm: 8,
    separator: true,
    relativeWidths: [25, 75]
  });
  assert.deepEqual(page.pageNumbering, { format: "upperRoman", start: 3 });

  const restored = applyCommand(ext.doc, ext.inverse, ext.inversePayload).doc.writer!.page!;
  assert.equal(restored.size, "a4");
  assert.equal(restored.orientation, "portrait");
  assert.equal(restored.widthMm, 210);
  assert.equal(restored.heightMm, 297);
  assert.deepEqual(restored.columns, { count: 1, equalWidth: true, gapMm: 10, separator: false });
  assert.deepEqual(restored.pageNumbering, { format: "decimal" });
  assert.equal(restored.differentFirstPage, false);
  assert.equal(restored.oddEven, false);

  const partial = applyCommand(ext.doc, "writer.setPageSetup", {
    margins: { top: 30 },
    columns: null,
    pageNumbering: null
  }).doc.writer!.page!;
  assert.deepEqual(partial.margins, { top: 30, right: 15, bottom: 12, left: 18 });
  assert.equal(partial.margin, 30);
  assert.deepEqual(partial.columns, { count: 1, equalWidth: true, gapMm: 10, separator: false });
  assert.deepEqual(partial.pageNumbering, { format: "decimal" });

  const clearedStart = applyCommand(ext.doc, "writer.setPageSetup", { pageNumbering: { start: null } }).doc.writer!.page!;
  assert.equal(clearedStart.pageNumbering!.format, "upperRoman");
  assert.equal(clearedStart.pageNumbering!.start, undefined);

  const explicit = applyCommand(base, "writer.setPageSetup", { sectionId: "sec-0", margin: 18 });
  assert.equal(explicit.changed.targetId, "sec-0");
  assert.equal(explicit.inversePayload.sectionId, "sec-0");
  const explicitUndone = applyCommand(explicit.doc, explicit.inverse, explicit.inversePayload).doc.writer!.page!;
  assert.equal(explicitUndone.margin, 20);
});

test("writer.setPageSetup rejects conflicts, invalid values and structural violations", () => {
  const base = createDocData("writer", "Errors");
  const invalid = (payload: Record<string, unknown>) => applyCommand(base, "writer.setPageSetup", payload);

  throwsCode(() => invalid({ margin: 10, margins: { top: 5 } }));
  throwsCode(() => invalid({ page: { size: "a4" }, margin: 10 }));
  throwsCode(() => invalid({ size: "a4", widthMm: 300, heightMm: 400 }));
  throwsCode(() => invalid({ orientation: "landscape", widthMm: 210, heightMm: 297 }));
  throwsCode(() => invalid({ widthMm: 200, heightMm: 300, size: "a5" }));
  throwsCode(() => invalid({ size: "custom" }));
  throwsCode(() => invalid({ orientation: "diagonal" }));
  throwsCode(() => invalid({ size: "tabloid" }));
  throwsCode(() => invalid({ widthMm: Number.NaN }));
  throwsCode(() => invalid({ heightMm: Number.POSITIVE_INFINITY }));
  throwsCode(() => invalid({ widthMm: 10, heightMm: 10, margins: { left: 5, right: 5 } }));
  throwsCode(() => invalid({ widthMm: 100, heightMm: 200, margins: { top: 100, bottom: 100 } }));
  throwsCode(() => invalid({ columns: { count: 2, equalWidth: false, gapMm: 5, separator: false } }));
  throwsCode(() => invalid({ columns: { count: 2, equalWidth: false, gapMm: 5, separator: false, relativeWidths: [1] } }));
  throwsCode(() => invalid({ columns: { count: 2, equalWidth: false, gapMm: 5, separator: false, relativeWidths: [1, 0] } }));
  throwsCode(() => invalid({ columns: { count: 2.5 } }));
  throwsCode(() => invalid({ pageNumbering: { format: "bogus" } }));
  throwsCode(() => invalid({ pageNumbering: { start: 1.5 } }));
  throwsCode(() => invalid({ page: "a4" }));
  throwsCode(() => invalid({ gutterPosition: "center" }));
  throwsCode(() => invalid({ differentFirstPage: "yes" }));
});

test("writer.setHeaderFooter manages structured slots, fields and variants", () => {
  const base = createDocData("writer", "Headers");
  const set = applyCommand(base, "writer.setHeaderFooter", {
    kind: "header",
    variant: "default",
    slot: {
      enabled: true,
      paragraphs: [
        { align: "center", runs: [{ text: "Page " }, { field: "PAGE" }, { text: " of " }, { field: "NUMPAGES" }] },
        { runs: [{ text: "Line 2" }] }
      ]
    }
  });
  assert.equal(set.inverse, "writer.setHeaderFooter");
  assert.equal(set.changed.targetId, "page");
  const page = set.doc.writer!.page!;
  const defaultSlot = page.headers!.default;
  assert.equal(defaultSlot.enabled, true);
  assert.equal(defaultSlot.paragraphs.length, 2);
  assert.equal(defaultSlot.paragraphs[0]!.align, "center");
  assert.deepEqual(defaultSlot.paragraphs[0]!.runs, [
    { text: "Page " },
    { field: "PAGE" },
    { text: " of " },
    { field: "NUMPAGES" }
  ]);
  assert.equal(page.header, "Page {PAGE} of {NUMPAGES}\nLine 2");

  const undone = applyCommand(set.doc, set.inverse, set.inversePayload).doc.writer!.page!;
  assert.deepEqual(undone.headers!.default, { enabled: false, paragraphs: [] });
  assert.equal(undone.header, "");

  const first = applyCommand(set.doc, "writer.setHeaderFooter", {
    kind: "header",
    variant: "first",
    slot: { enabled: true, paragraphs: [{ runs: [{ text: "First" }] }] }
  });
  assert.equal(first.doc.writer!.page!.headers!.first.enabled, true);
  assert.equal(first.doc.writer!.page!.header, "Page {PAGE} of {NUMPAGES}\nLine 2");

  const evenFooter = applyCommand(first.doc, "writer.setHeaderFooter", {
    kind: "footer",
    variant: "even",
    slot: { enabled: true, paragraphs: [{ align: "right", runs: [{ field: "DATE" }] }] }
  });
  assert.equal(evenFooter.doc.writer!.page!.footers!.even.enabled, true);
  assert.equal(evenFooter.doc.writer!.page!.footer, "");

  const toggled = applyCommand(evenFooter.doc, "writer.setPageSetup", { differentFirstPage: true, oddEven: true });
  assert.equal(toggled.doc.writer!.page!.differentFirstPage, true);
  assert.equal(toggled.doc.writer!.page!.oddEven, true);
  assert.equal(toggled.doc.writer!.page!.headers!.first.enabled, true);
  assert.equal(toggled.doc.writer!.page!.footers!.even.enabled, true);

  const cleared = applyCommand(evenFooter.doc, "writer.setHeaderFooter", {
    kind: "header",
    variant: "default",
    slot: null
  });
  assert.equal(cleared.doc.writer!.page!.headers!.default.enabled, false);
  assert.equal(cleared.doc.writer!.page!.header, "");

  const enabledOnly = applyCommand(cleared.doc, "writer.setHeaderFooter", {
    kind: "header",
    variant: "default",
    slot: { enabled: true }
  });
  assert.equal(enabledOnly.doc.writer!.page!.headers!.default.enabled, true);
  assert.deepEqual(enabledOnly.doc.writer!.page!.headers!.default.paragraphs, []);
  const paragraphsOnly = applyCommand(enabledOnly.doc, "writer.setHeaderFooter", {
    kind: "header",
    variant: "default",
    slot: { paragraphs: [{ runs: [{ text: "X" }] }] }
  });
  assert.equal(paragraphsOnly.doc.writer!.page!.headers!.default.enabled, true);
  assert.equal(paragraphsOnly.doc.writer!.page!.header, "X");

  const bad = (slot: unknown) => applyCommand(base, "writer.setHeaderFooter", { kind: "header", variant: "default", slot });
  throwsCode(() => applyCommand(base, "writer.setHeaderFooter", { kind: "bogus", variant: "default", slot: null }));
  throwsCode(() => applyCommand(base, "writer.setHeaderFooter", { kind: "header", variant: "bogus", slot: null }));
  throwsCode(() => applyCommand(base, "writer.setHeaderFooter", { kind: "header", variant: "default" }));
  throwsCode(() => bad({ enabled: "yes", paragraphs: [] }));
  throwsCode(() => bad({ enabled: true, paragraphs: "x" }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{}] }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ align: "bogus", runs: [] }] }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ runs: [{ text: "a", field: "PAGE" }] }] }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ runs: [{ field: "TITLE" }] }] }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ runs: [{ text: 5 }] }] }));
  throwsCode(() => bad({ enabled: true, paragraphs: Array.from({ length: 21 }, () => ({ runs: [{ text: "x" }] })) }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ runs: Array.from({ length: 51 }, () => ({ text: "x" })) }] }));
  throwsCode(() => bad({ enabled: true, paragraphs: [{ runs: [{ text: "x".repeat(1001) }] }] }));
  throwsCode(() =>
    bad({
      enabled: true,
      paragraphs: [
        { runs: [{ text: "a".repeat(800) }] },
        { runs: [{ text: "b".repeat(800) }] },
        { runs: [{ text: "c".repeat(800) }] }
      ]
    })
  );

  const validated = validateHeaderFooter({ enabled: true, paragraphs: [{ runs: [{ field: "TIME" }] }] });
  assert.equal(validated.enabled, true);
  assert.deepEqual(validated.paragraphs[0]!.runs, [{ field: "TIME" }]);
  throwsCode(() => validateHeaderFooter({ enabled: true, paragraphs: [{ runs: [] }, ...Array.from({ length: 20 }, () => ({ runs: [] }))] }));
});

test("page breaks insert/delete with inverse restoration and break protection", () => {
  const base = createDocData("writer", "Breaks");
  const blockIds = base.writer!.blocks.map((b) => b.id);

  const pageBreak = applyCommand(base, "writer.insertPageBreak", { id: "pb1", afterId: blockIds[0] });
  assert.equal(pageBreak.inverse, "writer.deleteBlock");
  assert.equal(pageBreak.changed.targetId, "pb1");
  assert.equal(pageBreak.inversePayload.targetId, "pb1");
  assert.deepEqual(pageBreak.doc.writer!.blocks.map((b) => b.id), [blockIds[0], "pb1", blockIds[1]]);
  assert.deepEqual(pageBreak.doc.writer!.blocks[1], { id: "pb1", type: "pageBreak", text: "" });

  const undone = applyCommand(pageBreak.doc, pageBreak.inverse, pageBreak.inversePayload);
  assert.equal(undone.inverse, "writer.insertBlock");
  assert.deepEqual(undone.doc.writer!.blocks.map((b) => b.id), blockIds);
  const restored = applyCommand(undone.doc, undone.inverse, undone.inversePayload);
  assert.deepEqual(restored.doc.writer!.blocks.map((b) => b.id), [blockIds[0], "pb1", blockIds[1]]);

  const appended = applyCommand(base, "writer.insertPageBreak", { id: "pb-end" });
  assert.equal(last(appended.doc.writer!.blocks).id, "pb-end");
  const clamped = applyCommand(base, "writer.insertPageBreak", { id: "pb-clamped", index: 999 });
  assert.equal(last(clamped.doc.writer!.blocks).id, "pb-clamped");
  const start = applyCommand(base, "writer.insertPageBreak", { id: "pb-start", index: -5 });
  assert.equal(start.doc.writer!.blocks[0]!.id, "pb-start");

  throwsCode(() => applyCommand(base, "writer.insertPageBreak", { afterId: "missing" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(pageBreak.doc, "writer.insertPageBreak", { afterId: "pb1" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(base, "writer.insertPageBreak", { id: blockIds[0] }));
  throwsCode(() => applyCommand(base, "writer.insertPageBreak", { id: "x".repeat(129) }));

  throwsCode(() => applyCommand(pageBreak.doc, "text.insert", { targetId: "pb1", text: "x" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(pageBreak.doc, "text.delete", { targetId: "pb1", offset: 0, length: 0 }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(pageBreak.doc, "format.block", { targetId: "pb1", blockType: "paragraph" }), "E_TARGET_NOT_FOUND");
  assert.equal(plainText(pageBreak.doc), plainText(base));

  const deleted = applyCommand(pageBreak.doc, "writer.deleteBlock", { targetId: "pb1" });
  assert.deepEqual(deleted.doc.writer!.blocks.map((b) => b.id), blockIds);
});

test("section breaks, section updates and deletion satisfy invariants and restore fully", () => {
  const base = createDocData("writer", "Sections");
  const blockIds = base.writer!.blocks.map((b) => b.id);

  const added = applyCommand(base, "writer.addSectionBreak", {
    blockId: "sb1",
    sectionId: "sec-1",
    afterId: blockIds[1],
    startType: "oddPage",
    page: { size: "a5", margins: { top: 10 } }
  });
  assert.equal(added.changed.targetId, "sec-1");
  assert.equal(added.inverse, "writer.deleteSectionBreak");
  assert.deepEqual(added.inversePayload, { targetId: "sb1" });
  assert.equal(last(added.doc.writer!.blocks).id, "sb1");
  assert.deepEqual(last(added.doc.writer!.blocks), { id: "sb1", type: "sectionBreak", text: "", sectionId: "sec-1" });
  const sections = added.doc.writer!.sections!;
  assert.equal(sections.length, 1);
  assert.equal(sections[0]!.id, "sec-1");
  assert.equal(sections[0]!.startType, "oddPage");
  assert.equal(sections[0]!.page.size, "a5");
  assert.equal(sections[0]!.page.widthMm, 148);
  assert.equal(sections[0]!.page.heightMm, 210);
  assert.equal(sections[0]!.page.margins!.top, 10);
  assert.equal(sections[0]!.page.margins!.right, 20);
  assert.equal(sections[0]!.page.margin, 10);

  const defaultSection = applyCommand(base, "writer.addSectionBreak", { sectionId: "sec-copy" });
  const copy = defaultSection.doc.writer!.sections![0]!;
  assert.equal(copy.startType, "nextPage");
  assert.equal(copy.page.size, "a4");
  assert.equal(copy.page.widthMm, 210);
  assert.equal(copy.page.heightMm, 297);
  assert.equal(copy.page.margin, 20);
  assert.equal(defaultSection.doc.writer!.blocks[2]!.type, "sectionBreak");
  assert.equal(defaultSection.doc.writer!.blocks[2]!.sectionId, "sec-copy");

  const changedFirst = applyCommand(defaultSection.doc, "writer.setPageSetup", { margin: 30 });
  assert.equal(changedFirst.doc.writer!.page!.margin, 30);
  assert.equal(changedFirst.doc.writer!.sections![0]!.page.margin, 20);

  const secPage = applyCommand(added.doc, "writer.setPageSetup", {
    sectionId: "sec-1",
    margin: 12,
    pageNumbering: { start: 4 }
  });
  assert.equal(secPage.changed.targetId, "sec-1");
  assert.equal(secPage.inversePayload.sectionId, "sec-1");
  assert.equal(secPage.doc.writer!.page, undefined);
  const secPageState = secPage.doc.writer!.sections![0]!.page;
  assert.equal(secPageState.size, "a5");
  assert.equal(secPageState.margin, 12);
  assert.deepEqual(secPageState.margins, { top: 12, right: 12, bottom: 12, left: 12 });
  assert.deepEqual(secPageState.pageNumbering, { format: "decimal", start: 4 });
  const secPageUndone = applyCommand(secPage.doc, secPage.inverse, secPage.inversePayload).doc.writer!.sections![0]!.page;
  assert.equal(secPageUndone.margin, 10);
  assert.deepEqual(secPageUndone.margins, { top: 10, right: 20, bottom: 20, left: 20 });

  const secHeader = applyCommand(added.doc, "writer.setHeaderFooter", {
    sectionId: "sec-1",
    kind: "footer",
    variant: "default",
    slot: { enabled: true, paragraphs: [{ runs: [{ text: "Sec1" }] }] }
  });
  assert.equal(secHeader.changed.targetId, "sec-1");
  const secHeaderPage = secHeader.doc.writer!.sections![0]!.page;
  assert.equal(secHeaderPage.footer, "Sec1");
  assert.equal(secHeaderPage.footers!.default.enabled, true);
  assert.equal(secHeader.inversePayload.sectionId, "sec-1");

  const updated = applyCommand(added.doc, "writer.updateSection", {
    sectionId: "sec-1",
    startType: "continuous",
    page: { size: "letter", orientation: "landscape" }
  });
  assert.equal(updated.changed.targetId, "sec-1");
  const updatedSection = updated.doc.writer!.sections![0]!;
  assert.equal(updatedSection.startType, "continuous");
  assert.equal(updatedSection.page.size, "letter");
  assert.equal(updatedSection.page.orientation, "landscape");
  assert.equal(updatedSection.page.widthMm, 279.4);
  assert.equal(updatedSection.page.heightMm, 215.9);
  assert.equal(updatedSection.page.margins!.top, 10);
  const updatedUndone = applyCommand(updated.doc, updated.inverse, updated.inversePayload);
  assert.equal(updatedUndone.inverse, "writer.updateSection");
  const restoredSection = updatedUndone.doc.writer!.sections![0]!;
  assert.equal(restoredSection.startType, "oddPage");
  assert.equal(restoredSection.page.size, "a5");
  assert.equal(restoredSection.page.margins!.top, 10);

  const fullPage = normalizePageSetup({ size: "a3", orientation: "landscape", margin: 20, header: "HF", footer: "" }, { mode: "command" });
  const replaced = applyCommand(added.doc, "writer.updateSection", {
    sectionId: "sec-1",
    section: { startType: "evenPage", page: fullPage }
  });
  assert.equal(replaced.doc.writer!.sections![0]!.startType, "evenPage");
  assert.equal(replaced.doc.writer!.sections![0]!.page.size, "a3");
  assert.equal(replaced.doc.writer!.sections![0]!.page.header, "HF");
  const replacedUndone = applyCommand(replaced.doc, replaced.inverse, replaced.inversePayload);
  assert.equal(replacedUndone.doc.writer!.sections![0]!.startType, "oddPage");
  assert.equal(replacedUndone.doc.writer!.sections![0]!.page.size, "a5");

  const sec0 = applyCommand(base, "writer.updateSection", { sectionId: "sec-0", page: { margin: 22 } });
  assert.equal(sec0.changed.targetId, "sec-0");
  assert.equal(sec0.doc.writer!.page!.margin, 22);
  assert.equal(sec0.inverse, "writer.setPageSetup");
  assert.equal(sec0.inversePayload.sectionId, undefined);
  const sec0Undone = applyCommand(sec0.doc, sec0.inverse, sec0.inversePayload).doc.writer!.page!;
  assert.equal(sec0Undone.margin, 20);

  const deleted = applyCommand(added.doc, "writer.deleteSectionBreak", { targetId: "sb1" });
  assert.equal(deleted.changed.targetId, "sb1");
  assert.equal(deleted.inverse, "writer.addSectionBreak");
  assert.equal(deleted.inversePayload.blockId, "sb1");
  assert.equal(deleted.inversePayload.sectionId, "sec-1");
  assert.equal(deleted.inversePayload.startType, "oddPage");
  assert.equal(deleted.inversePayload.index, 2);
  assert.equal(deleted.doc.writer!.sections, undefined);
  assert.equal(deleted.doc.writer!.blocks.some((b) => b.id === "sb1"), false);
  const deleteRestored = applyCommand(deleted.doc, deleted.inverse, deleted.inversePayload);
  assert.equal(deleteRestored.doc.writer!.sections!.length, 1);
  const restored = deleteRestored.doc.writer!.sections![0]!;
  assert.equal(restored.id, "sec-1");
  assert.equal(restored.startType, "oddPage");
  assert.equal(restored.page.size, "a5");
  assert.equal(restored.page.margins!.top, 10);
  assert.equal(deleteRestored.doc.writer!.blocks[2]!.id, "sb1");

  throwsCode(() => applyCommand(base, "writer.updateSection", { sectionId: "missing", startType: "continuous" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(base, "writer.updateSection", { sectionId: "sec-0", startType: "continuous" }));
  throwsCode(() => applyCommand(base, "writer.updateSection", {
    sectionId: "sec-0",
    section: { startType: "continuous", page: defaultPageSetup() }
  }));
  throwsCode(() => applyCommand(added.doc, "writer.updateSection", {
    sectionId: "sec-1",
    section: { startType: "continuous", page: fullPage },
    startType: "nextPage"
  }));
  throwsCode(() => applyCommand(added.doc, "writer.updateSection", { sectionId: "sec-1", startType: "bad" }));
  throwsCode(() => applyCommand(added.doc, "writer.updateSection", { sectionId: "sec-1", page: { orientation: "bad" } }));
  throwsCode(() => applyCommand(base, "writer.updateSection", { sectionId: "sec-0", section: { startType: "continuous", page: fullPage } }));
  throwsCode(() => applyCommand(added.doc, "writer.deleteSectionBreak", { targetId: "missing" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(added.doc, "writer.deleteSectionBreak", { targetId: blockIds[0] }));
  throwsCode(() => applyCommand(added.doc, "writer.deleteBlock", { targetId: "sb1" }));
  throwsCode(() => applyCommand(added.doc, "writer.addSectionBreak", { sectionId: "sec-1" }));
  throwsCode(() => applyCommand(added.doc, "writer.addSectionBreak", { sectionId: "sec-0" }));
  throwsCode(() => applyCommand(added.doc, "writer.addSectionBreak", { blockId: "sb1" }));
  throwsCode(() => applyCommand(added.doc, "writer.addSectionBreak", { startType: "bad" }));
  throwsCode(() => applyCommand(added.doc, "writer.addSectionBreak", { afterId: "missing" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(added.doc, "format.block", { targetId: "sb1", blockType: "paragraph" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(added.doc, "text.insert", { targetId: "sb1", text: "x" }), "E_TARGET_NOT_FOUND");
  assert.equal(plainText(added.doc), plainText(base));

  let many = createDocData("writer", "Many");
  for (let i = 1; i <= 49; i++) {
    many = applyCommand(many, "writer.addSectionBreak", { blockId: `sb-${i}`, sectionId: `sec-${i}` }).doc;
  }
  assert.equal(many.writer!.sections!.length, 49);
  throwsCode(() => applyCommand(many, "writer.addSectionBreak", { sectionId: "sec-50" }));
});

test("DocSession undo/redo round-trips new page and section commands", () => {
  const base = createDocData("writer", "Session");
  const session = new DocSession(base, 0);
  const run = (txn: string, seq: number, kind: string, payload: Record<string, unknown>) =>
    session.applyTransaction("alice", "viewA", validateInputCommand({ view_id: "viewA", txn_id: txn, seq, kind, payload }));

  run("t1", 1, "writer.addSectionBreak", { blockId: "sb-u", sectionId: "sec-u", startType: "continuous" });
  assert.equal(session.doc.writer!.sections!.length, 1);
  run("t2", 2, "writer.setHeaderFooter", {
    sectionId: "sec-u",
    kind: "header",
    variant: "default",
    slot: { enabled: true, paragraphs: [{ runs: [{ text: "H" }] }] }
  });
  assert.equal(session.doc.writer!.sections![0]!.page.header, "H");
  run("t3", 3, "undo", {});
  assert.equal(session.doc.writer!.sections![0]!.page.header, "");
  run("t4", 4, "redo", {});
  assert.equal(session.doc.writer!.sections![0]!.page.header, "H");
  run("t5", 5, "undo", {});
  assert.equal(session.doc.writer!.sections![0]!.page.header, "");
  run("t6", 6, "undo", {});
  assert.equal(session.doc.writer!.sections, undefined);
  run("t7", 7, "redo", {});
  assert.equal(session.doc.writer!.sections!.length, 1);
  assert.equal(session.doc.writer!.sections![0]!.id, "sec-u");
});

test("AI allowlist, guide and agent filtering cover the page format commands", () => {
  assert.equal(DOCUMENT_COMMAND_KINDS.length, 40);
  assert.deepEqual([...AI_DOCUMENT_COMMAND_KINDS], [...DOCUMENT_COMMAND_KINDS]);
  const newKinds = [
    "writer.setHeaderFooter",
    "writer.insertPageBreak",
    "writer.addSectionBreak",
    "writer.updateSection",
    "writer.deleteSectionBreak"
  ] as const;
  for (const kind of newKinds) {
    assert.ok((DOCUMENT_COMMAND_KINDS as readonly string[]).includes(kind));
    assert.ok(AI_DOCUMENT_COMMAND_GUIDE.includes(kind));
  }
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /max 20 paragraphs/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /max 50 sections/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /cannot be combined/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /sectionId/);

  const prompt = buildAgentSystemPrompt(createDocData("writer", "Prompt"));
  assert.match(prompt, /writer\.setHeaderFooter/);
  assert.match(prompt, /writer\.deleteSectionBreak/);
  assert.match(prompt, /sectionId, afterId, targetId and blockId/);
  assert.match(prompt, /never attempt to change AI settings, accounts, permissions, sharing or access control/);

  const parsed = parseAiAgentReply(
    JSON.stringify({
      message: "ok",
      commands: [
        { kind: "writer.addSectionBreak", payload: { sectionId: "sec-1" } },
        { kind: "writer.setHeaderFooter", payload: { kind: "header", variant: "default", slot: null } },
        { kind: "ai.setConfig", payload: { attribution: "user" } },
        { kind: "permissions.grant", payload: {} }
      ]
    })
  );
  assert.deepEqual(parsed.commands, [
    { kind: "writer.addSectionBreak", payload: { sectionId: "sec-1" } },
    { kind: "writer.setHeaderFooter", payload: { kind: "header", variant: "default", slot: null } }
  ]);

  const capped = parseAiAgentReply(
    JSON.stringify({
      message: "many",
      commands: Array.from({ length: 205 }, (_, i) => ({ kind: "writer.insertPageBreak", payload: { id: `pb-${i}` } }))
    })
  );
  assert.equal(capped.commands.length, 200);
});

test("page format commands still honor permission and readonly checks", () => {
  assert.equal(can("viewer", "write"), false);
  assert.equal(can("editor", "write"), true);
  assert.equal(can("owner", "write"), true);
  assert.equal(isReadOnly("viewer"), true);
  assert.equal(isReadOnly("editor"), false);
  const cmd = validateInputCommand({
    view_id: "viewPerm",
    txn_id: "perm1",
    seq: 1,
    kind: "writer.setHeaderFooter",
    payload: { kind: "header", variant: "default", slot: null }
  });
  assert.equal(cmd.kind, "writer.setHeaderFooter");
});
