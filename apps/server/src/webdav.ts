/**
 * Built-in WebDAV storage provider (direct access), with ETag + mtime conflict
 * detection and LOCK/UNLOCK mapped onto the unified Lock Manager.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, cpSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { LockManager } from "./locks.ts";
import { escapeXml, readBody, sanitizeFilename, sendText, sha256Hex } from "./utils.ts";

export interface DavUser {
  userId: string;
  username: string;
  isAdmin?: boolean;
}

export interface FileEntry {
  rel: string;
  name: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
  etag: string;
}

export type QuotaResolver = (userId: string) => number;

export class FileStore {
  readonly root: string;
  private quotaResolver: QuotaResolver;

  constructor(private dataDir: string, quota: number | QuotaResolver) {
    this.root = join(dataDir, "webdav");
    this.quotaResolver = typeof quota === "number" ? () => quota : quota;
    mkdirSync(this.root, { recursive: true });
  }

  setQuotaResolver(resolver: QuotaResolver): void {
    this.quotaResolver = resolver;
  }

  userRoot(userId: string): string {
    const dir = join(this.root, userId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private pathOf(userId: string, rel: string): string {
    const base = this.userRoot(userId);
    if (!rel || rel === "/") return base;
    const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
    if (parts.some((p) => p === ".." || p.includes("\0"))) throw Object.assign(new Error("Path traversal rejected"), { status: 400, code: "E_PATH_TRAVERSAL" });
    return join(base, ...parts);
  }

  key(userId: string, rel: string): string {
    return `${userId}:${rel.replace(/^\/+|\/+$/g, "")}`;
  }

  etagOfFile(file: string): string {
    return `"sha256-${sha256Hex(readFileSync(file)).slice(0, 24)}"`;
  }

  entry(userId: string, rel: string): FileEntry | undefined {
    const file = this.pathOf(userId, rel);
    if (!existsSync(file)) return undefined;
    const st = statSync(file);
    const cleanRel = rel.replace(/^\/+|\/+$/g, "");
    return {
      rel: cleanRel,
      name: cleanRel ? basename(cleanRel) : "",
      isDir: st.isDirectory(),
      size: st.isDirectory() ? 0 : st.size,
      mtimeMs: st.mtimeMs,
      etag: st.isDirectory() ? '"dir"' : this.etagOfFile(file)
    };
  }

  list(userId: string, rel = ""): FileEntry[] {
    const dir = this.pathOf(userId, rel);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
    const prefix = rel.replace(/^\/+|\/+$/g, "");
    return readdirSync(dir)
      .map((name) => this.entry(userId, prefix ? `${prefix}/${name}` : name))
      .filter((e): e is FileEntry => Boolean(e))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  read(userId: string, rel: string): Buffer | undefined {
    const file = this.pathOf(userId, rel);
    if (!existsSync(file) || statSync(file).isDirectory()) return undefined;
    return readFileSync(file);
  }

  private pathBytes(target: string): number {
    if (!existsSync(target)) return 0;
    const st = statSync(target);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const name of readdirSync(target)) total += this.pathBytes(join(target, name));
    return total;
  }

  usedBytes(userId: string): number {
    return this.pathBytes(this.userRoot(userId));
  }

  write(userId: string, rel: string, data: Buffer): { etag: string; created: boolean; mtimeMs: number } {
    if (!rel) throw Object.assign(new Error("Cannot write root"), { status: 405 });
    const file = this.pathOf(userId, rel);
    const created = !existsSync(file);
    if (existsSync(file) && statSync(file).isDirectory()) throw Object.assign(new Error("Target is a collection"), { status: 405 });
    mkdirSync(dirname(file), { recursive: true });
    const oldSize = created ? 0 : statSync(file).size;
    if (this.usedBytes(userId) - oldSize + data.length > this.quotaResolver(userId)) {
      throw Object.assign(new Error("Quota exceeded"), { status: 413, code: "E_QUOTA_EXCEEDED" });
    }
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
    const st = statSync(file);
    return { etag: this.etagOfFile(file), created, mtimeMs: st.mtimeMs };
  }

  mkdir(userId: string, rel: string): boolean {
    const dir = this.pathOf(userId, rel);
    if (existsSync(dir)) return false;
    mkdirSync(dir, { recursive: true });
    return true;
  }

  remove(userId: string, rel: string): boolean {
    const file = this.pathOf(userId, rel);
    if (!existsSync(file)) return false;
    rmSync(file, { recursive: true, force: true });
    return true;
  }

  copy(userId: string, fromRel: string, toRel: string, overwrite: boolean): { created: boolean } {
    const from = this.pathOf(userId, fromRel);
    const to = this.pathOf(userId, toRel);
    if (!existsSync(from)) throw Object.assign(new Error("Source not found"), { status: 404 });
    if (!overwrite && existsSync(to)) throw Object.assign(new Error("Destination exists"), { status: 412 });
    if (to === from || to.startsWith(`${from}/`) || from.startsWith(`${to}/`)) {
      throw Object.assign(new Error("Invalid copy destination"), { status: 400 });
    }
    const projected = this.usedBytes(userId) - this.pathBytes(to) + this.pathBytes(from);
    if (projected > this.quotaResolver(userId)) {
      throw Object.assign(new Error("Quota exceeded"), { status: 413, code: "E_QUOTA_EXCEEDED" });
    }
    mkdirSync(dirname(to), { recursive: true });
    if (existsSync(to)) rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
    return { created: true };
  }

  move(userId: string, fromRel: string, toRel: string, overwrite: boolean): { created: boolean } {
    const from = this.pathOf(userId, fromRel);
    const to = this.pathOf(userId, toRel);
    if (!existsSync(from)) throw Object.assign(new Error("Source not found"), { status: 404 });
    if (!overwrite && existsSync(to)) throw Object.assign(new Error("Destination exists"), { status: 412 });
    if (to === from || to.startsWith(`${from}/`) || from.startsWith(`${to}/`)) {
      throw Object.assign(new Error("Invalid move destination"), { status: 400 });
    }
    mkdirSync(dirname(to), { recursive: true });
    if (existsSync(to)) rmSync(to, { recursive: true, force: true });
    renameSync(from, to);
    return { created: true };
  }
}

function decodeRel(pathname: string): { rel: string; trailingSlash: boolean } {
  const prefix = "/webdav";
  let rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  if (rest === "" || rest === "/") return { rel: "", trailingSlash: true };
  rest = rest.replace(/^\/+/, "");
  const trailingSlash = rest.endsWith("/");
  rest = rest.replace(/\/+$/, "");
  const parts: string[] = [];
  for (const seg of rest.split("/")) {
    try {
      const decoded = decodeURIComponent(seg);
      if (decoded === "." || decoded === "") continue;
      if (decoded === ".." || decoded.includes("\\") || decoded.includes("\0")) throw new Error("bad");
      parts.push(decoded);
    } catch {
      throw Object.assign(new Error("Invalid path"), { status: 400, code: "E_PATH_TRAVERSAL" });
    }
  }
  return { rel: parts.join("/"), trailingSlash };
}

function encodeHref(rel: string, isDir: boolean): string {
  const encoded = rel.split("/").map((s) => encodeURIComponent(s)).join("/");
  return `/webdav/${encoded}${isDir && rel ? "/" : ""}`;
}

export class WebDavHandler {
  constructor(private files: FileStore, private locks: LockManager) {}

  async handle(req: IncomingMessage, res: ServerResponse, user: DavUser): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/webdav")) {
      sendText(res, 404, "Not found");
      return;
    }
    let rel: string;
    let trailingSlash: boolean;
    try {
      ({ rel, trailingSlash } = decodeRel(url.pathname));
    } catch (err) {
      sendText(res, (err as { status?: number }).status ?? 400, (err as Error).message);
      return;
    }
    const method = (req.method ?? "GET").toUpperCase();
    const resourceKey = this.files.key(user.userId, rel);
    try {
      if (method === "OPTIONS") {
        res.writeHead(200, {
          DAV: "1, 2",
          Allow: "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE, COPY, LOCK, UNLOCK",
          "MS-Author-Via": "DAV"
        });
        res.end();
        return;
      }
      if (method === "PROPFIND") {
        const target = this.files.entry(user.userId, rel);
        if (!target) return sendText(res, 404, "Not found");
        const depth = String(req.headers.depth ?? "1");
        const entries = target.isDir && depth !== "0" ? [target, ...(depth === "infinity" ? this.files.list(user.userId, rel) : this.files.list(user.userId, rel))] : [target];
        const xml = buildPropfind(entries);
        res.writeHead(207, { "content-type": "application/xml; charset=utf-8", "content-length": Buffer.byteLength(xml) });
        res.end(xml);
        return;
      }
      if (method === "GET" || method === "HEAD") {
        const target = this.files.entry(user.userId, rel);
        if (!target) return sendText(res, 404, "Not found");
        if (target.isDir) {
          const xml = buildPropfind([target, ...this.files.list(user.userId, rel)]);
          res.writeHead(200, { "content-type": "application/xml; charset=utf-8" });
          res.end(method === "HEAD" ? undefined : xml);
          return;
        }
        const data = this.files.read(user.userId, rel)!;
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": data.length,
          etag: target.etag,
          "last-modified": new Date(target.mtimeMs).toUTCString(),
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(sanitizeFilename(target.name))}`,
          "cache-control": "no-store"
        });
        res.end(method === "HEAD" ? undefined : data);
        return;
      }
      if (method === "PUT") {
        if (this.locks.isLockedByOther(resourceKey, user.userId)) return sendText(res, 423, "Locked");
        const body = await readBody(req, Number(process.env.TFO_MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024));
        const normalized = rel || "";
        const existing = this.files.entry(user.userId, normalized);
        const ifMatch = req.headers["if-match"];
        const ifNoneMatch = req.headers["if-none-match"];
        if (ifMatch && String(ifMatch) !== "*" && (!existing || existing.etag !== String(ifMatch))) return sendText(res, 412, "Precondition failed");
        if (ifNoneMatch === "*" && existing) return sendText(res, 412, "Precondition failed");
        const result = this.files.write(user.userId, normalized, body);
        res.writeHead(result.created ? 201 : 204, { etag: result.etag, "last-modified": new Date(result.mtimeMs).toUTCString() });
        res.end();
        return;
      }
      if (method === "DELETE") {
        if (this.locks.isLockedByOther(resourceKey, user.userId)) return sendText(res, 423, "Locked");
        if (!this.files.entry(user.userId, rel)) return sendText(res, 404, "Not found");
        this.files.remove(user.userId, rel);
        res.writeHead(204);
        res.end();
        return;
      }
      if (method === "MKCOL") {
        if (this.locks.isLockedByOther(resourceKey, user.userId)) return sendText(res, 423, "Locked");
        if (!rel) return sendText(res, 405, "Root exists");
        const ok = this.files.mkdir(user.userId, rel);
        res.writeHead(ok ? 201 : 405);
        res.end();
        return;
      }
      if (method === "MOVE" || method === "COPY") {
        const destHeader = req.headers.destination;
        if (!destHeader) return sendText(res, 400, "Destination header required");
        const destUrl = new URL(String(destHeader), "http://localhost");
        if (!destUrl.pathname.startsWith("/webdav")) return sendText(res, 502, "Destination outside WebDAV root");
        const { rel: destRel } = decodeRel(destUrl.pathname);
        if (this.locks.isLockedByOther(resourceKey, user.userId) || this.locks.isLockedByOther(this.files.key(user.userId, destRel), user.userId)) {
          return sendText(res, 423, "Locked");
        }
        const overwrite = String(req.headers.overwrite ?? "T").toUpperCase() !== "F";
        if (method === "MOVE") this.files.move(user.userId, rel, destRel, overwrite);
        else this.files.copy(user.userId, rel, destRel, overwrite);
        res.writeHead(201);
        res.end();
        return;
      }
      if (method === "LOCK") {
        const timeoutHeader = String(req.headers.timeout ?? "Second-300");
        const m = /Second-(\d+)/i.exec(timeoutHeader);
        const ttlMs = (m ? Number(m[1]) : 300) * 1000;
        const ifHeader = String(req.headers.if ?? "");
        const existing = this.locks.get(resourceKey);
        if (existing && existing.owner === user.userId && ifHeader.includes(existing.lockId)) {
          this.locks.refresh(resourceKey, existing.lockId, ttlMs);
        } else {
          await readBody(req, 64 * 1024).catch(() => Buffer.alloc(0));
          const lock = this.locks.acquire(resourceKey, user.userId, "webdav", ttlMs, "exclusive", "infinity");
          const xml = buildLockDiscovery(lock.lockId, ttlMs / 1000);
          res.writeHead(200, {
            "content-type": "application/xml; charset=utf-8",
            "lock-token": `<${lock.lockId}>`,
            timeout: `Second-${Math.floor(ttlMs / 1000)}`
          });
          res.end(xml);
          return;
        }
        const lock = this.locks.get(resourceKey)!;
        res.writeHead(200, { "content-type": "application/xml; charset=utf-8", "lock-token": `<${lock.lockId}>` });
        res.end(buildLockDiscovery(lock.lockId, ttlMs / 1000));
        return;
      }
      if (method === "UNLOCK") {
        const token = String(req.headers["lock-token"] ?? "").replace(/^<|>$/g, "");
        const ok = this.locks.release(resourceKey, token);
        res.writeHead(ok ? 204 : 409);
        res.end();
        return;
      }
      sendText(res, 405, "Method not allowed", "text/plain; charset=utf-8", { Allow: "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE, COPY, LOCK, UNLOCK" });
    } catch (err) {
      const e = err as { status?: number; message?: string };
      sendText(res, e.status ?? 500, e.message ?? "Error");
    }
  }
}

function buildPropfind(entries: FileEntry[]): string {
  const responses = entries
    .map((e) => {
      const href = encodeHref(e.rel, e.isDir);
      return `<d:response><d:href>${escapeXml(href)}</d:href><d:propstat><d:prop><d:displayname>${escapeXml(e.name || "/")}</d:displayname><d:resourcetype>${e.isDir ? "<d:collection/>" : ""}</d:resourcetype>${e.isDir ? "" : `<d:getcontentlength>${e.size}</d:getcontentlength><d:getcontenttype>application/octet-stream</d:getcontenttype>`}<d:getetag>${escapeXml(e.etag)}</d:getetag><d:getlastmodified>${new Date(e.mtimeMs).toUTCString()}</d:getlastmodified><d:supportedlock><d:lockentry><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockentry></d:supportedlock></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses}</d:multistatus>`;
}

function buildLockDiscovery(lockId: string, seconds: number): string {
  return `<?xml version="1.0" encoding="utf-8"?><d:prop xmlns:d="DAV:"><d:lockdiscovery><d:activelock><d:locktype><d:write/></d:locktype><d:lockscope><d:exclusive/></d:lockscope><d:depth>infinity</d:depth><d:owner><d:href>${escapeXml(lockId)}</d:href></d:owner><d:timeout>Second-${Math.floor(seconds)}</d:timeout><d:locktoken><d:href>${escapeXml(lockId)}</d:href></d:locktoken></d:activelock></d:lockdiscovery></d:prop>`;
}
