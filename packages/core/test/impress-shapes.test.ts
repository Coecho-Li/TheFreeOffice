/**
 * Impress real shape model tests: validation, commands/inverses/undo-redo,
 * legacy projection compatibility, shape-aware find/replace, accessibility
 * mirror and PPTX/ODP shape roundtrips (images and unknown raw XML).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_DOCUMENT_COMMAND_GUIDE,
  AI_DOCUMENT_COMMAND_KINDS,
  DocSession,
  TfoError,
  applyCommand,
  buildA11yMirror,
  buildAgentSystemPrompt,
  can,
  createDocData,
  effectiveSlideShapes,
  exportOfficeFile,
  findDocument,
  importDocumentFile,
  isReadOnly,
  sanitizeSlideShape,
  syncSlideProjection,
  validateInputCommand,
  type DocData,
  type Slide,
  type SlideShape
} from "../src/index.ts";

function throwsCode(fn: () => unknown, code = "E_INVALID_PAYLOAD"): void {
  assert.throws(fn, (err: unknown) => err instanceof TfoError && err.code === code);
}

function close(actual: number | undefined, expected: number, tolerance = 1e-4, label = "value"): void {
  assert.equal(typeof actual, "number", `${label} should be a number`);
  assert.ok(Math.abs((actual as number) - expected) <= tolerance, `${label}: expected ${expected} ±${tolerance}, got ${actual}`);
}

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=";

test("shape commands on legacy slides materialize placeholders, sync projections and invert", () => {
  const base = createDocData("impress", "Deck");
  const sid = base.impress!.slides[0]!.id;
  base.impress!.slides[0]!.title = "Original";
  base.impress!.slides[0]!.body = "Body";
  assert.equal(base.impress!.slides[0]!.shapes, undefined);

  const added = applyCommand(base, "impress.addShape", {
    slideId: sid,
    index: 0,
    shape: {
      id: "tb-1",
      kind: "text-box",
      name: "Callout",
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.12,
      geometry: "rect",
      text: "Hello",
      fill: "#ffffff",
      stroke: "#112233",
      strokeWidth: 2,
      fontSize: 18,
      bold: true,
      italic: true,
      underline: true,
      align: "center",
      color: "#223344",
      verticalAlign: "middle",
      rotation: 5
    }
  });
  const slide = added.doc.impress!.slides[0]!;
  assert.deepEqual(slide.shapes!.map((s) => s.id), ["tb-1", "title", "body"]);
  assert.deepEqual(slide.shapes!.map((s) => s.placeholder), [undefined, "title", "body"]);
  assert.equal(slide.title, "Original");
  assert.equal(slide.body, "Hello\nBody");
  assert.equal(slide.shapes![0]!.name, "Callout");
  assert.equal(slide.shapes![0]!.rotation, 5);
  assert.equal(added.inverse, "impress.deleteShape");
  assert.deepEqual(added.inversePayload, { slideId: sid, shapeId: "tb-1" });

  const removed = applyCommand(added.doc, added.inverse, added.inversePayload);
  const removedSlide = removed.doc.impress!.slides[0]!;
  assert.deepEqual(removedSlide.shapes!.map((s) => s.id), ["title", "body"]);
  assert.equal(removedSlide.title, "Original");
  assert.equal(removedSlide.body, "Body");
  assert.equal(removed.inverse, "impress.addShape");
  const restored = applyCommand(removed.doc, removed.inverse, removed.inversePayload);
  assert.deepEqual(restored.doc.impress!.slides[0]!.shapes!.map((s) => s.id), ["tb-1", "title", "body"]);

  const updated = applyCommand(added.doc, "impress.updateShape", {
    slideId: sid,
    shapeId: "tb-1",
    x: 0.2,
    text: "Changed",
    fill: null,
    rotation: null
  });
  const moved = updated.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "tb-1")!;
  assert.equal(moved.x, 0.2);
  assert.equal(moved.text, "Changed");
  assert.equal(moved.fill, undefined);
  assert.equal(moved.rotation, undefined);
  assert.equal(moved.align, "center");
  assert.equal(updated.doc.impress!.slides[0]!.body, "Changed\nBody");
  assert.equal(updated.inverse, "impress.updateShape");
  assert.equal(updated.inversePayload.shapeId, "tb-1");
  const movedBack = applyCommand(updated.doc, updated.inverse, updated.inversePayload);
  const back = movedBack.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "tb-1")!;
  assert.equal(back.x, 0.1);
  assert.equal(back.text, "Hello");
  assert.equal(back.fill, "#ffffff");
  assert.equal(back.rotation, 5);
  assert.equal(back.bold, true);
  assert.equal(movedBack.doc.impress!.slides[0]!.body, "Hello\nBody");

  // slide.update keeps legacy behavior on legacy slides.
  const legacyUpdate = applyCommand(base, "slide.update", { slideId: sid, title: "Next", body: "Text" });
  assert.equal(legacyUpdate.doc.impress!.slides[0]!.shapes, undefined);
  assert.equal(legacyUpdate.doc.impress!.slides[0]!.title, "Next");
  const legacyUndo = applyCommand(legacyUpdate.doc, legacyUpdate.inverse, legacyUpdate.inversePayload);
  assert.equal(legacyUndo.doc.impress!.slides[0]!.title, "Original");
  assert.equal(legacyUndo.doc.impress!.slides[0]!.body, "Body");
  assert.equal(legacyUndo.doc.impress!.slides[0]!.shapes, undefined);

  // slide.update on shape slides updates placeholder shapes (creating them when deleted).
  const titleDeleted = applyCommand(added.doc, "impress.deleteShape", { slideId: sid, shapeId: "title" });
  assert.equal(titleDeleted.doc.impress!.slides[0]!.title, "");
  const retitled = applyCommand(titleDeleted.doc, "slide.update", { slideId: sid, title: "Recreated" });
  const titleShape = retitled.doc.impress!.slides[0]!.shapes!.find((s) => s.placeholder === "title");
  assert.equal(titleShape?.text, "Recreated");
  assert.equal(retitled.doc.impress!.slides[0]!.title, "Recreated");
  const titleRestored = applyCommand(titleDeleted.doc, titleDeleted.inverse, titleDeleted.inversePayload);
  assert.equal(titleRestored.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "title")!.text, "Original");
});

test("shape commands validate payloads, slide update shapes and add/insert slides", () => {
  const deck = createDocData("impress", "Deck");
  const sid = deck.impress!.slides[0]!.id;
  throwsCode(() => applyCommand(createDocData("writer", "W"), "impress.addShape", { slideId: sid, shape: { id: "x" } }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: "missing", shape: { id: "x" } }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x", kind: "bogus" } }));
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x", x: "bad" } }));
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x", fill: "not-a-color" } }));
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x", align: "diagonal" } }));
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x", image: { dataBase64: "!!!!" } } }));
  throwsCode(() => applyCommand(deck, "impress.updateShape", { slideId: sid, shapeId: "missing", x: 0.2 }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(deck, "impress.deleteShape", { slideId: sid, shapeId: "missing" }), "E_TARGET_NOT_FOUND");
  throwsCode(() => applyCommand(deck, "impress.addShape", { slideId: sid, shape: { id: "x".repeat(129) } }));

  // Flat payload is accepted and ids are generated/sanitized as expected.
  const flat = applyCommand(deck, "impress.addShape", { slideId: sid, id: "flat-1", kind: "text-box", x: 0.5, y: 0.5, width: 0.2, height: 0.1, text: "Flat" });
  assert.equal(flat.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "flat-1")?.text, "Flat");
  throwsCode(() => applyCommand(flat.doc, "impress.addShape", { slideId: sid, shape: { id: "flat-1" } }));
  const clamped = sanitizeSlideShape({ id: "edge", x: 2, y: -1, width: 0, height: 5 });
  assert.equal(clamped.x, 1);
  assert.equal(clamped.y, 0);
  assert.equal(clamped.width, 0.005);
  assert.equal(clamped.height, 1);

  // slide.update shapes replaces the shape tree and derives title/body.
  const shapes = [
    { id: "shape-2", kind: "text-box", placeholder: "title", x: 0.1, y: 0.1, width: 0.8, height: 0.2, text: "T" },
    { id: "shape-3", kind: "text-box", x: 0.1, y: 0.4, width: 0.8, height: 0.3, text: "B" }
  ];
  const replaced = applyCommand(deck, "slide.update", { slideId: sid, shapes });
  assert.equal(replaced.doc.impress!.slides[0]!.title, "T");
  assert.equal(replaced.doc.impress!.slides[0]!.body, "B");
  const replacedUndo = applyCommand(replaced.doc, replaced.inverse, replaced.inversePayload);
  assert.equal(replacedUndo.doc.impress!.slides[0]!.shapes, undefined);
  assert.equal(replacedUndo.doc.impress!.slides[0]!.title, "Deck");

  // addSlide/insertSlide with shapes preserve shape trees and projections; deleteSlide inverse restores them.
  const added = applyCommand(deck, "impress.addSlide", { id: "s2", shapes: [{ id: "shape-2", kind: "shape", x: 0.2, y: 0.2, width: 0.3, height: 0.3, geometry: "ellipse", text: "Ellipse" }] });
  const addedSlide = added.doc.impress!.slides[1]!;
  assert.equal(addedSlide.id, "s2");
  assert.equal(addedSlide.shapes!.length, 1);
  assert.equal(addedSlide.body, "Ellipse");
  const inserted = applyCommand(added.doc, "impress.deleteSlide", { slideId: "s2" });
  const reinserted = applyCommand(inserted.doc, inserted.inverse, inserted.inversePayload);
  assert.deepEqual(reinserted.doc.impress!.slides[1]!.shapes, addedSlide.shapes);

  // Legacy materialization helper and projector remain deterministic.
  const legacy: Slide = { id: "legacy", title: "Legacy title", body: "Legacy body", notes: "" };
  assert.deepEqual(effectiveSlideShapes(legacy).map((s) => s.id), ["title", "body"]);
  legacy.shapes = effectiveSlideShapes(legacy);
  legacy.shapes![0]!.text = "Changed title";
  syncSlideProjection(legacy);
  assert.equal(legacy.title, "Changed title");
  assert.equal(legacy.body, "Legacy body");
});

test("DocSession undo/redo restores shape edits and permission helpers keep viewers read-only", () => {
  const deck = createDocData("impress", "Deck");
  const sid = deck.impress!.slides[0]!.id;
  const session = new DocSession(deck, 0);
  let seq = 0;
  const run = (kind: string, payload: Record<string, unknown>) => {
    seq += 1;
    return session.applyTransaction(
      "alice",
      "view1",
      validateInputCommand({ view_id: "view1", txn_id: `t${seq}`, seq, kind, payload })
    );
  };
  run("impress.addShape", { slideId: sid, shape: { id: "box", kind: "text-box", x: 0.1, y: 0.1, width: 0.2, height: 0.1, text: "one" } });
  run("impress.updateShape", { slideId: sid, shapeId: "box", patch: { text: "two", x: 0.3 } });
  run("impress.deleteShape", { slideId: sid, shapeId: "box" });
  assert.equal(session.doc.impress!.slides[0]!.shapes!.some((s) => s.id === "box"), false);

  run("undo", {});
  const afterUndoDelete = session.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "box")!;
  assert.equal(afterUndoDelete.text, "two");
  assert.equal(afterUndoDelete.x, 0.3);
  run("undo", {});
  const afterUndoUpdate = session.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "box")!;
  assert.equal(afterUndoUpdate.text, "one");
  assert.equal(afterUndoUpdate.x, 0.1);
  run("undo", {});
  assert.equal(session.doc.impress!.slides[0]!.shapes!.some((s) => s.id === "box"), false);

  run("redo", {});
  assert.equal(session.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "box")!.text, "one");
  run("redo", {});
  assert.equal(session.doc.impress!.slides[0]!.shapes!.find((s) => s.id === "box")!.text, "two");
  run("redo", {});
  assert.equal(session.doc.impress!.slides[0]!.shapes!.some((s) => s.id === "box"), false);

  assert.equal(can("viewer", "write"), false);
  assert.equal(isReadOnly("viewer"), true);
  assert.equal(isReadOnly("editor"), false);
  assert.equal(can("editor", "write"), true);
});

test("shape-aware find/replace, AI allowlist/guide and accessibility mirror", () => {
  const deck: DocData = {
    kind: "impress",
    title: "Search",
    impress: {
      slides: [
        {
          id: "s1",
          title: "Find title",
          body: "Find body\nFind box",
          notes: "Find notes",
          layout: "title-content",
          shapes: [
            { id: "title", kind: "text-box", placeholder: "title", x: 0.1, y: 0.1, width: 0.8, height: 0.2, text: "Find title" },
            { id: "body", kind: "text-box", placeholder: "body", x: 0.1, y: 0.3, width: 0.8, height: 0.3, text: "Find body" },
            { id: "tb", kind: "text-box", x: 0.1, y: 0.6, width: 0.5, height: 0.2, text: "Find box" },
            { id: "empty", kind: "text-box", x: 0.6, y: 0.6, width: 0.2, height: 0.1, text: "" }
          ]
        },
        { id: "s2", title: "Find legacy title", body: "Find legacy body", notes: "" }
      ]
    }
  };
  syncSlideProjection(deck.impress!.slides[0]!);
  const found = findDocument(deck, { query: "Find" });
  assert.deepEqual(
    found.matches.map((m) => [m.targetId, m.field, m.shapeId, m.offset]),
    [
      ["s1", "shape", "title", 0],
      ["s1", "shape", "body", 0],
      ["s1", "shape", "tb", 0],
      ["s1", "notes", undefined, 0],
      ["s2", "title", undefined, 0],
      ["s2", "body", undefined, 0]
    ]
  );

  const replaced = applyCommand(deck, "doc.replace", { query: "Find", replacement: "Locate", all: true });
  const replaceResult = replaced.result;
  assert.equal(replaceResult?.kind, "replace");
  if (replaceResult?.kind === "replace") assert.equal(replaceResult.replaced, 6);
  const replacedSlide = replaced.doc.impress!.slides[0]!;
  assert.equal(replacedSlide.shapes![0]!.text, "Locate title");
  assert.equal(replacedSlide.shapes![2]!.text, "Locate box");
  assert.equal(replacedSlide.title, "Locate title");
  assert.equal(replacedSlide.body, "Locate body\nLocate box");
  assert.equal(replacedSlide.notes, "Locate notes");
  assert.equal(replaced.doc.impress!.slides[1]!.title, "Locate legacy title");
  const undone = applyCommand(replaced.doc, replaced.inverse, replaced.inversePayload);
  assert.equal(undone.doc.impress!.slides[0]!.shapes![0]!.text, "Find title");
  assert.equal(undone.doc.impress!.slides[0]!.body, "Find body\nFind box");
  assert.equal(undone.doc.impress!.slides[1]!.body, "Find legacy body");

  const mirror = buildA11yMirror(deck);
  const list = mirror[0]!;
  const s1Node = list.children!.find((c) => c.id === "s1")!;
  assert.ok(s1Node.children?.some((c) => c.id === "s1:shape:title" && c.role === "paragraph" && c.text === "Find title"));
  assert.ok(s1Node.children?.some((c) => c.id === "s1:shape:tb" && c.text === "Find box"));
  assert.equal(s1Node.children?.some((c) => c.id === "s1:shape:empty"), false);
  assert.match(s1Node.text!, /Find body/);
  assert.match(s1Node.text!, /Notes: Find notes/);
  const s2Node = list.children!.find((c) => c.id === "s2")!;
  assert.equal(s2Node.children, undefined);
  assert.match(s2Node.text!, /Find legacy title/);

  assert.equal(AI_DOCUMENT_COMMAND_KINDS.length, 43);
  assert.ok(AI_DOCUMENT_COMMAND_KINDS.includes("impress.addShape"));
  assert.ok(AI_DOCUMENT_COMMAND_KINDS.includes("impress.updateShape"));
  assert.ok(AI_DOCUMENT_COMMAND_KINDS.includes("impress.deleteShape"));
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /impress\.addShape/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /impress\.updateShape/);
  assert.match(AI_DOCUMENT_COMMAND_GUIDE, /impress\.deleteShape/);
  const prompt = buildAgentSystemPrompt(deck);
  assert.match(prompt, /impress\.addShape/);
  assert.match(prompt, /Find title/);
});

function shapeDeck(format: "pptx" | "odp"): DocData {
  const unknownRaw =
    format === "pptx"
      ? '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6096000" y="4114800"/><a:ext cx="3048000" cy="1371600"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr h="400000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Cell A</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
      : '<draw:frame draw:id="shape-6" draw:name="Object 1" draw:layer="layout" svg:x="14cm" svg:y="9.45cm" svg:width="7cm" svg:height="3.15cm"><draw:object xlink:href="./Object 1" xlink:type="simple"/></draw:frame>';
  const shapes: SlideShape[] = [
    {
      id: "shape-2",
      kind: "text-box",
      name: "Title",
      placeholder: "title",
      x: 0.05625,
      y: 0.066667,
      width: 0.8875,
      height: 0.166667,
      geometry: "rect",
      text: "Slide Title",
      bold: true,
      fontSize: 32,
      color: "#112233",
      align: "center",
      verticalAlign: "middle"
    },
    {
      id: "shape-3",
      kind: "shape",
      name: "Ellipse",
      x: 0.1,
      y: 0.3,
      width: 0.25,
      height: 0.2,
      geometry: "ellipse",
      fill: "#ffcc00",
      stroke: "#334455",
      strokeWidth: 2,
      rotation: 12,
      text: "Boxed",
      fontSize: 16,
      italic: true,
      underline: true,
      color: "#223344",
      align: "right"
    },
    {
      id: "shape-4",
      kind: "text-box",
      name: "Note",
      x: 0.5,
      y: 0.3,
      width: 0.4,
      height: 0.2,
      geometry: "rect",
      text: "Line A\nLine B",
      fontSize: 18
    },
    {
      id: "shape-5",
      kind: "image",
      name: "Pixel",
      x: 0.1,
      y: 0.6,
      width: 0.2,
      height: 0.2,
      image: { mime: "image/png", name: "pixel.png", dataBase64: PNG_BASE64 }
    },
    {
      id: "shape-6",
      kind: "unknown",
      name: format === "pptx" ? "Table 1" : "Object 1",
      x: 0.5,
      y: 0.6,
      width: 0.25,
      height: 0.2,
      rawXml: unknownRaw,
      ...(format === "pptx" ? { text: "Cell A" } : {})
    }
  ];
  return {
    kind: "impress",
    title: "Shapes",
    impress: {
      slides: [
        {
          id: "s1",
          title: "Slide Title",
          body: format === "pptx" ? "Boxed\nLine A\nLine B\nCell A" : "Boxed\nLine A\nLine B",
          notes: "Speaker note",
          layout: "title-content",
          background: "#102030",
          shapes
        },
        {
          id: "s2",
          title: "Legacy slide",
          body: "Legacy body",
          notes: "Legacy note",
          layout: "title-content"
        }
      ]
    }
  };
}

function assertRoundtripSlide(slide: Slide, format: "pptx" | "odp"): void {
  assert.equal(slide.title, "Slide Title");
  assert.equal(slide.body, format === "pptx" ? "Boxed\nLine A\nLine B\nCell A" : "Boxed\nLine A\nLine B");
  assert.equal(slide.notes, "Speaker note");
  assert.equal(slide.background, "#102030");
  assert.equal(slide.layout, "title-content");
  assert.deepEqual(slide.shapes!.map((s) => s.id), ["shape-2", "shape-3", "shape-4", "shape-5", "shape-6"]);
  const byId = new Map(slide.shapes!.map((s) => [s.id, s]));

  const title = byId.get("shape-2")!;
  assert.equal(title.kind, "text-box");
  assert.equal(title.placeholder, "title");
  assert.equal(title.name, "Title");
  assert.equal(title.text, "Slide Title");
  assert.equal(title.bold, true);
  assert.equal(title.fontSize, 32);
  assert.equal(title.color, "#112233");
  assert.equal(title.align, "center");
  assert.equal(title.verticalAlign, "middle");
  assert.equal(title.geometry, "rect");
  close(title.x, 0.05625);
  close(title.y, 0.066667);
  close(title.width, 0.8875);
  close(title.height, 0.166667);

  const ellipse = byId.get("shape-3")!;
  assert.equal(ellipse.kind, "shape");
  assert.equal(ellipse.name, "Ellipse");
  assert.equal(ellipse.geometry, "ellipse");
  assert.equal(ellipse.fill, "#ffcc00");
  assert.equal(ellipse.stroke, "#334455");
  close(ellipse.strokeWidth, 2, 0.01);
  close(ellipse.rotation, 12, 0.01);
  assert.equal(ellipse.text, "Boxed");
  assert.equal(ellipse.fontSize, 16);
  assert.equal(ellipse.italic, true);
  assert.equal(ellipse.underline, true);
  assert.equal(ellipse.color, "#223344");
  assert.equal(ellipse.align, "right");
  close(ellipse.x, 0.1);
  close(ellipse.y, 0.3);
  close(ellipse.width, 0.25);
  close(ellipse.height, 0.2);

  const note = byId.get("shape-4")!;
  assert.equal(note.kind, "text-box");
  assert.equal(note.text, "Line A\nLine B");
  assert.equal(note.fontSize, 18);
  close(note.x, 0.5);
  close(note.y, 0.3);
  close(note.width, 0.4);
  close(note.height, 0.2);

  const image = byId.get("shape-5")!;
  assert.equal(image.kind, "image");
  assert.equal(image.image?.mime, "image/png");
  assert.equal(image.image?.dataBase64, PNG_BASE64);
  close(image.x, 0.1);
  close(image.y, 0.6);
  close(image.width, 0.2);
  close(image.height, 0.2);

  const unknown = byId.get("shape-6")!;
  assert.equal(unknown.kind, "unknown");
  assert.ok(unknown.rawXml && unknown.rawXml.length > 0);
  assert.match(unknown.rawXml, format === "pptx" ? /graphicFrame/ : /draw:frame|frame/);
  assert.equal(unknown.name, format === "pptx" ? "Table 1" : "Object 1");
  close(unknown.x, 0.5);
  close(unknown.y, 0.6);
  close(unknown.width, 0.25);
  close(unknown.height, 0.2);
}

test("PPTX shape roundtrip preserves z-order, text, styles, images and unknown raw XML", async () => {
  const deck = shapeDeck("pptx");
  const file = exportOfficeFile(deck, "pptx");
  const imported = await importDocumentFile("shapes.pptx", file.bytes);
  assert.equal(imported.kind, "impress");
  assert.equal(imported.impress!.slides.length, 2);
  assertRoundtripSlide(imported.impress!.slides[0]!, "pptx");
  const legacy = imported.impress!.slides[1]!;
  assert.equal(legacy.title, "Legacy slide");
  assert.equal(legacy.body, "Legacy body");
  assert.equal(legacy.notes, "Legacy note");

  // Second roundtrip remains stable (ids and content preserved).
  const second = await importDocumentFile("shapes2.pptx", exportOfficeFile(imported, "pptx").bytes);
  assertRoundtripSlide(second.impress!.slides[0]!, "pptx");
});

test("ODP shape roundtrip preserves z-order, text, styles, images and unknown raw XML", async () => {
  const deck = shapeDeck("odp");
  const file = exportOfficeFile(deck, "odp");
  const imported = await importDocumentFile("shapes.odp", file.bytes);
  assert.equal(imported.kind, "impress");
  assert.equal(imported.impress!.slides.length, 2);
  assertRoundtripSlide(imported.impress!.slides[0]!, "odp");
  const legacy = imported.impress!.slides[1]!;
  assert.equal(legacy.title, "Legacy slide");
  assert.equal(legacy.body, "Legacy body");
  assert.equal(legacy.notes, "Legacy note");

  const second = await importDocumentFile("shapes2.odp", exportOfficeFile(imported, "odp").bytes);
  assertRoundtripSlide(second.impress!.slides[0]!, "odp");
});
