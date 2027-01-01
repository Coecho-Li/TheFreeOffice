/**
 * Semantic find/replace (doc.find / doc.replace) core tests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_DOCUMENT_COMMAND_GUIDE,
  AI_DOCUMENT_COMMAND_KINDS,
  DOCUMENT_COMMAND_KINDS,
  DocSession,
  SERVER_CAPABILITIES,
  TfoError,
  applyCommand,
  createDocData,
  findDocument,
  negotiateCapabilities,
  validateInputCommand,
  type DocData,
  type FindResult,
  type ReplaceResult
} from "../src/index.ts";

function hasCode(code: string) {
  return (err: unknown) => err instanceof TfoError && err.code === code;
}

function replaceResult(result: unknown): ReplaceResult {
  assert.ok(result && typeof result === "object" && (result as { kind?: string }).kind === "replace");
  return result as ReplaceResult;
}

function findResult(result: unknown): FindResult {
  assert.ok(result && typeof result === "object" && (result as { kind?: string }).kind === "find");
  return result as FindResult;
}

test("doc.find searches Writer blocks and tables with offsets, row/col and options", () => {
  const doc = createDocData("writer", "Find");
  const first = doc.writer!.blocks[0]!;
  first.text = "Cat scatter cat 中文 中";
  const second = doc.writer!.blocks[1]!;
  second.text = "hidden CAT cat";
  doc.writer!.blocks.push({
    id: "tbl",
    type: "table",
    text: "",
    rows: [
      ["cat", "dog"],
      ["Cat", "cat"]
    ]
  });

  const insensitive = findDocument(doc, { query: "cat" });
  assert.equal(insensitive.kind, "find");
  assert.equal(insensitive.match_count, 8);
  assert.equal(insensitive.truncated, false);
  assert.deepEqual(
    insensitive.matches.map((m) => [m.targetId, m.row ?? null, m.col ?? null, m.offset, m.text]),
    [
      [first.id, null, null, 0, "Cat"],
      [first.id, null, null, 5, "cat"],
      [first.id, null, null, 12, "cat"],
      [second.id, null, null, 7, "CAT"],
      [second.id, null, null, 11, "cat"],
      ["tbl", 0, 0, 0, "cat"],
      ["tbl", 1, 0, 0, "Cat"],
      ["tbl", 1, 1, 0, "cat"]
    ]
  );

  const sensitive = findDocument(doc, { query: "cat", caseSensitive: true });
  assert.deepEqual(sensitive.matches.map((m) => [m.offset, m.text]), [
    [5, "cat"],
    [12, "cat"],
    [11, "cat"],
    [0, "cat"],
    [0, "cat"]
  ]);
  assert.equal(sensitive.options.caseSensitive, true);

  const whole = findDocument(doc, { query: "cat", wholeWord: true });
  assert.deepEqual(whole.matches.map((m) => [m.targetId, m.offset, m.text]), [
    [first.id, 0, "Cat"],
    [first.id, 12, "cat"],
    [second.id, 7, "CAT"],
    [second.id, 11, "cat"],
    ["tbl", 0, "cat"],
    ["tbl", 0, "Cat"],
    ["tbl", 0, "cat"]
  ]);
  assert.equal(whole.matches.some((m) => m.targetId === first.id && m.offset === 5), false);
  assert.equal(whole.options.wholeWord, true);

  // wholeWord is Unicode-aware; CJK letters count as word characters.
  first.text = "中 文 中 中文";
  const cjkWhole = findDocument(doc, { query: "中", wholeWord: true });
  assert.deepEqual(cjkWhole.matches.map((m) => m.offset), [0, 4]);

  // Astral code points do not break whole-word boundaries or UTF-16 offsets.
  const astralDoc = createDocData("writer", "Astral");
  const astralBlock = astralDoc.writer!.blocks[0]!;
  astralBlock.text = "😀cat😀 cat";
  const astral = findDocument(astralDoc, { query: "cat", wholeWord: true });
  assert.equal(astral.matches.length, 2);
  assert.equal(astral.matches[0]!.offset, 2);
  assert.equal(astral.matches[0]!.length, 3);
  assert.equal(astral.matches[1]!.offset, 8);
});

test("literal search escapes regex metacharacters and supports Calc/Impress/PDF fields", () => {
  const calc = createDocData("calc", "Calc");
  calc.calc!.sheet.cells = { "2,1": "a.b a.b", "0,0": "a.b", "0,1": "A-B" };
  const calcFind = findDocument(calc, { query: "a.b" });
  assert.deepEqual(calcFind.matches.map((m) => [m.targetId, m.row, m.col, m.offset]), [
    ["0,0", 0, 0, 0],
    ["2,1", 2, 1, 0],
    ["2,1", 2, 1, 4]
  ]);
  assert.equal(calcFind.matches[0]!.field, undefined);

  const calcRegex = findDocument(calc, { query: "a.b", useRegex: true });
  assert.equal(calcRegex.matches.some((m) => m.targetId === "0,1"), true);

  const impress = createDocData("impress", "Deck");
  const slide = impress.impress!.slides[0]!;
  slide.title = "Hello world";
  slide.body = "Hello body hello";
  slide.notes = "hello notes";
  const slideFind = findDocument(impress, { query: "hello" });
  assert.deepEqual(slideFind.matches.map((m) => [m.targetId, m.field, m.offset, m.text]), [
    [slide.id, "title", 0, "Hello"],
    [slide.id, "body", 0, "Hello"],
    [slide.id, "body", 11, "hello"],
    [slide.id, "notes", 0, "hello"]
  ]);

  const pdf = createDocData("pdf", "Paper");
  const page = pdf.pdf!.pages[0]!;
  page.text = "Needle in\nthe needle stack";
  const pdfFind = findDocument(pdf, { query: "needle" });
  assert.deepEqual(pdfFind.matches.map((m) => [m.targetId, m.field, m.offset, m.length, m.text]), [
    [page.id, undefined, 0, 6, "Needle"],
    [page.id, undefined, 14, 6, "needle"]
  ]);
});

test("regex search handles flags, zero-length matches and unsafe patterns", () => {
  const doc = createDocData("pdf", "Regex");
  const page = doc.pdf!.pages[0]!;
  page.text = "a1 B22 😀 c333";

  const digits = findDocument(doc, { query: "\\d+", useRegex: true });
  assert.deepEqual(digits.matches.map((m) => m.text), ["1", "22", "333"]);
  assert.deepEqual(digits.matches.map((m) => m.offset), [1, 4, 11]);

  const insensitive = findDocument(doc, { query: "b\\d+", useRegex: true });
  assert.deepEqual(insensitive.matches.map((m) => m.text), ["B22"]);
  const sensitive = findDocument(doc, { query: "b\\d+", useRegex: true, caseSensitive: true });
  assert.equal(sensitive.matches.length, 0);

  // Zero-length matches are skipped and the scan advances by code point (never loops).
  const zero = findDocument(doc, { query: "a*", useRegex: true });
  assert.deepEqual(zero.matches.map((m) => m.text), ["a"]);
  const anchors = findDocument(doc, { query: "^|$", useRegex: true });
  assert.equal(anchors.matches.length, 0);

  // Search with empty query yields no matches for both literal and regex modes.
  assert.equal(findDocument(doc, { query: "" }).match_count, 0);
  assert.equal(findDocument(doc, { query: "", useRegex: true }).match_count, 0);

  for (const pattern of ["[", "(a+)+$", "(a)\\1", "(a|aa)+$", "\\k<name>"]) {
    assert.throws(() => findDocument(doc, { query: pattern, useRegex: true }), hasCode("E_INVALID_PATTERN"), pattern);
  }
  assert.throws(() => findDocument(doc, { query: "a".repeat(1025), useRegex: true }), hasCode("E_INVALID_PATTERN"));
  // Unsupported regex features fail even before matching.
  assert.throws(() => findDocument(doc, { query: "(" , useRegex: true }), hasCode("E_INVALID_PATTERN"));
});

test("find limits, matchIndex wrapping/direction and payload validation", () => {
  const doc = createDocData("pdf", "Many");
  doc.pdf!.pages[0]!.text = "m m m m m";

  const limited = findDocument(doc, { query: "m", limit: 2 });
  assert.equal(limited.match_count, 5);
  assert.equal(limited.matches.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.active_index, 0);

  const wrapped = findDocument(doc, { query: "m", limit: 2, matchIndex: 7 });
  assert.equal(wrapped.active_index, 1); // 7 % 5 = 2, clamped into returned matches (length 2).
  const previous = findDocument(doc, { query: "m", direction: "previous", limit: 3 });
  assert.equal(previous.active_index, 2); // last match of 5, clamped into returned 3 matches? 4 clamped to 2.
  const single = findDocument(doc, { query: "m", direction: "previous" });
  assert.equal(single.active_index, 4);
  const wrappedOnly = findDocument(doc, { query: "m", matchIndex: 7 });
  assert.equal(wrappedOnly.active_index, 2);

  const noMatch = findDocument(doc, { query: "zzz", matchIndex: 3 });
  assert.equal(noMatch.match_count, 0);
  assert.equal(noMatch.active_index, 0);
  assert.equal(noMatch.truncated, false);

  const invalidPayloads: Array<Record<string, unknown>> = [
    { query: 5 },
    { query: "m", caseSensitive: "yes" },
    { query: "m", wholeWord: 1 },
    { query: "m", useRegex: "true" },
    { query: "m", limit: 0 },
    { query: "m", limit: 5001 },
    { query: "m", limit: 1.5 },
    { query: "m", limit: "10" },
    { query: "m", matchIndex: -1 },
    { query: "m", matchIndex: 1.2 },
    { query: "m", matchIndex: Number.MAX_SAFE_INTEGER + 1 },
    { query: "m", matchIndex: "0" },
    { query: "m", direction: "up" },
    { query: "x".repeat(4097) }
  ];
  for (const payload of invalidPayloads) {
    assert.throws(() => findDocument(doc, payload), hasCode("E_INVALID_PAYLOAD"), JSON.stringify(payload).slice(0, 80));
  }
  for (const payload of [
    { query: "m", replacement: 5 },
    { query: "m", all: "yes" },
    { query: "m", replacement: "x".repeat(100_001) }
  ]) {
    assert.throws(() => applyCommand(doc, "doc.replace", payload), hasCode("E_INVALID_PAYLOAD"));
  }
});

test("doc.replace replaces one or all matches, filters identical no-ops and keeps pre-replacement offsets", () => {
  const doc = createDocData("pdf", "Replace");
  doc.pdf!.pages[0]!.text = "foo foo FOO foo";

  const single = applyCommand(doc, "doc.replace", { query: "foo", replacement: "bar" });
  assert.equal(single.noop, undefined);
  const singleResult = replaceResult(single.result);
  assert.equal(singleResult.replaced, 1);
  assert.equal(singleResult.match_count, 4);
  assert.equal(singleResult.matches.length, 1);
  assert.equal(singleResult.matches[0]!.offset, 0);
  assert.equal(singleResult.matches[0]!.text, "foo");
  assert.equal(single.doc.pdf!.pages[0]!.text, "bar foo FOO foo");
  assert.equal(applyCommand(single.doc, single.inverse, single.inversePayload).doc.pdf!.pages[0]!.text, "foo foo FOO foo");

  const last = applyCommand(doc, "doc.replace", { query: "foo", replacement: "bar", direction: "previous" });
  assert.equal(last.doc.pdf!.pages[0]!.text, "foo foo FOO bar");
  // matchIndex wraps modulo match_count (4 % 4 = 0).
  const wrapped = applyCommand(doc, "doc.replace", { query: "foo", replacement: "bar", matchIndex: 4 });
  assert.equal(wrapped.doc.pdf!.pages[0]!.text, "bar foo FOO foo");
  const wrappedSecond = applyCommand(doc, "doc.replace", { query: "foo", replacement: "bar", matchIndex: 5 });
  assert.equal(wrappedSecond.doc.pdf!.pages[0]!.text, "foo bar FOO foo");

  const all = applyCommand(doc, "doc.replace", { query: "foo", replacement: "long", all: true, limit: 2 });
  const allResult = replaceResult(all.result);
  assert.equal(allResult.replaced, 4);
  assert.equal(allResult.match_count, 4);
  assert.equal(allResult.matches.length, 2);
  assert.equal(allResult.truncated, true);
  assert.deepEqual(allResult.matches.map((m) => [m.offset, m.length, m.text]), [
    [0, 3, "foo"],
    [4, 3, "foo"]
  ]);
  assert.equal(all.doc.pdf!.pages[0]!.text, "long long long long");

  // Mixed case-insensitive matches: only occurrences whose matched text differs from replacement are changed.
  const mixed = applyCommand(doc, "doc.replace", { query: "foo", replacement: "FOO", all: true });
  const mixedResult = replaceResult(mixed.result);
  assert.equal(mixedResult.match_count, 4);
  assert.equal(mixedResult.replaced, 3); // "FOO" at offset 8 is identical and filtered out.
  assert.equal(mixed.doc.pdf!.pages[0]!.text, "FOO FOO FOO FOO");

  // Literal replacement only: regex captures are not expanded.
  const literal = applyCommand(doc, "doc.replace", { query: "(foo)", useRegex: true, replacement: "$1!", all: true });
  assert.equal(literal.doc.pdf!.pages[0]!.text, "$1! $1! $1! $1!");

  // Replacing with the identical matched text is a no-op returning an explicit result.
  const identicalDoc = createDocData("pdf", "Identical");
  identicalDoc.pdf!.pages[0]!.text = "same same";
  const identical = applyCommand(identicalDoc, "doc.replace", { query: "same", replacement: "same", all: true });
  assert.equal(identical.noop, true);
  assert.equal(identical.doc.pdf!.pages[0]!.text, "same same");
  const identicalResult = replaceResult(identical.result);
  assert.equal(identicalResult.replaced, 0);
  assert.equal(identicalResult.match_count, 2);
  assert.equal(identicalResult.matches.length, 0);
  assert.equal(identicalResult.truncated, false);

  // Mixed identical + changed occurrences only report actually changed matches.
  const mixedDoc = createDocData("pdf", "Mixed");
  mixedDoc.pdf!.pages[0]!.text = "foo FOO";
  const mixedOnly = applyCommand(mixedDoc, "doc.replace", { query: "foo", replacement: "FOO", all: true });
  const mixedOnlyResult = replaceResult(mixedOnly.result);
  assert.equal(mixedOnlyResult.replaced, 1);
  assert.equal(mixedOnlyResult.matches.length, 1);
  assert.equal(mixedOnlyResult.matches[0]!.offset, 0);
  assert.equal(mixedOnly.doc.pdf!.pages[0]!.text, "FOO FOO");

  // Zero matches / empty query is an explicit no-op, not an error.
  const empty = applyCommand(doc, "doc.replace", { query: "", replacement: "x", all: true });
  assert.equal(empty.noop, true);
  assert.equal(replaceResult(empty.result).replaced, 0);
  assert.equal(replaceResult(empty.result).match_count, 0);
  const none = applyCommand(doc, "doc.replace", { query: "zzz", replacement: "x", all: true });
  assert.equal(none.noop, true);
  assert.equal(replaceResult(none.result).replaced, 0);

  // Replace one with a matchIndex wrapping to a specific match.
  const wrapDoc = createDocData("pdf", "Wrapped");
  wrapDoc.pdf!.pages[0]!.text = "a b a b a";
  const wrappedOne = applyCommand(wrapDoc, "doc.replace", { query: "a", replacement: "X", matchIndex: 4 });
  assert.equal(wrappedOne.doc.pdf!.pages[0]!.text, "a b X b a"); // 4 % 3 = 1 -> second occurrence (offset 4)
  assert.equal(replaceResult(wrappedOne.result).matches[0]!.offset, 4);
});

test("doc.replace works across Writer tables, Calc cells, Impress fields and PDF pages", () => {
  const writer = createDocData("writer", "Writer");
  writer.writer!.blocks[0]!.text = "alpha beta alpha";
  writer.writer!.blocks.push({ id: "t", type: "table", text: "", rows: [["alpha", "beta"], ["alpha alpha", ""]] });

  const tableReplace = applyCommand(writer, "doc.replace", { query: "alpha", replacement: "ALPHA", all: true, limit: 2 });
  assert.equal(tableReplace.doc.writer!.blocks[0]!.text, "ALPHA beta ALPHA");
  assert.deepEqual(tableReplace.doc.writer!.blocks.find((b) => b.id === "t")!.rows, [["ALPHA", "beta"], ["ALPHA ALPHA", ""]]);
  const tableResult = replaceResult(tableReplace.result);
  assert.equal(tableResult.replaced, 5);
  assert.equal(tableResult.match_count, 5);
  assert.equal(tableResult.matches.length, 2);
  assert.equal(tableResult.truncated, true);
  const ranges = tableReplace.changedRanges ?? [];
  assert.equal(ranges.some((r) => r.targetId === "t" && r.offset === 0 && r.length === 0), true);
  assert.equal(ranges.some((r) => r.targetId === "t" && r.offset === 1 && r.length === 0), true);

  const calc = createDocData("calc", "Calc");
  calc.calc!.sheet.cells = { "0,0": "10", "1,2": "10 10", "2,0": "none" };
  const calcReplace = applyCommand(calc, "doc.replace", { query: "10", replacement: "", all: true });
  assert.equal(calcReplace.doc.calc!.sheet.cells["0,0"], undefined);
  assert.equal(calcReplace.doc.calc!.sheet.cells["1,2"], " ");
  assert.equal(calcReplace.doc.calc!.sheet.cells["2,0"], "none");
  assert.equal(replaceResult(calcReplace.result).replaced, 3);
  assert.deepEqual(calcReplace.changedRanges, [{ targetId: "0,0" }, { targetId: "1,2" }]);
  assert.equal(applyCommand(calcReplace.doc, calcReplace.inverse, calcReplace.inversePayload).doc.calc!.sheet.cells["0,0"], "10");

  const impress = createDocData("impress", "Deck");
  const slide = impress.impress!.slides[0]!;
  slide.title = "Old title";
  slide.body = "Old body";
  slide.notes = "Old notes";
  const impressReplace = applyCommand(impress, "doc.replace", { query: "Old", replacement: "New" });
  assert.equal(impressReplace.doc.impress!.slides[0]!.title, "New title");
  assert.equal(impressReplace.doc.impress!.slides[0]!.body, "Old body");
  assert.equal(impressReplace.doc.impress!.slides[0]!.notes, "Old notes");
  assert.deepEqual(impressReplace.changedRanges, [{ targetId: slide.id }]);
  const impressAll = applyCommand(impress, "doc.replace", { query: "Old", replacement: "New", all: true });
  assert.equal(impressAll.doc.impress!.slides[0]!.body, "New body");
  assert.equal(impressAll.doc.impress!.slides[0]!.notes, "New notes");
  assert.equal(replaceResult(impressAll.result).replaced, 3);

  const pdf = createDocData("pdf", "PDF");
  pdf.pdf!.pages[0]!.text = "one one";
  pdf.pdf!.pages.push({ id: "p2", text: "one" });
  const pdfReplace = applyCommand(pdf, "doc.replace", { query: "one", replacement: "1", all: true });
  assert.equal(pdfReplace.doc.pdf!.pages[0]!.text, "1 1");
  assert.equal(pdfReplace.doc.pdf!.pages[1]!.text, "1");
  assert.equal(pdfReplace.changedRanges?.length, 3);
});

test("DocSession doc.find is read-only and doc.replace is one atomic undoable transaction", () => {
  const base = createDocData("writer", "Session");
  base.writer!.blocks[0]!.text = "cat cat cat";
  const session = new DocSession(base, 0);
  const run = (txn: string, seq: number, kind: string, payload: Record<string, unknown>) =>
    session.applyTransaction("alice", "viewA", validateInputCommand({ view_id: "viewA", txn_id: txn, seq, kind, payload }));

  const find = run("f1", 1, "doc.find", { query: "cat" });
  const findRes = findResult(find.ack.result);
  assert.equal(findRes.match_count, 3);
  assert.equal(findRes.rev, 0);
  assert.equal(find.ack.rev, 0);
  assert.equal(find.ack.seq, 0);
  assert.equal(find.event, undefined);
  assert.equal(session.rev, 0);
  assert.equal(session.lastSeq(), 0);
  assert.throws(() => run("u0", 2, "undo", {}), hasCode("E_NOTHING_TO_UNDO"));

  // Same (view_id, txn_id) is idempotent and still read-only.
  const duplicateFind = session.applyTransaction(
    "alice",
    "viewA",
    validateInputCommand({ view_id: "viewA", txn_id: "f1", seq: 2, kind: "doc.find", payload: { query: "cat" } })
  );
  assert.equal(duplicateFind.duplicate, true);
  assert.equal(duplicateFind.ack.rev, 0);
  assert.equal(duplicateFind.event, undefined);
  assert.equal(session.lastSeq(), 0);

  const replaced = run("r1", 2, "doc.replace", { query: "cat", replacement: "dog", all: true });
  const replacedRes = replaceResult(replaced.ack.result);
  assert.equal(replacedRes.replaced, 3);
  assert.equal(replacedRes.rev, 1);
  assert.equal(replaced.ack.rev, 1);
  assert.equal(replaced.ack.seq, 1);
  assert.equal(replaced.event?.rev, 1);
  assert.equal(replaced.event?.type, "rev.committed");
  assert.deepEqual(replaced.event?.changed_ranges, [
    { targetId: base.writer!.blocks[0]!.id, offset: 0, length: 3 },
    { targetId: base.writer!.blocks[0]!.id, offset: 4, length: 3 },
    { targetId: base.writer!.blocks[0]!.id, offset: 8, length: 3 }
  ]);
  assert.equal(session.doc.writer!.blocks[0]!.text, "dog dog dog");

  // Read-only find after edit reports the new rev without advancing it.
  const afterFind = run("f2", 3, "doc.find", { query: "dog" });
  assert.equal(findResult(afterFind.ack.result).match_count, 3);
  assert.equal(afterFind.ack.rev, 1);
  assert.equal(afterFind.ack.seq, 1);
  assert.equal(session.rev, 1);

  const undone = run("u1", 4, "undo", {});
  assert.equal(undone.ack.rev, 2);
  assert.equal(session.doc.writer!.blocks[0]!.text, "cat cat cat");
  const redone = run("rd1", 5, "redo", {});
  assert.equal(redone.ack.rev, 3);
  assert.equal(session.doc.writer!.blocks[0]!.text, "dog dog dog");

  // No-op replacement (identical text) does not advance rev/seq or push undo history.
  const beforeNoop = { rev: session.rev, seq: session.lastSeq() };
  const noop = run("n1", 6, "doc.replace", { query: "dog", replacement: "dog", all: true });
  const noopRes = replaceResult(noop.ack.result);
  assert.equal(noopRes.replaced, 0);
  assert.equal(noop.ack.rev, beforeNoop.rev);
  assert.equal(noop.ack.seq, beforeNoop.seq);
  assert.equal(noop.event, undefined);
  assert.equal(session.rev, beforeNoop.rev);
  assert.equal(session.lastSeq(), beforeNoop.seq);
  assert.equal(session.doc.writer!.blocks[0]!.text, "dog dog dog");

  // No-match replace is also a no-op with an explicit result.
  const noMatch = run("n2", 7, "doc.replace", { query: "missing", replacement: "x" });
  assert.equal(replaceResult(noMatch.ack.result).replaced, 0);
  assert.equal(noMatch.ack.rev, beforeNoop.rev);
  assert.equal(noMatch.event, undefined);

  // Invalid regex rejects without mutating state or advancing rev.
  assert.throws(() => run("bad1", 8, "doc.find", { query: "[", useRegex: true }), hasCode("E_INVALID_PATTERN"));
  assert.throws(() => run("bad2", 9, "doc.replace", { query: "(a+)+$", useRegex: true, replacement: "x" }), hasCode("E_INVALID_PATTERN"));
  assert.equal(session.rev, beforeNoop.rev);
  assert.equal(session.doc.writer!.blocks[0]!.text, "dog dog dog");

  // doc.restore is internal only and rejected as an external command.
  assert.throws(
    () => run("restore", 10, "doc.restore", { snapshot: base }),
    (err: unknown) => err instanceof TfoError && (err.code === "E_COMMAND_UNSUPPORTED" || err.code === "E_INVALID_MESSAGE")
  );
});

test("find/replace capabilities and AI allowlist stay in parity", () => {
  assert.equal(SERVER_CAPABILITIES.find_replace, 1);
  const neg = negotiateCapabilities({ find_replace: 1 }, SERVER_CAPABILITIES);
  assert.equal(neg.capabilities.find_replace, 1);
  assert.equal(neg.warnings.length, 0);
  const oldClient = negotiateCapabilities({}, SERVER_CAPABILITIES);
  assert.equal(oldClient.capabilities.find_replace, 1);
  const badOffer = negotiateCapabilities({ find_replace: 0 }, SERVER_CAPABILITIES);
  assert.equal(badOffer.capabilities.find_replace, 1);
  assert.equal(badOffer.warnings.some((w) => w.includes("find_replace")), true);

  assert.ok(DOCUMENT_COMMAND_KINDS.includes("doc.find"));
  assert.ok(DOCUMENT_COMMAND_KINDS.includes("doc.replace"));
  assert.deepEqual([...AI_DOCUMENT_COMMAND_KINDS], [...DOCUMENT_COMMAND_KINDS]);
  assert.equal(DOCUMENT_COMMAND_KINDS.length, 40);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /doc\.find/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /doc\.replace/);
  // Find/replace are supported without requiring a document payload schema refresh.
  const doc: DocData = createDocData("writer", "Title");
  assert.equal(findDocument(doc, { query: "Title" }).match_count, 1);
});
