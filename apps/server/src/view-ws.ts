/**
 * View API v0 WSS endpoint (0043): single multiplexed WebSocket, ticket handshake,
 * semantic input commands with txn idempotency, per-user undo/redo, tile invalidation,
 * presence, reconnect/replay/resync and permission enforcement.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
  aiIdentityUsername,
  can,
  FRAME_TYPE_TILE_PNG,
  makeTilePng,
  encodeFrame,
  negotiateCapabilities,
  SERVER_CAPABILITIES,
  TfoError,
  validateInputCommand,
  DocSession,
  type InputCommand,
  type Permission,
  type StoredSnapshot,
  type ChangedRange,
  newId
} from "@tfo/core";
import type { AuthStore } from "./auth.ts";
import type { AuditLog } from "./audit.ts";
import type { DocumentStore } from "./store.ts";
import { RateLimiter } from "./utils.ts";

interface DocumentRuntime {
  session: DocSession;
  subscribers: Set<ViewConnection>;
  savedEtag: string;
  dirty: boolean;
}

interface ViewConnection {
  id: string;
  ws: WebSocket;
  origin: string;
  helloDone: boolean;
  userId?: string;
  username?: string;
  docId?: string;
  permission?: Permission;
  viewId?: string;
  views: Set<string>;
  lastEventSeq: number;
  alive: boolean;
  inputLimiter: RateLimiter;
  cursorLimiter: RateLimiter;
}

export interface ViewHubOptions {
  isOriginAllowed: (origin: string, req?: IncomingMessage) => boolean;
}

function minPermission(a: Permission, b: Permission): Permission {
  const rank = { viewer: 0, editor: 1, owner: 2 };
  return rank[a] <= rank[b] ? a : b;
}

export class ViewSessionManager {
  private runtimes = new Map<string, DocumentRuntime>();
  constructor(private store: DocumentStore, private auth: AuthStore, private audit: AuditLog) {}

  getRuntime(docId: string): DocumentRuntime {
    let rt = this.runtimes.get(docId);
    if (!rt) {
      const rec = this.store.require(docId);
      const snap = this.store.currentData(docId);
      const session = new DocSession(snap, rec.meta.rev, rec.historyLimit, 500);
      rt = { session, subscribers: new Set(), savedEtag: rec.meta.etag, dirty: false };
      this.runtimes.set(docId, rt);
    }
    return rt;
  }

  subscribe(docId: string, conn: ViewConnection): DocumentRuntime {
    const rt = this.getRuntime(docId);
    rt.subscribers.add(conn);
    return rt;
  }

  unsubscribe(conn: ViewConnection): void {
    if (!conn.docId) return;
    const rt = this.runtimes.get(conn.docId);
    rt?.subscribers.delete(conn);
  }

  broadcast(docId: string, makeMsg: (conn: ViewConnection) => Record<string, unknown> | null, envelopeSeq?: number): void {
    const rt = this.runtimes.get(docId);
    if (!rt) return;
    for (const conn of [...rt.subscribers]) {
      if (conn.ws.readyState !== 1) continue;
      const msg = makeMsg(conn);
      if (!msg) continue;
      try {
        conn.ws.send(JSON.stringify(msg));
        if (envelopeSeq && envelopeSeq > conn.lastEventSeq) conn.lastEventSeq = envelopeSeq;
      } catch {
        // closed socket
      }
    }
  }

  applyCommand(docId: string, userId: string, username: string, cmd: InputCommand, conn: ViewConnection, permission: Permission) {
    const rt = this.getRuntime(docId);
    const session = rt.session;
    const readOnlyQuery = cmd.kind === "doc.find";
    if (!readOnlyQuery && !can(permission, "write")) throw new TfoError("E_FORBIDDEN", "Read-only view cannot edit");
    if (!conn.views.has(cmd.view_id) && cmd.kind !== "undo" && cmd.kind !== "redo") {
      // allow implicit view restore after reconnect if already registered to this user, else reject
      if (session.ownerOfView(cmd.view_id) !== userId) throw new TfoError("E_VIEW_NOT_FOUND", "Unknown view_id");
    } else if (cmd.kind === "undo" || cmd.kind === "redo") {
      if (session.ownerOfView(cmd.view_id) && session.ownerOfView(cmd.view_id) !== userId) throw new TfoError("E_VIEW_NOT_FOUND", "Unknown view_id");
      conn.views.add(cmd.view_id);
    }
    const attribution = cmd.attribution === "ai" ? "ai" : "user";
    const author = attribution === "ai" ? aiIdentityUsername(username) : undefined;
    const result = session.applyTransaction(userId, cmd.view_id, cmd, Date.now(), author);
    const ackSeq = result.ack.seq;
    if (!result.duplicate && result.event) {
      rt.dirty = true;
      const ev = result.event;
      // ack first to requester (unless duplicate)
      if (conn.ws.readyState === 1) {
        conn.ws.send(JSON.stringify({ type: "ack", ...result.ack }));
        conn.lastEventSeq = Math.max(conn.lastEventSeq, ackSeq);
      }
      const ranges: ChangedRange[] = ev.changed_ranges;
      this.broadcast(
        docId,
        () => ({
          type: "rev.committed",
          seq: ackSeq,
          rev: ev.rev,
          parent_rev: ev.parent_rev,
          hash: ev.hash,
          ts: ev.ts,
          author: ev.author,
          attribution: ev.attribution,
          view_id: ev.view_id,
          changed_ranges: ranges
        }),
        ackSeq
      );
      this.broadcast(docId, () => ({ type: "tiles.invalidated", rev: ev.rev, seq: ackSeq, rect: ranges[0] ?? { x: 0, y: 0, w: 1, h: 1 } }));
      this.audit.append({ action: "doc.edit", actor: userId, target: docId, outcome: "allow", correlation_id: cmd.txn_id, metadata: { rev: ev.rev, view_id: cmd.view_id, author: ev.author, attribution: ev.attribution } });
    } else {
      // Read-only doc.find, no-match doc.replace and cached duplicates still get an ack (with result when present)
      // without marking the document dirty, advancing rev/seq, broadcasting or auditing.
      if (conn.ws.readyState === 1) {
        conn.ws.send(JSON.stringify({ type: "ack", ...result.ack, ...(result.duplicate ? { duplicate: true } : {}) }));
      }
    }
    return result;
  }

  save(docId: string, actorId: string): { status: "saved"; rev: number; etag: string } {
    const rt = this.getRuntime(docId);
    const snap = rt.session.currentSnapshot();
    const rec = this.store.saveSnapshot(docId, snap, rt.savedEtag);
    rt.savedEtag = rec.meta.etag;
    rt.dirty = false;
    this.broadcast(docId, () => ({ type: "save.status", status: "saved", rev: snap.rev, etag: rec.meta.etag }));
    this.audit.append({ action: "doc.save", actor: actorId, target: docId, outcome: "allow", metadata: { rev: snap.rev } });
    return { status: "saved", rev: snap.rev, etag: rec.meta.etag };
  }

  notifyPermission(docId: string, targetUserId: string, permission: Permission | null): void {
    const rt = this.runtimes.get(docId);
    if (!rt) return;
    for (const conn of [...rt.subscribers]) {
      if (conn.userId !== targetUserId) continue;
      if (permission === null) {
        conn.ws.send(JSON.stringify({ type: "session.closed", reason: "E_FORBIDDEN" }));
        try {
          conn.ws.close(4403, "permission revoked");
        } catch {
          /* noop */
        }
      } else {
        conn.permission = minPermission(permission, conn.permission ?? permission);
        conn.ws.send(JSON.stringify({ type: "permission.changed", doc_id: docId, permission }));
      }
    }
  }

  closeDoc(docId: string): void {
    const rt = this.runtimes.get(docId);
    if (!rt) return;
    for (const conn of [...rt.subscribers]) {
      try {
        conn.ws.send(JSON.stringify({ type: "session.closed", reason: "E_DOC_DELETED" }));
        conn.ws.close(4404, "document deleted");
      } catch {
        /* noop */
      }
    }
    this.runtimes.delete(docId);
  }

  closeUserConnections(userId: string): void {
    for (const rt of this.runtimes.values()) {
      for (const conn of [...rt.subscribers]) {
        if (conn.userId !== userId) continue;
        try {
          conn.ws.send(JSON.stringify({ type: "session.closed", reason: "E_SESSION_REVOKED" }));
          conn.ws.close(4401, "session revoked");
        } catch {
          /* noop */
        }
      }
    }
  }

  getStats(): { documents: number; subscribers: number } {
    let subscribers = 0;
    for (const rt of this.runtimes.values()) subscribers += rt.subscribers.size;
    return { documents: this.runtimes.size, subscribers };
  }
}

export class ViewHub {
  private wss: WebSocketServer;
  private conns = new Set<ViewConnection>();
  private heartbeatTimer?: NodeJS.Timeout;

  constructor(private manager: ViewSessionManager, private auth: AuthStore, private store: DocumentStore, private opts: ViewHubOptions) {
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: SERVER_CAPABILITIES.max_frame_bytes,
      handleProtocols: (protocols) => (protocols.has("tfo-view.v0") ? "tfo-view.v0" : false)
    });
    this.wss.on("connection", (ws, req) => this.onConnection(ws, req));
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 15000);
    this.heartbeatTimer.unref?.();
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const origin = String(req.headers.origin ?? "");
    if (!this.opts.isOriginAllowed(origin, req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const protocols = String(req.headers["sec-websocket-protocol"] ?? "");
    if (!protocols.split(",").map((p) => p.trim()).includes("tfo-view.v0")) {
      socket.write("HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Protocol: tfo-view.v0\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
  }

  private send(conn: ViewConnection, msg: Record<string, unknown>): void {
    if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify(msg));
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const conn: ViewConnection = {
      id: randomUUID(),
      ws,
      origin: String(req.headers.origin ?? ""),
      helloDone: false,
      views: new Set(),
      lastEventSeq: 0,
      alive: true,
      inputLimiter: new RateLimiter(120, 1000),
      cursorLimiter: new RateLimiter(40, 1000)
    };
    this.conns.add(conn);
    ws.on("pong", () => {
      conn.alive = true;
    });
    ws.on("message", (data, isBinary) => {
      try {
        if (isBinary) {
          this.send(conn, { type: "error", error: { code: "E_UNEXPECTED_BINARY", message: "Client binary frames are not supported in v0" } });
          return;
        }
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        this.onMessage(conn, msg);
      } catch (err) {
        if (err instanceof TfoError) {
          this.send(conn, { type: "error", error: err.toJSON() });
        } else {
          this.send(conn, { type: "error", error: { code: "E_INTERNAL", message: "Malformed message or internal error" } });
        }
      }
    });
    ws.on("close", () => {
      this.conns.delete(conn);
      this.manager.unsubscribe(conn);
    });
    ws.on("error", () => {
      this.conns.delete(conn);
      this.manager.unsubscribe(conn);
    });
  }

  private onMessage(conn: ViewConnection, msg: Record<string, unknown>): void {
    const type = String(msg.type ?? "");
    if (type === "hello") {
      this.handleHello(conn, msg);
      return;
    }
    if (!conn.helloDone || !conn.userId || !conn.docId || !conn.permission) {
      this.send(conn, { type: "error", error: { code: "E_NOT_AUTHENTICATED", message: "hello with a valid ticket is required" } });
      return;
    }
    const requestId = typeof msg.request_id === "string" ? msg.request_id : undefined;
    switch (type) {
      case "doc.attach":
        this.handleAttach(conn, msg, requestId);
        break;
      case "doc.sync": {
        const rt = this.manager.getRuntime(conn.docId);
        this.send(conn, { type: "doc.sync", ...(requestId ? { request_id: requestId } : {}), snapshot: rt.session.currentSnapshot(), rev: rt.session.rev, seq: rt.session.lastSeq() });
        break;
      }
      case "view.create": {
        const rt = this.manager.getRuntime(conn.docId);
        const viewId = newId("view");
        conn.views.add(viewId);
        conn.viewId = viewId;
        rt.session.bindView(viewId, conn.userId);
        this.send(conn, { type: "view.created", ...(requestId ? { request_id: requestId } : {}), view_id: viewId, user_id: conn.userId, permission: conn.permission });
        break;
      }
      case "view.close": {
        const viewId = String(msg.view_id ?? conn.viewId ?? "");
        conn.views.delete(viewId);
        this.send(conn, { type: "view.closed", view_id: viewId });
        break;
      }
      case "input.command": {
        const txnId = String(msg.txn_id ?? "");
        if (!conn.inputLimiter.check(conn.id).allowed) {
          this.send(conn, { type: "ack", txn_id: txnId, status: "rejected", error: { code: "E_RATE_LIMITED", message: "Too many input commands", retryable: true, retry_after_ms: 1000 } });
          return;
        }
        // Re-check current permission from store (authoritative default deny).
        const user = this.auth.findUserById(conn.userId)!;
        const storePerm = this.store.requirePermission(conn.docId, conn.userId, user.role === "admin");
        const effective = minPermission(conn.permission, storePerm);
        try {
          const cmd = validateInputCommand(msg);
          if (cmd.txn_id !== txnId) throw new TfoError("E_INVALID_MESSAGE", "txn_id mismatch");
          this.manager.applyCommand(conn.docId, conn.userId, conn.username ?? user.username, cmd, conn, effective);
        } catch (err) {
          const e = err instanceof TfoError ? err : new TfoError("E_INTERNAL", String((err as Error).message ?? err));
          this.send(conn, { type: "ack", txn_id: txnId, status: "rejected", error: e.toJSON() });
        }
        break;
      }
      case "tile.get": {
        const rt = this.manager.getRuntime(conn.docId);
        const rev = rt.session.rev;
        const png = makeTilePng(rev);
        if (conn.ws.readyState === 1) conn.ws.send(encodeFrame(FRAME_TYPE_TILE_PNG, png, { seq: rt.session.lastSeq() }), { binary: true });
        this.send(conn, {
          type: "tile.data",
          ...(requestId ? { request_id: requestId } : {}),
          rev,
          seq: rt.session.lastSeq(),
          compression: "png",
          width: 64,
          height: 64
        });
        break;
      }
      case "cursor.update": {
        if (!conn.cursorLimiter.check(conn.id).allowed) return;
        const cursor = (msg.cursor ?? {}) as { anchor?: number; head?: number };
        this.manager.broadcast(conn.docId, (c) =>
          c === conn
            ? null
            : {
                type: "cursor.updated",
                view_id: conn.viewId,
                user_id: conn.userId,
                cursor: { view_id: conn.viewId, user_id: conn.userId, anchor: Number(cursor.anchor ?? 0), head: Number(cursor.head ?? 0) }
              }
        );
        break;
      }
      case "save.request": {
        try {
          const user = this.auth.findUserById(conn.userId)!;
          const perm = minPermission(conn.permission, this.store.requirePermission(conn.docId, conn.userId, user.role === "admin"));
          if (!can(perm, "save")) throw new TfoError("E_FORBIDDEN", "Not allowed to save");
          const result = this.manager.save(conn.docId, conn.userId);
          this.send(conn, { type: "save.status", ...(requestId ? { request_id: requestId } : {}), ...result });
        } catch (err) {
          const e = err instanceof TfoError ? err : new TfoError("E_INTERNAL", String((err as Error).message ?? err));
          this.send(conn, { type: "error", ...(requestId ? { request_id: requestId } : {}), error: e.toJSON() });
        }
        break;
      }
      case "ping":
        this.send(conn, { type: "pong", ts: Date.now() });
        break;
      default:
        this.send(conn, { type: "error", ...(requestId ? { request_id: requestId } : {}), error: { code: "E_UNKNOWN_MESSAGE", message: `Unknown message type: ${type}`, retryable: false } });
    }
  }

  private handleHello(conn: ViewConnection, msg: Record<string, unknown>): void {
    try {
      if (conn.helloDone) throw new TfoError("E_ALREADY_HELLO", "hello already completed");
      const protocol = msg.protocol as { name?: string; major?: number } | undefined;
      if (!protocol || protocol.name !== "tfo-view" || protocol.major !== 0) {
        throw new TfoError("E_PROTOCOL_VERSION", "Unsupported protocol major version");
      }
      const ticket = String(msg.ticket ?? "");
      if (!ticket) throw new TfoError("E_TICKET_REQUIRED", "Ticket required");
      const grant = this.auth.consumeWsTicket(ticket, conn.origin);
      if (!grant) throw new TfoError("E_TICKET_INVALID", "Ticket invalid, expired, already used or origin mismatch");
      const user = this.auth.findUserById(grant.userId);
      if (!user) throw new TfoError("E_TICKET_INVALID", "Unknown user");
      conn.userId = grant.userId;
      conn.username = user.username;
      conn.docId = grant.docId;
      conn.permission = minPermission(grant.permission, this.store.requirePermission(grant.docId, grant.userId, user.role === "admin"));
      conn.helloDone = true;
      conn.lastEventSeq = Number(msg.last_event_seq ?? 0) || 0;
      const offered = msg.capabilities as Record<string, unknown> | undefined;
      const negotiated = negotiateCapabilities(offered as never, SERVER_CAPABILITIES);
      this.send(conn, {
        type: "welcome",
        connection_id: conn.id,
        protocol: { name: "tfo-view", major: 0, minor: 1 },
        capabilities: negotiated.capabilities,
        warnings: negotiated.warnings,
        heartbeat_ms: SERVER_CAPABILITIES.heartbeat_ms
      });
    } catch (err) {
      const e = err instanceof TfoError ? err : new TfoError("E_INTERNAL", "hello failed");
      this.send(conn, { type: "error", error: e.toJSON() });
      try {
        conn.ws.close(4401, e.code);
      } catch {
        /* noop */
      }
    }
  }

  private handleAttach(conn: ViewConnection, msg: Record<string, unknown>, requestId?: string): void {
    if (String(msg.doc_id ?? "") !== conn.docId) {
      throw new TfoError("E_DOC_NOT_FOUND", "Document does not match the view ticket");
    }
    const rt = this.manager.subscribe(conn.docId!, conn);
    const snapshot = rt.session.currentSnapshot();
    const response: Record<string, unknown> = {
      type: "doc.attached",
      ...(requestId ? { request_id: requestId } : {}),
      doc_id: conn.docId,
      rev: rt.session.rev,
      permission: conn.permission,
      readonly: conn.permission === "viewer",
      snapshot
    };
    this.send(conn, response);
    if (conn.lastEventSeq > 0) {
      const replay = rt.session.replaySince(conn.lastEventSeq);
      if (replay === null) {
        this.send(conn, { type: "resync_required", rev: rt.session.rev, seq: rt.session.lastSeq() });
        conn.lastEventSeq = rt.session.lastSeq();
      } else {
        for (const env of replay) {
          this.send(conn, { ...env.event, seq: env.seq });
          conn.lastEventSeq = Math.max(conn.lastEventSeq, env.seq);
        }
        if (replay.length > 0) this.send(conn, { type: "replay.complete", seq: conn.lastEventSeq });
      }
    } else {
      conn.lastEventSeq = rt.session.lastSeq();
    }
    void msg;
  }

  closeAll(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const conn of this.conns) {
      try {
        conn.ws.close(1001, "server shutting down");
      } catch {
        /* noop */
      }
    }
    this.wss.close();
  }

  private heartbeat(): void {
    for (const conn of this.conns) {
      if (!conn.alive) {
        try {
          conn.ws.terminate();
        } catch {
          /* noop */
        }
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        /* noop */
      }
    }
  }
}

export type { ViewConnection, DocumentRuntime };
export { minPermission };
