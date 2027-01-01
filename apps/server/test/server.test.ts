/**
 * End-to-end server tests: accounts/session/CSRF, documents, View API v0 WSS,
 * sharing permissions, WebDAV and connector/embed isolation.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createDocData, docHash, exportOfficeDocument, importDocumentFile } from "@tfo/core";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { DocumentStore } from "../src/store.ts";

interface TestClient {
  cookie: string;
  csrf: string;
  user: { id: string; username: string; role: string };
}

function cookieOf(res: Response): string {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  return list.filter(Boolean).map((c) => c.split(";")[0]!).join("; ");
}

async function register(base: string, username: string, password = "correct horse battery"): Promise<TestClient> {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, displayName: username })
  });
  const raw = await res.text();
  assert.equal(res.status, 201, raw);
  const body = JSON.parse(raw) as { user: TestClient["user"]; csrfToken: string };
  return { cookie: cookieOf(res), csrf: body.csrfToken, user: body.user };
}

async function login(base: string, username: string, password = "correct horse battery"): Promise<TestClient> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  const raw = await res.text();
  assert.equal(res.status, 200, raw);
  const body = JSON.parse(raw) as { user: TestClient["user"]; csrfToken: string };
  return { cookie: cookieOf(res), csrf: body.csrfToken, user: body.user };
}

class WsClient {
  ws: WebSocket;
  messages: Record<string, unknown>[] = [];
  waiters: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = [];
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      this.messages.push(msg);
      for (const w of [...this.waiters]) {
        if (w.pred(msg)) {
          clearTimeout(w.timer);
          this.waiters = this.waiters.filter((x) => x !== w);
          w.resolve(msg);
        }
      }
    });
  }
  static async connect(base: string, origin = base): Promise<WsClient> {
    const wsUrl = base.replace(/^http/, "ws") + "/view";
    const ws = new WebSocket(wsUrl, "tfo-view.v0", { headers: { Origin: origin } });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return new WsClient(ws);
  }
  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }
  waitFor(pred: (m: Record<string, unknown>) => boolean, timeoutMs = 4000): Promise<Record<string, unknown>> {
    const existing = this.messages.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error("Timed out waiting for WS message; got: " + JSON.stringify(this.messages.slice(-5))));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }
  async request(type: string, fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const request_id = `req-${Math.random().toString(36).slice(2)}`;
    this.send({ type, request_id, ...fields });
    return await this.waitFor((m) => m.request_id === request_id);
  }
  async openSession(base: string, ticket: string, docId: string): Promise<{ welcome: Record<string, unknown>; attached: Record<string, unknown>; view: Record<string, unknown> }> {
    this.send({
      type: "hello",
      protocol: { name: "tfo-view", major: 0 },
      ticket,
      capabilities: { tile_sizes: [256], a11y: true },
      last_event_seq: 0
    });
    const welcome = await this.waitFor((m) => m.type === "welcome");
    assert.ok(welcome.capabilities);
    assert.deepEqual(welcome.protocol, { name: "tfo-view", major: 0, minor: 1 });
    assert.equal((welcome.capabilities as { page_format?: number }).page_format, 1);
    assert.equal((welcome.capabilities as { find_replace?: number }).find_replace, 1);
    const attached = await this.request("doc.attach", { doc_id: docId });
    assert.equal(attached.type, "doc.attached");
    const view = await this.request("view.create", {});
    assert.equal(view.type, "view.created");
    return { welcome, attached, view };
  }
  close(): void {
    this.ws.close();
  }
}

test("server end-to-end: auth, documents, View API, sharing, WebDAV, embed isolation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-server-test-"));
  const config = loadConfig({ TFO_DATA_DIR: dir, PORT: "0", TFO_PUBLIC_URL: "http://127.0.0.1:0", TFO_CONNECTOR_SECRET: "test-admin-secret" });
  config.host = "127.0.0.1";
  config.port = 0;
  const app = createApp(config);
  const { url: base } = await app.listen(0, "127.0.0.1");
  try {
    // legacy mobile entry paths redirect to the single UI root
    for (const legacyPath of ["/m", "/m/", "/m/doc/1"]) {
      const legacyRes = await fetch(`${base}${legacyPath}`, { redirect: "manual" });
      assert.equal(legacyRes.status, 301);
      assert.equal(legacyRes.headers.get("location"), "/");
    }

    // ---- accounts + CSRF ----
    const alice = await register(base, "alice");
    assert.equal(alice.user.role, "admin");
    const bob = await register(base, "bob");
    assert.equal(bob.user.role, "user");
    const badUsername = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "bad_name", password: "correct horse battery" })
    });
    assert.equal(badUsername.status, 400);

    const meRes = await fetch(`${base}/api/auth/me`, { headers: { cookie: alice.cookie } });
    assert.equal(meRes.status, 200);
    const me = (await meRes.json()) as { user: { username: string }; csrfToken: string };
    assert.equal(me.user.username, "alice");
    assert.equal(me.csrfToken, alice.csrf);

    // mutation without CSRF rejected
    const noCsrf = await fetch(`${base}/api/docs`, {
      method: "POST",
      headers: { cookie: alice.cookie, "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope", kind: "writer" })
    });
    assert.equal(noCsrf.status, 403);

    // ---- create + WS edit/save ----
    const createRes = await fetch(`${base}/api/docs`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/json" },
      body: JSON.stringify({ title: "Plan", kind: "writer" })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { doc: { id: string; title: string }; snapshot: { data: { writer: { blocks: { id: string }[] } } } };
    const docId = created.doc.id;
    const blockId = created.snapshot.data.writer.blocks[0]!.id;

    const ticketRes = await fetch(`${base}/api/docs/${docId}/view-ticket`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, origin: base, "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(ticketRes.status, 200);
    const ticket = ((await ticketRes.json()) as { ticket: string }).ticket;

    const ws = await WsClient.connect(base);
    const session = await ws.openSession(base, ticket, docId);
    const viewId = String(session.view.view_id);

    ws.send({ type: "input.command", view_id: viewId, txn_id: "t1", seq: 1, kind: "text.insert", payload: { targetId: blockId, offset: 4, text: " 2026" } });
    const ack = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "t1");
    assert.equal(ack.status, "ok");
    assert.equal(ack.rev, 1);
    const committed = await ws.waitFor((m) => m.type === "rev.committed" && m.rev === 1);
    assert.equal(committed.author, alice.user.id);

    // duplicate txn is idempotent
    ws.send({ type: "input.command", view_id: viewId, txn_id: "t1", seq: 1, kind: "text.insert", payload: { targetId: blockId, offset: 4, text: " 2026" } });
    const dupAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "t1" && m.duplicate === true);
    assert.equal(dupAck.status, "ok");
    assert.equal(dupAck.rev, 1);

    // undo/redo are per-user
    ws.send({ type: "input.command", view_id: viewId, txn_id: "u1", seq: 2, kind: "undo", payload: {} });
    const undoAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "u1");
    assert.equal(undoAck.rev, 2);
    ws.send({ type: "input.command", view_id: viewId, txn_id: "r1", seq: 3, kind: "redo", payload: {} });
    const redoAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "r1");
    assert.equal(redoAck.rev, 3);

    const save = await ws.request("save.request", { view_id: viewId });
    assert.equal(save.status, "saved");
    assert.equal(save.rev, 3);

    const getRes = await fetch(`${base}/api/docs/${docId}`, { headers: { cookie: alice.cookie } });
    const got = (await getRes.json()) as { snapshot: { data: { writer: { blocks: { text: string }[] } } }; meta: { rev: number; etag: string } };
    assert.match(got.snapshot.data.writer.blocks[0]!.text, /2026$/);
    assert.equal(got.meta.rev, 3);
    assert.match(got.meta.etag, /^"doc-3-/);

    // AI content attribution wraps edits as username_AI without creating an account.
    ws.send({ type: "input.command", view_id: viewId, txn_id: "ai1", seq: 4, kind: "doc.setTitle", payload: { title: "Plan AI" }, attribution: "ai" });
    const aiAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "ai1");
    assert.equal(aiAck.status, "ok");
    assert.equal(aiAck.rev, 4);
    const aiCommitted = await ws.waitFor((m) => m.type === "rev.committed" && m.rev === 4);
    assert.equal(aiCommitted.author, "alice_AI");
    assert.equal(aiCommitted.attribution, "ai");

    // New Writer page-format command (v0 minor 1) is accepted through the authoritative View API.
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "hf1",
      seq: 5,
      kind: "writer.setHeaderFooter",
      payload: {
        kind: "header",
        variant: "default",
        slot: { enabled: true, paragraphs: [{ align: "center", runs: [{ text: "Plan Header" }, { field: "PAGE" }] }] }
      }
    });
    const hfAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "hf1");
    assert.equal(hfAck.status, "ok");
    assert.equal(hfAck.rev, 5);

    // ---- viewer sharing: read only over WS ----
    const shareRes = await fetch(`${base}/api/docs/${docId}/share`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/json" },
      body: JSON.stringify({ username: "bob", permission: "viewer" })
    });
    assert.equal(shareRes.status, 200);
    const bobTicketRes = await fetch(`${base}/api/docs/${docId}/view-ticket`, {
      method: "POST",
      headers: { cookie: bob.cookie, "x-csrf-token": bob.csrf, origin: base, "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(bobTicketRes.status, 200);
    const bobTicket = ((await bobTicketRes.json()) as { ticket: string }).ticket;
    const bobWs = await WsClient.connect(base);
    const bobSession = await bobWs.openSession(base, bobTicket, docId);
    assert.equal(bobSession.attached.readonly, true);
    bobWs.send({
      type: "input.command",
      view_id: String(bobSession.view.view_id),
      txn_id: "b1",
      seq: 1,
      kind: "text.insert",
      payload: { targetId: blockId, offset: 0, text: "x" }
    });
    const denied = await bobWs.waitFor((m) => m.type === "ack" && m.txn_id === "b1");
    assert.equal(denied.status, "rejected");
    assert.equal((denied.error as { code: string }).code, "E_FORBIDDEN");
    // Read-only connections are rejected for new page-format commands as well.
    bobWs.send({
      type: "input.command",
      view_id: String(bobSession.view.view_id),
      txn_id: "b2",
      seq: 2,
      kind: "writer.insertPageBreak",
      payload: { id: "pb-bob", afterId: blockId }
    });
    const deniedPage = await bobWs.waitFor((m) => m.type === "ack" && m.txn_id === "b2");
    assert.equal(deniedPage.status, "rejected");
    assert.equal((deniedPage.error as { code: string }).code, "E_FORBIDDEN");
    // Read-only viewers may run semantic find; it returns a result without advancing rev/seq.
    bobWs.send({
      type: "input.command",
      view_id: String(bobSession.view.view_id),
      txn_id: "b3",
      seq: 3,
      kind: "doc.find",
      payload: { query: "2026", caseSensitive: true, wholeWord: true }
    });
    const bobFind = await bobWs.waitFor((m) => m.type === "ack" && m.txn_id === "b3");
    assert.equal(bobFind.status, "ok");
    assert.equal(bobFind.rev, hfAck.rev);
    const bobFindResult = bobFind.result as { kind: string; match_count: number; matches: { text: string }[] };
    assert.equal(bobFindResult.kind, "find");
    assert.equal(bobFindResult.match_count, 1);
    assert.equal(bobFindResult.matches[0]!.text, "2026");
    // Replace is still forbidden for viewers.
    bobWs.send({
      type: "input.command",
      view_id: String(bobSession.view.view_id),
      txn_id: "b4",
      seq: 4,
      kind: "doc.replace",
      payload: { query: "2026", replacement: "2027" }
    });
    const deniedReplace = await bobWs.waitFor((m) => m.type === "ack" && m.txn_id === "b4");
    assert.equal(deniedReplace.status, "rejected");
    assert.equal((deniedReplace.error as { code: string }).code, "E_FORBIDDEN");
    bobWs.close();

    // Semantic find/replace through the authoritative server: find is read-only, replace is one
    // atomic transaction with result, undo history and no-op handling.
    const beforeFindEvents = ws.messages.filter((m) => m.type === "rev.committed").length;
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "find1",
      seq: 6,
      kind: "doc.find",
      payload: { query: "2026", caseSensitive: true }
    });
    const findAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "find1");
    assert.equal(findAck.status, "ok");
    assert.equal(findAck.rev, hfAck.rev);
    const findAckResult = findAck.result as { kind: string; match_count: number; matches: { text: string }[]; rev: number };
    assert.equal(findAckResult.kind, "find");
    assert.equal(findAckResult.match_count, 1);
    assert.equal(findAckResult.matches[0]!.text, "2026");
    assert.equal(findAckResult.rev, hfAck.rev);
    assert.equal(ws.messages.filter((m) => m.type === "rev.committed").length, beforeFindEvents);

    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "rep1",
      seq: 7,
      kind: "doc.replace",
      payload: { query: "2026", replacement: "2027", caseSensitive: true, all: true }
    });
    const replaceAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "rep1");
    assert.equal(replaceAck.status, "ok");
    assert.equal(replaceAck.rev, 6);
    const replaceAckResult = replaceAck.result as { kind: string; replaced: number; matches: { offset: number }[] };
    assert.equal(replaceAckResult.kind, "replace");
    assert.equal(replaceAckResult.replaced, 1);
    assert.equal(replaceAckResult.matches[0]!.offset, 5);
    const replaceCommitted = await ws.waitFor((m) => m.type === "rev.committed" && m.rev === 6);
    assert.equal((replaceCommitted.changed_ranges as { offset?: number }[])[0]!.offset, 5);

    // Identical replacement returns an explicit no-op result and does not advance rev.
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "rep2",
      seq: 8,
      kind: "doc.replace",
      payload: { query: "2027", replacement: "2027", all: true }
    });
    const noopAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "rep2");
    assert.equal(noopAck.status, "ok");
    assert.equal(noopAck.rev, 6);
    assert.equal((noopAck.result as { replaced: number }).replaced, 0);

    // Invalid regex rejects without advancing rev.
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "findbad",
      seq: 9,
      kind: "doc.find",
      payload: { query: "[", useRegex: true }
    });
    const badAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "findbad");
    assert.equal(badAck.status, "rejected");
    assert.equal((badAck.error as { code: string }).code, "E_INVALID_PATTERN");

    // Undo restores the replaced text in one step.
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "undoFind",
      seq: 10,
      kind: "undo",
      payload: {}
    });
    const undoFindAck = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "undoFind");
    assert.equal(undoFindAck.status, "ok");
    assert.equal(undoFindAck.rev, 7);
    ws.send({
      type: "input.command",
      view_id: viewId,
      txn_id: "find2",
      seq: 11,
      kind: "doc.find",
      payload: { query: "2026", caseSensitive: true }
    });
    const find2Ack = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "find2");
    assert.equal(find2Ack.status, "ok");
    assert.equal(find2Ack.rev, 7);
    assert.equal((find2Ack.result as { match_count: number }).match_count, 1);

    // ---- WebDAV with PAT ----
    const patRes = await fetch(`${base}/api/auth/tokens`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/json" },
      body: JSON.stringify({ label: "dav", scopes: ["webdav", "api"] })
    });
    assert.equal(patRes.status, 201);
    const pat = (await patRes.json()) as { token: string; record: { id: string } };
    const put = await fetch(`${base}/webdav/notes/hello.txt`, { method: "PUT", headers: { authorization: `Bearer ${pat.token}` }, body: "hello dav" });
    assert.equal(put.status, 201);
    const etag = put.headers.get("etag")!;
    assert.ok(etag);
    const get = await fetch(`${base}/webdav/notes/hello.txt`, { headers: { authorization: `Bearer ${pat.token}` } });
    assert.equal(get.status, 200);
    assert.equal(await get.text(), "hello dav");
    const stale = await fetch(`${base}/webdav/notes/hello.txt`, { method: "PUT", headers: { authorization: `Bearer ${pat.token}`, "if-match": '"wrong"' }, body: "nope" });
    assert.equal(stale.status, 412);
    const propfind = await fetch(`${base}/webdav/`, { method: "PROPFIND", headers: { authorization: `Bearer ${pat.token}`, depth: "1" } });
    assert.equal(propfind.status, 207);
    assert.match(await propfind.text(), /multistatus/);
    const traversal = await fetch(`${base}/webdav/..%2f..%2fetc%2fpasswd`, { headers: { authorization: `Bearer ${pat.token}` } });
    assert.equal(traversal.status, 400);
    const lock = await fetch(`${base}/webdav/notes/hello.txt`, { method: "LOCK", headers: { authorization: `Bearer ${pat.token}`, timeout: "Second-120" }, body: "" });
    assert.equal(lock.status, 200);
    const lockToken = lock.headers.get("lock-token")!;
    assert.match(lockToken, /^<urn:uuid:/);
    const unlock = await fetch(`${base}/webdav/notes/hello.txt`, { method: "UNLOCK", headers: { authorization: `Bearer ${pat.token}`, "lock-token": lockToken } });
    assert.equal(unlock.status, 204);

    // ---- connector signing + embed ticket/bearer isolation ----
    const regRes = await fetch(`${base}/api/connectors`, {
      method: "POST",
      headers: { "x-tfo-admin-secret": "test-admin-secret", "content-type": "application/json" },
      body: JSON.stringify({ instanceUuid: "nc-instance-1", secret: "connector-secret", origins: [base] })
    });
    assert.equal(regRes.status, 201);
    const embedBody = JSON.stringify({ nextcloudUid: "ncuser", displayName: "NC User", title: "Embedded Doc", kind: "writer" });
    const ts = String(Date.now());
    const sig = createHmac("sha256", "connector-secret").update(`${ts}.${embedBody}`).digest("hex");
    const etRes = await fetch(`${base}/api/connectors/nc-instance-1/embed-ticket`, {
      method: "POST",
      headers: { "x-tfo-timestamp": ts, "x-tfo-signature": sig, "content-type": "application/json" },
      body: embedBody
    });
    assert.equal(etRes.status, 201);
    const et = (await etRes.json()) as { ticket: string; docId: string; userId: string };
    // exchange with a top-level cookie must be rejected
    const badEx = await fetch(`${base}/api/embed/exchange`, {
      method: "POST",
      headers: { cookie: alice.cookie, "content-type": "application/json" },
      body: JSON.stringify({ ticket: et.ticket })
    });
    assert.equal(badEx.status, 400);
    const ex = await fetch(`${base}/api/embed/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: et.ticket })
    });
    assert.equal(ex.status, 200);
    const bearer = (await ex.json()) as { token: string; docId: string };
    const embedMe = await fetch(`${base}/api/embed/me`, { headers: { authorization: `Bearer ${bearer.token}` } });
    assert.equal(embedMe.status, 200);
    // memory bearer must not be accepted by top-level API
    const topWithBearer = await fetch(`${base}/api/docs`, { headers: { authorization: `Bearer ${bearer.token}` } });
    assert.equal(topWithBearer.status, 401);
    // second exchange of one-time ticket fails
    const replay = await fetch(`${base}/api/embed/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: et.ticket })
    });
    assert.equal(replay.status, 401);

    ws.close();
    // security headers present on static/error responses
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.match(health.headers.get("content-security-policy") ?? "", /frame-ancestors/);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server standard office format import/export roundtrip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-server-import-test-"));
  const config = loadConfig({ TFO_DATA_DIR: dir, PORT: "0", TFO_PUBLIC_URL: "http://127.0.0.1:0", TFO_CONNECTOR_SECRET: "test-admin-secret" });
  config.host = "127.0.0.1";
  config.port = 0;
  const app = createApp(config);
  const { url: base } = await app.listen(0, "127.0.0.1");
  try {
    const alice = await register(base, "alice");
    const source = createDocData("writer", "Source Plan");
    source.writer!.blocks = [
      { id: "b1", type: "heading", level: 1, text: "Plan", bold: true },
      { id: "b2", type: "paragraph", text: "Imported body" }
    ];
    const docx = exportOfficeDocument(source, "docx");

    // import requires CSRF and a supported filename/extension
    const noCsrf = await fetch(`${base}/api/docs/import?filename=Plan.docx`, {
      method: "POST",
      headers: { cookie: alice.cookie, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      body: docx as unknown as BodyInit
    });
    assert.equal(noCsrf.status, 403);
    const unsupported = await fetch(`${base}/api/docs/import?filename=scan.pdf`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/pdf" },
      body: new TextEncoder().encode("%PDF-1.7\n")
    });
    assert.equal(unsupported.status, 415);
    assert.equal(((await unsupported.json()) as { error: { code: string } }).error.code, "E_IMPORT_UNSUPPORTED");
    const broken = await fetch(`${base}/api/docs/import?filename=Broken.docx`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/octet-stream" },
      body: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]) as unknown as BodyInit
    });
    assert.equal(broken.status, 400);

    const importRes = await fetch(`${base}/api/docs/import?filename=Upload.docx&title=Uploaded%20Plan`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      body: docx as unknown as BodyInit
    });
    const importRaw = await importRes.text();
    assert.equal(importRes.status, 201, importRaw);
    const imported = JSON.parse(importRaw) as {
      doc: { id: string; title: string; kind: string };
      snapshot: { data: { writer: { blocks: { text: string }[] } } };
    };
    assert.equal(imported.doc.title, "Uploaded Plan");
    assert.equal(imported.doc.kind, "writer");
    assert.equal(imported.snapshot.data.writer.blocks[1]!.text, "Imported body");

    const exportDocxRes = await fetch(`${base}/api/docs/${imported.doc.id}/export?format=docx`, { headers: { cookie: alice.cookie } });
    assert.equal(exportDocxRes.status, 200);
    assert.equal(exportDocxRes.headers.get("content-type"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    assert.match(exportDocxRes.headers.get("content-disposition") ?? "", /Uploaded%20Plan\.docx/);
    const exportedBytes = new Uint8Array(await exportDocxRes.arrayBuffer());
    const roundtripped = await importDocumentFile("roundtrip.docx", exportedBytes);
    assert.equal(roundtripped.title, "Uploaded Plan");
    assert.equal(roundtripped.writer!.blocks[0]!.text, "Plan");

    const exportOdtRes = await fetch(`${base}/api/docs/${imported.doc.id}/export?format=odt`, { headers: { cookie: alice.cookie } });
    assert.equal(exportOdtRes.status, 200);
    assert.equal(exportOdtRes.headers.get("content-type"), "application/vnd.oasis.opendocument.text");
    assert.equal(((await exportOdtRes.arrayBuffer()).byteLength) > 100, true);

    const mismatchRes = await fetch(`${base}/api/docs/${imported.doc.id}/export?format=xlsx`, { headers: { cookie: alice.cookie } });
    assert.equal(mismatchRes.status, 400);
    assert.equal(((await mismatchRes.json()) as { error: { code: string } }).error.code, "E_FORMAT_MISMATCH");

    const csvRes = await fetch(`${base}/api/docs/import?filename=Sheet.csv`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "text/csv" },
      body: "Name,Value\nAlice,42\n"
    });
    assert.equal(csvRes.status, 201);
    const csvDoc = (await csvRes.json()) as { doc: { id: string; kind: string }; snapshot: { data: { calc: { sheet: { cells: Record<string, string> } } } } };
    assert.equal(csvDoc.doc.kind, "calc");
    assert.equal(csvDoc.snapshot.data.calc.sheet.cells["1,1"], "42");
    const xlsxRes = await fetch(`${base}/api/docs/${csvDoc.doc.id}/export?format=xlsx`, { headers: { cookie: alice.cookie } });
    assert.equal(xlsxRes.status, 200);
    const xlsx = await importDocumentFile("sheet.xlsx", new Uint8Array(await xlsxRes.arrayBuffer()));
    assert.equal(xlsx.calc!.sheet.cells["1,1"], "42");

    const txtRes = await fetch(`${base}/api/docs/import?filename=Notes.txt`, {
      method: "POST",
      headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "text/plain" },
      body: "Line 1\nLine 2"
    });
    assert.equal(txtRes.status, 201);
    const txtDoc = (await txtRes.json()) as { doc: { id: string }; snapshot: { data: { writer: { blocks: { text: string }[] } } } };
    assert.equal(txtDoc.snapshot.data.writer.blocks[1]!.text, "Line 2");
    const mdRes = await fetch(`${base}/api/docs/${txtDoc.doc.id}/export?format=md`, { headers: { cookie: alice.cookie } });
    assert.equal(mdRes.status, 200);
    assert.match(await mdRes.text(), /Line 1/);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server document store persists standard-format revision files and reloads after restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-server-store-test-"));
  const makeConfig = () => {
    const config = loadConfig({ TFO_DATA_DIR: dir, PORT: "0", TFO_PUBLIC_URL: "http://127.0.0.1:0", TFO_CONNECTOR_SECRET: "test-admin-secret" });
    config.host = "127.0.0.1";
    config.port = 0;
    return config;
  };
  try {
    let docId = "";
    const otherIds: Record<string, string> = {};
    const app1 = createApp(makeConfig());
    const base1 = (await app1.listen(0, "127.0.0.1")).url;
    try {
      const alice = await register(base1, "alice");
      const createRes = await fetch(`${base1}/api/docs`, {
        method: "POST",
        headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/json" },
        body: JSON.stringify({ title: "Storage Plan", kind: "writer" })
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { doc: { id: string }; snapshot: { data: { writer: { blocks: { id: string }[] } } } };
      docId = created.doc.id;
      const blockId = created.snapshot.data.writer.blocks[0]!.id;
      const docDir = join(dir, "docs", docId);
      assert.equal(existsSync(join(docDir, "meta.json")), true);
      const rev0 = readFileSync(join(docDir, "rev-0.docx"));
      assert.deepEqual([...rev0.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

      const ticketRes = await fetch(`${base1}/api/docs/${docId}/view-ticket`, {
        method: "POST",
        headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, origin: base1, "content-type": "application/json" },
        body: "{}"
      });
      assert.equal(ticketRes.status, 200);
      const ticket = ((await ticketRes.json()) as { ticket: string }).ticket;
      const ws = await WsClient.connect(base1);
      const session = await ws.openSession(base1, ticket, docId);
      const viewId = String(session.view.view_id);
      ws.send({ type: "input.command", view_id: viewId, txn_id: "s1", seq: 1, kind: "text.insert", payload: { targetId: blockId, offset: 0, text: "Stored body token TOKEN-STORAGE-123 " } });
      const ack = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "s1");
      assert.equal(ack.status, "ok");
      const save = await ws.request("save.request", { view_id: viewId });
      assert.equal(save.status, "saved");
      assert.equal(save.rev, 1);
      ws.close();

      const metaRaw = readFileSync(join(docDir, "meta.json"), "utf8");
      assert.equal(metaRaw.includes("TOKEN-STORAGE-123"), false);
      assert.equal(metaRaw.includes('"data"'), false);
      const persisted = JSON.parse(metaRaw) as {
        meta: { rev: number };
        snapshots: { rev: number; data?: unknown; format?: string; file?: string }[];
      };
      assert.equal(persisted.meta.rev, 1);
      assert.equal(persisted.snapshots.length, 2);
      for (const snap of persisted.snapshots) {
        assert.equal("data" in snap, false);
        assert.equal(snap.format, "docx");
        assert.match(snap.file ?? "", /^rev-\d+\.docx$/);
      }
      const rev1 = readFileSync(join(docDir, "rev-1.docx"));
      assert.deepEqual([...rev1.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
      const importedRev1 = await importDocumentFile("rev-1.docx", new Uint8Array(rev1));
      assert.ok(importedRev1.writer!.blocks.some((block) => block.text.includes("TOKEN-STORAGE-123")));

      for (const [kind, title, ext] of [
        ["calc", "Storage Sheet", "xlsx"],
        ["impress", "Storage Deck", "pptx"],
        ["pdf", "Storage PDF", "pdf"]
      ] as const) {
        const res = await fetch(`${base1}/api/docs`, {
          method: "POST",
          headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, "content-type": "application/json" },
          body: JSON.stringify({ title, kind })
        });
        assert.equal(res.status, 201);
        const body = (await res.json()) as { doc: { id: string } };
        otherIds[kind] = body.doc.id;
        const mainFile = join(dir, "docs", body.doc.id, `rev-0.${ext}`);
        assert.equal(existsSync(mainFile), true);
        const bytes = readFileSync(mainFile);
        if (ext === "pdf") {
          assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
        } else {
          assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
          const reparsed = await importDocumentFile(`rev-0.${ext}`, new Uint8Array(bytes));
          assert.equal(reparsed.kind, kind);
        }
      }
    } finally {
      await app1.close();
    }

    const app2 = createApp(makeConfig());
    const base2 = (await app2.listen(0, "127.0.0.1")).url;
    try {
      const alice = await login(base2, "alice");
      const listRes = await fetch(`${base2}/api/docs`, { headers: { cookie: alice.cookie } });
      assert.equal(listRes.status, 200);
      const listed = (await listRes.json()) as { docs: { id: string }[] };
      assert.ok(listed.docs.some((doc) => doc.id === docId));
      for (const id of Object.values(otherIds)) assert.ok(listed.docs.some((doc) => doc.id === id));

      const getRes = await fetch(`${base2}/api/docs/${docId}`, { headers: { cookie: alice.cookie } });
      assert.equal(getRes.status, 200);
      const got = (await getRes.json()) as {
        meta: { rev: number; etag: string };
        snapshot: { data: { writer: { blocks: { id: string; text: string }[] } } };
      };
      assert.equal(got.meta.rev, 1);
      assert.match(got.meta.etag, /^"doc-1-/);
      assert.ok(got.snapshot.data.writer.blocks.some((block) => block.text.includes("TOKEN-STORAGE-123")));

      const pdfId = otherIds["pdf"]!;
      const pdfRes = await fetch(`${base2}/api/docs/${pdfId}`, { headers: { cookie: alice.cookie } });
      assert.equal(pdfRes.status, 200);
      const pdfGot = (await pdfRes.json()) as { snapshot: { data: { kind: string; pdf?: { pages: { text: string }[] } } } };
      assert.equal(pdfGot.snapshot.data.kind, "pdf");
      assert.ok(pdfGot.snapshot.data.pdf?.pages.some((page) => page.text.includes("Storage PDF")));

      // Continue editing the restored Writer document and persist another standard revision.
      const targetId = got.snapshot.data.writer.blocks[0]!.id;
      const ticketRes = await fetch(`${base2}/api/docs/${docId}/view-ticket`, {
        method: "POST",
        headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf, origin: base2, "content-type": "application/json" },
        body: "{}"
      });
      assert.equal(ticketRes.status, 200);
      const ticket = ((await ticketRes.json()) as { ticket: string }).ticket;
      const ws = await WsClient.connect(base2);
      const session = await ws.openSession(base2, ticket, docId);
      const viewId = String(session.view.view_id);
      ws.send({ type: "input.command", view_id: viewId, txn_id: "s2", seq: 1, kind: "text.insert", payload: { targetId, offset: 0, text: "Restarted " } });
      const ack = await ws.waitFor((m) => m.type === "ack" && m.txn_id === "s2");
      assert.equal(ack.status, "ok");
      const save = await ws.request("save.request", { view_id: viewId });
      assert.equal(save.status, "saved");
      assert.equal(save.rev, 2);
      ws.close();
      assert.equal(existsSync(join(dir, "docs", docId, "rev-2.docx")), true);
      const afterEdit = await fetch(`${base2}/api/docs/${docId}`, { headers: { cookie: alice.cookie } });
      const edited = (await afterEdit.json()) as { snapshot: { data: { writer: { blocks: { text: string }[] } } } };
      assert.ok(edited.snapshot.data.writer.blocks.some((block) => block.text.includes("Restarted")));
      const metaAfter = readFileSync(join(dir, "docs", docId, "meta.json"), "utf8");
      assert.equal(metaAfter.includes("Restarted"), false);
    } finally {
      await app2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server document store migrates legacy JSON documents to standard format files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-server-migrate-test-"));
  const makeConfig = () => {
    const config = loadConfig({ TFO_DATA_DIR: dir, PORT: "0", TFO_PUBLIC_URL: "http://127.0.0.1:0", TFO_CONNECTOR_SECRET: "test-admin-secret" });
    config.host = "127.0.0.1";
    config.port = 0;
    return config;
  };
  const legacyId = "legacy-doc-1";
  try {
    let aliceId = "";
    const app1 = createApp(makeConfig());
    const base1 = (await app1.listen(0, "127.0.0.1")).url;
    try {
      const alice = await register(base1, "alice");
      aliceId = alice.user.id;
    } finally {
      await app1.close();
    }

    const source = createDocData("writer", "Legacy Plan");
    source.writer!.blocks = [
      { id: "legacy-b1", type: "heading", level: 1, text: "Legacy Heading" },
      { id: "legacy-b2", type: "paragraph", text: "LEGACY-BODY-TOKEN" }
    ];
    const hash = docHash(source);
    const now = Date.now();
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, "docs", `${legacyId}.json`),
      JSON.stringify(
        {
          meta: { id: legacyId, ownerId: aliceId, title: "Legacy Plan", kind: "writer", rev: 0, createdAt: now, updatedAt: now, etag: `"doc-0-${hash}"`, mtimeMs: now },
          shares: {},
          snapshots: [{ rev: 0, parentRev: null, hash, ts: now, author: aliceId, data: source }],
          historyLimit: 20
        },
        null,
        2
      )
    );

    const app2 = createApp(makeConfig());
    const base2 = (await app2.listen(0, "127.0.0.1")).url;
    try {
      const alice = await login(base2, "alice");
      const listRes = await fetch(`${base2}/api/docs`, { headers: { cookie: alice.cookie } });
      assert.equal(listRes.status, 200);
      const listed = (await listRes.json()) as { docs: { id: string }[] };
      assert.ok(listed.docs.some((doc) => doc.id === legacyId));
      const getRes = await fetch(`${base2}/api/docs/${legacyId}`, { headers: { cookie: alice.cookie } });
      assert.equal(getRes.status, 200);
      const got = (await getRes.json()) as {
        meta: { etag: string };
        snapshot: { data: { writer: { blocks: { text: string }[] } } };
      };
      assert.equal(got.meta.etag, `"doc-0-${hash}"`);
      assert.ok(got.snapshot.data.writer.blocks.some((block) => block.text.includes("LEGACY-BODY-TOKEN")));

      assert.equal(existsSync(join(dir, "docs", `${legacyId}.json`)), false);
      assert.equal(existsSync(join(dir, "legacy-backup", "docs", `${legacyId}.json`)), true);
      const docDir = join(dir, "docs", legacyId);
      assert.equal(existsSync(join(docDir, "meta.json")), true);
      const rev0 = readFileSync(join(docDir, "rev-0.docx"));
      assert.deepEqual([...rev0.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
      const metaRaw = readFileSync(join(docDir, "meta.json"), "utf8");
      assert.equal(metaRaw.includes("LEGACY-BODY-TOKEN"), false);
      assert.equal(metaRaw.includes('"data"'), false);
      const persisted = JSON.parse(metaRaw) as { snapshots: { data?: unknown; format?: string; file?: string }[] };
      assert.equal(persisted.snapshots.length, 1);
      assert.equal("data" in persisted.snapshots[0]!, false);
      assert.equal(persisted.snapshots[0]!.format, "docx");
      assert.equal(persisted.snapshots[0]!.file, "rev-0.docx");
      const imported = await importDocumentFile("rev-0.docx", new Uint8Array(rev0));
      assert.ok(imported.writer!.blocks.some((block) => block.text.includes("LEGACY-BODY-TOKEN")));
    } finally {
      await app2.close();
    }

    const app3 = createApp(makeConfig());
    const base3 = (await app3.listen(0, "127.0.0.1")).url;
    try {
      const alice = await login(base3, "alice");
      const getRes = await fetch(`${base3}/api/docs/${legacyId}`, { headers: { cookie: alice.cookie } });
      assert.equal(getRes.status, 200);
      const got = (await getRes.json()) as { snapshot: { data: { writer: { blocks: { text: string }[] } } } };
      assert.ok(got.snapshot.data.writer.blocks.some((block) => block.text.includes("LEGACY-BODY-TOKEN")));
    } finally {
      await app3.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("document store prunes evicted standard revision files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-server-history-test-"));
  try {
    const store = new DocumentStore(dir);
    await store.ready();
    const rec = store.create("owner-1", "History Plan", "writer");
    const docId = rec.meta.id;
    rec.historyLimit = 2;
    const base = createDocData("writer", "History Plan");
    base.writer!.blocks = [{ id: "b1", type: "paragraph", text: "version 0" }];
    for (let rev = 1; rev <= 3; rev++) {
      const data = structuredClone(base);
      data.writer!.blocks[0]!.text = `version ${rev}`;
      store.saveSnapshot(docId, { rev, parentRev: rev - 1, hash: `hash-${rev}`, ts: Date.now() + rev, author: "owner-1", data });
    }
    const docDir = join(dir, "docs", docId);
    assert.equal(existsSync(join(docDir, "rev-0.docx")), false);
    assert.equal(existsSync(join(docDir, "rev-1.docx")), false);
    assert.equal(existsSync(join(docDir, "rev-2.docx")), true);
    assert.equal(existsSync(join(docDir, "rev-3.docx")), true);
    assert.equal(store.snapshotAt(docId, 0), undefined);
    assert.equal(store.snapshotAt(docId, 3)?.data.writer!.blocks[0]!.text, "version 3");
    const meta = JSON.parse(readFileSync(join(docDir, "meta.json"), "utf8")) as { snapshots: { rev: number; data?: unknown }[] };
    assert.deepEqual(meta.snapshots.map((snap) => snap.rev), [2, 3]);
    assert.equal(meta.snapshots.every((snap) => !("data" in snap)), true);
    const reloaded = new DocumentStore(dir);
    await reloaded.ready();
    const loaded = reloaded.require(docId);
    assert.equal(loaded.meta.rev, 3);
    assert.equal(loaded.snapshots.length, 2);
    assert.equal(loaded.snapshots[1]!.data.writer!.blocks[0]!.text, "version 3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
