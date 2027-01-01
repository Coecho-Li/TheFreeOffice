/**
 * Local mode end-to-end: one-time bootstrap -> host cookie, local file create,
 * Host local View API -> UDS IPC -> local engine, save to disk.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createDocData, exportOfficeDocument, importDocumentFile } from "@tfo/core";
import { LocalEngine } from "../../local-engine/src/engine.ts";
import { createHostGateway } from "../src/app.ts";

test("host gateway + local engine local editing loop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-host-test-"));
  const localRoot = join(dir, "files");
  const socketPath = join(dir, "engine.sock");
  const engine = new LocalEngine(socketPath);
  await engine.listen();
  const gateway = createHostGateway({ localRoot, engineSocket: socketPath, spawnEngine: false, uiDir: "" });
  const { url, bootstrapUrl } = await gateway.listen();
  try {
    // one-time bootstrap token -> HttpOnly host session cookie
    const boot = await fetch(bootstrapUrl, { redirect: "manual" });
    assert.equal(boot.status, 302);
    assert.equal(boot.headers.get("location"), "/app/");
    const setCookie = boot.headers.getSetCookie?.()[0] ?? boot.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /tfo_host=/);
    assert.match(setCookie, /HttpOnly/);
    const cookie = setCookie.split(";")[0]!;
    const reuse = await fetch(bootstrapUrl, { redirect: "manual" });
    assert.equal(reuse.status, 401);

    const unauthorized = await fetch(`${url}/host/me`);
    assert.equal(unauthorized.status, 401);
    const meRes = await fetch(`${url}/host/me`, { headers: { cookie } });
    assert.equal(meRes.status, 200);
    const me = (await meRes.json()) as { csrfToken: string; mode: string; capabilities: Record<string, boolean> };
    assert.equal(me.mode, "local");
    assert.equal(me.capabilities.standard_formats, true);

    const noCsrf = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ title: "Local" })
    });
    assert.equal(noCsrf.status, 403);

    const createRes = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ title: "Local Doc", kind: "writer" })
    });
    const createRaw = await createRes.text();
    assert.equal(createRes.status, 201, createRaw);
    const created = JSON.parse(createRaw) as {
      docId: string;
      path: string;
      ticket: string;
      format: string;
      mime: string;
      snapshot: { data: { writer: { blocks: { id: string }[] } } };
    };
    assert.equal(created.path, "Local Doc.docx");
    assert.equal(created.format, "docx");
    assert.equal(created.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

    const ws = new WebSocket(url.replace(/^http/, "ws") + "/view", "tfo-view.v0", { headers: { Origin: url } });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const messages: Record<string, unknown>[] = [];
    const waiters: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }[] = [];
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString()) as Record<string, unknown>;
      messages.push(m);
      for (const w of [...waiters]) {
        if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    const waitFor = (pred: (m: Record<string, unknown>) => boolean) => {
      const hit = messages.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise<Record<string, unknown>>((resolve) => waiters.push({ pred, resolve }));
    };
    const request = async (type: string, fields: Record<string, unknown> = {}) => {
      const request_id = `r-${Math.random().toString(36).slice(2)}`;
      ws.send(JSON.stringify({ type, request_id, ...fields }));
      return await waitFor((m) => m.request_id === request_id);
    };

    ws.send(JSON.stringify({ type: "hello", protocol: { name: "tfo-view", major: 0 }, ticket: created.ticket, capabilities: {}, last_event_seq: 0 }));
    const welcome = await waitFor((m) => m.type === "welcome");
    assert.equal((welcome.capabilities as { local: boolean }).local, true);
    assert.deepEqual(welcome.protocol, { name: "tfo-view", major: 0, minor: 1 });
    assert.equal((welcome.capabilities as { page_format?: number }).page_format, 1);
    assert.equal((welcome.capabilities as { find_replace?: number }).find_replace, 1);
    const attached = await request("doc.attach", { doc_id: created.docId });
    assert.equal(attached.type, "doc.attached");
    assert.equal(attached.local, true);
    const view = await request("view.create", {});
    const viewId = String(view.view_id);
    const blockId = created.snapshot.data.writer.blocks[0]!.id;
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t1",
        seq: 1,
        kind: "text.insert",
        payload: { targetId: blockId, offset: 0, text: "Local " }
      })
    );
    const ack = await waitFor((m) => m.type === "ack" && m.txn_id === "t1");
    assert.equal(ack.status, "ok");
    assert.equal(ack.rev, 1);
    const committed = await waitFor((m) => m.type === "rev.committed" && m.rev === 1);
    assert.equal(committed.author, "local-user");
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t2",
        seq: 2,
        kind: "doc.setTitle",
        payload: { title: "AI Local Doc" },
        attribution: "ai"
      })
    );
    const aiAck = await waitFor((m) => m.type === "ack" && m.txn_id === "t2");
    assert.equal(aiAck.status, "ok");
    assert.equal(aiAck.rev, 2);
    const aiCommitted = await waitFor((m) => m.type === "rev.committed" && m.rev === 2);
    assert.equal(aiCommitted.author, "local_AI");
    assert.equal(aiCommitted.attribution, "ai");
    // New Writer page-format command (v0 minor 1) is accepted through the Host local gateway.
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t3",
        seq: 3,
        kind: "writer.insertPageBreak",
        payload: { id: "pb-local-1", afterId: blockId }
      })
    );
    const pageAck = await waitFor((m) => m.type === "ack" && m.txn_id === "t3");
    assert.equal(pageAck.status, "ok");
    assert.equal(pageAck.rev, 3);
    // Semantic find/replace flows through Host gateway -> IPC -> local engine and back.
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t4",
        seq: 4,
        kind: "doc.find",
        payload: { query: "Local", caseSensitive: true }
      })
    );
    const localFindAck = await waitFor((m) => m.type === "ack" && m.txn_id === "t4");
    assert.equal(localFindAck.status, "ok");
    assert.equal(localFindAck.rev, 3);
    assert.equal((localFindAck.result as { kind: string; match_count: number }).kind, "find");
    assert.equal((localFindAck.result as { match_count: number }).match_count, 2);
    assert.equal(messages.some((m) => m.type === "rev.committed" && m.rev === 4), false);
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t5",
        seq: 5,
        kind: "doc.replace",
        payload: { query: "Local", replacement: "Remote", caseSensitive: true, all: true }
      })
    );
    const localReplaceAck = await waitFor((m) => m.type === "ack" && m.txn_id === "t5");
    assert.equal(localReplaceAck.status, "ok");
    assert.equal(localReplaceAck.rev, 4);
    assert.equal((localReplaceAck.result as { replaced: number }).replaced, 2);
    const localReplaceCommitted = await waitFor((m) => m.type === "rev.committed" && m.rev === 4);
    assert.equal((localReplaceCommitted.changed_ranges as unknown[]).length, 2);
    ws.send(
      JSON.stringify({
        type: "input.command",
        view_id: viewId,
        txn_id: "t6",
        seq: 6,
        kind: "doc.find",
        payload: { query: "Remote", caseSensitive: true }
      })
    );
    const localFind2Ack = await waitFor((m) => m.type === "ack" && m.txn_id === "t6");
    assert.equal(localFind2Ack.status, "ok");
    assert.equal(localFind2Ack.rev, 4);
    assert.equal((localFind2Ack.result as { match_count: number }).match_count, 2);
    await request("save.request", { view_id: viewId });
    ws.close();

    const savedBytes = readFileSync(join(localRoot, created.path));
    assert.equal(savedBytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), true);
    const saved = await importDocumentFile(created.path, new Uint8Array(savedBytes));
    assert.equal(saved.kind, "writer");
    assert.equal(saved.writer!.blocks[0]!.text, "Remote Remote Doc");
    assert.ok(saved.writer!.blocks.some((b) => b.type === "pageBreak"));

    // Explicit standard-format names and kind defaults create real files, not JSON envelopes.
    const odtRes = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ name: "Local Notes.odt", title: "Local Notes", kind: "writer" })
    });
    const odtRaw = await odtRes.text();
    assert.equal(odtRes.status, 201, odtRaw);
    const odt = JSON.parse(odtRaw) as { path: string; format: string; mime: string };
    assert.equal(odt.path, "Local Notes.odt");
    assert.equal(odt.format, "odt");
    assert.equal(odt.mime, "application/vnd.oasis.opendocument.text");
    const odtSaved = await importDocumentFile(odt.path, new Uint8Array(readFileSync(join(localRoot, odt.path))));
    assert.equal(odtSaved.kind, "writer");

    const pdfCreateRes = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ title: "Local PDF", kind: "pdf" })
    });
    const pdfCreateRaw = await pdfCreateRes.text();
    assert.equal(pdfCreateRes.status, 201, pdfCreateRaw);
    const createdPdf = JSON.parse(pdfCreateRaw) as { path: string; format: string; mime: string };
    assert.equal(createdPdf.path, "Local PDF.pdf");
    assert.equal(createdPdf.format, "pdf");
    assert.equal(createdPdf.mime, "application/pdf");
    assert.equal(readFileSync(join(localRoot, createdPdf.path)).subarray(0, 8).toString("latin1"), "%PDF-1.4");

    const tfoCreateRes = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ name: "Legacy.tfo", kind: "writer" })
    });
    assert.equal(tfoCreateRes.status, 415);
    assert.equal(((await tfoCreateRes.json()) as { error: { code: string } }).error.code, "E_FORMAT_UNSUPPORTED");

    const mismatchCreateRes = await fetch(`${url}/host/files/create`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ name: "Wrong.xlsx", kind: "writer" })
    });
    assert.equal(mismatchCreateRes.status, 400);
    assert.equal(((await mismatchCreateRes.json()) as { error: { code: string } }).error.code, "E_FORMAT_MISMATCH");

    const files = await fetch(`${url}/host/files`, { headers: { cookie } });
    const list = (await files.json()) as { files: { path: string }[] };
    assert.ok(list.files.some((f) => f.path === created.path));
  } finally {
    await gateway.close();
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("host gateway imports standard office formats into the local workspace", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-host-import-test-"));
  const localRoot = join(dir, "files");
  const socketPath = join(dir, "engine.sock");
  const engine = new LocalEngine(socketPath);
  await engine.listen();
  const gateway = createHostGateway({ localRoot, engineSocket: socketPath, spawnEngine: false, uiDir: "" });
  const { url, bootstrapUrl } = await gateway.listen();
  try {
    const boot = await fetch(bootstrapUrl, { redirect: "manual" });
    assert.equal(boot.status, 302);
    const setCookie = boot.headers.getSetCookie?.()[0] ?? boot.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0]!;
    const me = (await (await fetch(`${url}/host/me`, { headers: { cookie } })).json()) as { csrfToken: string };

    const source = createDocData("writer", "Imported Report");
    source.writer!.blocks = [
      { id: "b1", type: "heading", level: 1, text: "Imported Report" },
      { id: "b2", type: "paragraph", text: "Hello from DOCX" }
    ];
    const docx = exportOfficeDocument(source, "docx");

    const noCsrf = await fetch(`${url}/host/files/import?filename=Report.docx`, {
      method: "POST",
      headers: { cookie, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      body: docx as unknown as BodyInit
    });
    assert.equal(noCsrf.status, 403);

    const pdf = await fetch(`${url}/host/files/import?filename=Scan.pdf`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/pdf" },
      body: new TextEncoder().encode("%PDF-1.7\n")
    });
    assert.equal(pdf.status, 415);

    const legacyEnvelope = new TextEncoder().encode(
      JSON.stringify({ format: "tfo-doc-v1", kind: "writer", title: "Legacy", data: createDocData("writer", "Legacy") })
    );
    const tfoImportRes = await fetch(`${url}/host/files/import?filename=Legacy.tfo`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: legacyEnvelope
    });
    assert.equal(tfoImportRes.status, 415);
    assert.equal(((await tfoImportRes.json()) as { error: { code: string } }).error.code, "E_IMPORT_UNSUPPORTED");

    const importedRes = await fetch(`${url}/host/files/import?filename=Report.docx`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      body: docx as unknown as BodyInit
    });
    const importedRaw = await importedRes.text();
    assert.equal(importedRes.status, 201, importedRaw);
    const imported = JSON.parse(importedRaw) as {
      docId: string;
      path: string;
      title: string;
      kind: string;
      ticket: string;
      snapshot: { data: { writer: { blocks: { text: string }[] } } };
    };
    assert.equal(imported.kind, "writer");
    assert.equal(imported.title, "Imported Report");
    assert.equal(imported.path, "Report.docx");
    assert.equal(imported.snapshot.data.writer.blocks[1]!.text, "Hello from DOCX");

    // second import of the same name keeps both files by renaming
    const duplicateRes = await fetch(`${url}/host/files/import?filename=Report.docx`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      body: docx as unknown as BodyInit
    });
    assert.equal(duplicateRes.status, 201, await duplicateRes.clone().text());
    const duplicate = (await duplicateRes.json()) as { path: string };
    assert.equal(duplicate.path, "Report (1).docx");

    const csvRes = await fetch(`${url}/host/files/import?filename=Values.csv`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "text/csv" },
      body: "A,B\n1,2\n"
    });
    assert.equal(csvRes.status, 201, await csvRes.clone().text());
    const csv = (await csvRes.json()) as { kind: string; path: string; snapshot: { data: { calc: { sheet: { cells: Record<string, string> } } } } };
    assert.equal(csv.kind, "calc");
    assert.equal(csv.path, "Values.csv");
    assert.equal(csv.snapshot.data.calc.sheet.cells["1,0"], "1");

    const saveRes = await fetch(`${url}/host/files/save`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ docId: imported.docId })
    });
    assert.equal(saveRes.status, 200);
    const savedDoc = await importDocumentFile("Report.docx", new Uint8Array(readFileSync(join(localRoot, imported.path))));
    assert.equal(savedDoc.kind, "writer");
    assert.equal(savedDoc.writer!.blocks[0]!.text, "Imported Report");
    const savedCsv = await importDocumentFile("Values.csv", readFileSync(join(localRoot, csv.path), "utf8"));
    assert.equal(savedCsv.kind, "calc");
    assert.equal(savedCsv.calc!.sheet.cells["1,1"], "2");

    const files = (await (await fetch(`${url}/host/files`, { headers: { cookie } })).json()) as { files: { path: string }[] };
    assert.ok(files.files.some((f) => f.path === imported.path));
    assert.ok(files.files.some((f) => f.path === csv.path));

    // Existing legacy .tfo envelopes remain readable for migration, but saving them is refused.
    const legacyPath = join(localRoot, "Legacy Local.tfo");
    writeFileSync(legacyPath, JSON.stringify({ format: "tfo-doc-v1", kind: "writer", title: "Legacy Local", data: createDocData("writer", "Legacy Local") }), "utf8");
    const legacyOpenRes = await fetch(`${url}/host/files/open`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ path: "Legacy Local.tfo" })
    });
    const legacyOpenRaw = await legacyOpenRes.text();
    assert.equal(legacyOpenRes.status, 200, legacyOpenRaw);
    const legacyOpened = JSON.parse(legacyOpenRaw) as { docId: string; title: string; kind: string };
    assert.equal(legacyOpened.title, "Legacy Local");
    assert.equal(legacyOpened.kind, "writer");
    const legacySaveRes = await fetch(`${url}/host/files/save`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": me.csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ docId: legacyOpened.docId })
    });
    assert.equal(legacySaveRes.status, 415);
    assert.equal(((await legacySaveRes.json()) as { error: { code: string } }).error.code, "E_FORMAT_UNSUPPORTED");
    assert.equal((JSON.parse(readFileSync(legacyPath, "utf8")) as { format: string }).format, "tfo-doc-v1");
  } finally {
    await gateway.close();
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("host gateway serves a single UI and redirects legacy /m paths to /", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-host-ui-test-"));
  const localRoot = join(dir, "files");
  const uiDir = join(dir, "ui");
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(join(uiDir, "index.html"), "<!doctype html><title>single-ui</title>");
  const socketPath = join(dir, "engine.sock");
  const engine = new LocalEngine(socketPath);
  await engine.listen();
  const gateway = createHostGateway({ localRoot, engineSocket: socketPath, spawnEngine: false, uiDir });
  const { url } = await gateway.listen();
  try {
    for (const path of ["/m", "/m/", "/m/doc/1"]) {
      const res = await fetch(`${url}${path}`, { redirect: "manual" });
      assert.equal(res.status, 301);
      assert.equal(res.headers.get("location"), "/");
    }
    for (const path of ["/", "/app/"]) {
      const res = await fetch(`${url}${path}`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /single-ui/);
    }
  } finally {
    await gateway.close();
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
