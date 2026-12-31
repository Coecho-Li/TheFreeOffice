/**
 * Single View API client used by browser and client UI.
 * It only knows an endpoint base and a ticket; local/remote differences live in capabilities.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { decodeFrame, encodeFrame, PROTOCOL, negotiateCapabilities, type Capabilities } from "./protocol.ts";
import type { AckMessage, AiAttribution, DocData, InputCommand, ProtocolError, StoredSnapshot } from "./types.ts";

export type ViewState = "disconnected" | "connecting" | "connected" | "readonly" | "reconnecting";

export interface ViewApiEvents {
  state: (state: ViewState) => void;
  attached: (info: { doc_id: string; rev: number; permission: string; readonly: boolean; snapshot: StoredSnapshot }) => void;
  ack: (ack: AckMessage) => void;
  committed: (event: { rev: number; parent_rev: number; hash: string; ts: number; author: string; attribution?: AiAttribution; view_id: string }) => void;
  tile: (frame: { seq: number; payload: Uint8Array }) => void;
  presence: (cursor: { view_id: string; user_id: string; anchor: number; head: number }) => void;
  error: (err: ProtocolError) => void;
  message: (msg: { type: string; [key: string]: unknown }) => void;
}

type Listener<K extends keyof ViewApiEvents> = ViewApiEvents[K];

export interface ConnectOptions {
  /** http(s) base URL; ws(s) URL is derived. */
  baseUrl: string;
  ticket: string;
  docId: string;
  offeredCapabilities?: Partial<Capabilities>;
  webSocketImpl?: typeof WebSocket;
}

export class ViewApiClient {
  private ws?: WebSocket;
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private seq = 0;
  private txnCounter = 0;
  private unacked = new Map<string, InputCommand>();
  state: ViewState = "disconnected";
  capabilities?: Capabilities;
  rev = 0;
  viewId?: string;
  permission = "viewer";
  docId?: string;
  snapshot?: StoredSnapshot;
  lastEventSeq = 0;
  private opts?: ConnectOptions;

  on<K extends keyof ViewApiEvents>(event: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (...args: unknown[]) => void);
    return () => set!.delete(listener as (...args: unknown[]) => void);
  }

  private emit<K extends keyof ViewApiEvents>(event: K, ...args: Parameters<Listener<K>>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const l of set) {
      try {
        (l as (...a: Parameters<Listener<K>>) => void)(...args);
      } catch (err) {
        console.error("ViewApiClient listener error", err);
      }
    }
  }

  private setState(state: ViewState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit("state", state);
  }

  async connect(opts: ConnectOptions): Promise<void> {
    this.opts = opts;
    this.disconnect(false);
    this.setState("connecting");
    const wsUrl = new URL(opts.baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.pathname = wsUrl.pathname.replace(/\/+$/, "") + "/view";
    const WebSocketCtor = opts.webSocketImpl ?? WebSocket;
    const ws = new WebSocketCtor(wsUrl.toString(), PROTOCOL.subprotocol);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const hello = new Promise<void>((resolve, reject) => {
      this.pending.set("__welcome", { resolve: () => resolve(), reject });
    });
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "hello",
          protocol: { name: PROTOCOL.name, major: PROTOCOL.major, minor: PROTOCOL.minor },
          ticket: opts.ticket,
          capabilities: opts.offeredCapabilities ?? {},
          last_event_seq: this.lastEventSeq,
          unacked: [...this.unacked.keys()],
          view_id: this.viewId
        })
      );
    };
    ws.onmessage = (ev) => this.handleMessage(ev.data);
    ws.onerror = () => {
      this.setState("disconnected");
    };
    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = undefined;
        this.setState(this.state === "connected" ? "readonly" : "disconnected");
      }
      this.rejectAll(new Error("View API connection closed"));
    };
    await hello;
    const attach = await this.request("doc.attach", { doc_id: opts.docId });
    const attached = attach as { rev: number; permission: string; readonly: boolean; snapshot: StoredSnapshot; doc_id?: string };
    this.rev = attached.rev;
    this.permission = attached.permission;
    this.snapshot = attached.snapshot;
    this.docId = attached.doc_id ?? opts.docId;
    this.emit("attached", { ...attached, doc_id: this.docId });
    const created = await this.request("view.create", {});
    this.viewId = (created as { view_id: string }).view_id;
    this.setState(attached.readonly ? "readonly" : "connected");
  }

  async reconnect(): Promise<void> {
    if (!this.opts) throw new Error("No previous connection options");
    await this.connect(this.opts);
  }

  disconnect(emitState = true): void {
    if (this.ws) {
      const ws = this.ws;
      this.ws = undefined;
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    if (emitState) this.setState("disconnected");
  }

  private request(type: string, fields: Record<string, unknown>): Promise<unknown> {
    const id = `req-${++this.seq}`;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.send({ type, request_id: id, ...fields });
    return promise;
  }

  private send(msg: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== 1) throw new Error("View API not connected");
    this.ws.send(JSON.stringify(msg));
  }

  sendCommand(kind: string, payload: Record<string, unknown>, options?: { attribution?: AiAttribution }): string {
    if (!this.viewId) throw new Error("No active view");
    const txn_id = `t-${Date.now().toString(36)}-${++this.txnCounter}`;
    const cmd: InputCommand = { view_id: this.viewId, txn_id, seq: this.seq + 1, kind, payload };
    if (options?.attribution) cmd.attribution = options.attribution;
    this.unacked.set(txn_id, cmd);
    this.send({ type: "input.command", ...cmd });
    return txn_id;
  }

  updateCursor(anchor: number, head: number): void {
    if (!this.viewId) return;
    this.send({ type: "cursor.update", view_id: this.viewId, cursor: { anchor, head } });
  }

  async getTile(rect: { x: number; y: number; w: number; h: number }, zoom = 1): Promise<Uint8Array> {
    const res = await this.request("tile.get", { view_id: this.viewId, sheet: 0, zoom, rect, layer: "main" });
    return new Uint8Array((res as { payload: Uint8Array }).payload);
  }

  async save(): Promise<{ status: string; rev: number; etag?: string }> {
    return (await this.request("save.request", { view_id: this.viewId })) as { status: string; rev: number };
  }

  /** Fetch the authoritative snapshot after remote commits/resync. */
  async sync(): Promise<StoredSnapshot> {
    const res = (await this.request("doc.sync", { doc_id: this.docId, view_id: this.viewId })) as { snapshot: StoredSnapshot; rev: number };
    this.snapshot = res.snapshot;
    this.rev = Math.max(this.rev, Number(res.rev ?? this.rev));
    return res.snapshot;
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") {
      try {
        const frame = decodeFrame(new Uint8Array(data as ArrayBuffer), this.capabilities?.max_frame_bytes);
        this.emit("tile", { seq: frame.seq, payload: frame.payload });
      } catch (err) {
        this.emit("error", { code: "E_FRAME_INVALID", message: String(err) });
      }
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      this.emit("error", { code: "E_INVALID_JSON", message: "Malformed server message" });
      return;
    }
    const type = String(msg.type ?? "");
    switch (type) {
      case "welcome": {
        const neg = negotiateCapabilities(msg.capabilities as Partial<Capabilities>, {
          tile_sizes: [256, 512],
          compression: ["png"],
          command_extensions: true,
          a11y: true,
          replay: true,
          max_frame_bytes: 8 * 1024 * 1024,
          heartbeat_ms: 15000,
          page_format: 1
        });
        this.capabilities = neg.capabilities;
        const p = this.pending.get("__welcome");
        this.pending.delete("__welcome");
        p?.resolve(true);
        break;
      }
      case "doc.sync":
      case "doc.attached":
      case "view.created":
      case "ack":
      case "save.status":
      case "tile.data":
      case "tile.get": {
        const id = String(msg.request_id ?? "");
        if (id) {
          const p = this.pending.get(id);
          this.pending.delete(id);
          p?.resolve(msg);
        }
        if (type === "ack") {
          const ack = msg as unknown as AckMessage;
          this.unacked.delete(ack.txn_id);
          if (ack.seq) this.lastEventSeq = Math.max(this.lastEventSeq, ack.seq);
          this.emit("ack", ack);
        }
        break;
      }
      case "rev.committed": {
        this.rev = Math.max(this.rev, Number(msg.rev ?? 0));
        if (typeof msg.seq === "number") this.lastEventSeq = Math.max(this.lastEventSeq, msg.seq);
        this.emit("committed", msg as never);
        break;
      }
      case "presence":
      case "cursor.updated":
        this.emit("presence", msg.cursor as never);
        break;
      case "resync_required":
        this.rev = Number(msg.rev ?? this.rev);
        this.lastEventSeq = Number(msg.seq ?? 0);
        this.emit("message", msg as any);
        this.request("doc.sync", { doc_id: this.docId }).then((res) => {
          this.snapshot = (res as { snapshot: StoredSnapshot }).snapshot;
        }).catch(() => undefined);
        break;
      case "permission.changed":
        this.permission = String(msg.permission ?? this.permission);
        if (this.permission === "viewer") this.setState("readonly");
        this.emit("message", msg as any);
        break;
      case "session.closed":
        this.emit("message", msg as any);
        this.disconnect();
        break;
      case "error": {
        const err = (msg.error ?? msg) as unknown as ProtocolError;
        const id = String(msg.request_id ?? "");
        if (id) {
          const p = this.pending.get(id);
          this.pending.delete(id);
          p?.reject(err);
        }
        this.emit("error", err);
        break;
      }
      default:
        // Unknown message types/fields are ignored per protocol.
        this.emit("message", msg as any);
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }
}

export function docSnapshotData(snapshot: StoredSnapshot): DocData {
  return snapshot.data;
}

export function encodeTileRequestFrame(seq: number, payload: Uint8Array): Uint8Array {
  return encodeFrame(1, payload, { seq });
}
