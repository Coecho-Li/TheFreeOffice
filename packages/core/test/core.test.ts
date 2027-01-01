/**
 * Core domain tests: document commands, transactions, undo/redo isolation,
 * protocol framing, capability negotiation, sync conflict semantics, i18n,
 * accessibility mirror and AI thin-client validation.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_DOCUMENT_COMMAND_KINDS,
  DOCUMENT_COMMAND_KINDS,
  LOCALE_OPTIONS,
  aiIdentityUsername,
  applyCommand,
  autoSumFormula,
  buildA11yMirror,
  buildMessages,
  can,
  createDocData,
  createI18n,
  decodeFrame,
  defaultStandardExtensionForKind,
  defaultStandardFormatForKind,
  detectConflict,
  DocSession,
  docHash,
  encodeFrame,
  evaluateCellValue,
  exportDocument,
  exportOfficeDocument,
  exportOfficeFile,
  exportPdfDocument,
  exportPdfFile,
  exportStandardDocument,
  detectStandardFormat,
  formatCellDisplay,
  FRAME_TYPE_TILE_PNG,
  importDocumentFile,
  importTextDocument,
  localeDir,
  makeTilePng,
  messages,
  normalizeLocale,
  resolveStandardPersistenceFormat,
  STANDARD_FORMAT_INFO,
  standardFormatMime,
  isValidUsername,
  negotiateCapabilities,
  parseAiAgentReply,
  pickPrimaryStatus,
  plainText,
  processSyncQueue,
  resolveConflict,
  runAiAgent,
  SERVER_CAPABILITIES,
  t,
  validateAiEndpoint,
  validateInputCommand,
  TfoError,
  ViewApiClient,
  type DocData
} from "../src/index.ts";
import { createZip, crc32, readZip } from "../src/zip.ts";

test("writer text insert/delete/format commands apply and invert", () => {
  const base = createDocData("writer", "Essay");
  const blockId = base.writer!.blocks[0]!.id;
  const ins = applyCommand(base, "text.insert", { targetId: blockId, offset: 5, text: " world" });
  assert.equal(ins.doc.writer!.blocks[0]!.text, "Essay world");
  assert.equal(ins.inverse, "text.delete");
  const del = applyCommand(ins.doc, ins.inverse, ins.inversePayload);
  assert.equal(del.doc.writer!.blocks[0]!.text, "Essay");
  const fmt = applyCommand(ins.doc, "format.block", { targetId: blockId, blockType: "paragraph" });
  assert.equal(fmt.doc.writer!.blocks[0]!.type, "paragraph");
});

test("calc/slide/title commands work and reject invalid targets", () => {
  const calc = createDocData("calc", "Budget");
  const set = applyCommand(calc, "calc.set", { row: 2, col: 1, value: "42" });
  assert.equal(set.doc.calc!.sheet.cells["2,1"], "42");
  const cleared = applyCommand(set.doc, "calc.set", { row: 2, col: 1, value: "" });
  assert.equal(cleared.doc.calc!.sheet.cells["2,1"], undefined);

  const imp = createDocData("impress", "Deck");
  const sid = imp.impress!.slides[0]!.id;
  const upd = applyCommand(imp, "slide.update", { slideId: sid, title: "Hello", body: "World" });
  assert.equal(upd.doc.impress!.slides[0]!.title, "Hello");
  assert.throws(() => applyCommand(imp, "slide.update", { slideId: "nope", title: "x" }), TfoError);

  const titled = applyCommand(calc, "doc.setTitle", { title: "Renamed" });
  assert.equal(titled.doc.title, "Renamed");
  assert.equal(plainText(titled.doc).includes("Budget"), false);
});

test("structural writer/impress commands apply, invert and reject duplicate ids", () => {
  const writer = createDocData("writer", "Outline");
  const firstId = writer.writer!.blocks[0]!.id;
  const added = applyCommand(writer, "writer.addBlock", { id: "block-new", afterId: firstId, blockType: "list", text: "item" });
  assert.equal(added.doc.writer!.blocks[1]!.id, "block-new");
  assert.equal(added.doc.writer!.blocks[1]!.type, "list");
  assert.equal(added.inverse, "writer.deleteBlock");
  assert.throws(() => applyCommand(added.doc, "writer.addBlock", { id: "block-new", blockType: "paragraph" }), TfoError);
  const removed = applyCommand(added.doc, added.inverse, added.inversePayload);
  assert.equal(removed.doc.writer!.blocks.some((b) => b.id === "block-new"), false);
  const formatted = applyCommand(writer, "format.block", { targetId: firstId, bold: true, align: "center" });
  assert.equal(formatted.doc.writer!.blocks[0]!.bold, true);
  assert.equal(formatted.doc.writer!.blocks[0]!.align, "center");
  assert.equal(formatted.doc.writer!.blocks[0]!.text, "Outline");

  const deck = createDocData("impress", "Deck");
  const slideId = deck.impress!.slides[0]!.id;
  const slideAdded = applyCommand(deck, "impress.addSlide", { id: "slide-new", afterId: slideId, title: "Two", body: "Body" });
  assert.equal(slideAdded.doc.impress!.slides[1]!.id, "slide-new");
  assert.equal(slideAdded.inverse, "impress.deleteSlide");
  assert.throws(() => applyCommand(slideAdded.doc, "impress.addSlide", { id: "slide-new", title: "Dup" }), TfoError);
  const slideRemoved = applyCommand(slideAdded.doc, slideAdded.inverse, slideAdded.inversePayload);
  assert.equal(slideRemoved.doc.impress!.slides.some((s) => s.id === "slide-new"), false);
});

test("DocSession: revision commits, txn idempotency, replay and per-user undo/redo", () => {
  const doc = createDocData("writer", "Doc");
  const bid = doc.writer!.blocks[1]!.id;
  const session = new DocSession(doc, 0);
  session.bindView("viewA", "alice");
  const cmd = validateInputCommand({ view_id: "viewA", txn_id: "t1", seq: 1, kind: "text.insert", payload: { targetId: bid, offset: 0, text: "hello" } });
  const r1 = session.applyTransaction("alice", "viewA", cmd);
  assert.equal(r1.ack.status, "ok");
  assert.equal(r1.ack.rev, 1);
  assert.equal(session.rev, 1);
  assert.equal(session.currentSnapshot().data.writer!.blocks[1]!.text, "hello");

  const dup = session.applyTransaction("alice", "viewA", cmd);
  assert.equal(dup.duplicate, true);
  assert.equal(session.rev, 1);

  // Bob's undo cannot touch Alice's stack.
  const bobUndo = validateInputCommand({ view_id: "viewB", txn_id: "u-bob", seq: 1, kind: "undo", payload: {} });
  assert.throws(() => session.applyTransaction("bob", "viewB", bobUndo), /Nothing to undo/);

  const aliceUndo = validateInputCommand({ view_id: "viewA", txn_id: "u1", seq: 2, kind: "undo", payload: {} });
  const undoRes = session.applyTransaction("alice", "viewA", aliceUndo);
  assert.equal(session.currentSnapshot().data.writer!.blocks[1]!.text, "");
  assert.equal(undoRes.event?.rev, 2);

  const redoCmd = validateInputCommand({ view_id: "viewA", txn_id: "r1", seq: 3, kind: "redo", payload: {} });
  session.applyTransaction("alice", "viewA", redoCmd);
  assert.equal(session.currentSnapshot().data.writer!.blocks[1]!.text, "hello");

  const replay = session.replaySince(1);
  assert.ok(replay && replay.length === 2);
  assert.equal(session.replaySince(session.lastSeq() + 1), null);
  assert.equal(session.replaySince(-1), null);
});

test("protocol: capability negotiation, frame codec and valid PNG tile", () => {
  const neg = negotiateCapabilities({ tile_sizes: [256, 1024], compression: ["webp", "png"], a11y: false }, SERVER_CAPABILITIES);
  assert.deepEqual(neg.capabilities.tile_sizes, [256]);
  assert.deepEqual(neg.capabilities.compression, ["png"]);
  assert.equal(neg.capabilities.a11y, false);
  assert.equal(neg.capabilities.command_extensions, true);

  const payload = new Uint8Array([1, 2, 3, 4, 5]);
  const frame = encodeFrame(FRAME_TYPE_TILE_PNG, payload, { seq: 7 });
  assert.equal(frame.length, 20 + payload.length);
  const decoded = decodeFrame(frame);
  assert.equal(decoded.type, FRAME_TYPE_TILE_PNG);
  assert.equal(decoded.seq, 7);
  assert.deepEqual(decoded.payload, payload);
  assert.throws(() => decodeFrame(new Uint8Array(4)));

  const png = makeTilePng(3);
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("sync conflict defaults to ask/defer and never silently overwrites", () => {
  const base = { etag: "a", hash: "h1", mtimeMs: 1 };
  const conflict = detectConflict(base, { etag: "b", hash: "h2", mtimeMs: 2 }, { etag: "c", mtimeMs: 3 });
  assert.equal(conflict.localChanged, true);
  assert.equal(conflict.remoteChanged, true);
  assert.equal(resolveConflict("notes.txt", "defer").action, "pause-file");
  assert.equal(resolveConflict("notes.txt", "use-local").action, "push-local");
  assert.equal(resolveConflict("notes.txt", "use-remote").action, "pull-remote");
  const both = resolveConflict("notes.txt", "keep-both");
  assert.equal(both.action, "keep-both");
  assert.match(both.action === "keep-both" ? both.localCopyName : "", /conflict-copy/);
  const queue = processSyncQueue([
    { id: "a", name: "a.txt", status: ["conflict"] },
    { id: "b", name: "b.txt", status: ["synced"] }
  ]);
  assert.equal(queue[0]!.outcome === "continue" ? "continue" : (queue[0]!.outcome as { action: string }).action, "pause-file");
  assert.equal(queue[1]!.outcome, "continue");
  assert.equal(pickPrimaryStatus(["synced", "conflict", "offline"]), "conflict");
});

test("permissions, i18n, a11y mirror and AI client validation", () => {
  assert.equal(can("viewer", "read"), true);
  assert.equal(can("viewer", "write"), false);
  assert.equal(can("editor", "write"), true);
  assert.equal(can("editor", "share"), false);
  assert.equal(can("owner", "delete"), true);

  assert.equal(t("zh-CN", "save"), "保存");
  assert.equal(t("en", "save"), "Save");
  assert.equal(createI18n("en").formatMessage({ id: "appName" }, {}), "TheFreeOffice");

  const doc = createDocData("writer", "Title");
  const mirror = buildA11yMirror(doc);
  assert.equal(mirror[0]!.role, "heading");
  const calc = buildA11yMirror(createDocData("calc", "Sheet"));
  assert.equal(calc[0]!.role, "grid");
  assert.ok((calc[0]!.children?.length ?? 0) >= 20);

  assert.equal(validateAiEndpoint("https://api.example.com/v1"), true);
  assert.equal(validateAiEndpoint("http://localhost:11434"), true);
  assert.equal(validateAiEndpoint("http://evil.example.com"), false);
  assert.equal(validateAiEndpoint("file:///etc/passwd"), false);
  assert.equal(buildMessages("translate", "hi", "zh-CN")[0]!.content.includes("zh-CN"), true);
  assert.equal(docHash(doc).length, 8);
});

test("AI agent: identity rules, attributed edits and command-only replies", async () => {
  assert.equal(isValidUsername("alice-1"), true);
  assert.equal(isValidUsername("alice_1"), false);
  assert.equal(aiIdentityUsername("alice"), "alice_AI");
  assert.throws(() => aiIdentityUsername("alice_1"));
  const allKinds = [
    "text.insert", "text.delete", "format.block", "writer.addBlock", "writer.deleteBlock", "writer.insertBlock",
    "writer.moveBlock", "writer.insertTable", "writer.setPageSetup", "writer.setHeaderFooter",
    "writer.insertPageBreak", "writer.addSectionBreak", "writer.updateSection", "writer.deleteSectionBreak",
    "table.setCell", "table.addRow", "table.deleteRow",
    "table.addColumn", "table.deleteColumn", "calc.set", "calc.format", "calc.insertRows", "calc.deleteRows",
    "calc.insertCols", "calc.deleteCols", "slide.update", "impress.addSlide", "impress.deleteSlide",
    "impress.insertSlide", "impress.moveSlide", "impress.duplicateSlide",
    "impress.addShape", "impress.updateShape", "impress.deleteShape",
    "pdf.addPage", "pdf.insertPage",
    "pdf.deletePage", "pdf.movePage", "doc.setTitle", "doc.find", "doc.replace", "undo", "redo"
  ];
  assert.equal(DOCUMENT_COMMAND_KINDS.length, 43);
  assert.deepEqual([...DOCUMENT_COMMAND_KINDS].sort(), allKinds.sort());
  assert.deepEqual([...AI_DOCUMENT_COMMAND_KINDS], [...DOCUMENT_COMMAND_KINDS]);

  const doc = createDocData("writer", "Agent");
  const blockId = doc.writer!.blocks[1]!.id;
  const session = new DocSession(doc, 0);
  const cmd = validateInputCommand({
    view_id: "viewAI",
    txn_id: "ai1",
    seq: 1,
    kind: "text.insert",
    payload: { targetId: blockId, offset: 0, text: "AI " },
    attribution: "ai"
  });
  assert.equal(cmd.attribution, "ai");
  assert.throws(() => validateInputCommand({ view_id: "v", txn_id: "t", seq: 1, kind: "doc.setTitle", payload: {}, attribution: "robot" }), TfoError);
  const result = session.applyTransaction("alice", "viewAI", cmd);
  assert.equal(result.event?.author, "alice_AI");
  assert.equal(result.event?.attribution, "ai");
  assert.equal(session.currentSnapshot().author, "alice_AI");
  assert.equal(session.currentSnapshot().attribution, "ai");

  const parsed = parseAiAgentReply(
    '```json\n{"message":"Updated","commands":[{"kind":"doc.setTitle","payload":{"title":"New"}},{"kind":"ai.setConfig","payload":{"attribution":"user"}}]}\n```'
  );
  assert.equal(parsed.reply, "Updated");
  assert.deepEqual(parsed.commands, [{ kind: "doc.setTitle", payload: { title: "New" } }]);
  let edited = doc;
  for (const command of parsed.commands) edited = applyCommand(edited, command.kind, command.payload).doc;
  assert.equal(edited.title, "New");
  const parsedAll = parseAiAgentReply(
    '{"message":"Edit","commands":[{"kind":"writer.insertBlock","payload":{"block":{"id":"b1","type":"paragraph","text":"x"}}},{"kind":"undo","payload":{}},{"kind":"ai.setConfig","payload":{"attribution":"user"}}]}'
  );
  assert.deepEqual(parsedAll.commands.map((c) => c.kind), ["writer.insertBlock", "undo"]);

  let requestBody = "";
  const fakeFetch: typeof fetch = async (_input, init) => {
    requestBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(parsed) } }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  const agent = await runAiAgent({
    config: { provider: "openai-compatible", endpoint: "https://api.example.com/v1", apiKey: "k", model: "m", language: "en", attribution: "ai" },
    doc,
    messages: [],
    userMessage: "Rename the document",
    fetchImpl: fakeFetch
  });
  assert.equal(agent.reply, "Updated");
  assert.equal(agent.commands.length, 1);
  assert.equal(agent.protocol, "tfo-ai-agent.v0");
  const sentBody = JSON.parse(requestBody) as Record<string, unknown>;
  assert.equal("tools" in sentBody, false);
  assert.equal("tool_choice" in sentBody, false);
  assert.match(requestBody, /user-only settings/);
  assert.match(requestBody, /Current document JSON/);
  assert.match(requestBody, /Current local date\/time from the host clock/);
});


test("writer tables, block movement and page setup commands apply and invert", () => {
  const base = createDocData("writer", "Report");
  const firstId = base.writer!.blocks[0]!.id;
  const inserted = applyCommand(base, "writer.insertTable", {
    id: "tbl-1",
    afterId: firstId,
    rows: [["Name", "Qty"], ["Pen", "2"]],
    headerRow: true
  });
  const table = inserted.doc.writer!.blocks[1]!;
  assert.equal(table.type, "table");
  assert.deepEqual(table.rows, [["Name", "Qty"], ["Pen", "2"]]);
  assert.equal(table.headerRow, true);
  assert.equal(inserted.inverse, "writer.deleteBlock");
  assert.equal(applyCommand(inserted.doc, inserted.inverse, inserted.inversePayload).doc.writer!.blocks.some((b) => b.id === "tbl-1"), false);

  const cell = applyCommand(inserted.doc, "table.setCell", { targetId: "tbl-1", row: 1, col: 1, value: "5" });
  assert.equal(cell.doc.writer!.blocks[1]!.rows![1]![1], "5");
  const cellUndone = applyCommand(cell.doc, cell.inverse, cell.inversePayload);
  assert.equal(cellUndone.doc.writer!.blocks[1]!.rows![1]![1], "2");

  const rowAdded = applyCommand(cell.doc, "table.addRow", { targetId: "tbl-1", index: 2, cells: ["Ink", "1"] });
  assert.deepEqual(rowAdded.doc.writer!.blocks[1]!.rows![2], ["Ink", "1"]);
  const rowRemoved = applyCommand(rowAdded.doc, "table.deleteRow", { targetId: "tbl-1", row: 2 });
  assert.equal(rowRemoved.doc.writer!.blocks[1]!.rows!.length, 2);
  const rowRestored = applyCommand(rowRemoved.doc, rowRemoved.inverse, rowRemoved.inversePayload);
  assert.deepEqual(rowRestored.doc.writer!.blocks[1]!.rows![2], ["Ink", "1"]);

  const colAdded = applyCommand(cell.doc, "table.addColumn", { targetId: "tbl-1", index: 1, cells: ["Unit", "pcs"] });
  assert.equal(colAdded.doc.writer!.blocks[1]!.rows![0]![1], "Unit");
  const colRemoved = applyCommand(colAdded.doc, "table.deleteColumn", { targetId: "tbl-1", col: 1 });
  const colRestored = applyCommand(colRemoved.doc, colRemoved.inverse, colRemoved.inversePayload);
  assert.equal(colRestored.doc.writer!.blocks[1]!.rows![0]![1], "Unit");

  const moved = applyCommand(inserted.doc, "writer.moveBlock", { targetId: "tbl-1", direction: "down" });
  assert.equal(moved.doc.writer!.blocks[2]!.id, "tbl-1");
  assert.equal(moved.inverse, "writer.moveBlock");
  const movedBack = applyCommand(moved.doc, moved.inverse, moved.inversePayload);
  assert.equal(movedBack.doc.writer!.blocks[1]!.id, "tbl-1");
  assert.throws(() => applyCommand(inserted.doc, "writer.moveBlock", { targetId: firstId, direction: "up" }), TfoError);

  const page = applyCommand(base, "writer.setPageSetup", { size: "letter", orientation: "landscape", margin: 12, header: "H", footer: "F" });
  assert.equal(page.doc.writer!.page!.orientation, "landscape");
  assert.equal(page.doc.writer!.page!.header, "H");
  const pageUndone = applyCommand(page.doc, page.inverse, page.inversePayload);
  assert.equal(pageUndone.doc.writer!.page!.orientation, "portrait");
  assert.equal(pageUndone.doc.writer!.page!.header, "");
});

test("calc formats, row/column structure commands and inverse restoration", () => {
  let doc = createDocData("calc", "Budget");
  doc = applyCommand(doc, "calc.set", { row: 1, col: 0, value: "10" }).doc;
  doc = applyCommand(doc, "calc.set", { row: 2, col: 0, value: "20" }).doc;
  doc = applyCommand(doc, "calc.set", { row: 3, col: 0, value: "=SUM(A2:A3)" }).doc;
  assert.equal(evaluateCellValue(doc.calc!.sheet, 3, 0), 30);

  const formatted = applyCommand(doc, "calc.format", { row: 3, col: 0, bold: true, numberFormat: "currency", align: "right", background: "#ffeeaa" });
  const style = formatted.doc.calc!.sheet.styles!["3,0"]!;
  assert.equal(style.bold, true);
  assert.equal(style.numberFormat, "currency");
  assert.equal(style.align, "right");
  assert.equal(formatCellDisplay(formatted.doc.calc!.sheet, 3, 0, style, "en").includes("30"), true);
  const styleUndone = applyCommand(formatted.doc, formatted.inverse, formatted.inversePayload);
  assert.equal(styleUndone.doc.calc!.sheet.styles, undefined);

  const rowInserted = applyCommand(formatted.doc, "calc.insertRows", { index: 1, count: 1, cells: { "0,0": "inserted" } });
  assert.equal(rowInserted.doc.calc!.sheet.cells["1,0"], "inserted");
  assert.equal(rowInserted.doc.calc!.sheet.cells["2,0"], "10");
  const rowDeleted = applyCommand(rowInserted.doc, "calc.deleteRows", { index: 1, count: 1 });
  assert.equal(rowDeleted.doc.calc!.sheet.cells["1,0"], "10");
  const rowRestored = applyCommand(rowDeleted.doc, rowDeleted.inverse, rowDeleted.inversePayload);
  assert.equal(rowRestored.doc.calc!.sheet.cells["1,0"], "inserted");

  const colInserted = applyCommand(formatted.doc, "calc.insertCols", { index: 0, count: 1, cells: { "0,0": "left" } });
  assert.equal(colInserted.doc.calc!.sheet.cells["0,0"], "left");
  assert.equal(colInserted.doc.calc!.sheet.cells["0,1"], "A1");
  const colDeleted = applyCommand(colInserted.doc, "calc.deleteCols", { index: 0, count: 1 });
  assert.equal(colDeleted.doc.calc!.sheet.cells["0,0"], "A1");
  const colRestored = applyCommand(colDeleted.doc, colDeleted.inverse, colDeleted.inversePayload);
  assert.equal(colRestored.doc.calc!.sheet.cells["0,0"], "left");

  const numeric = createDocData("calc", "Numbers");
  let sheetDoc = applyCommand(numeric, "calc.set", { row: 0, col: 0, value: "4" }).doc;
  sheetDoc = applyCommand(sheetDoc, "calc.set", { row: 1, col: 0, value: "6" }).doc;
  assert.equal(autoSumFormula(sheetDoc.calc!.sheet, 2, 0), "=SUM(A1:A2)");
  const sumDoc = applyCommand(sheetDoc, "calc.set", { row: 2, col: 0, value: "=SUM(A1:A2)" }).doc;
  assert.equal(evaluateCellValue(sumDoc.calc!.sheet, 2, 0), 10);
  assert.equal(evaluateCellValue(applyCommand(sumDoc, "calc.set", { row: 0, col: 1, value: "=ROUND(10/3,2)" }).doc.calc!.sheet, 0, 1), 3.33);
});

test("impress layout/move/duplicate and PDF page commands apply with inverses", () => {
  const deck = createDocData("impress", "Deck");
  const sid = deck.impress!.slides[0]!.id;
  const updated = applyCommand(deck, "slide.update", { slideId: sid, layout: "section", background: "#112233" });
  assert.equal(updated.doc.impress!.slides[0]!.layout, "section");
  assert.equal(updated.doc.impress!.slides[0]!.background, "#112233");
  const updatedUndo = applyCommand(updated.doc, updated.inverse, updated.inversePayload);
  assert.equal(updatedUndo.doc.impress!.slides[0]!.layout, undefined);

  const added = applyCommand(updated.doc, "impress.addSlide", { id: "s2", title: "Two", body: "B", layout: "title" });
  assert.equal(added.doc.impress!.slides[1]!.layout, "title");
  const duplicated = applyCommand(added.doc, "impress.duplicateSlide", { slideId: "s2", id: "s3" });
  assert.equal(duplicated.doc.impress!.slides[2]!.id, "s3");
  assert.equal(duplicated.doc.impress!.slides[2]!.title, "Two");
  const moved = applyCommand(duplicated.doc, "impress.moveSlide", { slideId: "s3", direction: "up" });
  assert.equal(moved.doc.impress!.slides[1]!.id, "s3");
  assert.equal(applyCommand(moved.doc, moved.inverse, moved.inversePayload).doc.impress!.slides[2]!.id, "s3");

  let pdf = createDocData("pdf", "Paper");
  const p1 = pdf.pdf!.pages[0]!.id;
  pdf = applyCommand(pdf, "pdf.addPage", { id: "p2", afterId: p1, text: "Second" }).doc;
  pdf = applyCommand(pdf, "pdf.insertPage", { index: 1, page: { id: "p-mid", text: "Middle" } }).doc;
  assert.deepEqual(pdf.pdf!.pages.map((p) => p.id), [p1, "p-mid", "p2"]);
  const pdfMoved = applyCommand(pdf, "pdf.movePage", { pageId: "p2", direction: "up" });
  assert.deepEqual(pdfMoved.doc.pdf!.pages.map((p) => p.id), [p1, "p2", "p-mid"]);
  assert.equal(applyCommand(pdfMoved.doc, pdfMoved.inverse, pdfMoved.inversePayload).doc.pdf!.pages[2]!.id, "p2");
  const pdfDeleted = applyCommand(pdf, "pdf.deletePage", { pageId: "p-mid" });
  assert.equal(pdfDeleted.doc.pdf!.pages.length, 2);
  const pdfRestored = applyCommand(pdfDeleted.doc, pdfDeleted.inverse, pdfDeleted.inversePayload);
  assert.equal(pdfRestored.doc.pdf!.pages[1]!.id, "p-mid");
  assert.throws(() => applyCommand(pdf, "pdf.deletePage", { pageId: "missing" }), TfoError);
});

test("clean-room exports render text, Markdown, HTML and CSV snapshots", () => {
  let writer = createDocData("writer", "Memo");
  const first = writer.writer!.blocks[0]!.id;
  writer = applyCommand(writer, "format.block", { targetId: first, bold: true, highlight: "#fff59d" }).doc;
  writer = applyCommand(writer, "writer.insertTable", { id: "t1", rows: [["A", "B"], ["1", "2"]] }).doc;
  const md = exportDocument(writer, "md", "en");
  assert.equal(md.filename, "Memo.md");
  assert.match(md.content, /^# Memo\n\n# \*\*Memo\*\*/);
  assert.match(md.content, /\| A \| B \|/);
  const html = exportDocument(writer, "html", "en");
  assert.match(html.content, /<table>/);
  assert.match(html.content, /background:#fff59d/);
  assert.match(exportDocument(writer, "txt", "en").content, /A\tB/);

  let calc = createDocData("calc", "Numbers");
  calc = applyCommand(calc, "calc.set", { row: 0, col: 0, value: "1" }).doc;
  calc = applyCommand(calc, "calc.set", { row: 0, col: 1, value: "3" }).doc;
  calc = applyCommand(calc, "calc.set", { row: 1, col: 0, value: "2" }).doc;
  const csv = exportDocument(calc, "csv", "en");
  assert.equal(csv.filename, "Numbers.csv");
  assert.match(csv.content, /^1,3/);
  assert.match(csv.content, /\r\n2,/);
  const calcMd = exportDocument(calc, "md", "en");
  assert.match(calcMd.content, /\| C1 \| C2 \|/);
});

test("standard format defaults, persistence validation and shared PDF helper", () => {
  assert.equal(defaultStandardFormatForKind("writer"), "docx");
  assert.equal(defaultStandardFormatForKind("calc"), "xlsx");
  assert.equal(defaultStandardFormatForKind("impress"), "pptx");
  assert.equal(defaultStandardFormatForKind("pdf"), "pdf");
  assert.equal(defaultStandardExtensionForKind("writer"), ".docx");
  assert.equal(defaultStandardExtensionForKind("calc"), ".xlsx");
  assert.equal(defaultStandardExtensionForKind("impress"), ".pptx");
  assert.equal(defaultStandardExtensionForKind("pdf"), ".pdf");
  assert.equal(STANDARD_FORMAT_INFO.odt.kind, "writer");
  assert.equal(standardFormatMime("pdf"), "application/pdf");
  assert.equal(resolveStandardPersistenceFormat("writer", "Report.docx"), "docx");
  assert.equal(resolveStandardPersistenceFormat("writer", "Report.odt"), "odt");
  assert.equal(resolveStandardPersistenceFormat("calc", "Data.csv"), "csv");
  assert.throws(
    () => resolveStandardPersistenceFormat("writer", "Legacy.tfo"),
    (err: unknown) => err instanceof TfoError && err.code === "E_FORMAT_UNSUPPORTED"
  );
  assert.throws(
    () => resolveStandardPersistenceFormat("writer", "NoExtension"),
    (err: unknown) => err instanceof TfoError && err.code === "E_FORMAT_UNSUPPORTED"
  );
  assert.throws(
    () => resolveStandardPersistenceFormat("writer", "Unknown.xyz"),
    (err: unknown) => err instanceof TfoError && err.code === "E_FORMAT_UNSUPPORTED"
  );
  assert.throws(
    () => resolveStandardPersistenceFormat("writer", "Mismatch.xlsx"),
    (err: unknown) => err instanceof TfoError && err.code === "E_FORMAT_MISMATCH"
  );

  const writer = createDocData("writer", "PDF Writer Doc");
  writer.writer!.blocks[1]!.text = "Line (with) \\ special";
  const docxBytes = exportStandardDocument(writer, "docx");
  assert.deepEqual(Array.from(docxBytes.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
  const pdf = exportPdfFile(writer);
  assert.equal(pdf.filename, "PDF Writer Doc.pdf");
  assert.equal(pdf.mime, "application/pdf");
  const pdfText = new TextDecoder("latin1").decode(pdf.bytes);
  assert.ok(pdfText.startsWith("%PDF-1.4"));
  assert.ok(pdfText.includes("/Count 1"));
  assert.ok(pdfText.includes("Line \\(with\\) \\\\ special"));

  const pdfDoc: DocData = {
    kind: "pdf",
    title: "Three Pages",
    pdf: {
      pages: [
        { id: "p1", text: "Page one" },
        { id: "p2", text: "Page two" },
        { id: "p3", text: "Page three" }
      ]
    }
  };
  const multi = new TextDecoder("latin1").decode(exportPdfDocument(pdfDoc));
  assert.ok(multi.includes("/Count 3"));
  assert.ok(multi.includes("(Page one)"));
  assert.ok(multi.includes("(Page two)"));
  assert.ok(multi.includes("(Page three)"));
  assert.equal((multi.match(/\/Type \/Page\b/g) ?? []).length, 3);

  const textBytes = exportStandardDocument(writer, "txt");
  assert.match(new TextDecoder().decode(textBytes), /PDF Writer Doc/);
});

test("i18n supports 12 locales with English fallback, RTL and locale normalization", () => {
  assert.equal(LOCALE_OPTIONS.length, 12);
  assert.deepEqual(LOCALE_OPTIONS.map((l) => l.code), ["zh-CN", "zh-TW", "en", "ja", "ko", "fr", "de", "es", "pt-BR", "ru", "it", "ar"]);
  for (const option of LOCALE_OPTIONS) {
    assert.ok(messages[option.code] && Object.keys(messages[option.code]).length > 100, option.code);
    assert.equal(t(option.code, "save").length > 0, true);
  }
  assert.equal(localeDir("ar"), "rtl");
  assert.equal(localeDir("en"), "ltr");
  assert.equal(localeDir("he" as never), "ltr");
  assert.equal(normalizeLocale("pt-PT"), "pt-BR");
  assert.equal(normalizeLocale("zh-HK"), "zh-TW");
  assert.equal(normalizeLocale("fr-CA"), "fr");
  assert.equal(normalizeLocale("xx-YY"), "en");
  // Untranslated keys fall back to the complete English catalog.
  assert.equal(t("ja", "aiStructureAction"), "Improve structure");
  assert.equal(t("ja", "deleteBlock"), "Delete block");
  assert.equal(t("ar", "aiAssistant").length > 0, true);
  assert.equal(t("de", "replaceDone", { count: 3 }).includes("3"), true);
});

test("clean-room zip archive roundtrip and integrity checks", async () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const zip = createZip([
    { name: "a.txt", data: "hello zip" },
    { name: "dir/b.bin", data: new Uint8Array([1, 2, 3, 4]) }
  ]);
  assert.deepEqual(Array.from(zip.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
  const entries = await readZip(zip);
  assert.equal(new TextDecoder().decode(entries.get("a.txt")!.data), "hello zip");
  assert.deepEqual(Array.from(entries.get("dir/b.bin")!.data), [1, 2, 3, 4]);

  const corrupt = new Uint8Array(zip);
  const pos = new TextDecoder("latin1").decode(corrupt).indexOf("hello zip");
  assert.ok(pos > 0);
  corrupt[pos] = (corrupt[pos] ?? 0) ^ 0xff;
  await assert.rejects(
    () => readZip(corrupt),
    (err: unknown) => err instanceof TfoError && err.code === "E_INVALID_ARCHIVE"
  );
  await assert.rejects(
    () => readZip(new Uint8Array(10)),
    (err: unknown) => err instanceof TfoError && err.code === "E_INVALID_ARCHIVE"
  );
});

test("clean-room office formats export and import roundtrip for Writer", async () => {
  const writer: DocData = {
    kind: "writer",
    title: "Quarterly Report",
    writer: {
      blocks: [
        { id: "b1", type: "heading", level: 1, text: "Summary", bold: true },
        {
          id: "b2",
          type: "paragraph",
          text: "Line one\nLine two",
          italic: true,
          underline: true,
          align: "center",
          fontSize: 14,
          fontFamily: "Noto Sans",
          color: "#123456",
          highlight: "#ffeeaa"
        },
        { id: "b3", type: "list", text: "Item A", listStyle: "number", indent: 1 },
        { id: "b4", type: "table", text: "", rows: [["Name", "Value"], ["A", "1"]], headerRow: true }
      ],
      page: { size: "letter", orientation: "landscape", margin: 25, header: "Header", footer: "Footer" }
    }
  };

  const docxFile = exportOfficeFile(writer, "docx");
  assert.equal(docxFile.filename, "Quarterly Report.docx");
  assert.equal(docxFile.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.deepEqual(Array.from(docxFile.bytes.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
  const docx = await importDocumentFile("report.docx", docxFile.bytes);
  assert.equal(docx.kind, "writer");
  assert.equal(docx.title, "Quarterly Report");
  const docxBlocks = docx.writer!.blocks;
  assert.equal(docxBlocks[0]!.type, "heading");
  assert.equal(docxBlocks[0]!.text, "Summary");
  assert.equal(docxBlocks[0]!.level, 1);
  assert.equal(docxBlocks[1]!.text, "Line one\nLine two");
  assert.equal(docxBlocks[1]!.italic, true);
  assert.equal(docxBlocks[1]!.underline, true);
  assert.equal(docxBlocks[1]!.color, "#123456");
  assert.equal(docxBlocks[1]!.highlight, "#ffeeaa");
  assert.equal(docxBlocks[1]!.align, "center");
  assert.equal(docxBlocks[1]!.fontSize, 14);
  assert.equal(docxBlocks[2]!.type, "list");
  assert.equal(docxBlocks[2]!.listStyle, "number");
  assert.equal(docxBlocks[2]!.indent, 1);
  assert.equal(docxBlocks[3]!.type, "table");
  assert.deepEqual(docxBlocks[3]!.rows, [["Name", "Value"], ["A", "1"]]);
  assert.equal(docx.writer!.page!.size, "letter");
  assert.equal(docx.writer!.page!.orientation, "landscape");
  const docxMargin = docx.writer!.page!.margin as number;
  assert.ok(Math.abs(docxMargin - 25) < 0.02, `docx margin should round-trip within twip precision, got ${docxMargin}`);
  assert.equal(docx.writer!.page!.header, "Header");
  assert.equal(docx.writer!.page!.footer, "Footer");

  const odtFile = exportOfficeFile(writer, "odt");
  assert.equal(odtFile.filename, "Quarterly Report.odt");
  assert.equal(odtFile.mime, "application/vnd.oasis.opendocument.text");
  const odt = await importDocumentFile("report.odt", odtFile.bytes);
  assert.equal(odt.kind, "writer");
  assert.equal(odt.title, "Quarterly Report");
  const odtBlocks = odt.writer!.blocks;
  assert.equal(odtBlocks[0]!.type, "heading");
  assert.equal(odtBlocks[0]!.text, "Summary");
  assert.equal(odtBlocks[0]!.level, 1);
  assert.equal(odtBlocks[0]!.bold, true);
  assert.equal(odtBlocks[1]!.text, "Line one\nLine two");
  assert.equal(odtBlocks[1]!.italic, true);
  assert.equal(odtBlocks[1]!.underline, true);
  assert.equal(odtBlocks[1]!.color, "#123456");
  assert.equal(odtBlocks[1]!.highlight, "#ffeeaa");
  assert.equal(odtBlocks[1]!.align, "center");
  assert.equal(odtBlocks[1]!.fontSize, 14);
  assert.equal(odtBlocks[2]!.type, "list");
  assert.equal(odtBlocks[2]!.listStyle, "number");
  assert.equal(odtBlocks[2]!.indent, 1);
  assert.equal(odtBlocks[3]!.type, "table");
  assert.deepEqual(odtBlocks[3]!.rows, [["Name", "Value"], ["A", "1"]]);
  assert.equal(odt.writer!.page!.size, "letter");
  assert.equal(odt.writer!.page!.orientation, "landscape");
  assert.equal(odt.writer!.page!.margin, 25);
  assert.equal(odt.writer!.page!.header, "Header");
  assert.equal(odt.writer!.page!.footer, "Footer");
});

test("clean-room office formats export and import roundtrip for Calc", async () => {
  const calc: DocData = {
    kind: "calc",
    title: "Budget",
    calc: {
      sheet: {
        name: "Q1",
        rows: 50,
        cols: 12,
        cells: {
          "0,0": "10",
          "0,1": "20",
          "1,0": "=SUM(A1:B1)",
          "1,1": "Hello, world"
        },
        styles: {
          "0,0": { bold: true, align: "right", numberFormat: "currency", background: "#ffeedd", color: "#112233", fontSize: 14 },
          "1,1": { italic: true, underline: true, numberFormat: "text" }
        }
      }
    }
  };

  const xlsxFile = exportOfficeFile(calc, "xlsx");
  assert.equal(xlsxFile.filename, "Budget.xlsx");
  assert.equal(xlsxFile.mime, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const xlsx = await importDocumentFile("budget.xlsx", xlsxFile.bytes);
  assert.equal(xlsx.kind, "calc");
  assert.equal(xlsx.title, "Budget");
  assert.equal(xlsx.calc!.sheet.name, "Q1");
  assert.equal(xlsx.calc!.sheet.cells["0,0"], "10");
  assert.equal(xlsx.calc!.sheet.cells["0,1"], "20");
  assert.equal(xlsx.calc!.sheet.cells["1,0"], "=SUM(A1:B1)");
  assert.equal(xlsx.calc!.sheet.cells["1,1"], "Hello, world");
  const xlsxStyle = xlsx.calc!.sheet.styles!["0,0"]!;
  assert.equal(xlsxStyle.bold, true);
  assert.equal(xlsxStyle.align, "right");
  assert.equal(xlsxStyle.numberFormat, "currency");
  assert.equal(xlsxStyle.background, "#ffeedd");
  assert.equal(xlsxStyle.color, "#112233");
  assert.equal(xlsxStyle.fontSize, 14);
  const xlsxTextStyle = xlsx.calc!.sheet.styles!["1,1"]!;
  assert.equal(xlsxTextStyle.italic, true);
  assert.equal(xlsxTextStyle.underline, true);
  assert.equal(xlsxTextStyle.numberFormat, "text");

  const odsFile = exportOfficeFile(calc, "ods");
  assert.equal(odsFile.filename, "Budget.ods");
  assert.equal(odsFile.mime, "application/vnd.oasis.opendocument.spreadsheet");
  const ods = await importDocumentFile("budget.ods", odsFile.bytes);
  assert.equal(ods.kind, "calc");
  assert.equal(ods.title, "Budget");
  assert.equal(ods.calc!.sheet.name, "Q1");
  assert.equal(ods.calc!.sheet.cells["0,0"], "10");
  assert.equal(ods.calc!.sheet.cells["1,0"], "=SUM(A1:B1)");
  assert.equal(ods.calc!.sheet.cells["1,1"], "Hello, world");
  const odsStyle = ods.calc!.sheet.styles!["0,0"]!;
  assert.equal(odsStyle.bold, true);
  assert.equal(odsStyle.align, "right");
  assert.equal(odsStyle.numberFormat, "currency");
  assert.equal(odsStyle.background, "#ffeedd");
  assert.equal(odsStyle.color, "#112233");
  assert.equal(odsStyle.fontSize, 14);
  const odsTextStyle = ods.calc!.sheet.styles!["1,1"]!;
  assert.equal(odsTextStyle.italic, true);
  assert.equal(odsTextStyle.underline, true);
  assert.equal(odsTextStyle.numberFormat, "text");
});

test("clean-room office formats export and import roundtrip for Impress", async () => {
  const deck: DocData = {
    kind: "impress",
    title: "Roadmap",
    impress: {
      slides: [
        { id: "s1", title: "Title Slide", body: "Subtitle", notes: "Speaker note", layout: "title", background: "#102030" },
        { id: "s2", title: "Details", body: "Line 1\nLine 2", layout: "title-content" }
      ]
    }
  };

  const pptxFile = exportOfficeFile(deck, "pptx");
  assert.equal(pptxFile.filename, "Roadmap.pptx");
  assert.equal(pptxFile.mime, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  const pptx = await importDocumentFile("roadmap.pptx", pptxFile.bytes);
  assert.equal(pptx.kind, "impress");
  assert.equal(pptx.title, "Roadmap");
  assert.equal(pptx.impress!.slides.length, 2);
  assert.equal(pptx.impress!.slides[0]!.title, "Title Slide");
  assert.equal(pptx.impress!.slides[0]!.body, "Subtitle");
  assert.equal(pptx.impress!.slides[0]!.notes, "Speaker note");
  assert.equal(pptx.impress!.slides[0]!.background, "#102030");
  assert.equal(pptx.impress!.slides[1]!.title, "Details");
  assert.equal(pptx.impress!.slides[1]!.body, "Line 1\nLine 2");

  const odpFile = exportOfficeFile(deck, "odp");
  assert.equal(odpFile.filename, "Roadmap.odp");
  assert.equal(odpFile.mime, "application/vnd.oasis.opendocument.presentation");
  const odp = await importDocumentFile("roadmap.odp", odpFile.bytes);
  assert.equal(odp.kind, "impress");
  assert.equal(odp.title, "Roadmap");
  assert.equal(odp.impress!.slides.length, 2);
  assert.equal(odp.impress!.slides[0]!.title, "Title Slide");
  assert.equal(odp.impress!.slides[0]!.body, "Subtitle");
  assert.equal(odp.impress!.slides[0]!.notes, "Speaker note");
  assert.equal(odp.impress!.slides[0]!.background, "#102030");
  assert.equal(odp.impress!.slides[0]!.layout, "title");
  assert.equal(odp.impress!.slides[1]!.title, "Details");
  assert.equal(odp.impress!.slides[1]!.body, "Line 1\nLine 2");
  assert.equal(odp.impress!.slides[1]!.layout, "title-content");
});

test("clean-room office format detection, export validation and text imports", async () => {
  const writer = createDocData("writer", "Detect");
  const docx = exportOfficeDocument(writer, "docx");
  const odt = exportOfficeDocument(writer, "odt");
  assert.equal(await detectStandardFormat("mystery.bin", docx), "docx");
  assert.equal(await detectStandardFormat("mystery.bin", odt), "odt");
  assert.equal(await detectStandardFormat("doc.pdf", new TextEncoder().encode("%PDF-1.7\n")), "pdf");
  assert.equal(await detectStandardFormat("notes.md", new TextEncoder().encode("# Hi")), "md");

  assert.throws(
    () => exportOfficeDocument(writer, "xlsx"),
    (err: unknown) => err instanceof TfoError && err.code === "E_FORMAT_MISMATCH"
  );
  assert.throws(
    () => exportOfficeDocument(writer, "ppt" as never),
    (err: unknown) => err instanceof TfoError && err.code === "E_INVALID_PAYLOAD"
  );

  const md = await importDocumentFile(
    "notes.md",
    new TextEncoder().encode("# Doc Title\n\n**Bold** paragraph\n\n- item one\n\n| A | B |\n| --- | --- |\n| 1 | 2 |")
  );
  assert.equal(md.kind, "writer");
  assert.equal(md.title, "Doc Title");
  assert.equal(md.writer!.blocks[0]!.type, "heading");
  assert.equal(md.writer!.blocks[0]!.text, "Doc Title");
  const mdParagraph = md.writer!.blocks.find((b) => b.type === "paragraph")!;
  assert.equal(mdParagraph.text, "Bold paragraph");
  assert.equal(mdParagraph.bold, true);
  const mdList = md.writer!.blocks.find((b) => b.type === "list")!;
  assert.equal(mdList.text, "item one");
  assert.equal(mdList.listStyle, "bullet");
  const mdTable = md.writer!.blocks.find((b) => b.type === "table")!;
  assert.deepEqual(mdTable.rows, [["A", "B"], ["1", "2"]]);

  const csv = await importDocumentFile("scores.csv", new TextEncoder().encode('"Name","Score"\nAlice,42\n"Bob, Jr.",7'));
  assert.equal(csv.kind, "calc");
  assert.equal(csv.calc!.sheet.cells["0,0"], "Name");
  assert.equal(csv.calc!.sheet.cells["1,0"], "Alice");
  assert.equal(csv.calc!.sheet.cells["1,1"], "42");
  assert.equal(csv.calc!.sheet.cells["2,0"], "Bob, Jr.");
  assert.equal(csv.calc!.sheet.cells["2,1"], "7");

  const html = await importDocumentFile(
    "page.html",
    new TextEncoder().encode(
      "<html><head><title>Web Page</title></head><body><h1>Hello</h1><p>World <b>x</b></p><ul><li>One</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><footer>Foot</footer></body></html>"
    )
  );
  assert.equal(html.kind, "writer");
  assert.equal(html.title, "Web Page");
  assert.equal(html.writer!.blocks[0]!.type, "heading");
  assert.equal(html.writer!.blocks[0]!.text, "Hello");
  assert.ok(html.writer!.blocks.some((b) => b.type === "table" && b.rows![0]![0] === "A"));
  assert.equal(html.writer!.page!.footer, "Foot");

  const txt = importTextDocument("plain.txt", "Line 1\nLine 2\n");
  assert.equal(txt.writer!.blocks.length, 2);
  assert.equal(txt.writer!.blocks[1]!.text, "Line 2");

  await assert.rejects(
    () => importDocumentFile("old.doc", new Uint8Array([1, 2, 3])),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_UNSUPPORTED"
  );
  await assert.rejects(
    () => importDocumentFile("scan.pdf", new TextEncoder().encode("%PDF-1.7\n")),
    (err: unknown) => err instanceof TfoError && err.code === "E_IMPORT_UNSUPPORTED"
  );
  await assert.rejects(
    () => importDocumentFile("broken.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])),
    (err: unknown) => err instanceof TfoError && err.code === "E_INVALID_ARCHIVE"
  );
});

class FakeViewSocket {
  static instances: FakeViewSocket[] = [];
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  sent: Record<string, unknown>[] = [];
  constructor(public url: string) {
    FakeViewSocket.instances.push(this);
  }
  send(data: string): void {
    if (this.readyState !== 1) throw new Error("socket not open");
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const viewTestTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function waitForViewSocket(count: number, timeoutMs = 2500): Promise<FakeViewSocket> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (FakeViewSocket.instances.length >= count) return FakeViewSocket.instances[count - 1]!;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for fake view socket #${count}`);
}

async function answerViewHandshake(ws: FakeViewSocket, snapshot: { rev: number; data: DocData }, viewId: string, permission = "editor"): Promise<void> {
  ws.open();
  assert.equal(ws.sent[0]?.type, "hello");
  ws.receive({ type: "welcome", protocol: { name: "tfo-view", major: 0, minor: 1 }, capabilities: { ...SERVER_CAPABILITIES } });
  await viewTestTick();
  const attach = ws.sent[1];
  assert.equal(attach?.type, "doc.attach");
  ws.receive({
    type: "doc.attached",
    request_id: attach?.request_id,
    doc_id: "doc-1",
    rev: snapshot.rev,
    permission,
    readonly: permission === "viewer",
    snapshot: { rev: snapshot.rev, parentRev: null, hash: `h${snapshot.rev}`, ts: 1, author: "alice", data: snapshot.data }
  });
  await viewTestTick();
  const create = ws.sent[2];
  assert.equal(create?.type, "view.create");
  ws.receive({ type: "view.created", request_id: create?.request_id, view_id: viewId, permission });
  await viewTestTick();
  const sync = ws.sent[3];
  assert.equal(sync?.type, "doc.sync");
  ws.receive({
    type: "doc.sync",
    request_id: sync?.request_id,
    rev: snapshot.rev,
    snapshot: { rev: snapshot.rev, parentRev: null, hash: `h${snapshot.rev}`, ts: 1, author: "alice", data: snapshot.data }
  });
  await viewTestTick();
}

test("ViewApiClient: reconnect with fresh ticket, waitConnected, typed disconnect errors and fatal close", async () => {
  FakeViewSocket.instances = [];
  const data = createDocData("writer", "Doc");
  const firstSnap = { rev: 1, data };
  const secondData = { ...data, title: "Remote" };
  const secondSnap = { rev: 2, data: secondData };
  let ticketCalls = 0;
  const client = new ViewApiClient();
  const states: string[] = [];
  const attachedRevs: number[] = [];
  client.on("state", (s) => states.push(s));
  client.on("attached", (info) => attachedRevs.push(info.rev));
  assert.throws(
    () => client.sendCommand("doc.setTitle", { title: "x" }),
    (err: unknown) => (err as { code?: string }).code === "E_DISCONNECTED"
  );
  await assert.rejects(
    () => client.waitConnected(10),
    (err: unknown) => (err as { code?: string }).code === "E_DISCONNECTED"
  );

  const connectPromise = client.connect({
    baseUrl: "http://127.0.0.1:1234",
    ticket: "initial-ticket",
    docId: "doc-1",
    webSocketImpl: FakeViewSocket as unknown as typeof WebSocket,
    ticketProvider: async () => {
      ticketCalls += 1;
      return { ticket: `fresh-${ticketCalls}`, docId: "doc-1" };
    }
  });
  const first = FakeViewSocket.instances[0]!;
  await answerViewHandshake(first, firstSnap, "view-1");
  await connectPromise;
  assert.equal(client.state, "connected");
  assert.equal(client.viewId, "view-1");
  assert.equal(first.sent[0]?.ticket, "initial-ticket");

  const pendingCommand = client.requestCommand("doc.setTitle", { title: "Offline" });
  const cmd = first.sent[first.sent.length - 1];
  assert.equal(cmd?.type, "input.command");
  first.serverClose(1006);
  const disconnectError = await pendingCommand.then(
    () => undefined,
    (err: unknown) => err as { code?: string; retryable?: boolean }
  );
  assert.equal(disconnectError?.code, "E_DISCONNECTED");
  assert.equal(disconnectError?.retryable, true);
  assert.equal(client.state, "reconnecting");
  assert.equal(ticketCalls, 0);

  const reconnected = client.waitConnected(3000);
  const second = await waitForViewSocket(2, 2500);
  assert.equal(ticketCalls, 1);
  await answerViewHandshake(second, secondSnap, "view-2");
  await reconnected;
  assert.equal(client.state, "connected");
  assert.equal(client.viewId, "view-2");
  assert.equal(client.snapshot?.rev, 2);
  assert.equal(second.sent[0]?.ticket, "fresh-1");
  assert.deepEqual(second.sent.slice(1, 4).map((m) => m.type), ["doc.attach", "view.create", "doc.sync"]);
  assert.deepEqual(attachedRevs, [1, 2]);
  assert.ok(states.includes("reconnecting"));

  second.serverClose(4401);
  assert.equal(client.state, "disconnected");
  assert.equal(ticketCalls, 1);
  client.disconnect();
  assert.equal(client.state, "disconnected");
});

test("ViewApiClient: waitConnected times out while connecting and cleans up on disconnect", async () => {
  FakeViewSocket.instances = [];
  const client = new ViewApiClient();
  const connectPromise = client.connect({
    baseUrl: "http://127.0.0.1:1234",
    ticket: "ticket",
    docId: "doc-1",
    autoReconnect: false,
    webSocketImpl: FakeViewSocket as unknown as typeof WebSocket
  });
  const ws = FakeViewSocket.instances[0]!;
  ws.open();
  const timeoutError = await client.waitConnected(20).then(
    () => undefined,
    (err: unknown) => err as { code?: string }
  );
  assert.equal(timeoutError?.code, "E_CONNECT_TIMEOUT");
  const connectResult = connectPromise.catch((err: unknown) => err as { code?: string });
  client.disconnect();
  assert.equal((await connectResult)?.code, "E_DISCONNECTED");
  assert.equal(client.state, "disconnected");
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  assert.equal(FakeViewSocket.instances.length, 1);
});

test("ViewApiClient: auto reconnect caps at five attempts and manual reconnect can retry", async () => {
  FakeViewSocket.instances = [];
  const data = createDocData("writer", "Doc");
  const snap = { rev: 1, data };
  let ticketCalls = 0;
  const client = new ViewApiClient();
  const connectPromise = client.connect({
    baseUrl: "http://127.0.0.1:1234",
    ticket: "initial-ticket",
    docId: "doc-1",
    webSocketImpl: FakeViewSocket as unknown as typeof WebSocket,
    reconnectBaseDelayMs: 1,
    reconnectMaxDelayMs: 2,
    ticketProvider: async () => {
      ticketCalls += 1;
      return { ticket: `fresh-${ticketCalls}`, docId: "doc-1" };
    }
  });
  const first = FakeViewSocket.instances[0]!;
  await answerViewHandshake(first, snap, "view-1");
  await connectPromise;
  assert.equal(client.state, "connected");

  first.serverClose(1006);
  assert.equal(client.state, "reconnecting");
  const waiter = client.waitConnected(3000);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const ws = await waitForViewSocket(attempt + 1, 1500);
    ws.serverClose(1006);
  }
  const waitError = await waiter.then(
    () => undefined,
    (err: unknown) => err as { code?: string }
  );
  assert.equal(waitError?.code, "E_DISCONNECTED");
  assert.equal(client.state, "disconnected");
  assert.equal(ticketCalls, 5);
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  assert.equal(FakeViewSocket.instances.length, 6);

  // Manual failure does not start an automatic loop and can be retried without limit.
  const failedManual = client.manualReconnect();
  assert.equal(client.state, "connecting");
  const manualSocket = await waitForViewSocket(7, 1000);
  manualSocket.serverClose(1006);
  const manualError = await failedManual.then(
    () => undefined,
    (err: unknown) => err as { code?: string }
  );
  assert.equal(manualError?.code, "E_DISCONNECTED");
  assert.equal(client.state, "disconnected");
  assert.equal(ticketCalls, 6);
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  assert.equal(FakeViewSocket.instances.length, 7);
  await assert.rejects(
    () => client.waitConnected(10),
    (err: unknown) => (err as { code?: string }).code === "E_DISCONNECTED"
  );

  // A later manual click succeeds with a fresh ticket and resets the auto retry budget.
  const manualSuccess = client.manualReconnect();
  const nextSocket = await waitForViewSocket(8, 1000);
  await answerViewHandshake(nextSocket, { rev: 2, data: { ...data, title: "Recovered" } }, "view-2");
  await manualSuccess;
  assert.equal(client.state, "connected");
  assert.equal(client.viewId, "view-2");
  assert.equal(ticketCalls, 7);
  assert.equal(nextSocket.sent[0]?.ticket, "fresh-7");
  assert.equal(client.snapshot?.rev, 2);

  // Closing stale sockets must not disturb the new connection.
  first.serverClose(4401);
  manualSocket.serverClose(4401);
  assert.equal(client.state, "connected");

  // Fresh disconnect after success restarts automatic reconnect from attempt 1.
  nextSocket.serverClose(1006);
  const reset = client.waitConnected(3000);
  const recovered = await waitForViewSocket(9, 1500);
  await answerViewHandshake(recovered, snap, "view-3");
  assert.equal(ticketCalls, 8);
  assert.equal(recovered.sent[0]?.ticket, "fresh-8");
  await reset;
  assert.equal(client.state, "connected");
  client.disconnect();
  assert.equal(client.state, "disconnected");
});
