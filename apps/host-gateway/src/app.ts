/**
 * Host local gateway (0024/F3): loopback-only HTTP/WS server serving bundled UI,
 * one-time bootstrap -> HttpOnly host session, typed /host API and local View API.
 * Web UI never talks to the local engine directly: gateway <-> UDS IPC <-> engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import {
  can,
  defaultStandardExtensionForKind,
  encodeFrame,
  extensionOf,
  formatFromExtension,
  FRAME_TYPE_TILE_PNG,
  importDocumentFile,
  isStandardFormatForKind,
  makeTilePng,
  negotiateCapabilities,
  resolveStandardPersistenceFormat,
  SERVER_CAPABILITIES,
  standardFormatMime,
  TfoError,
  validateInputCommand,
  type AckMessage,
  type DocKind,
  type Permission,
  type StandardFormat
} from "@tfo/core";
import {
  clearCookie,
  constantTimeEqual,
  originOf,
  parseCookies,
  randomToken,
  readBody,
  readJson,
  sanitizeFilename,
  sendJson,
  setCookie
} from "../../server/src/utils.ts";
import { EngineClient } from "./engine-client.ts";
import { existsSync as exists } from "node:fs";

export interface HostConfig {
  host?: string;
  port?: number;
  uiDir?: string;
  localRoot: string;
  engineSocket?: string;
  spawnEngine?: boolean;
  engineEntry?: string;
}

interface HostSession {
  id: string;
  csrf: string;
  expiresAt: number;
}

interface OpenDoc {
  docId: string;
  path: string;
  title: string;
  kind: DocKind;
}

interface LocalTicket {
  hash: string;
  docId: string;
  permission: Permission;
  origin: string;
  expiresAt: number;
  consumed: boolean;
}

interface LocalConn {
  id: string;
  ws: WebSocket;
  docId?: string;
  viewId?: string;
  views: Set<string>;
  lastSeq: number;
  subscribed: boolean;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2"
};

function guessKind(name: string): DocKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".ods") || lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".csv")) return "calc";
  if (lower.endsWith(".odp") || lower.endsWith(".pptx") || lower.endsWith(".ppt")) return "impress";
  if (lower.endsWith(".pdf")) return "pdf";
  return "writer";
}

function formatMetaForPath(pathOrName: string): { format?: StandardFormat; mime?: string } {
  const format = formatFromExtension(pathOrName);
  if (!format) return {};
  return { format, mime: standardFormatMime(format) };
}

function resolveCreateFileName(body: { name?: string; title?: string }, kind: DocKind): string {
  const rawName = body.name === undefined ? "" : String(body.name).trim();
  if (rawName) {
    let fileName = sanitizeFilename(rawName);
    if (!extensionOf(fileName)) fileName += defaultStandardExtensionForKind(kind);
    resolveStandardPersistenceFormat(kind, fileName);
    return fileName;
  }
  const base = sanitizeFilename(String(body.title ?? "Untitled"));
  const ext = extensionOf(base);
  const format = formatFromExtension(base);
  if (ext === ".tfo") {
    return `${base.slice(0, -ext.length)}${defaultStandardExtensionForKind(kind)}`;
  }
  if (format && isStandardFormatForKind(format, kind)) return base;
  return `${base}${defaultStandardExtensionForKind(kind)}`;
}

export interface HostGateway {
  config: Required<Omit<HostConfig, "engineEntry">> & { engineEntry?: string };
  bootstrapUrl: string;
  bootstrapToken: string;
  server: Server;
  engine: EngineClient;
  listen: () => Promise<{ url: string; port: number; bootstrapUrl: string }>;
  close: () => Promise<void>;
  /** test helper: exchange a bootstrap token without browser redirect */
  createSession: () => HostSession;
}

export function createHostGateway(input: HostConfig): HostGateway {
  const config = {
    host: input.host ?? "127.0.0.1",
    port: input.port ?? 0,
    uiDir: input.uiDir ?? "",
    localRoot: resolve(input.localRoot),
    engineSocket: input.engineSocket ?? `/tmp/tfo-local-engine-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sock`,
    spawnEngine: input.spawnEngine ?? true,
    engineEntry: input.engineEntry
  };
  mkdirSync(config.localRoot, { recursive: true });
  const engine = new EngineClient();
  const bootstrapToken = randomToken(32);
  let consumedBootstrap = false;
  let engineChild: ChildProcess | undefined;
  let serverUrl = "";
  const sessions = new Map<string, HostSession>();
  const openDocs = new Map<string, OpenDoc>();
  const tickets: LocalTicket[] = [];
  const conns = new Set<LocalConn>();
  const eventLogs = new Map<string, { seq: number; event: Record<string, unknown> }[]>();
  const revByDoc = new Map<string, number>();
  const saveState = new Map<string, { rev: number; etag: string }>();

  const isLocalOrigin = (origin: string): boolean => {
    if (!origin) return false;
    const o = originOf(origin);
    if (!o) return false;
    const port = new URL(serverUrl).port;
    return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
  };

  function applyHeaders(res: import("node:http").ServerResponse): void {
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }

  function hostSessionFromCookie(req: IncomingMessage): HostSession | undefined {
    const sid = parseCookies(req)["tfo_host"];
    if (!sid) return undefined;
    const s = sessions.get(sid);
    if (!s || s.expiresAt <= Date.now()) return undefined;
    return s;
  }

  function requireHost(req: IncomingMessage, csrf = false): HostSession {
    const s = hostSessionFromCookie(req);
    if (!s) throw Object.assign(new TfoError("E_HOST_AUTH", "Host session required"), { status: 401 });
    if (csrf && String(req.headers["x-csrf-token"] ?? "") !== s.csrf) throw Object.assign(new TfoError("E_CSRF", "Host CSRF token invalid"), { status: 403 });
    return s;
  }

  function createSession(): HostSession {
    const s: HostSession = { id: randomToken(32), csrf: randomToken(24), expiresAt: Date.now() + 12 * 60 * 60 * 1000 };
    sessions.set(s.id, s);
    return s;
  }

  function resolveLocalPath(rel: string): string {
    const clean = rel.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
    if (clean.some((p) => p === ".." || p.includes("\0"))) throw Object.assign(new TfoError("E_PATH_TRAVERSAL", "Invalid local path"), { status: 400 });
    const full = resolve(join(config.localRoot, ...clean));
    if (full !== config.localRoot && !full.startsWith(config.localRoot + "/")) throw Object.assign(new TfoError("E_PATH_TRAVERSAL", "Invalid local path"), { status: 400 });
    return full;
  }

  function relFromRoot(full: string): string {
    return full.slice(config.localRoot.length).replace(/^\/+/, "");
  }

  function issueTicket(docId: string, origin: string): { ticket: string; expiresAt: number } {
    const ticket = randomToken(32);
    const expiresAt = Date.now() + 60 * 1000;
    tickets.push({ hash: sha256(ticket), docId, permission: "owner", origin, expiresAt, consumed: false });
    return { ticket, expiresAt };
  }

  function consumeTicket(ticket: string, origin: string): LocalTicket | undefined {
    const h = sha256(ticket);
    const t = tickets.find((x) => x.hash === h);
    if (!t || t.consumed || t.expiresAt <= Date.now() || t.origin !== origin) return undefined;
    t.consumed = true;
    return t;
  }

  function send(ws: WebSocket, msg: Record<string, unknown>): void {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function broadcast(docId: string, make: (c: LocalConn) => Record<string, unknown> | null, seq?: number): void {
    for (const c of conns) {
      if (c.docId !== docId || !c.subscribed) continue;
      const msg = make(c);
      if (!msg) continue;
      try {
        send(c.ws, msg);
        if (seq && seq > c.lastSeq) c.lastSeq = seq;
      } catch {
        /* noop */
      }
    }
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: SERVER_CAPABILITIES.max_frame_bytes,
    handleProtocols: (protocols) => (protocols.has("tfo-view.v0") ? "tfo-view.v0" : false)
  });

  wss.on("connection", (ws, req) => {
    const conn: LocalConn = { id: randomToken(12), ws, views: new Set(), lastSeq: 0, subscribed: false };
    conns.add(conn);
    ws.on("close", () => {
      conns.delete(conn);
    });
    ws.on("error", () => {
      conns.delete(conn);
    });
    ws.on("message", async (data, isBinary) => {
      try {
        if (isBinary) {
          send(ws, { type: "error", error: { code: "E_UNEXPECTED_BINARY", message: "Binary frames from client unsupported" } });
          return;
        }
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        await handleWsMessage(conn, msg, String(req.headers.origin ?? ""));
      } catch (err) {
        const e = err as { code?: string; message?: string };
        send(ws, { type: "error", error: { code: e.code ?? "E_INTERNAL", message: e.message ?? "Error" } });
      }
    });
  });

  async function handleWsMessage(conn: LocalConn, msg: Record<string, unknown>, origin: string): Promise<void> {
    const type = String(msg.type ?? "");
    const requestId = typeof msg.request_id === "string" ? msg.request_id : undefined;
    if (type === "hello") {
      if (conn.docId) return send(conn.ws, { type: "error", error: { code: "E_ALREADY_HELLO", message: "Already hello" } });
      const protocol = msg.protocol as { name?: string; major?: number } | undefined;
      if (!protocol || protocol.name !== "tfo-view" || protocol.major !== 0) {
        send(conn.ws, { type: "error", error: { code: "E_PROTOCOL_VERSION", message: "Unsupported protocol version" } });
        conn.ws.close(4400, "protocol");
        return;
      }
      const t = consumeTicket(String(msg.ticket ?? ""), origin);
      if (!t) {
        send(conn.ws, { type: "error", error: { code: "E_TICKET_INVALID", message: "Local bootstrap ticket invalid or expired" } });
        conn.ws.close(4401, "ticket");
        return;
      }
      conn.docId = t.docId;
      conn.lastSeq = Number(msg.last_event_seq ?? 0) || 0;
      const neg = negotiateCapabilities(msg.capabilities as never, SERVER_CAPABILITIES);
      send(conn.ws, {
        type: "welcome",
        connection_id: conn.id,
        protocol: { name: "tfo-view", major: 0, minor: 1 },
        capabilities: { ...neg.capabilities, local: true },
        warnings: neg.warnings,
        heartbeat_ms: SERVER_CAPABILITIES.heartbeat_ms
      });
      return;
    }
    if (!conn.docId) {
      send(conn.ws, { type: "error", error: { code: "E_NOT_AUTHENTICATED", message: "hello required" } });
      return;
    }
    const doc = openDocs.get(conn.docId);
    switch (type) {
      case "doc.attach": {
        if (String(msg.doc_id ?? "") !== conn.docId) throw new TfoError("E_DOC_NOT_FOUND", "Document mismatch");
        const info = await engine.request<{ rev: number; snapshot: unknown }>("attach", { docId: conn.docId });
        conn.subscribed = true;
        revByDoc.set(conn.docId, info.rev);
        send(conn.ws, {
          type: "doc.attached",
          ...(requestId ? { request_id: requestId } : {}),
          doc_id: conn.docId,
          rev: info.rev,
          permission: "owner",
          readonly: false,
          snapshot: info.snapshot,
          local: true,
          path: doc?.path
        });
        if (conn.lastSeq > 0) {
          const log = eventLogs.get(conn.docId) ?? [];
          const first = log.length > 0 ? log[0]!.seq : 0;
          if (conn.lastSeq < first - 1 || log.length === 0) {
            if (conn.lastSeq < info.rev) send(conn.ws, { type: "resync_required", rev: info.rev, seq: (log[log.length - 1]?.seq ?? 0) });
          } else {
            for (const e of log) if (e.seq > conn.lastSeq) {
              send(conn.ws, e.event);
              conn.lastSeq = e.seq;
            }
          }
        }
        break;
      }
      case "doc.sync": {
        const info = await engine.request<{ rev: number; snapshot: unknown; seq?: number }>("snapshot", { docId: conn.docId });
        send(conn.ws, { type: "doc.sync", ...(requestId ? { request_id: requestId } : {}), snapshot: info.snapshot, rev: info.rev });
        break;
      }
      case "view.create": {
        const viewId = `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        conn.viewId = viewId;
        conn.views.add(viewId);
        send(conn.ws, { type: "view.created", ...(requestId ? { request_id: requestId } : {}), view_id: viewId, user_id: "local-user", permission: "owner" });
        break;
      }
      case "input.command": {
        const txnId = String(msg.txn_id ?? "");
        try {
          const cmd = validateInputCommand(msg);
          if (!conn.views.has(cmd.view_id)) throw new TfoError("E_VIEW_NOT_FOUND", "Unknown view_id");
          const result = await engine.request<{ ack: AckMessage; event: Record<string, unknown> | null; duplicate: boolean }>("command", {
            docId: conn.docId,
            view_id: cmd.view_id,
            txn_id: cmd.txn_id,
            seq: cmd.seq,
            kind: cmd.kind,
            payload: cmd.payload,
            attribution: cmd.attribution,
            username: "local"
          });
          // Local engine acks are always ok transactions with rev/seq; keep the wire `type` explicit.
          const seq = result.ack.seq;
          const rev = result.ack.rev;
          if (seq === undefined || rev === undefined) {
            throw new TfoError("E_INTERNAL", "Local engine ack missing rev/seq");
          }
          send(conn.ws, { ...result.ack, type: "ack", ...(result.duplicate ? { duplicate: true } : {}) });
          if (!result.duplicate && result.event) {
            const ev = { ...result.event, seq, changed_ranges: result.event.changed_ranges ?? [] };
            revByDoc.set(conn.docId, rev);
            const log = eventLogs.get(conn.docId) ?? [];
            log.push({ seq, event: ev });
            if (log.length > 500) log.shift();
            eventLogs.set(conn.docId, log);
            broadcast(conn.docId, () => ev, seq);
            broadcast(conn.docId, () => ({ type: "tiles.invalidated", rev, seq, rect: (ev as unknown as { changed_ranges?: unknown[] }).changed_ranges?.[0] ?? { x: 0, y: 0, w: 1, h: 1 } }));
          }
        } catch (err) {
          const e = err as { code?: string; message?: string; retryable?: boolean };
          send(conn.ws, { type: "ack", txn_id: txnId, status: "rejected", error: { code: e.code ?? "E_INTERNAL", message: e.message ?? "Error", retryable: Boolean(e.retryable) } });
        }
        break;
      }
      case "cursor.update": {
        const cursor = (msg.cursor ?? {}) as { anchor?: number; head?: number };
        broadcast(
          conn.docId,
          (c) =>
            c === conn
              ? null
              : { type: "cursor.updated", view_id: conn.viewId, user_id: "local-user", cursor: { view_id: conn.viewId, user_id: "local-user", anchor: Number(cursor.anchor ?? 0), head: Number(cursor.head ?? 0) } }
        );
        break;
      }
      case "tile.get": {
        const rev = revByDoc.get(conn.docId) ?? (await engine.request<{ rev: number }>("snapshot", { docId: conn.docId })).rev;
        const png = makeTilePng(rev);
        if (conn.ws.readyState === 1) conn.ws.send(encodeFrame(FRAME_TYPE_TILE_PNG, png, { seq: rev }), { binary: true });
        send(conn.ws, { type: "tile.data", ...(requestId ? { request_id: requestId } : {}), rev, seq: rev, compression: "png", width: 64, height: 64 });
        break;
      }
      case "save.request": {
        try {
          const result = await engine.request<{ status: "saved"; rev: number; etag: string }>("save", { docId: conn.docId });
          saveState.set(conn.docId, { rev: result.rev, etag: result.etag });
          send(conn.ws, { type: "save.status", ...(requestId ? { request_id: requestId } : {}), ...result });
          broadcast(conn.docId, () => ({ type: "save.status", status: "saved", rev: result.rev, etag: result.etag }));
        } catch (err) {
          const e = err as { code?: string; message?: string };
          send(conn.ws, { type: "error", ...(requestId ? { request_id: requestId } : {}), error: { code: e.code ?? "E_SAVE", message: e.message ?? "Save failed" } });
        }
        break;
      }
      case "ping":
        send(conn.ws, { type: "pong", ts: Date.now() });
        break;
      default:
        send(conn.ws, { type: "error", ...(requestId ? { request_id: requestId } : {}), error: { code: "E_UNKNOWN_MESSAGE", message: `Unknown message: ${type}` } });
    }
  }

  async function handle(req: IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
    applyHeaders(res);
    const url = new URL(req.url ?? "/", serverUrl || "http://127.0.0.1");
    const path = url.pathname;
    // One-time bootstrap token -> HttpOnly SameSite=Strict host session cookie.
    if ((path === "/app" || path === "/app/") && url.searchParams.has("bootstrap")) {
      const token = url.searchParams.get("bootstrap") ?? "";
      if (consumedBootstrap || !constantTimeEqual(token, bootstrapToken)) {
        sendJson(res, 401, { error: { code: "E_BOOTSTRAP_INVALID", message: "Bootstrap token invalid or already used" } });
        return;
      }
      consumedBootstrap = true;
      const s = createSession();
      setCookie(res, "tfo_host", s.id, { httpOnly: true, sameSite: "Strict", secure: false, maxAge: s.expiresAt - Date.now(), path: "/" });
      res.writeHead(302, { location: "/app/" });
      res.end();
      return;
    }
    if (path === "/host/me" && req.method === "GET") {
      const s = requireHost(req);
      sendJson(res, 200, {
        mode: "local",
        user: { id: "local-user", username: "local", displayName: "Local user", role: "user" },
        csrfToken: s.csrf,
        capabilities: { local_lok: true, offline: true, webdav_host: true, ai_sidebar: true, a11y_mirror: true, standard_formats: true }
      });
      return;
    }
    if (path === "/host/logout" && req.method === "POST") {
      const s = requireHost(req, true);
      sessions.delete(s.id);
      clearCookie(res, "tfo_host", "/");
      sendJson(res, 200, { ok: true });
      return;
    }
    if (path === "/host/files" && req.method === "GET") {
      requireHost(req);
      const items: { path: string; name: string; size: number; mtimeMs: number; kind: DocKind }[] = [];
      const walk = (dir: string, depth: number) => {
        if (depth > 3) return;
        for (const name of readdirSync(dir)) {
          if (name.startsWith(".")) continue;
          const full = join(dir, name);
          const st = statSync(full);
          if (st.isDirectory()) walk(full, depth + 1);
          else items.push({ path: relFromRoot(full), name, size: st.size, mtimeMs: st.mtimeMs, kind: guessKind(name) });
        }
      };
      walk(config.localRoot, 0);
      sendJson(res, 200, { files: items.sort((a, b) => b.mtimeMs - a.mtimeMs) });
      return;
    }
    if (path === "/host/files/create" && req.method === "POST") {
      requireHost(req, true);
      const body = await readJson<{ name?: string; title?: string; kind?: string }>(req);
      const kind = String(body.kind ?? "writer") as DocKind;
      if (!["writer", "calc", "impress", "pdf"].includes(kind)) throw Object.assign(new TfoError("E_INVALID_PAYLOAD", "Invalid kind"), { status: 400 });
      const fileName = resolveCreateFileName(body, kind);
      const format = resolveStandardPersistenceFormat(kind, fileName);
      const full = resolveLocalPath(fileName);
      if (exists(full)) throw Object.assign(new TfoError("E_FILE_EXISTS", "File already exists"), { status: 409 });
      const title = String(body.title ?? fileName.replace(/\.[^.]+$/, "")).slice(0, 200);
      const docId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const opened = await engine.request<{ docId: string; rev: number; snapshot: unknown; kind?: DocKind; title?: string }>("open", { docId, path: full, kind, title });
      const saved = await engine.request<{ status: "saved"; rev: number; etag: string; path: string; format?: StandardFormat; mime?: string }>("save", { docId });
      openDocs.set(docId, { docId, path: relFromRoot(full), title, kind });
      const origin = `http://127.0.0.1:${new URL(serverUrl).port}`;
      const ticket = issueTicket(docId, origin);
      const meta = { format: saved.format ?? format, mime: saved.mime ?? standardFormatMime(format) };
      sendJson(res, 201, { docId, path: relFromRoot(full), title, kind, ...meta, rev: opened.rev, snapshot: opened.snapshot, ...ticket });
      return;
    }
    if (path === "/host/files/import" && req.method === "POST") {
      requireHost(req, true);
      const requestedName = sanitizeFilename(String(url.searchParams.get("filename") ?? req.headers["x-tfo-filename"] ?? "document.txt"));
      if (extensionOf(requestedName) === ".tfo") {
        throw Object.assign(new TfoError("E_IMPORT_UNSUPPORTED", "Legacy .tfo files are read-only and cannot be imported; use a standard format such as .docx, .odt, .xlsx, .ods, .pptx, .odp or .pdf"), { status: 415 });
      }
      const raw = await readBody(req, 64 * 1024 * 1024);
      if (raw.length === 0) throw Object.assign(new TfoError("E_IMPORT_FAILED", "File is empty"), { status: 400 });
      const imported = await importDocumentFile(requestedName, new Uint8Array(raw));
      let fileName = requestedName;
      let full = resolveLocalPath(fileName);
      if (exists(full)) {
        const dot = fileName.lastIndexOf(".");
        const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
        const ext = dot > 0 ? fileName.slice(dot) : "";
        let suffix = 1;
        while (exists(resolveLocalPath(`${stem} (${suffix})${ext}`))) suffix++;
        fileName = `${stem} (${suffix})${ext}`;
        full = resolveLocalPath(fileName);
      }
      writeFileSync(full, raw);
      const docId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const opened = await engine.request<{ docId: string; rev: number; snapshot: unknown; kind?: DocKind; title?: string }>("open", {
        docId,
        path: full,
        kind: imported.kind,
        title: imported.title
      });
      const kind = opened.kind ?? imported.kind;
      const title = (typeof opened.title === "string" && opened.title.trim()) || imported.title;
      openDocs.set(docId, { docId, path: relFromRoot(full), title, kind });
      const origin = `http://127.0.0.1:${new URL(serverUrl).port}`;
      const ticket = issueTicket(docId, origin);
      const meta = formatMetaForPath(fileName);
      sendJson(res, 201, { docId, path: relFromRoot(full), title, kind, ...meta, rev: opened.rev, snapshot: opened.snapshot, ...ticket });
      return;
    }
    if (path === "/host/files/open" && req.method === "POST") {
      requireHost(req, true);
      const body = await readJson<{ path?: string; kind?: string }>(req);
      const rel = String(body.path ?? "");
      const full = resolveLocalPath(rel);
      if (!exists(full) || statSync(full).isDirectory()) throw Object.assign(new TfoError("E_DOC_NOT_FOUND", "File not found"), { status: 404 });
      const kind = (body.kind as DocKind | undefined) ?? guessKind(full);
      const fallbackTitle = rel.replace(/\.[^.]+$/, "").split("/").pop() ?? "Untitled";
      const docId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const opened = await engine.request<{ docId: string; rev: number; snapshot: unknown; kind?: DocKind; title?: string }>("open", { docId, path: full, kind, title: fallbackTitle });
      const resolvedKind = opened.kind ?? kind;
      const resolvedTitle = (typeof opened.title === "string" && opened.title.trim()) || fallbackTitle;
      openDocs.set(docId, { docId, path: relFromRoot(full), title: resolvedTitle, kind: resolvedKind });
      const origin = `http://127.0.0.1:${new URL(serverUrl).port}`;
      const ticket = issueTicket(docId, origin);
      const meta = formatMetaForPath(full);
      sendJson(res, 200, { docId, path: relFromRoot(full), title: resolvedTitle, kind: resolvedKind, ...meta, rev: opened.rev, snapshot: opened.snapshot, ...ticket });
      return;
    }
    if (path === "/host/files/ticket" && req.method === "POST") {
      requireHost(req, true);
      const body = await readJson<{ docId?: string }>(req);
      const docId = String(body.docId ?? "");
      if (!openDocs.has(docId)) throw Object.assign(new TfoError("E_DOC_NOT_FOUND", "Document not opened"), { status: 404 });
      const origin = `http://127.0.0.1:${new URL(serverUrl).port}`;
      sendJson(res, 200, { docId, ...issueTicket(docId, origin) });
      return;
    }
    if (path === "/host/files/save" && req.method === "POST") {
      requireHost(req, true);
      const body = await readJson<{ docId?: string }>(req);
      const docId = String(body.docId ?? "");
      if (!openDocs.has(docId)) throw Object.assign(new TfoError("E_DOC_NOT_FOUND", "Document not opened"), { status: 404 });
      const result = await engine.request("save", { docId });
      sendJson(res, 200, result);
      return;
    }
    if (path === "/host/files/delete" && req.method === "POST") {
      requireHost(req, true);
      const body = await readJson<{ path?: string }>(req);
      const full = resolveLocalPath(String(body.path ?? ""));
      if (!exists(full)) throw Object.assign(new TfoError("E_DOC_NOT_FOUND", "File not found"), { status: 404 });
      rmSync(full, { recursive: true, force: true });
      sendJson(res, 200, { ok: true });
      return;
    }
    if (path.startsWith("/host/")) {
      sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "Unknown host endpoint" } });
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      // Serve the single responsive UI: /app/ and / both serve uiDir.
      if (path.startsWith("/api/") || path === "/view") {
        sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "Not found" } });
        return;
      }
      if (path === "/m" || path.startsWith("/m/")) {
        res.writeHead(301, { location: "/", "cache-control": "no-cache" });
        res.end();
        return;
      }
      const rootRaw = config.uiDir;
      if (!rootRaw) {
        sendJson(res, 404, { error: { code: "E_UI_NOT_BUILT", message: "UI assets not built" } });
        return;
      }
      const root = resolve(rootRaw);
      if (!existsSync(root)) {
        sendJson(res, 404, { error: { code: "E_UI_NOT_BUILT", message: "UI dist not found" } });
        return;
      }
      let rel = path === "/app" || path === "/app/" ? "/" : path.startsWith("/app/") ? path.slice(4) : path;
      if (rel === "/" || !extname(rel)) rel = "/index.html";
      const file = resolve(join(root, "." + rel));
      if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
        const fallback = join(root, "index.html");
        if (!existsSync(fallback)) {
          sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "Not found" } });
          return;
        }
        const data = readFileSync(fallback);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": data.length, "cache-control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : data);
        return;
      }
      const data = readFileSync(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
        "content-length": data.length,
        "cache-control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"
      });
      res.end(req.method === "HEAD" ? undefined : data);
      return;
    }
    sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "Not found" } });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      const e = err as { status?: number; code?: string; message?: string };
      const codeStatus: Record<string, number> = {
        E_IMPORT_FAILED: 400,
        E_INVALID_ARCHIVE: 400,
        E_INVALID_XML: 400,
        E_IMPORT_TOO_LARGE: 413,
        E_IMPORT_UNSUPPORTED: 415,
        E_UNSUPPORTED_COMPRESSION: 415,
        E_FORMAT_UNSUPPORTED: 415,
        E_FORMAT_MISMATCH: 400
      };
      const status = e.status ?? codeStatus[e.code ?? ""] ?? 500;
      if (!res.headersSent) sendJson(res, status, { error: { code: e.code ?? "E_INTERNAL", message: e.message ?? "Internal error" } });
      else res.end();
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const origin = String(req.headers.origin ?? "");
    if (url.pathname !== "/view" || !isLocalOrigin(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const protocols = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
    if (!protocols.includes("tfo-view.v0")) {
      socket.write("HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Protocol: tfo-view.v0\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  async function waitForEngine(socketPath: string, timeoutMs = 15000): Promise<void> {
    const start = Date.now();
    for (;;) {
      try {
        await engine.connect(socketPath);
        return;
      } catch (err) {
        if (Date.now() - start > timeoutMs) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }

  const gateway: HostGateway = {
    config,
    bootstrapToken,
    bootstrapUrl: "",
    server,
    engine,
    createSession,
    async listen() {
      if (config.spawnEngine) {
        const entry = config.engineEntry ?? fileURLToPath(new URL("../../local-engine/src/main.ts", import.meta.url));
        engineChild = spawn(process.execPath, ["--import", "tsx", entry], {
          env: { ...process.env, TFO_ENGINE_SOCKET: config.engineSocket },
          stdio: ["ignore", "ignore", "inherit"]
        });
      }
      await waitForEngine(config.engineSocket);
      await new Promise<void>((resolveListen, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => resolveListen());
      });
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : config.port;
      serverUrl = `http://127.0.0.1:${port}`;
      gateway.bootstrapUrl = `${serverUrl}/app/?bootstrap=${encodeURIComponent(bootstrapToken)}`;
      return { url: serverUrl, port, bootstrapUrl: gateway.bootstrapUrl };
    },
    async close() {
      for (const c of conns) {
        try {
          c.ws.close(1001, "host shutting down");
        } catch {
          /* noop */
        }
      }
      wss.close();
      engine.close();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
      if (engineChild) {
        engineChild.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  };
  return gateway;
}

import { createHash } from "node:crypto";
function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
void can;
