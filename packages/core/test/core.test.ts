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
  aiIdentityUsername,
  applyCommand,
  buildA11yMirror,
  buildMessages,
  can,
  createDocData,
  createI18n,
  decodeFrame,
  detectConflict,
  DocSession,
  docHash,
  encodeFrame,
  FRAME_TYPE_TILE_PNG,
  makeTilePng,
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
  TfoError
} from "../src/index.ts";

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
    "calc.set", "slide.update", "impress.addSlide", "impress.deleteSlide", "impress.insertSlide",
    "doc.setTitle", "undo", "redo"
  ];
  assert.deepEqual([...AI_DOCUMENT_COMMAND_KINDS].sort(), allKinds.sort());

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
  assert.match(requestBody, /user-only settings/);
  assert.match(requestBody, /Current document JSON/);
});
