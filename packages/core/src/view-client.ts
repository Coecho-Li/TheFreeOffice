/**
 * Single View API client used by browser and client UI.
 * It only knows an endpoint base and a ticket; local/remote differences live in capabilities.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { decodeFrame, encodeFrame, PROTOCOL, SERVER_CAPABILITIES, negotiateCapabilities, type Capabilities } from "./protocol.ts";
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
  /**
   * Fetch a fresh single-use ticket when reconnecting. Tickets are consumed at hello,
   * so automatic and manual reconnects need a provider to obtain a new one.
   */
  ticketProvider?: () => Promise<{ ticket: string; docId?: string }>;
  /** Disable automatic reconnects (default true). Manual connect()/reconnect() still work. */
  autoReconnect?: boolean;
  /** Automatic reconnect backoff bounds in milliseconds (defaults 500ms..8000ms). */
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
}

export type ViewClientError = Error & { code: string; retryable?: boolean };

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  socket: WebSocket;
  timer: ReturnType<typeof setTimeout>;
}

interface AckWaiter {
  resolve: (ack: AckMessage) => void;
  reject: (err: ProtocolError) => void;
  socket: WebSocket;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 15000;
const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 8000;
const MAX_AUTO_RECONNECT_ATTEMPTS = 5;
const FATAL_CLOSE_CODES = new Set([4401, 4403, 4404]);
const FATAL_HANDSHAKE_CODES = new Set([
  "E_TICKET_INVALID",
  "E_TICKET_REQUIRED",
  "E_PROTOCOL_VERSION",
  "E_NOT_AUTHENTICATED",
  "E_FORBIDDEN",
  "E_DOC_NOT_FOUND",
  "E_DOC_DELETED",
  "E_SESSION_REVOKED"
]);

function clientError(code: string, message: string, retryable = false): ViewClientError {
  const err = new Error(message) as ViewClientError;
  err.code = code;
  if (retryable) err.retryable = true;
  return err;
}

function normalizeClientError(
  err: unknown,
  fallbackCode = "E_INTERNAL",
  fallbackMessage = "View API error",
  retryable = false
): ViewClientError {
  if (err instanceof Error) {
    const e = err as ViewClientError;
    if (!e.code) e.code = fallbackCode;
    return e;
  }
  const raw = err as { code?: unknown; message?: unknown; retryable?: unknown } | undefined;
  return clientError(
    typeof raw?.code === "string" ? raw.code : fallbackCode,
    typeof raw?.message === "string" ? raw.message : err === undefined ? fallbackMessage : String(err),
    typeof raw?.retryable === "boolean" ? raw.retryable : retryable
  );
}

export class ViewApiClient {
  private ws?: WebSocket;
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private pending = new Map<string, PendingEntry>();
  private ackWaiters = new Map<string, AckWaiter>();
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
  private intentionalDisconnect = true;
  private fatal = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;
  private autoReconnectBlocked = false;
  private manualReconnectInProgress = false;
  private connectPromise?: Promise<void>;
  private generation = 0;

  get isConnected(): boolean {
    return Boolean(this.ws && this.ws.readyState === 1) && (this.state === "connected" || this.state === "readonly");
  }

  get online(): boolean {
    return this.state === "connected" || this.state === "readonly";
  }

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
    if (this.connectPromise) return this.connectPromise;
    this.opts = opts;
    this.intentionalDisconnect = false;
    this.fatal = false;
    this.autoReconnectBlocked = false;
    this.manualReconnectInProgress = false;
    this.reconnectAttempt = 0;
    this.cancelReconnect();
    this.teardownSocket();
    this.setState("connecting");
    const gen = this.generation;
    let promise!: Promise<void>;
    promise = (async () => {
      try {
        await this.openSocket(opts.ticket, opts.docId, gen);
      } catch (err) {
        if (!this.intentionalDisconnect && gen === this.generation && !this.fatal) {
          this.scheduleReconnect();
        }
        throw err;
      } finally {
        if (this.connectPromise === promise) this.connectPromise = undefined;
      }
    })();
    this.connectPromise = promise;
    return promise;
  }

  /** Manual reconnect: cancels any pending automatic retry and makes exactly one fresh attempt. */
  async manualReconnect(): Promise<void> {
    if (!this.opts) throw clientError("E_DISCONNECTED", "No previous connection options", true);
    if (this.manualReconnectInProgress && this.connectPromise) return this.connectPromise;
    const opts = this.opts;
    this.intentionalDisconnect = false;
    this.fatal = false;
    this.cancelReconnect();
    this.teardownSocket();
    this.manualReconnectInProgress = true;
    this.setState("connecting");
    const gen = this.generation;
    let promise!: Promise<void>;
    promise = (async () => {
      try {
        let ticket = opts.ticket;
        let docId = opts.docId;
        if (opts.ticketProvider) {
          const provided = await this.requestTicket(opts.ticketProvider, gen);
          if (this.intentionalDisconnect || gen !== this.generation) {
            throw clientError("E_DISCONNECTED", "View API connection cancelled", true);
          }
          ticket = provided.ticket;
          docId = provided.docId ?? docId;
        }
        await this.openSocket(ticket, docId, gen);
      } catch (err) {
        const normalized = normalizeClientError(err, "E_DISCONNECTED", "View API connection failed", true);
        // A manual attempt never starts an automatic retry loop; wait for the next click.
        if (gen === this.generation && !this.intentionalDisconnect) {
          this.autoReconnectBlocked = true;
          this.cancelReconnect();
          this.setState("disconnected");
        }
        throw normalized;
      } finally {
        if (this.connectPromise === promise) {
          this.connectPromise = undefined;
          this.manualReconnectInProgress = false;
        }
      }
    })();
    this.connectPromise = promise;
    return promise;
  }

  /** Alias for explicit user-triggered reconnection. */
  async reconnectNow(): Promise<void> {
    return this.manualReconnect();
  }

  async reconnect(): Promise<void> {
    return this.manualReconnect();
  }

  disconnect(emitState = true): void {
    this.intentionalDisconnect = true;
    this.fatal = false;
    this.generation += 1;
    this.cancelReconnect();
    this.connectPromise = undefined;
    this.manualReconnectInProgress = false;
    const ws = this.ws;
    this.ws = undefined;
    this.rejectAll(clientError("E_DISCONNECTED", "View API disconnected", true));
    this.unacked.clear();
    if (ws) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    if (emitState) this.setState("disconnected");
  }

  /** Resolve once the view is connected; reject with a typed error on timeout or permanent failure. */
  waitConnected(timeoutMs = 15000): Promise<void> {
    if (this.state === "connected") return Promise.resolve();
    if (this.state === "readonly") return Promise.reject(clientError("E_FORBIDDEN", "View is read-only", false));
    if (this.state === "disconnected") {
      if (this.canScheduleAutoReconnect()) {
        this.scheduleReconnect();
      } else {
        return Promise.reject(clientError("E_DISCONNECTED", "View API disconnected", true));
      }
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let off: () => void = () => {};
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        off();
      };
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };
      off = this.on("state", (s) => {
        if (s === "connected") finish(() => resolve());
        else if (s === "readonly") finish(() => reject(clientError("E_FORBIDDEN", "View is read-only", false)));
        else if (s === "disconnected") {
          if (this.canScheduleAutoReconnect()) this.scheduleReconnect();
          else finish(() => reject(clientError("E_DISCONNECTED", "View API disconnected", true)));
        }
      });
      timer = setTimeout(() => {
        finish(() => reject(clientError("E_CONNECT_TIMEOUT", "Timed out waiting for the view connection", true)));
      }, Math.max(0, timeoutMs));
    });
  }

  private canAutoReconnect(): boolean {
    return Boolean(
      this.opts &&
        !this.intentionalDisconnect &&
        !this.fatal &&
        !this.autoReconnectBlocked &&
        this.opts.autoReconnect !== false &&
        this.opts.ticketProvider
    );
  }

  private canScheduleAutoReconnect(): boolean {
    return this.canAutoReconnect() && this.reconnectAttempt < MAX_AUTO_RECONNECT_ATTEMPTS;
  }

  private teardownSocket(): void {
    this.generation += 1;
    this.cancelReconnect();
    this.connectPromise = undefined;
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    this.rejectAll(clientError("E_DISCONNECTED", "View API connection closed", true));
    this.unacked.clear();
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private scheduleReconnect(): void {
    if (!this.canAutoReconnect()) {
      this.cancelReconnect();
      if (!this.intentionalDisconnect) this.setState("disconnected");
      return;
    }
    if (this.reconnectTimer !== undefined) {
      this.setState("reconnecting");
      return;
    }
    if (this.reconnectAttempt >= MAX_AUTO_RECONNECT_ATTEMPTS) {
      this.autoReconnectBlocked = true;
      this.cancelReconnect();
      this.setState("disconnected");
      return;
    }
    this.setState("reconnecting");
    const attempt = this.reconnectAttempt++;
    const baseDelay = Math.max(0, this.opts?.reconnectBaseDelayMs ?? RECONNECT_BASE_DELAY_MS);
    const maxDelay = Math.max(0, this.opts?.reconnectMaxDelayMs ?? RECONNECT_MAX_DELAY_MS);
    const base = Math.min(maxDelay, baseDelay * 2 ** attempt);
    const jitter = base > 0 ? Math.floor(Math.random() * Math.min(base * 0.2, 250)) : 0;
    const delay = Math.min(maxDelay, base + jitter);
    const timer = setTimeout(() => {
      if (this.reconnectTimer === timer) this.reconnectTimer = undefined;
      if (this.intentionalDisconnect) return;
      this.launchReconnectAttempt();
    }, delay);
    this.reconnectTimer = timer;
  }

  private launchReconnectAttempt(): void {
    if (this.intentionalDisconnect || this.fatal || this.autoReconnectBlocked || !this.opts) return;
    if (this.connectPromise) return;
    const opts = this.opts;
    const provider = opts.ticketProvider;
    if (!provider) {
      this.setState("disconnected");
      return;
    }
    this.setState("reconnecting");
    const gen = this.generation;
    const promise = (async () => {
      let ticket = "";
      let docId = opts.docId;
      try {
        const provided = await this.requestTicket(provider, gen);
        if (this.intentionalDisconnect || gen !== this.generation || this.opts !== opts || this.fatal) return;
        ticket = provided.ticket;
        docId = provided.docId ?? docId;
      } catch (err) {
        if (this.intentionalDisconnect || gen !== this.generation) return;
        const e = err as { status?: number; code?: string };
        if (e?.status === 401 || e?.status === 403 || e?.status === 404 || FATAL_HANDSHAKE_CODES.has(e?.code ?? "")) {
          this.fatal = true;
          this.cancelReconnect();
          this.setState("disconnected");
          return;
        }
        this.scheduleReconnect();
        return;
      }
      try {
        await this.openSocket(ticket, docId, gen);
      } catch {
        if (this.intentionalDisconnect || gen !== this.generation) return;
        if (!this.fatal) this.scheduleReconnect();
      }
    })();
    this.connectPromise = promise;
    void promise.finally(() => {
      if (this.connectPromise === promise) this.connectPromise = undefined;
    });
  }

  private async requestTicket(
    provider: () => Promise<{ ticket: string; docId?: string }>,
    gen: number
  ): Promise<{ ticket: string; docId?: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(clientError("E_CONNECT_TIMEOUT", "Timed out requesting a view ticket", true)), REQUEST_TIMEOUT_MS);
    });
    try {
      const provided = await Promise.race([Promise.resolve().then(() => provider()), timeout]);
      if (this.intentionalDisconnect || gen !== this.generation) {
        throw clientError("E_DISCONNECTED", "View API connection cancelled", true);
      }
      if (!provided || typeof provided.ticket !== "string" || !provided.ticket) {
        throw clientError("E_DISCONNECTED", "Ticket provider returned no ticket", true);
      }
      return provided;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async openSocket(ticket: string, docId: string, gen: number): Promise<void> {
    if (this.intentionalDisconnect || gen !== this.generation) {
      throw clientError("E_DISCONNECTED", "View API connection cancelled", true);
    }
    const opts = this.opts;
    if (!opts) throw clientError("E_DISCONNECTED", "No connection options", true);
    const wsUrl = new URL(opts.baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.pathname = wsUrl.pathname.replace(/\/+$/, "") + "/view";
    const WebSocketCtor = opts.webSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try {
      ws = new WebSocketCtor(wsUrl.toString(), PROTOCOL.subprotocol);
    } catch (err) {
      throw clientError("E_DISCONNECTED", err instanceof Error ? err.message : String(err), true);
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const hello = this.createPending<void>("__welcome", ws, "hello");
    ws.onopen = () => {
      if (this.ws !== ws) return;
      try {
        this.sendRaw(ws, {
          type: "hello",
          protocol: { name: PROTOCOL.name, major: PROTOCOL.major, minor: PROTOCOL.minor },
          ticket,
          capabilities: opts.offeredCapabilities ?? {},
          last_event_seq: this.lastEventSeq,
          unacked: [...this.unacked.keys()],
          view_id: this.viewId
        });
      } catch {
        /* sendRaw reports the socket loss */
      }
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.handleMessage(ws, ev.data);
    };
    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.handleSocketLoss(ws, clientError("E_DISCONNECTED", "View API connection error", true), false);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      const rawCode = (ev as { code?: unknown } | undefined)?.code;
      const code = typeof rawCode === "number" ? rawCode : 0;
      const fatal = FATAL_CLOSE_CODES.has(code);
      this.handleSocketLoss(ws, clientError("E_DISCONNECTED", code ? `View API connection closed (${code})` : "View API connection closed", true), fatal);
    };
    try {
      await hello;
      this.assertCurrentSocket(ws, gen);
      const attachRaw = await this.requestOn(ws, "doc.attach", { doc_id: docId });
      this.assertCurrentSocket(ws, gen);
      const attached = attachRaw as { rev: number; permission: string; readonly: boolean; snapshot: StoredSnapshot; doc_id?: string };
      const createdRaw = await this.requestOn(ws, "view.create", {});
      this.assertCurrentSocket(ws, gen);
      const viewId = (createdRaw as { view_id?: string }).view_id;
      if (!viewId) throw clientError("E_INVALID_MESSAGE", "view.create returned no view_id", true);
      this.viewId = viewId;
      this.docId = attached.doc_id ?? docId;
      this.permission = attached.permission;
      this.rev = Number(attached.rev ?? 0);
      let snapshot = attached.snapshot;
      let rev = this.rev;
      const syncRaw = await this.requestOn(ws, "doc.sync", { doc_id: this.docId, view_id: this.viewId });
      this.assertCurrentSocket(ws, gen);
      const sync = syncRaw as { snapshot?: StoredSnapshot; rev?: number };
      if (sync.snapshot) snapshot = sync.snapshot;
      const syncRev = Number(sync.rev);
      if (Number.isFinite(syncRev)) rev = Math.max(rev, syncRev);
      this.rev = rev;
      this.snapshot = snapshot;
      this.reconnectAttempt = 0;
      this.autoReconnectBlocked = false;
      this.manualReconnectInProgress = false;
      this.cancelReconnect();
      const readonly = Boolean(attached.readonly) || this.permission === "viewer" || attached.permission === "viewer";
      if (readonly) this.permission = "viewer";
      this.emit("attached", {
        ...attached,
        doc_id: this.docId,
        permission: this.permission,
        rev,
        readonly,
        snapshot
      });
      this.setState(readonly ? "readonly" : "connected");
    } catch (err) {
      const normalized = normalizeClientError(err, "E_DISCONNECTED", "View API connection failed", true);
      if (this.ws === ws) {
        const fatal = FATAL_HANDSHAKE_CODES.has(normalized.code);
        this.handleSocketLoss(ws, normalized, fatal);
      }
      throw normalized;
    }
  }

  private assertCurrentSocket(ws: WebSocket, gen: number): void {
    if (this.ws !== ws || gen !== this.generation || this.intentionalDisconnect) {
      throw clientError("E_DISCONNECTED", "View API connection replaced", true);
    }
  }

  private createPending<T>(id: string, ws: WebSocket, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const entry: PendingEntry = {
        resolve: (value) => resolve(value as T),
        reject,
        socket: ws,
        timer: undefined as unknown as ReturnType<typeof setTimeout>
      };
      const timer = setTimeout(() => {
        if (this.pending.get(id) !== entry) return;
        this.pending.delete(id);
        const code = label === "hello" ? "E_CONNECT_TIMEOUT" : "E_REQUEST_TIMEOUT";
        const err = clientError(code, `View API request timed out: ${label}`, true);
        entry.reject(err);
        if (this.ws === ws) this.handleSocketLoss(ws, err, false);
      }, REQUEST_TIMEOUT_MS);
      entry.timer = timer;
      this.pending.set(id, entry);
    });
  }

  private requestOn(ws: WebSocket, type: string, fields: Record<string, unknown>): Promise<unknown> {
    const id = `req-${++this.seq}`;
    const promise = this.createPending<unknown>(id, ws, type);
    try {
      this.sendRaw(ws, { type, request_id: id, ...fields });
    } catch (err) {
      const entry = this.pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(err);
      }
    }
    return promise;
  }

  private request(type: string, fields: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) {
      return Promise.reject(clientError("E_DISCONNECTED", "View API not connected", true));
    }
    return this.requestOn(ws, type, fields);
  }

  private sendRaw(ws: WebSocket, msg: Record<string, unknown>): void {
    if (this.ws !== ws || ws.readyState !== 1) {
      throw clientError("E_DISCONNECTED", "View API not connected", true);
    }
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      const err = clientError("E_DISCONNECTED", "View API connection send failed", true);
      this.handleSocketLoss(ws, err, false);
      throw err;
    }
  }

  private send(msg: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw clientError("E_DISCONNECTED", "View API not connected", true);
    this.sendRaw(ws, msg);
  }

  private createCommand(
    kind: string,
    payload: Record<string, unknown>,
    options?: { attribution?: AiAttribution }
  ): InputCommand {
    if (!this.ws || this.ws.readyState !== 1) {
      throw clientError("E_DISCONNECTED", "View API not connected", true);
    }
    if (!this.viewId) throw clientError("E_DISCONNECTED", "No active view", true);
    const txn_id = `t-${Date.now().toString(36)}-${++this.txnCounter}`;
    const cmd: InputCommand = { view_id: this.viewId, txn_id, seq: this.seq + 1, kind, payload };
    if (options?.attribution) cmd.attribution = options.attribution;
    return cmd;
  }

  sendCommand(kind: string, payload: Record<string, unknown>, options?: { attribution?: AiAttribution }): string {
    const cmd = this.createCommand(kind, payload, options);
    this.unacked.set(cmd.txn_id, cmd);
    try {
      this.send({ type: "input.command", ...cmd });
    } catch (err) {
      this.unacked.delete(cmd.txn_id);
      throw err;
    }
    return cmd.txn_id;
  }

  /** Send an input command and resolve with its ack (including optional result) or reject with the protocol error. */
  requestCommand(kind: string, payload: Record<string, unknown>, options?: { attribution?: AiAttribution }): Promise<AckMessage> {
    return new Promise<AckMessage>((resolve, reject) => {
      const ws = this.ws;
      let cmd: InputCommand;
      try {
        cmd = this.createCommand(kind, payload, options);
      } catch (err) {
        reject(err);
        return;
      }
      const waiter: AckWaiter = {
        resolve,
        reject,
        socket: ws as WebSocket,
        timer: undefined as unknown as ReturnType<typeof setTimeout>
      };
      waiter.timer = setTimeout(() => {
        if (this.ackWaiters.get(cmd.txn_id) !== waiter) return;
        this.ackWaiters.delete(cmd.txn_id);
        const protocolError: ProtocolError = {
          code: "E_REQUEST_TIMEOUT",
          message: `View API request timed out: ${kind}`,
          retryable: true
        };
        waiter.reject(protocolError);
        this.emit("error", protocolError);
        const socket = waiter.socket;
        if (socket && this.ws === socket) {
          this.handleSocketLoss(socket, clientError("E_REQUEST_TIMEOUT", protocolError.message, true), false);
        }
      }, REQUEST_TIMEOUT_MS);
      this.ackWaiters.set(cmd.txn_id, waiter);
      this.unacked.set(cmd.txn_id, cmd);
      try {
        this.send({ type: "input.command", ...cmd });
      } catch (err) {
        this.ackWaiters.delete(cmd.txn_id);
        this.unacked.delete(cmd.txn_id);
        clearTimeout(waiter.timer);
        reject(normalizeClientError(err, "E_DISCONNECTED", "View API not connected", true));
      }
    });
  }

  updateCursor(anchor: number, head: number): void {
    if (!this.viewId) return;
    try {
      this.send({ type: "cursor.update", view_id: this.viewId, cursor: { anchor, head } });
    } catch {
      /* cursor updates are best-effort */
    }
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
    const res = (await this.request("doc.sync", { doc_id: this.docId, view_id: this.viewId })) as {
      snapshot: StoredSnapshot;
      rev: number;
    };
    this.snapshot = res.snapshot;
    this.rev = Math.max(this.rev, Number(res.rev ?? this.rev));
    return res.snapshot;
  }

  private handleSocketLoss(
    ws: WebSocket,
    error: ViewClientError,
    fatal: boolean
  ): void {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.generation += 1;
    this.rejectAll(error);
    this.unacked.clear();
    try {
      ws.close();
    } catch {
      /* noop */
    }
    if (this.intentionalDisconnect) return;
    if (this.manualReconnectInProgress) {
      this.autoReconnectBlocked = true;
      this.cancelReconnect();
      this.setState("disconnected");
      return;
    }
    if (fatal) {
      this.fatal = true;
      this.cancelReconnect();
      this.setState("disconnected");
      return;
    }
    if (!this.canAutoReconnect()) {
      this.cancelReconnect();
      this.setState("disconnected");
      return;
    }
    this.scheduleReconnect();
  }

  private handleMessage(ws: WebSocket, data: unknown): void {
    if (this.ws !== ws) return;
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
        const neg = negotiateCapabilities(msg.capabilities as Partial<Capabilities>, SERVER_CAPABILITIES);
        this.capabilities = neg.capabilities;
        const p = this.pending.get("__welcome");
        if (p && p.socket === ws) {
          this.pending.delete("__welcome");
          clearTimeout(p.timer);
          p.resolve(true);
        }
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
          if (p && p.socket === ws) {
            this.pending.delete(id);
            clearTimeout(p.timer);
            p.resolve(msg);
          }
        }
        if (type === "ack") {
          const ack = msg as unknown as AckMessage;
          this.unacked.delete(ack.txn_id);
          if (ack.seq) this.lastEventSeq = Math.max(this.lastEventSeq, ack.seq);
          const waiter = this.ackWaiters.get(ack.txn_id);
          if (waiter) {
            this.ackWaiters.delete(ack.txn_id);
            clearTimeout(waiter.timer);
            if (ack.status === "ok") waiter.resolve(ack);
            else waiter.reject(ack.error ?? { code: "E_INTERNAL", message: "Command rejected" });
          }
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
        void this.requestOn(ws, "doc.sync", { doc_id: this.docId })
          .then((res) => {
            const result = res as { snapshot?: StoredSnapshot; rev?: number };
            if (result.snapshot) this.snapshot = result.snapshot;
            if (typeof result.rev === "number") this.rev = Math.max(this.rev, result.rev);
          })
          .catch(() => undefined);
        break;
      case "permission.changed":
        this.permission = String(msg.permission ?? this.permission);
        if (this.permission === "viewer") this.setState("readonly");
        else if (this.state === "readonly" && this.ws && this.ws.readyState === 1) this.setState("connected");
        this.emit("message", msg as any);
        break;
      case "session.closed": {
        this.emit("message", msg as any);
        const reason = typeof msg.reason === "string" && msg.reason ? `View session closed: ${msg.reason}` : "View session closed";
        this.handleSocketLoss(ws, clientError("E_DISCONNECTED", reason, false), true);
        break;
      }
      case "error": {
        const rawError = (msg.error ?? msg) as unknown as ProtocolError;
        const err = normalizeClientError(rawError, "E_INTERNAL", "View API error", false);
        const id = String(msg.request_id ?? "");
        if (id) {
          const p = this.pending.get(id);
          if (p && p.socket === ws) {
            this.pending.delete(id);
            clearTimeout(p.timer);
            p.reject(err);
          }
        } else if (this.pending.has("__welcome")) {
          const p = this.pending.get("__welcome");
          if (p && p.socket === ws) {
            this.pending.delete("__welcome");
            clearTimeout(p.timer);
            p.reject(err);
          }
        }
        this.emit("error", err);
        break;
      }
      default:
        // Unknown message types/fields are ignored per protocol.
        this.emit("message", msg as any);
    }
  }

  private rejectAll(err: ViewClientError): void {
    const pendingError = clientError(err.code || "E_DISCONNECTED", err.message || "View API disconnected", true);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(pendingError);
    }
    this.pending.clear();
    if (this.ackWaiters.size > 0) {
      const protocolError: ProtocolError = { code: "E_DISCONNECTED", message: err.message || "View API disconnected", retryable: true };
      for (const [, waiter] of this.ackWaiters) {
        clearTimeout(waiter.timer);
        waiter.reject(protocolError);
      }
      this.ackWaiters.clear();
    }
  }
}

export function docSnapshotData(snapshot: StoredSnapshot): DocData {
  return snapshot.data;
}

export function encodeTileRequestFrame(seq: number, payload: Uint8Array): Uint8Array {
  return encodeFrame(1, payload, { seq });
}
