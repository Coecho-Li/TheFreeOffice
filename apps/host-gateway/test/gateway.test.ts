/**
 * Local mode end-to-end: one-time bootstrap -> host cookie, local file create,
 * Host local View API -> UDS IPC -> local engine, save to disk.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { LocalEngine } from "../../local-engine/src/engine.ts";
import { createHostGateway } from "../src/app.ts";

test("host gateway + local engine local editing loop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-host-test-"));
  const localRoot = join(dir, "files");
  const socketPath = join(dir, "engine.sock");
  const engine = new LocalEngine(socketPath);
  await engine.listen();
  const gateway = createHostGateway({ localRoot, engineSocket: socketPath, spawnEngine: false, uiDir: "", mobileUiDir: "" });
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
    const me = (await meRes.json()) as { csrfToken: string; mode: string };
    assert.equal(me.mode, "local");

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
    const created = JSON.parse(createRaw) as { docId: string; path: string; ticket: string; snapshot: { data: { writer: { blocks: { id: string }[] } } } };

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
    await request("save.request", { view_id: viewId });
    ws.close();

    const saved = JSON.parse(readFileSync(join(localRoot, created.path), "utf8")) as { format: string; data: { writer: { blocks: { text: string }[] } } };
    assert.equal(saved.format, "tfo-doc-v1");
    assert.equal(saved.data.writer.blocks[0]!.text, "Local Local Doc");

    const files = await fetch(`${url}/host/files`, { headers: { cookie } });
    const list = (await files.json()) as { files: { path: string }[] };
    assert.ok(list.files.some((f) => f.path === created.path));
  } finally {
    await gateway.close();
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
