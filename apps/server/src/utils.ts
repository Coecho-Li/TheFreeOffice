/**
 * Shared HTTP helpers: safe JSON parsing, cookies, tokens, rate limiting and secure headers.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function setCookie(res: ServerResponse, name: string, value: string, opts: { maxAge?: number; httpOnly?: boolean; sameSite?: "Strict" | "Lax" | "None"; secure?: boolean; path?: string } = {}): void {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path ?? "/"}`, `SameSite=${opts.sameSite ?? "Lax"}`];
  if (opts.httpOnly !== false) parts.push("HttpOnly");
  if (opts.secure) parts.push("Secure");
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge / 1000)}`);
  const prev = res.getHeader("Set-Cookie");
  const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
  res.setHeader("Set-Cookie", [...list, parts.join("; ")]);
}

export function clearCookie(res: ServerResponse, name: string, path = "/"): void {
  setCookie(res, name, "", { maxAge: 0, path });
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie ?? "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    ...headers
  });
  res.end(payload);
}

export function sendText(res: ServerResponse, status: number, text: string, contentType = "text/plain; charset=utf-8", headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": contentType, "content-length": Buffer.byteLength(text), ...headers });
  res.end(text);
}

export const MAX_JSON_BYTES = 1024 * 1024;

export async function readBody(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const onData = (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.off("data", onData);
        req.resume();
        reject(Object.assign(new Error("Payload too large"), { status: 413, code: "E_PAYLOAD_TOO_LARGE" }));
        return;
      }
      chunks.push(chunk);
    };
    req.on("data", onData);
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export async function readJson<T = Record<string, unknown>>(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<T> {
  const buf = await readBody(req, maxBytes);
  if (buf.length === 0) return {} as T;
  try {
    const parsed = JSON.parse(buf.toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON object required");
    return parsed as T;
  } catch (err) {
    throw Object.assign(new Error(`Invalid JSON: ${(err as Error).message}`), { status: 400, code: "E_INVALID_JSON" });
  }
}

export function normalizeIp(req: IncomingMessage, trustedProxies: string[]): string {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (trustedProxies.length === 0 || !trustedProxies.includes(remote)) return remote;
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (!raw) return remote;
  return raw.split(",")[0]!.trim();
}

/** Sliding-window limiter by arbitrary key. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private limit: number, private windowMs: number) {}
  check(key: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const cutoff = now - this.windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (arr.length >= this.limit) {
      const retry = Math.max(0, arr[0]! + this.windowMs - now);
      this.hits.set(key, arr);
      return { allowed: false, retryAfterMs: retry };
    }
    arr.push(now);
    this.hits.set(key, arr);
    return { allowed: true, retryAfterMs: 0 };
  }
}

/** Login backoff per IP+account, with uniform errors to prevent enumeration. */
export class LoginBackoff {
  private failures = new Map<string, { count: number; blockedUntil: number }>();
  isBlocked(key: string, now = Date.now()): number {
    const f = this.failures.get(key);
    if (!f) return 0;
    return Math.max(0, f.blockedUntil - now);
  }
  fail(key: string, now = Date.now()): void {
    const f = this.failures.get(key) ?? { count: 0, blockedUntil: 0 };
    f.count += 1;
    const delay = f.count <= 3 ? 0 : Math.min(60000, 500 * 2 ** (f.count - 4));
    f.blockedUntil = now + delay;
    this.failures.set(key, f);
  }
  ok(key: string): void {
    this.failures.delete(key);
  }
}

export function sanitizeFilename(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "download";
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^\.+/, "").trim();
  return clean.length > 0 ? clean.slice(0, 200) : "download";
}

export function safeJoin(root: string, relative: string): string {
  const parts = relative.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  if (parts.some((p) => p === "..")) throw Object.assign(new Error("Path traversal rejected"), { status: 400, code: "E_PATH_TRAVERSAL" });
  return [root, ...parts].join("/");
}

export function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin;
  } catch {
    return null;
  }
}
