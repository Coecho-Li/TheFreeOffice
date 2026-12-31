/**
 * Document model + deterministic semantic command application.
 * The same code drives server authoritative state and the local engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TfoError, type AiAttribution, type ChangedRange, type DocData, type DocKind, type InputCommand, type InputKind, type StoredSnapshot, type TextAlign, type WriterBlock } from "./types.ts";
import { aiIdentityUsername } from "./identity.ts";

let idCounter = 0;
export function newId(prefix = "id"): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDocData(kind: DocKind, title = "Untitled"): DocData {
  switch (kind) {
    case "writer":
      return { kind, title, writer: { blocks: [{ id: newId("b"), type: "heading", level: 1, text: title }, { id: newId("b"), type: "paragraph", text: "" }] } };
    case "calc":
      return { kind, title, calc: { sheet: { name: "Sheet1", rows: 50, cols: 12, cells: { "0,0": "A1", "0,1": "B1" } } } };
    case "impress":
      return { kind, title, impress: { slides: [{ id: newId("s"), title, body: "", notes: "" }] } };
    case "pdf":
      return { kind, title, pdf: { pages: [{ id: newId("p"), text: `${title}\n\nPDF page 1` }] } };
  }
}

export function cloneDoc(doc: DocData): DocData {
  return structuredClone(doc);
}

export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function docHash(doc: DocData): string {
  return fnv1a(JSON.stringify(doc));
}

function findTextTarget(doc: DocData, targetId: string): { get: () => string; set: (v: string) => void; id: string } {
  if (doc.kind === "writer" && doc.writer) {
    const b = doc.writer.blocks.find((x) => x.id === targetId);
    if (!b) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
    return { id: b.id, get: () => b.text, set: (v) => (b.text = v) };
  }
  if (doc.kind === "pdf" && doc.pdf) {
    const p = doc.pdf.pages.find((x) => x.id === targetId);
    if (!p) throw new TfoError("E_TARGET_NOT_FOUND", `PDF page not found: ${targetId}`);
    return { id: p.id, get: () => p.text, set: (v) => (p.text = v) };
  }
  throw new TfoError("E_TARGET_NOT_FOUND", `Text target not supported for ${doc.kind}`);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Number.isFinite(n) ? Math.trunc(n) : 0));
}

export interface ApplyResult {
  doc: DocData;
  inverse: InputKind;
  inversePayload: Record<string, unknown>;
  changed: ChangedRange;
}

export function applyCommand(input: DocData, kind: InputKind | string, payload: Record<string, unknown>): ApplyResult {
  const doc = cloneDoc(input);
  switch (kind) {
    case "text.insert": {
      const targetId = String(payload.targetId ?? "");
      const target = findTextTarget(doc, targetId);
      const text = String(payload.text ?? "");
      if (text.length > 100_000) throw new TfoError("E_PAYLOAD_TOO_LARGE", "Inserted text exceeds limit");
      const old = target.get();
      const offset = clamp(Number(payload.offset ?? old.length), 0, old.length);
      target.set(old.slice(0, offset) + text + old.slice(offset));
      return { doc, inverse: "text.delete", inversePayload: { targetId, offset, length: text.length }, changed: { targetId, offset, length: text.length } };
    }
    case "text.delete": {
      const targetId = String(payload.targetId ?? "");
      const target = findTextTarget(doc, targetId);
      const old = target.get();
      const offset = clamp(Number(payload.offset ?? 0), 0, old.length);
      const length = clamp(Number(payload.length ?? 0), 0, old.length - offset);
      const removed = old.slice(offset, offset + length);
      target.set(old.slice(0, offset) + old.slice(offset + length));
      return { doc, inverse: "text.insert", inversePayload: { targetId, offset, text: removed }, changed: { targetId, offset, length } };
    }
    case "format.block": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "format.block requires writer");
      const targetId = String(payload.targetId ?? "");
      const block = doc.writer.blocks.find((b) => b.id === targetId);
      if (!block) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      const previous: WriterBlock = { ...block };
      if (payload.blockType !== undefined) {
        const type = String(payload.blockType) as "paragraph" | "heading" | "list";
        if (!["paragraph", "heading", "list"].includes(type)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
        block.type = type;
        block.level = type === "heading" ? clamp(Number(payload.level ?? block.level ?? 1), 1, 6) : undefined;
      } else if (payload.level !== undefined && block.type === "heading") {
        block.level = clamp(Number(payload.level), 1, 6);
      }
      for (const key of ["bold", "italic", "underline", "strike"] as const) {
        if (typeof payload[key] === "boolean") block[key] = payload[key] as boolean;
      }
      if (payload.align !== undefined) {
        const align = String(payload.align) as TextAlign;
        if (!["left", "center", "right", "justify"].includes(align)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid align");
        block.align = align;
      }
      if (payload.fontSize !== undefined) {
        const size = Number(payload.fontSize);
        if (!Number.isFinite(size)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid fontSize");
        block.fontSize = clamp(size, 8, 96);
      }
      if (payload.fontFamily !== undefined) {
        const family = String(payload.fontFamily).slice(0, 80);
        if (!family) delete block.fontFamily;
        else block.fontFamily = family;
      }
      if (payload.color !== undefined) {
        const color = String(payload.color).slice(0, 32);
        if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid color");
        block.color = color;
      }
      const inversePayload: Record<string, unknown> = { targetId };
      for (const key of ["type", "level", "bold", "italic", "underline", "strike", "align", "fontSize", "fontFamily", "color"] as const) {
        if (key === "type") inversePayload.blockType = previous.type;
        else if (previous[key] !== undefined) inversePayload[key] = previous[key];
      }
      return { doc, inverse: "format.block", inversePayload, changed: { targetId } };
    }
    case "writer.addBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.addBlock requires writer");
      const rawType = String(payload.blockType ?? "paragraph");
      if (!["paragraph", "heading", "list"].includes(rawType)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
      const type = rawType as "paragraph" | "heading" | "list";
      const afterId = payload.afterId === undefined ? undefined : String(payload.afterId);
      const index = afterId ? doc.writer.blocks.findIndex((b) => b.id === afterId) + 1 : doc.writer.blocks.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.writer.blocks.some((b) => b.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
      const block: WriterBlock = { id: explicitId ?? newId("b"), type, text: String(payload.text ?? "").slice(0, 100_000) };
      if (type === "heading") block.level = clamp(Number(payload.level ?? 1), 1, 6);
      doc.writer.blocks.splice(Math.max(0, index), 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: block.id }, changed: { targetId: block.id } };
    }
    case "writer.deleteBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.deleteBlock requires writer");
      const targetId = String(payload.targetId ?? "");
      const index = doc.writer.blocks.findIndex((b) => b.id === targetId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Writer block not found: ${targetId}`);
      if (doc.writer.blocks.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A document needs at least one block");
      const [removed] = doc.writer.blocks.splice(index, 1);
      return { doc, inverse: "writer.insertBlock", inversePayload: { index, block: removed }, changed: { targetId } };
    }
    case "writer.insertBlock": {
      if (doc.kind !== "writer" || !doc.writer) throw new TfoError("E_TARGET_NOT_FOUND", "writer.insertBlock requires writer");
      const raw = payload.block as Partial<WriterBlock> | undefined;
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) throw new TfoError("E_INVALID_PAYLOAD", "block required");
      const type = String(raw.type ?? "paragraph");
      if (!["paragraph", "heading", "list"].includes(type)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid blockType");
      const block: WriterBlock = { ...raw, id: raw.id, type: type as WriterBlock["type"], text: String(raw.text ?? "") };
      const index = clamp(Number(payload.index ?? doc.writer.blocks.length), 0, doc.writer.blocks.length);
      if (doc.writer.blocks.some((b) => b.id === block.id)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate block id");
      doc.writer.blocks.splice(index, 0, block);
      return { doc, inverse: "writer.deleteBlock", inversePayload: { targetId: block.id }, changed: { targetId: block.id } };
    }
    case "calc.set": {
      if (doc.kind !== "calc" || !doc.calc) throw new TfoError("E_TARGET_NOT_FOUND", "calc.set requires calc");
      const row = clamp(Number(payload.row ?? 0), 0, doc.calc.sheet.rows - 1);
      const col = clamp(Number(payload.col ?? 0), 0, doc.calc.sheet.cols - 1);
      if (!Number.isFinite(Number(payload.row)) || !Number.isFinite(Number(payload.col))) throw new TfoError("E_INVALID_PAYLOAD", "row/col required");
      const key = `${row},${col}`;
      const prev = doc.calc.sheet.cells[key] ?? "";
      const value = String(payload.value ?? "").slice(0, 32767);
      if (value === "") delete doc.calc.sheet.cells[key];
      else doc.calc.sheet.cells[key] = value;
      return { doc, inverse: "calc.set", inversePayload: { row, col, value: prev }, changed: { targetId: key } };
    }
    case "slide.update": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "slide.update requires impress");
      const slideId = String(payload.slideId ?? "");
      const slide = doc.impress.slides.find((s) => s.id === slideId);
      if (!slide) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      const prev = { title: slide.title, body: slide.body, notes: slide.notes };
      if (typeof payload.title === "string") slide.title = payload.title;
      if (typeof payload.body === "string") slide.body = payload.body;
      if (typeof payload.notes === "string") slide.notes = payload.notes;
      return { doc, inverse: "slide.update", inversePayload: { slideId, ...prev }, changed: { targetId: slideId } };
    }
    case "impress.addSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.addSlide requires impress");
      const afterId = payload.afterId === undefined ? undefined : String(payload.afterId);
      const index = afterId ? doc.impress.slides.findIndex((s) => s.id === afterId) + 1 : doc.impress.slides.length;
      if (afterId && index === 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${afterId}`);
      const explicitId = typeof payload.id === "string" && payload.id ? payload.id : undefined;
      if (explicitId && doc.impress.slides.some((s) => s.id === explicitId)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate slide id");
      const slide = { id: explicitId ?? newId("s"), title: String(payload.title ?? "New slide"), body: String(payload.body ?? ""), notes: "" };
      doc.impress.slides.splice(Math.max(0, index), 0, slide);
      return { doc, inverse: "impress.deleteSlide", inversePayload: { slideId: slide.id }, changed: { targetId: slide.id } };
    }
    case "impress.deleteSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.deleteSlide requires impress");
      const slideId = String(payload.slideId ?? "");
      const index = doc.impress.slides.findIndex((s) => s.id === slideId);
      if (index < 0) throw new TfoError("E_TARGET_NOT_FOUND", `Slide not found: ${slideId}`);
      if (doc.impress.slides.length <= 1) throw new TfoError("E_INVALID_PAYLOAD", "A presentation needs at least one slide");
      const [removed] = doc.impress.slides.splice(index, 1);
      return { doc, inverse: "impress.insertSlide", inversePayload: { index, slide: removed }, changed: { targetId: slideId } };
    }
    case "impress.insertSlide": {
      if (doc.kind !== "impress" || !doc.impress) throw new TfoError("E_TARGET_NOT_FOUND", "impress.insertSlide requires impress");
      const raw = payload.slide as { id?: string; title?: string; body?: string; notes?: string } | undefined;
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) throw new TfoError("E_INVALID_PAYLOAD", "slide required");
      if (doc.impress.slides.some((s) => s.id === raw.id)) throw new TfoError("E_INVALID_PAYLOAD", "Duplicate slide id");
      const slide = { id: raw.id, title: String(raw.title ?? ""), body: String(raw.body ?? ""), notes: String(raw.notes ?? "") };
      const index = clamp(Number(payload.index ?? doc.impress.slides.length), 0, doc.impress.slides.length);
      doc.impress.slides.splice(index, 0, slide);
      return { doc, inverse: "impress.deleteSlide", inversePayload: { slideId: slide.id }, changed: { targetId: slide.id } };
    }
    case "doc.setTitle": {
      const prev = doc.title;
      const title = String(payload.title ?? "").slice(0, 512);
      if (!title) throw new TfoError("E_INVALID_PAYLOAD", "Title must not be empty");
      doc.title = title;
      return { doc, inverse: "doc.setTitle", inversePayload: { title: prev }, changed: { targetId: "title" } };
    }
    default:
      throw new TfoError("E_COMMAND_UNSUPPORTED", `Unsupported command: ${String(kind)}`);
  }
}

export function plainText(doc: DocData): string {
  switch (doc.kind) {
    case "writer":
      return (doc.writer?.blocks ?? []).map((b) => b.text).join("\n");
    case "calc": {
      const cells = doc.calc?.sheet.cells ?? {};
      return Object.entries(cells)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n");
    }
    case "impress":
      return (doc.impress?.slides ?? []).map((s) => `${s.title}\n${s.body}`).join("\n\n");
    case "pdf":
      return (doc.pdf?.pages ?? []).map((p) => p.text).join("\n\n");
  }
}

export interface TransactionRecord {
  kind: InputKind | string;
  payload: Record<string, unknown>;
  inverse: InputKind;
  inversePayload: Record<string, unknown>;
}

export interface CommittedEvent {
  type: "rev.committed";
  rev: number;
  parent_rev: number;
  hash: string;
  ts: number;
  author: string;
  attribution: AiAttribution;
  view_id: string;
  changed_ranges: ChangedRange[];
}

export interface EventEnvelope {
  seq: number;
  event: CommittedEvent | { type: string; [key: string]: unknown };
}

export interface ApplyTxnResult {
  ack: { txn_id: string; status: "ok"; rev: number; seq: number };
  event?: CommittedEvent;
  duplicate?: boolean;
}

const DEFAULT_HISTORY = 20;
const DEFAULT_EVENT_BUFFER = 500;

/**
 * Authoritative per-document state: revisions, snapshots, per-user undo/redo,
 * idempotency and an ephemeral event replay buffer.
 */
export class DocSession {
  doc: DocData;
  rev: number;
  snapshots = new Map<number, StoredSnapshot>();
  private undoStacks = new Map<string, TransactionRecord[]>();
  private redoStacks = new Map<string, TransactionRecord[]>();
  private idempotency = new Map<string, ApplyTxnResult>();
  private viewOwners = new Map<string, string>();
  events: EventEnvelope[] = [];
  private seq = 0;
  author = "system";
  private historyLimit: number;
  private eventLimit: number;

  constructor(doc: DocData, rev = 0, historyLimit = DEFAULT_HISTORY, eventLimit = DEFAULT_EVENT_BUFFER) {
    this.doc = cloneDoc(doc);
    this.rev = rev;
    this.historyLimit = historyLimit;
    this.eventLimit = eventLimit;
    this.rememberSnapshot({
      rev,
      parentRev: rev > 0 ? rev - 1 : null,
      hash: docHash(this.doc),
      ts: Date.now(),
      author: this.author,
      data: cloneDoc(this.doc)
    });
  }

  private rememberSnapshot(s: StoredSnapshot): void {
    this.snapshots.set(s.rev, s);
    while (this.snapshots.size > this.historyLimit) {
      const oldest = Math.min(...this.snapshots.keys());
      if (oldest === this.rev) break;
      this.snapshots.delete(oldest);
    }
  }

  bindView(viewId: string, userId: string): void {
    this.viewOwners.set(viewId, userId);
  }

  ownerOfView(viewId: string): string | undefined {
    return this.viewOwners.get(viewId);
  }

  applyTransaction(userId: string, viewId: string, cmd: InputCommand, now = Date.now(), authorOverride?: string): ApplyTxnResult {
    const idemKey = `${viewId}\u0000${cmd.txn_id}`;
    const prior = this.idempotency.get(idemKey);
    if (prior) return { ...prior, duplicate: true };
    if (typeof cmd.txn_id !== "string" || cmd.txn_id.length === 0 || cmd.txn_id.length > 128) {
      throw new TfoError("E_INVALID_PAYLOAD", "txn_id must be 1..128 chars");
    }
    this.bindView(viewId, userId);
    const attribution: AiAttribution = cmd.attribution === "ai" ? "ai" : "user";
    const author = authorOverride ?? (attribution === "ai" ? aiIdentityUsername(userId) : userId);

    let record: TransactionRecord;
    let changed: ChangedRange[] = [];
    if (cmd.kind === "undo" || cmd.kind === "redo") {
      const undo = this.undoStacks.get(userId) ?? [];
      const redo = this.redoStacks.get(userId) ?? [];
      if (cmd.kind === "undo") {
        const last = undo.pop();
        if (!last) throw new TfoError("E_NOTHING_TO_UNDO", "Nothing to undo for this user");
        const res = applyCommand(this.doc, last.inverse, last.inversePayload);
        this.doc = res.doc;
        changed = [res.changed];
        redo.push({ kind: "restore", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload });
        this.undoStacks.set(userId, undo);
        this.redoStacks.set(userId, redo);
        record = { kind: "undo", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload };
      } else {
        const last = redo.pop();
        if (!last) throw new TfoError("E_NOTHING_TO_REDO", "Nothing to redo for this user");
        const res = applyCommand(this.doc, last.inverse, last.inversePayload);
        this.doc = res.doc;
        changed = [res.changed];
        undo.push({ kind: "restore", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload });
        this.undoStacks.set(userId, undo);
        this.redoStacks.set(userId, redo);
        record = { kind: "redo", payload: {}, inverse: res.inverse, inversePayload: res.inversePayload };
      }
    } else {
      const res = applyCommand(this.doc, cmd.kind, cmd.payload);
      this.doc = res.doc;
      changed = [res.changed];
      record = { kind: cmd.kind, payload: cmd.payload, inverse: res.inverse, inversePayload: res.inversePayload };
      const undo = this.undoStacks.get(userId) ?? [];
      undo.push(record);
      if (undo.length > 200) undo.shift();
      this.undoStacks.set(userId, undo);
      this.redoStacks.set(userId, []);
    }

    const parentRev = this.rev;
    this.rev += 1;
    const hash = docHash(this.doc);
    const ts = now;
    this.rememberSnapshot({ rev: this.rev, parentRev, hash, ts, author, attribution, data: cloneDoc(this.doc) });
    this.seq += 1;
    const event: CommittedEvent = {
      type: "rev.committed",
      rev: this.rev,
      parent_rev: parentRev,
      hash,
      ts,
      author,
      attribution,
      view_id: viewId,
      changed_ranges: changed
    };
    this.events.push({ seq: this.seq, event });
    if (this.events.length > this.eventLimit) this.events.shift();

    const result: ApplyTxnResult = {
      ack: { txn_id: cmd.txn_id, status: "ok", rev: this.rev, seq: this.seq },
      event
    };
    this.idempotency.set(idemKey, result);
    if (this.idempotency.size > 2000) {
      const first = this.idempotency.keys().next().value;
      if (first) this.idempotency.delete(first);
    }
    return result;
  }

  lastSeq(): number {
    return this.seq;
  }

  replaySince(lastEventSeq: number): EventEnvelope[] | null {
    if (!Number.isFinite(lastEventSeq) || lastEventSeq < 0 || lastEventSeq > this.seq) return null;
    if (lastEventSeq === this.seq) return [];
    if (this.events.length === 0) return lastEventSeq === 0 ? [] : null;
    const firstSeq = this.events[0]!.seq;
    if (lastEventSeq < firstSeq - 1) return null;
    return this.events.filter((e) => e.seq > lastEventSeq);
  }

  snapshot(rev?: number): StoredSnapshot | undefined {
    return this.snapshots.get(rev ?? this.rev);
  }

  currentSnapshot(): StoredSnapshot {
    return this.snapshots.get(this.rev)!;
  }
}

export function validateInputCommand(raw: unknown): InputCommand {
  if (!raw || typeof raw !== "object") throw new TfoError("E_INVALID_MESSAGE", "input.command must be an object");
  const o = raw as Record<string, unknown>;
  if (typeof o.view_id !== "string" || !o.view_id) throw new TfoError("E_INVALID_MESSAGE", "view_id required");
  if (typeof o.txn_id !== "string" || !o.txn_id) throw new TfoError("E_INVALID_MESSAGE", "txn_id required");
  if (typeof o.seq !== "number" || !Number.isFinite(o.seq)) throw new TfoError("E_INVALID_MESSAGE", "seq required");
  if (typeof o.kind !== "string" || !o.kind) throw new TfoError("E_INVALID_MESSAGE", "kind required");
  if (o.payload !== undefined && (typeof o.payload !== "object" || o.payload === null || Array.isArray(o.payload))) {
    throw new TfoError("E_INVALID_MESSAGE", "payload must be an object");
  }
  if (o.attribution !== undefined && o.attribution !== "user" && o.attribution !== "ai") {
    throw new TfoError("E_INVALID_MESSAGE", "attribution must be \"user\" or \"ai\"");
  }
  return {
    view_id: o.view_id,
    txn_id: o.txn_id,
    seq: o.seq,
    kind: o.kind,
    payload: (o.payload as Record<string, unknown>) ?? {},
    ...(o.attribution !== undefined ? { attribution: o.attribution as AiAttribution } : {})
  };
}
