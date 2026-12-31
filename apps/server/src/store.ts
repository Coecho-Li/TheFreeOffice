/**
 * Filesystem authoritative document store: metadata, sharing, snapshots/revisions.
 * A binary/lo data directory can later be swapped for a remote DB provider behind this interface.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createDocData,
  docHash,
  newId,
  type DocKind,
  type DocMeta,
  type DocData,
  type Permission,
  type StoredSnapshot,
  TfoError
} from "@tfo/core";

export interface DocumentRecord {
  meta: DocMeta;
  shares: Record<string, Permission>;
  snapshots: StoredSnapshot[];
  historyLimit: number;
}

export class DocumentStore {
  private records = new Map<string, DocumentRecord>();
  private docsDir: string;

  constructor(private dataDir: string) {
    this.docsDir = join(dataDir, "docs");
    mkdirSync(this.docsDir, { recursive: true });
    this.loadFromDisk();
  }

  private fileFor(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new TfoError("E_INVALID_DOC_ID", "Invalid document id");
    return join(this.docsDir, `${id}.json`);
  }

  private loadFromDisk(): void {
    if (!existsSync(this.docsDir)) return;
    for (const name of readdirSync(this.docsDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const rec = JSON.parse(readFileSync(join(this.docsDir, name), "utf8")) as DocumentRecord;
        if (rec.meta?.id) this.records.set(rec.meta.id, rec);
      } catch {
        // ignore corrupt files; quarantine in production
      }
    }
  }

  private persist(rec: DocumentRecord): void {
    const file = this.fileFor(rec.meta.id);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec, null, 2));
    renameSync(tmp, file);
  }

  create(ownerId: string, title: string, kind: DocKind, docData?: DocData): DocumentRecord {
    const now = Date.now();
    const id = newId("doc");
    const data = docData ?? createDocData(kind, title || "Untitled");
    data.title = title || data.title;
    const hash = docHash(data);
    const meta: DocMeta = {
      id,
      ownerId,
      title: data.title,
      kind: data.kind,
      rev: 0,
      createdAt: now,
      updatedAt: now,
      etag: `"doc-0-${hash}"`,
      mtimeMs: now
    };
    const rec: DocumentRecord = {
      meta,
      shares: {},
      snapshots: [{ rev: 0, parentRev: null, hash, ts: now, author: ownerId, data }],
      historyLimit: 20
    };
    this.records.set(id, rec);
    this.persist(rec);
    return rec;
  }

  get(docId: string): DocumentRecord | undefined {
    const rec = this.records.get(docId);
    if (!rec || rec.meta.deleted) return undefined;
    return rec;
  }

  require(docId: string): DocumentRecord {
    const rec = this.get(docId);
    if (!rec) throw new TfoError("E_DOC_NOT_FOUND", "Document not found");
    return rec;
  }

  permissionFor(docId: string, userId: string, isAdmin = false): Permission | undefined {
    const rec = this.get(docId);
    if (!rec) return undefined;
    if (rec.meta.ownerId === userId) return "owner";
    if (isAdmin) return "owner";
    return rec.shares[userId];
  }

  requirePermission(docId: string, userId: string, isAdmin = false): Permission {
    const p = this.permissionFor(docId, userId, isAdmin);
    if (!p) throw Object.assign(new TfoError("E_FORBIDDEN", "No access to document"), { status: 403 });
    return p;
  }

  listForUser(userId: string, isAdmin = false): DocumentRecord[] {
    return [...this.records.values()]
      .filter((r) => !r.meta.deleted && (isAdmin || r.meta.ownerId === userId || Boolean(r.shares[userId])))
      .sort((a, b) => b.meta.updatedAt - a.meta.updatedAt);
  }

  share(docId: string, actorId: string, targetUserId: string, permission: Permission): void {
    const rec = this.require(docId);
    if (rec.meta.ownerId !== actorId) throw Object.assign(new TfoError("E_FORBIDDEN", "Only owner may share"), { status: 403 });
    if (permission === "owner") throw new TfoError("E_INVALID_PAYLOAD", "Use owner transfer; share permission must be editor or viewer");
    rec.shares[targetUserId] = permission;
    rec.meta.updatedAt = Date.now();
    this.persist(rec);
  }

  setPermission(docId: string, targetUserId: string, permission: Permission | null): void {
    const rec = this.require(docId);
    if (permission) rec.shares[targetUserId] = permission;
    else delete rec.shares[targetUserId];
    this.persist(rec);
  }

  saveSnapshot(docId: string, snapshot: StoredSnapshot, expectedEtag?: string): DocumentRecord {
    const rec = this.require(docId);
    if (expectedEtag && expectedEtag !== rec.meta.etag) {
      throw Object.assign(new TfoError("E_CONFLICT", "Document changed since it was opened"), { status: 409 });
    }
    const existing = rec.snapshots.findIndex((s) => s.rev === snapshot.rev);
    if (existing >= 0) rec.snapshots[existing] = snapshot;
    else rec.snapshots.push(snapshot);
    rec.snapshots.sort((a, b) => a.rev - b.rev);
    while (rec.snapshots.length > rec.historyLimit) rec.snapshots.shift();
    rec.meta.rev = snapshot.rev;
    rec.meta.title = snapshot.data.title;
    rec.meta.updatedAt = Date.now();
    rec.meta.mtimeMs = Date.now();
    rec.meta.etag = `"doc-${snapshot.rev}-${snapshot.hash}"`;
    this.persist(rec);
    return rec;
  }

  currentData(docId: string): DocData {
    const rec = this.require(docId);
    const snap = [...rec.snapshots].sort((a, b) => b.rev - a.rev)[0];
    if (!snap) throw new TfoError("E_DOC_CORRUPT", "Document has no snapshot");
    return structuredClone(snap.data);
  }

  history(docId: string): Omit<StoredSnapshot, "data">[] {
    const rec = this.require(docId);
    return rec.snapshots.map(({ data: _data, ...meta }) => meta);
  }

  snapshotAt(docId: string, rev: number): StoredSnapshot | undefined {
    return this.require(docId).snapshots.find((s) => s.rev === rev);
  }

  delete(docId: string, actorId: string): void {
    const rec = this.require(docId);
    if (rec.meta.ownerId !== actorId) throw Object.assign(new TfoError("E_FORBIDDEN", "Only owner may delete"), { status: 403 });
    rec.meta.deleted = true;
    this.persist(rec);
    this.records.delete(docId);
  }
}
