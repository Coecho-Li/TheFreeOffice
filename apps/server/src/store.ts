/**
 * Filesystem authoritative document store: metadata, sharing, snapshots/revisions.
 * Document content is persisted in standard office/PDF formats (one file per revision);
 * JSON metadata files contain only internal metadata and never DocData bodies.
 * A binary/lo data directory can later be swapped for a remote DB provider behind this interface.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createDocData,
  defaultStandardFormatForKind,
  docHash,
  exportStandardDocument,
  importDocumentFile,
  isStandardFormat,
  newId,
  standardFormatExtension,
  type DocKind,
  type DocMeta,
  type DocData,
  type Permission,
  type StandardFormat,
  type StoredSnapshot,
  TfoError
} from "@tfo/core";

export interface DocumentRecord {
  meta: DocMeta;
  shares: Record<string, Permission>;
  snapshots: StoredSnapshot[];
  historyLimit: number;
}

interface SnapshotFileInfo {
  format: StandardFormat;
  file: string;
}

interface PersistedSnapshotMeta extends Omit<StoredSnapshot, "data"> {
  format: StandardFormat;
  file: string;
}

interface PersistedDocumentMeta {
  schema: "tfo-server-doc-v2";
  meta: DocMeta;
  shares: Record<string, Permission>;
  historyLimit: number;
  snapshots: PersistedSnapshotMeta[];
}

const DOC_ID_RE = /^[a-zA-Z0-9_-]+$/;
const SAFE_REV_FILE_RE = /^rev-\d+\.[a-z0-9]+$/;

function revFileName(rev: number, format: StandardFormat): string {
  return `rev-${rev}${standardFormatExtension(format)}`;
}

function pdfUnescape(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === "n") {
      out += "\n";
      i++;
    } else if (next === "r") {
      out += "\r";
      i++;
    } else if (next === "t") {
      out += "\t";
      i++;
    } else if (next === "(" || next === ")" || next === "\\") {
      out += next;
      i++;
    } else if (next >= "0" && next <= "7") {
      let oct = next;
      let j = i + 2;
      while (j < raw.length && oct.length < 3) {
        const digit = raw[j]!;
        if (digit < "0" || digit > "7") break;
        oct += digit;
        j++;
      }
      out += String.fromCharCode(parseInt(oct, 8));
      i = j - 1;
    } else {
      out += next;
      i++;
    }
  }
  return out;
}

/**
 * Recover a PDF-kind semantic document from the standard PDF file written by
 * the shared core exporter. The core importer intentionally rejects PDF import;
 * storage recovery reads the exporter's simple text layer instead.
 */
function restorePdfDocument(bytes: Uint8Array, title: string): DocData {
  const raw = Buffer.from(bytes).toString("latin1");
  if (!raw.startsWith("%PDF-")) throw new TfoError("E_DOC_CORRUPT", "Invalid PDF document file");
  const pages: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let streamMatch: RegExpExecArray | null;
  while ((streamMatch = streamRe.exec(raw))) {
    const content = streamMatch[1]!;
    if (!content.includes("BT")) continue;
    const lines: string[] = [];
    const lineRe = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
    let lineMatch: RegExpExecArray | null;
    while ((lineMatch = lineRe.exec(content))) lines.push(pdfUnescape(lineMatch[1]!));
    pages.push(lines.join("\n"));
  }
  if (pages.length === 0) pages.push("");
  return { kind: "pdf", title, pdf: { pages: pages.map((text) => ({ id: newId("p"), text })) } };
}

export class DocumentStore {
  private records = new Map<string, DocumentRecord>();
  private docsDir: string;
  private fileInfo = new Map<string, Map<number, SnapshotFileInfo>>();
  private readyPromise?: Promise<void>;
  private loaded = false;
  private tmpCounter = 0;
  private quotaResolver?: (ownerId: string) => number;

  constructor(private dataDir: string) {
    this.docsDir = join(dataDir, "docs");
    mkdirSync(this.docsDir, { recursive: true });
  }

  /** App wires per-user effective quotas (settings/user overrides) here. */
  setQuotaResolver(resolver: (ownerId: string) => number): void {
    this.quotaResolver = resolver;
  }

  private assertWithinQuota(ownerId: string, projectedBytes: number): void {
    if (!this.quotaResolver) return;
    const quota = this.quotaResolver(ownerId);
    if (Number.isFinite(quota) && projectedBytes > quota) {
      throw new TfoError("E_QUOTA_EXCEEDED", "Storage quota exceeded");
    }
  }

  /**
   * Load/migrate persisted documents before serving HTTP/WS requests.
   * Idempotent and safe to call concurrently; app.listen() awaits it.
   */
  ready(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = this.loadFromDisk()
        .then(() => {
          this.loaded = true;
        })
        .catch((err) => {
          this.readyPromise = undefined;
          throw err;
        });
    }
    return this.readyPromise;
  }

  private assertReady(): void {
    if (!this.loaded) throw new TfoError("E_STORE_NOT_READY", "Document store is not ready; await store.ready() before use");
  }

  private docDir(id: string): string {
    if (!DOC_ID_RE.test(id)) throw new TfoError("E_INVALID_DOC_ID", "Invalid document id");
    return join(this.docsDir, id);
  }

  private atomicWrite(file: string, content: Uint8Array | string): void {
    const tmp = `${file}.${process.pid}.${this.tmpCounter++}.tmp`;
    try {
      writeFileSync(tmp, typeof content === "string" ? content : Buffer.from(content));
      renameSync(tmp, file);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* noop */
      }
      throw err;
    }
  }

  private defaultFileInfo(rev: number, kind: DocKind): SnapshotFileInfo {
    const format = defaultStandardFormatForKind(kind);
    return { format, file: revFileName(rev, format) };
  }

  private writeSnapshotFile(rec: DocumentRecord, snapshot: StoredSnapshot, precomputed?: Uint8Array): void {
    const id = rec.meta.id;
    const dir = this.docDir(id);
    mkdirSync(dir, { recursive: true });
    const format = defaultStandardFormatForKind(snapshot.data.kind);
    const file = revFileName(snapshot.rev, format);
    const bytes = precomputed ?? exportStandardDocument(snapshot.data, format);
    const previous = this.fileInfo.get(id)?.get(snapshot.rev);
    this.atomicWrite(join(dir, file), bytes);
    if (previous && previous.file !== file) {
      try {
        unlinkSync(join(dir, previous.file));
      } catch {
        /* noop */
      }
    }
    let infos = this.fileInfo.get(id);
    if (!infos) {
      infos = new Map();
      this.fileInfo.set(id, infos);
    }
    infos.set(snapshot.rev, { format, file });
  }

  private persistMeta(rec: DocumentRecord): void {
    const id = rec.meta.id;
    const dir = this.docDir(id);
    mkdirSync(dir, { recursive: true });
    const infos = this.fileInfo.get(id);
    const snapshots: PersistedSnapshotMeta[] = rec.snapshots.map((snap) => {
      const { data: _data, ...snapMeta } = snap;
      const info = infos?.get(snap.rev) ?? this.defaultFileInfo(snap.rev, snap.data.kind);
      return { ...snapMeta, format: info.format, file: info.file };
    });
    const payload: PersistedDocumentMeta = {
      schema: "tfo-server-doc-v2",
      meta: rec.meta,
      shares: rec.shares,
      historyLimit: rec.historyLimit,
      snapshots
    };
    this.atomicWrite(join(dir, "meta.json"), JSON.stringify(payload, null, 2));
  }

  private async loadDocumentDir(id: string): Promise<void> {
    if (this.records.has(id)) return;
    if (!DOC_ID_RE.test(id)) return;
    const dir = this.docDir(id);
    const metaPath = join(dir, "meta.json");
    if (!existsSync(metaPath)) return;
    let persisted: PersistedDocumentMeta;
    try {
      persisted = JSON.parse(readFileSync(metaPath, "utf8")) as PersistedDocumentMeta;
    } catch {
      return;
    }
    if (!persisted?.meta?.id || persisted.meta.id !== id) return;
    const rec: DocumentRecord = {
      meta: persisted.meta,
      shares: persisted.shares && typeof persisted.shares === "object" ? persisted.shares : {},
      snapshots: [],
      historyLimit: typeof persisted.historyLimit === "number" ? persisted.historyLimit : 20
    };
    if (persisted.meta.deleted) {
      this.records.set(id, rec);
      return;
    }
    const infos = new Map<number, SnapshotFileInfo>();
    const snapshots: StoredSnapshot[] = [];
    const persistedSnapshots = Array.isArray(persisted.snapshots) ? persisted.snapshots : [];
    for (const snapMeta of persistedSnapshots) {
      if (!snapMeta || typeof snapMeta.rev !== "number" || !Number.isInteger(snapMeta.rev) || snapMeta.rev < 0) continue;
      const fallback = this.defaultFileInfo(snapMeta.rev, rec.meta.kind);
      const format: StandardFormat = typeof snapMeta.format === "string" && isStandardFormat(snapMeta.format) ? snapMeta.format : fallback.format;
      const file = typeof snapMeta.file === "string" && SAFE_REV_FILE_RE.test(snapMeta.file) ? snapMeta.file : revFileName(snapMeta.rev, format);
      const full = join(dir, file);
      if (!existsSync(full)) continue;
      try {
        const bytes = new Uint8Array(readFileSync(full));
        const data = format === "pdf" ? restorePdfDocument(bytes, rec.meta.title) : await importDocumentFile(file, bytes);
        if (data.kind !== rec.meta.kind) continue;
        snapshots.push({
          rev: snapMeta.rev,
          parentRev: snapMeta.parentRev ?? null,
          hash: String(snapMeta.hash ?? ""),
          ts: Number(snapMeta.ts ?? 0),
          author: String(snapMeta.author ?? ""),
          ...(snapMeta.attribution ? { attribution: snapMeta.attribution } : {}),
          data
        });
        infos.set(snapMeta.rev, { format, file });
      } catch {
        // Ignore unreadable revisions; other valid revisions remain usable.
      }
    }
    if (snapshots.length === 0) return;
    snapshots.sort((a, b) => a.rev - b.rev);
    rec.snapshots = snapshots;
    this.fileInfo.set(id, infos);
    this.records.set(id, rec);
  }

  private async loadFromDisk(): Promise<void> {
    if (!existsSync(this.docsDir)) return;
    const entries = readdirSync(this.docsDir, { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    const legacyFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name).sort();
    for (const id of dirs) await this.loadDocumentDir(id);
    for (const name of legacyFiles) await this.migrateLegacyFile(name);
  }

  private archiveLegacyFile(fileName: string): void {
    const source = join(this.docsDir, fileName);
    if (!existsSync(source)) return;
    const backupDir = join(this.dataDir, "legacy-backup", "docs");
    try {
      mkdirSync(backupDir, { recursive: true });
      let target = join(backupDir, fileName);
      if (existsSync(target)) target = join(backupDir, `${fileName}.${Date.now()}.bak`);
      renameSync(source, target);
    } catch {
      try {
        unlinkSync(source);
      } catch {
        /* noop */
      }
    }
  }

  private async migrateLegacyFile(fileName: string): Promise<void> {
    const fullPath = join(this.docsDir, fileName);
    let legacy: DocumentRecord;
    try {
      legacy = JSON.parse(readFileSync(fullPath, "utf8")) as DocumentRecord;
    } catch {
      return;
    }
    const id = legacy?.meta?.id;
    if (!id || typeof id !== "string" || !DOC_ID_RE.test(id)) return;
    const hasStandardMeta = existsSync(join(this.docDir(id), "meta.json"));
    if (this.records.has(id) || hasStandardMeta) {
      if (hasStandardMeta) await this.loadDocumentDir(id);
      if (this.records.has(id)) this.archiveLegacyFile(fileName);
      return;
    }
    const rec: DocumentRecord = {
      meta: legacy.meta,
      shares: legacy.shares && typeof legacy.shares === "object" ? legacy.shares : {},
      snapshots: Array.isArray(legacy.snapshots)
        ? legacy.snapshots.filter(
            (snap): snap is StoredSnapshot =>
              Boolean(
                snap &&
                  typeof snap.rev === "number" &&
                  Number.isInteger(snap.rev) &&
                  snap.rev >= 0 &&
                  snap.data &&
                  typeof snap.data === "object" &&
                  ["writer", "calc", "impress", "pdf"].includes(snap.data.kind)
              )
          )
        : [],
      historyLimit: typeof legacy.historyLimit === "number" ? legacy.historyLimit : 20
    };
    const dir = this.docDir(id);
    try {
      mkdirSync(dir, { recursive: true });
      if (rec.meta.deleted) {
        rec.snapshots = [];
        this.persistMeta(rec);
      } else {
        const infos = new Map<number, SnapshotFileInfo>();
        for (const snap of rec.snapshots) {
          const format = defaultStandardFormatForKind(snap.data.kind);
          const file = revFileName(snap.rev, format);
          this.atomicWrite(join(dir, file), exportStandardDocument(snap.data, format));
          infos.set(snap.rev, { format, file });
        }
        this.fileInfo.set(id, infos);
        this.persistMeta(rec);
      }
      this.records.set(id, rec);
      this.archiveLegacyFile(fileName);
    } catch {
      this.records.delete(id);
      this.fileInfo.delete(id);
      if (!existsSync(join(dir, "meta.json"))) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* noop */
        }
      }
      // Keep the legacy JSON file for a later retry.
    }
  }

  create(ownerId: string, title: string, kind: DocKind, docData?: DocData): DocumentRecord {
    this.assertReady();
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
    const firstSnapshot = rec.snapshots[0]!;
    const bytes = this.snapshotBytes(firstSnapshot);
    this.assertWithinQuota(ownerId, this.usageForUser(ownerId) + bytes.length);
    try {
      this.writeSnapshotFile(rec, firstSnapshot, bytes);
      this.persistMeta(rec);
    } catch (err) {
      this.fileInfo.delete(id);
      try {
        rmSync(this.docDir(id), { recursive: true, force: true });
      } catch {
        /* noop */
      }
      throw err;
    }
    this.records.set(id, rec);
    return rec;
  }

  get(docId: string): DocumentRecord | undefined {
    this.assertReady();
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
    this.assertReady();
    return [...this.records.values()]
      .filter((r) => !r.meta.deleted && (isAdmin || r.meta.ownerId === userId || Boolean(r.shares[userId])))
      .sort((a, b) => b.meta.updatedAt - a.meta.updatedAt);
  }

  /**
   * Total bytes of standard-format revision files owned by a user. Deleted
   * documents and documents owned by other users are excluded.
   */
  usageForUser(ownerId: string): number {
    this.assertReady();
    let total = 0;
    for (const [id, rec] of this.records) {
      if (rec.meta.deleted || rec.meta.ownerId !== ownerId) continue;
      const dir = this.docDir(id);
      const infos = this.fileInfo.get(id);
      if (infos && infos.size > 0) {
        for (const info of infos.values()) {
          try {
            total += statSync(join(dir, info.file)).size;
          } catch {
            /* file missing or pruned */
          }
        }
      } else {
        try {
          for (const name of readdirSync(dir)) {
            if (!SAFE_REV_FILE_RE.test(name)) continue;
            try {
              total += statSync(join(dir, name)).size;
            } catch {
              /* noop */
            }
          }
        } catch {
          /* noop */
        }
      }
    }
    return total;
  }

  countForUser(ownerId: string): number {
    this.assertReady();
    let count = 0;
    for (const rec of this.records.values()) {
      if (!rec.meta.deleted && rec.meta.ownerId === ownerId) count++;
    }
    return count;
  }

  private snapshotBytes(snapshot: StoredSnapshot): Uint8Array {
    return exportStandardDocument(snapshot.data, defaultStandardFormatForKind(snapshot.data.kind));
  }

  private existingSnapshotFileSize(docId: string, snapshot: StoredSnapshot): number {
    const info = this.fileInfo.get(docId)?.get(snapshot.rev) ?? this.defaultFileInfo(snapshot.rev, snapshot.data.kind);
    try {
      return statSync(join(this.docDir(docId), info.file)).size;
    } catch {
      return 0;
    }
  }

  share(docId: string, actorId: string, targetUserId: string, permission: Permission): void {
    const rec = this.require(docId);
    if (rec.meta.ownerId !== actorId) throw Object.assign(new TfoError("E_FORBIDDEN", "Only owner may share"), { status: 403 });
    if (permission === "owner") throw new TfoError("E_INVALID_PAYLOAD", "Use owner transfer; share permission must be editor or viewer");
    rec.shares[targetUserId] = permission;
    rec.meta.updatedAt = Date.now();
    this.persistMeta(rec);
  }

  setPermission(docId: string, targetUserId: string, permission: Permission | null): void {
    const rec = this.require(docId);
    if (permission) rec.shares[targetUserId] = permission;
    else delete rec.shares[targetUserId];
    this.persistMeta(rec);
  }

  saveSnapshot(docId: string, snapshot: StoredSnapshot, expectedEtag?: string): DocumentRecord {
    const rec = this.require(docId);
    if (expectedEtag && expectedEtag !== rec.meta.etag) {
      throw Object.assign(new TfoError("E_CONFLICT", "Document changed since it was opened"), { status: 409 });
    }
    const bytes = this.snapshotBytes(snapshot);
    const existingIndex = rec.snapshots.findIndex((s) => s.rev === snapshot.rev);
    if (this.quotaResolver) {
      let projected = this.usageForUser(rec.meta.ownerId) + bytes.length;
      if (existingIndex >= 0) {
        const existingSnapshot = rec.snapshots[existingIndex];
        if (existingSnapshot) projected -= this.existingSnapshotFileSize(docId, existingSnapshot);
      } else if (rec.snapshots.length + 1 > rec.historyLimit) {
        const evictCount = rec.snapshots.length + 1 - rec.historyLimit;
        for (let i = 0; i < evictCount; i++) {
          const candidate = rec.snapshots[i];
          if (candidate && candidate.rev !== snapshot.rev) projected -= this.existingSnapshotFileSize(docId, candidate);
        }
      }
      this.assertWithinQuota(rec.meta.ownerId, projected);
    }
    this.writeSnapshotFile(rec, snapshot, bytes);
    if (existingIndex >= 0) rec.snapshots[existingIndex] = snapshot;
    else rec.snapshots.push(snapshot);
    rec.snapshots.sort((a, b) => a.rev - b.rev);
    const evicted: SnapshotFileInfo[] = [];
    const infos = this.fileInfo.get(docId);
    while (rec.snapshots.length > rec.historyLimit) {
      const removed = rec.snapshots.shift();
      if (!removed) break;
      const info = infos?.get(removed.rev) ?? this.defaultFileInfo(removed.rev, removed.data.kind);
      evicted.push(info);
      infos?.delete(removed.rev);
    }
    rec.meta.rev = snapshot.rev;
    rec.meta.title = snapshot.data.title;
    rec.meta.updatedAt = Date.now();
    rec.meta.mtimeMs = Date.now();
    rec.meta.etag = `"doc-${snapshot.rev}-${snapshot.hash}"`;
    this.persistMeta(rec);
    const dir = this.docDir(docId);
    for (const info of evicted) {
      try {
        unlinkSync(join(dir, info.file));
      } catch {
        /* noop */
      }
    }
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
    const dir = this.docDir(docId);
    const files = new Set<string>();
    for (const info of this.fileInfo.get(docId)?.values() ?? []) files.add(info.file);
    try {
      for (const name of readdirSync(dir)) {
        if (name.startsWith("rev-") || name.endsWith(".tmp")) files.add(name);
      }
    } catch {
      /* noop */
    }
    rec.snapshots = [];
    rec.meta.deleted = true;
    this.persistMeta(rec);
    this.fileInfo.delete(docId);
    for (const file of files) {
      try {
        unlinkSync(join(dir, file));
      } catch {
        /* noop */
      }
    }
    this.records.delete(docId);
  }
}
