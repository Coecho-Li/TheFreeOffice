/**
 * Same-origin server-side web fetch proxy with strict SSRF protections.
 * - http/https only, no userinfo/control chars, <= maxUrlChars, ports 80/443 only
 * - rejects localhost/metadata/private/loopback/CGNAT/link-local/ULA/multicast/
 *   reserved/unspecified/IPv4-mapped/NAT64/non-standard IPv4 forms
 * - resolves DNS and requires every resolved address to be public, then pins
 *   the connection to a validated address (custom lookup) to prevent rebinding
 * - manual redirects (max 5), revalidates each hop, blocks https->http downgrade
 * - no cookies/proxy env; GET only; total timeout; compressed + decoded limits
 * - content-type allowlist (html/text/markdown/json/xml) + HTML extraction
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync, inflateRawSync } from "node:zlib";
import { extractHtml } from "./html-extract.ts";

export const WEB_FETCH_MAX_URL_CHARS = 2048;
export const WEB_FETCH_DEFAULT_MAX_CHARS = 6000;
export const WEB_FETCH_MAX_CHARS = 12000;
export const WEB_FETCH_DEFAULT_TIMEOUT_MS = 12000;
export const WEB_FETCH_MAX_TIMEOUT_MS = 15000;
export const WEB_FETCH_MAX_REDIRECTS = 5;
export const WEB_FETCH_MAX_COMPRESSED_BYTES = 512 * 1024;
export const WEB_FETCH_MAX_BODY_BYTES = 1024 * 1024;

export class WebFetchError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, opts: { retryable?: boolean; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "WebFetchError";
    this.status = status;
    this.code = code;
    this.retryable = Boolean(opts.retryable);
    if (opts.details) this.details = opts.details;
  }
}

export type WebFetchLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface WebFetchTransportRequest {
  url: URL;
  address: string;
  family: 4 | 6;
  timeoutMs: number;
  maxCompressedBytes: number;
}

export interface WebFetchTransportResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export type WebFetchTransport = (req: WebFetchTransportRequest) => Promise<WebFetchTransportResult>;

export interface WebFetchOptions {
  lookup?: WebFetchLookup;
  transport?: WebFetchTransport;
  timeoutMs?: number;
  maxChars?: number;
  maxUrlChars?: number;
  maxCompressedBytes?: number;
  maxBodyBytes?: number;
  maxRedirects?: number;
}

export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  description?: string;
  content: string;
  format: "markdown" | "text" | "json" | "xml";
  truncated: boolean;
  length: number;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal"
]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];

const CANONICAL_IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const NUMERICISH_HOST = /^(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*$/i;

function blocksIpv4(address: string): boolean {
  if (!CANONICAL_IPV4.test(address)) return true;
  const parts = address.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return true; // unspecified / "this network"
  if (a === 10) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay (deprecated)
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast 224/4 + reserved 240/4 incl broadcast
  return false;
}

function parseIpv6Bytes(address: string): number[] | null {
  let text = address.toLowerCase();
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  if (!text || text.includes("%") || text.includes(".")) {
    // Embedded dotted IPv4 (e.g. ::ffff:127.0.0.1) is rejected as IPv4-mapped form.
    if (text.includes("%")) return null;
    if (text.includes(".")) {
      const idx = text.lastIndexOf(":");
      if (idx < 0) return null;
      const v4 = text.slice(idx + 1);
      if (!CANONICAL_IPV4.test(v4)) return null;
      const nums = v4.split(".").map((p) => Number(p));
      text = text.slice(0, idx + 1) + (((nums[0]! << 8) | nums[1]!).toString(16)) + ":" + (((nums[2]! << 8) | nums[3]!).toString(16));
    }
  }
  const doubleColon = text.indexOf("::");
  if (doubleColon !== text.lastIndexOf("::")) return null;
  const parseHalf = (part: string): number[] | null => {
    if (!part) return [];
    const chunks = part.split(":");
    const out: number[] = [];
    for (const chunk of chunks) {
      if (!/^[0-9a-f]{1,4}$/.test(chunk)) return null;
      out.push(Number.parseInt(chunk, 16));
    }
    return out;
  };
  let groups: number[];
  if (doubleColon >= 0) {
    const left = parseHalf(text.slice(0, doubleColon));
    const right = parseHalf(text.slice(doubleColon + 2));
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const all = parseHalf(text);
    if (!all || all.length !== 8) return null;
    groups = all;
  }
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

function isPublicIpv6(address: string): boolean {
  const b = parseIpv6Bytes(address);
  if (!b) return false;
  const allZeroPrefix = (count: number) => b.slice(0, count).every((x) => x === 0);
  // Unspecified :: and loopback ::1
  if (allZeroPrefix(15) && (b[15] === 0 || b[15] === 1)) return false;
  // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96
  if (allZeroPrefix(10) && b[10] === 0xff && b[11] === 0xff) return false;
  if (allZeroPrefix(12)) return false;
  // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return false;
  // ULA fc00::/7
  if ((b[0]! & 0xfe) === 0xfc) return false;
  // Link-local fe80::/10, site-local fec0::/10
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return false;
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return false;
  // Multicast ff00::/8
  if (b[0] === 0xff) return false;
  // 6to4 2002::/16 can embed arbitrary IPv4 destinations.
  if (b[0] === 0x20 && b[1] === 0x02) return false;
  // Documentation 2001:db8::/32, benchmarking 2001:2::/48, Teredo 2001::/32, ORCHID 2001:10::/28
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x02 && b[4] === 0x00 && b[5] === 0x00) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && (b[3]! & 0xf0) === 0x10) return false;
  // Discard-only 100::/64
  if (b[0] === 0x01 && b.slice(1, 8).every((x) => x === 0)) return false;
  // Only global unicast 2000::/3 is allowed.
  if (b[0]! < 0x20 || b[0]! > 0x3f) return false;
  return true;
}

/** True only for globally routable IPv4/IPv6 addresses (no private/reserved classes). */
export function isPublicIpAddress(address: string): boolean {
  const raw = address.trim();
  if (!raw) return false;
  if (raw.includes("%")) return false;
  if (/^\[.*\]$/.test(raw)) {
    const inner = raw.slice(1, -1);
    return isIP(inner) === 6 && isPublicIpv6(inner);
  }
  const version = isIP(raw);
  if (version === 4) return !blocksIpv4(raw);
  if (version === 6) return isPublicIpv6(raw);
  return false;
}

function hostForCheck(hostname: string): string {
  const h = hostname.toLowerCase();
  return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
}

export function validatePublicUrl(input: unknown, opts: { maxUrlChars?: number } = {}): URL {
  const maxUrlChars = opts.maxUrlChars ?? WEB_FETCH_MAX_URL_CHARS;
  if (typeof input !== "string") throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url must be a string");
  if (input.length === 0) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url is required");
  if (input.length > maxUrlChars) throw new WebFetchError(400, "E_WEB_FETCH_URL_TOO_LONG", `url exceeds ${maxUrlChars} characters`);
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url contains control characters");
  if (/\s/.test(input)) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url must not contain whitespace");
  if (input.includes("\\")) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url must not contain backslashes");
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/.exec(input);
  if (!schemeMatch) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url must be an absolute http or https URL");
  const scheme = schemeMatch[1]!.toLowerCase();
  if (scheme !== "http" && scheme !== "https") throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Only http and https URLs are allowed");
  const authority = schemeMatch[2]!;
  if (!authority) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url host is missing");
  if (authority.includes("@")) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url userinfo is not allowed");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url is malformed");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Only http and https URLs are allowed");
  if (url.username || url.password) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url userinfo is not allowed");
  if (url.port !== "") {
    const allowed = url.protocol === "http:" ? "80" : "443";
    if (url.port !== allowed) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Only standard ports 80 (http) and 443 (https) are allowed");
  }
  const rawHostPort = authority;
  let rawHost: string;
  if (rawHostPort.startsWith("[")) {
    const close = rawHostPort.indexOf("]");
    if (close < 0) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Malformed IPv6 host");
    rawHost = rawHostPort.slice(0, close + 1);
    const rest = rawHostPort.slice(close + 1);
    if (rest && !/^:(80|443)$/.test(rest)) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Only standard ports 80 and 443 are allowed");
  } else {
    const colon = rawHostPort.lastIndexOf(":");
    rawHost = colon >= 0 ? rawHostPort.slice(0, colon) : rawHostPort;
    const portText = colon >= 0 ? rawHostPort.slice(colon + 1) : "";
    if (portText && !/^[0-9]{1,5}$/.test(portText)) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Malformed url port");
    if (portText && portText !== (scheme === "http" ? "80" : "443")) {
      throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Only standard ports 80 (http) and 443 (https) are allowed");
    }
  }
  if (!rawHost || rawHost.endsWith(".") || rawHost.includes("%")) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Malformed url host");
  const host = hostForCheck(rawHost);
  if (host.startsWith("[") || rawHost.startsWith("[")) {
    if (isIP(host) !== 6) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Malformed IPv6 address");
  } else if (!rawHost.startsWith("[")) {
    if (NUMERICISH_HOST.test(rawHost) && !CANONICAL_IPV4.test(rawHost)) {
      throw new WebFetchError(400, "E_WEB_FETCH_BLOCKED", "Non-standard IPv4 address forms are not allowed");
    }
    if (isIP(rawHost) === 4 && !CANONICAL_IPV4.test(rawHost)) {
      throw new WebFetchError(400, "E_WEB_FETCH_BLOCKED", "Non-standard IPv4 address forms are not allowed");
    }
    if (isIP(rawHost) === 0) {
      if (rawHost.length > 253) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url host is too long");
      if (!/^[a-zA-Z0-9.-]+$/.test(rawHost) && rawHost.includes("_")) {
        throw new WebFetchError(400, "E_WEB_FETCH_BLOCKED", "Hostnames with underscores are not allowed");
      }
      if (!/^[a-zA-Z0-9.-]+$/.test(rawHost)) throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "url host contains invalid characters");
      if (!rawHost.includes(".")) throw new WebFetchError(400, "E_WEB_FETCH_BLOCKED", "Single-label hostnames are not allowed; use a public fully qualified domain name");
      if (rawHost.split(".").some((label) => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) {
        throw new WebFetchError(400, "E_WEB_FETCH_INVALID_URL", "Malformed url hostname");
      }
    }
  }
  const lowerHost = host.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(lowerHost) || BLOCKED_HOST_SUFFIXES.some((suffix) => lowerHost.endsWith(suffix))) {
    throw new WebFetchError(403, "E_WEB_FETCH_BLOCKED", "Local, internal and metadata hostnames are blocked");
  }
  const ipVersion = isIP(host);
  if (ipVersion !== 0 && !isPublicIpAddress(host)) {
    throw new WebFetchError(403, "E_WEB_FETCH_BLOCKED", "Private, loopback, reserved, multicast and metadata addresses are blocked");
  }
  url.hash = "";
  return url;
}

export async function resolvePublicAddresses(url: URL, lookup: WebFetchLookup = defaultLookup): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const host = hostForCheck(url.hostname);
  const version = isIP(host);
  if (version === 4 || version === 6) {
    if (!isPublicIpAddress(host)) throw new WebFetchError(403, "E_WEB_FETCH_BLOCKED", "Private, loopback, reserved, multicast and metadata addresses are blocked");
    return [{ address: host, family: version }];
  }
  let list: Array<{ address: string; family: number }>;
  try {
    list = await lookup(host);
  } catch {
    throw new WebFetchError(502, "E_WEB_FETCH_DNS_FAILED", "Could not resolve host name", { retryable: true });
  }
  if (!Array.isArray(list) || list.length === 0) throw new WebFetchError(502, "E_WEB_FETCH_DNS_FAILED", "Host name resolved to no addresses", { retryable: true });
  const out: Array<{ address: string; family: 4 | 6 }> = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const address = typeof entry?.address === "string" ? entry.address : "";
    const family = entry?.family === 6 || isIP(address) === 6 ? 6 : 4;
    if (!address || seen.has(address)) continue;
    if (!isPublicIpAddress(address) || (family === 4 ? blocksIpv4(address) : !isPublicIpv6(address))) {
      throw new WebFetchError(403, "E_WEB_FETCH_BLOCKED", "Host resolves to a non-public address (private, loopback, reserved, multicast or metadata)");
    }
    seen.add(address);
    out.push({ address, family });
  }
  if (out.length === 0) throw new WebFetchError(502, "E_WEB_FETCH_DNS_FAILED", "Host name resolved to no usable public addresses", { retryable: true });
  return out;
}

async function defaultLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
}

function headerString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function mapTransportError(err: unknown): WebFetchError {
  if (err instanceof WebFetchError) return err;
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ETIMEDOUT" || code === "EAI_AGAIN") return new WebFetchError(504, "E_WEB_FETCH_TIMEOUT", "Web fetch timed out", { retryable: true });
  return new WebFetchError(502, "E_WEB_FETCH_FAILED", "Failed to fetch remote page", { retryable: true });
}

const defaultTransport: WebFetchTransport = async (req) => {
  const isHttps = req.url.protocol === "https:";
  const mod = isHttps ? https : http;
  const host = hostForCheck(req.url.hostname);
  const port = isHttps ? 443 : 80;
  return await new Promise<WebFetchTransportResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const lookupFn: NonNullable<http.RequestOptions["lookup"]> = ((_hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
      if (options && typeof options === "object" && (options as { all?: boolean }).all) {
        callback(null, [{ address: req.address, family: req.family }]);
      } else {
        callback(null, req.address, req.family);
      }
    }) as NonNullable<http.RequestOptions["lookup"]>;
    let request: http.ClientRequest;
    try {
      request = mod.request(
        {
          protocol: req.url.protocol,
          hostname: host,
          port,
          path: req.url.pathname + req.url.search,
          method: "GET",
          agent: false,
          lookup: lookupFn,
          headers: {
            host: req.url.host,
            "user-agent": "TheFreeOffice-WebFetch/0.1 (+https://thefreeoffice.org)",
            accept: "text/html,application/xhtml+xml,text/plain;q=0.9,text/markdown;q=0.9,application/json;q=0.8,application/xml;q=0.8,*/*;q=0.1",
            "accept-encoding": "gzip, deflate, br",
            connection: "close"
          },
          ...(isHttps && isIP(host) === 0 ? { servername: host } : {})
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(res.headers)) headers[key.toLowerCase()] = headerString(value);
          res.on("error", () => finish(() => reject(new WebFetchError(502, "E_WEB_FETCH_FAILED", "Remote connection error", { retryable: true }))));
          if (status >= 300 && status < 400) {
            // Redirect bodies are not needed; do not download them.
            res.resume();
            res.destroy();
            finish(() => resolve({ status, headers, body: Buffer.alloc(0) }));
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            res.destroy();
            finish(() => resolve({ status, headers, body: Buffer.alloc(0) }));
            return;
          }
          const declared = Number(headers["content-length"] ?? "");
          if (Number.isFinite(declared) && declared > req.maxCompressedBytes) {
            res.destroy();
            finish(() => reject(new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the compressed size limit")));
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on("data", (chunk: Buffer) => {
            if (settled) return;
            total += chunk.length;
            if (total > req.maxCompressedBytes) {
              res.destroy();
              finish(() => reject(new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the compressed size limit")));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => finish(() => resolve({ status, headers, body: Buffer.concat(chunks) })));
          res.on("error", (err) => finish(() => reject(mapTransportError(err))));
          res.on("aborted", () => finish(() => reject(new WebFetchError(502, "E_WEB_FETCH_FAILED", "Remote connection aborted", { retryable: true }))));
        }
      );
    } catch (err) {
      reject(mapTransportError(err));
      return;
    }
    const timer = setTimeout(() => {
      request.destroy();
      finish(() => reject(new WebFetchError(504, "E_WEB_FETCH_TIMEOUT", "Web fetch timed out", { retryable: true })));
    }, req.timeoutMs);
    const cleanup = () => clearTimeout(timer);
    request.once("close", cleanup);
    request.on("error", (err) => {
      cleanup();
      finish(() => reject(mapTransportError(err)));
    });
    request.end();
  });
};

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new WebFetchError(504, "E_WEB_FETCH_TIMEOUT", "Web fetch timed out", { retryable: true })), Math.max(1, timeoutMs));
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type ContentKind = "html" | "text" | "markdown" | "json" | "xml";

function classifyContentType(contentType: string): { kind: ContentKind; mime: string } {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "text/html" || mime === "application/xhtml+xml") return { kind: "html", mime };
  if (mime === "text/plain") return { kind: "text", mime };
  if (mime === "text/markdown" || mime === "text/x-markdown") return { kind: "markdown", mime };
  if (mime === "application/json" || mime === "text/json" || mime === "application/ld+json") return { kind: "json", mime };
  if (mime === "application/xml" || mime === "text/xml" || mime === "application/rss+xml" || mime === "application/atom+xml") return { kind: "xml", mime };
  throw new WebFetchError(415, "E_WEB_FETCH_UNSUPPORTED_CONTENT", `Unsupported content type: ${mime || "(missing)"}`, { details: { contentType: mime || null } });
}

function decodeText(body: Buffer, contentType: string): string {
  const charsetMatch = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.trim().toLowerCase();
  if (charset && charset !== "utf-8" && charset !== "utf8" && charset !== "us-ascii" && charset !== "ascii") {
    try {
      return new TextDecoder(charset, { fatal: false }).decode(body);
    } catch {
      /* fall back to UTF-8 */
    }
  }
  let text = body.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

function decompressBody(body: Buffer, encoding: string, maxCompressedBytes: number, maxBodyBytes: number): Buffer {
  if (body.length > maxCompressedBytes) throw new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the compressed size limit");
  const enc = encoding.trim().toLowerCase();
  if (!enc || enc === "identity") return body;
  let out: Buffer;
  try {
    if (enc === "gzip" || enc === "x-gzip") out = gunzipSync(body, { maxOutputLength: maxBodyBytes } as never);
    else if (enc === "deflate") {
      try {
        out = inflateSync(body, { maxOutputLength: maxBodyBytes } as never);
      } catch (err) {
        if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw err;
        out = inflateRawSync(body, { maxOutputLength: maxBodyBytes } as never);
      }
    } else if (enc === "br") out = brotliDecompressSync(body, { maxOutputLength: maxBodyBytes } as never);
    else throw new WebFetchError(415, "E_WEB_FETCH_UNSUPPORTED_CONTENT", `Unsupported content-encoding: ${enc}`);
  } catch (err) {
    if (err instanceof WebFetchError) throw err;
    if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || /larger than|too large/i.test(String((err as Error).message ?? ""))) {
      throw new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the decompressed size limit");
    }
    throw new WebFetchError(502, "E_WEB_FETCH_INVALID_CONTENT", "Remote response could not be decompressed");
  }
  if (out.length > maxBodyBytes) throw new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the decompressed size limit");
  return out;
}

function truncateWithMarker(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const marker = "\n...[truncated]";
  if (maxChars <= marker.length) return { text: text.slice(0, Math.max(0, maxChars)), truncated: true };
  return { text: text.slice(0, maxChars - marker.length) + marker, truncated: true };
}

/** Fetch and extract one public web page. Never sends cookies, auth or proxy credentials. */
export async function fetchWebPage(input: unknown, opts: WebFetchOptions = {}): Promise<WebFetchResult> {
  const maxUrlChars = opts.maxUrlChars ?? WEB_FETCH_MAX_URL_CHARS;
  const maxChars = Math.max(1, Math.min(WEB_FETCH_MAX_CHARS, opts.maxChars ?? WEB_FETCH_DEFAULT_MAX_CHARS));
  const timeoutMs = Math.max(10, Math.min(WEB_FETCH_MAX_TIMEOUT_MS, opts.timeoutMs ?? WEB_FETCH_DEFAULT_TIMEOUT_MS));
  const maxCompressedBytes = opts.maxCompressedBytes ?? WEB_FETCH_MAX_COMPRESSED_BYTES;
  const maxBodyBytes = opts.maxBodyBytes ?? WEB_FETCH_MAX_BODY_BYTES;
  const maxRedirects = Math.max(0, Math.min(5, opts.maxRedirects ?? WEB_FETCH_MAX_REDIRECTS));
  const lookup = opts.lookup ?? defaultLookup;
  const transport = opts.transport ?? defaultTransport;
  const initial = validatePublicUrl(input, { maxUrlChars });
  let current = initial;
  let redirects = 0;
  const deadline = Date.now() + timeoutMs;
  const seen = new Set<string>();
  while (true) {
    const key = current.href;
    if (seen.has(key)) throw new WebFetchError(502, "E_WEB_FETCH_REDIRECT_LOOP", "Redirect loop detected");
    seen.add(key);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new WebFetchError(504, "E_WEB_FETCH_TIMEOUT", "Web fetch timed out", { retryable: true });
    const addresses = await withTimeout(resolvePublicAddresses(current, lookup), remaining);
    const chosen = addresses[0]!;
    let result: WebFetchTransportResult;
    try {
      result = await withTimeout(
        transport({ url: current, address: chosen.address, family: chosen.family, timeoutMs: remaining, maxCompressedBytes }),
        remaining
      );
    } catch (err) {
      if (err instanceof WebFetchError) throw err;
      throw mapTransportError(err);
    }
    if (result.body.length > maxCompressedBytes) throw new WebFetchError(413, "E_WEB_FETCH_TOO_LARGE", "Remote response exceeds the compressed size limit");
    if (result.status >= 300 && result.status < 400) {
      const location = result.headers.location ?? result.headers.Location ?? "";
      if (!location) throw new WebFetchError(502, "E_WEB_FETCH_REDIRECT_INVALID", "Redirect response is missing a Location header");
      if (redirects >= maxRedirects) throw new WebFetchError(502, "E_WEB_FETCH_TOO_MANY_REDIRECTS", `Too many redirects (max ${maxRedirects})`);
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new WebFetchError(502, "E_WEB_FETCH_REDIRECT_INVALID", "Redirect Location is not a valid URL");
      }
      if (current.protocol === "https:" && next.protocol !== "https:") {
        throw new WebFetchError(403, "E_WEB_FETCH_DOWNGRADE", "HTTPS to HTTP redirect downgrade is blocked");
      }
      current = validatePublicUrl(next.href, { maxUrlChars });
      redirects += 1;
      continue;
    }
    if (result.status < 200 || result.status >= 300) {
      throw new WebFetchError(502, "E_WEB_FETCH_HTTP_ERROR", `Remote server returned HTTP ${result.status}`, {
        retryable: result.status === 429 || result.status >= 500,
        details: { upstreamStatus: result.status }
      });
    }
    const contentTypeHeader = result.headers["content-type"] ?? "";
    const { kind, mime } = classifyContentType(contentTypeHeader);
    const decoded = decompressBody(result.body, result.headers["content-encoding"] ?? "", maxCompressedBytes, maxBodyBytes);
    const text = decodeText(decoded, contentTypeHeader);
    if (kind === "html") {
      const extracted = extractHtml(text, maxChars);
      const base = {
        url: initial.href,
        finalUrl: current.href,
        status: result.status,
        contentType: mime,
        ...(extracted.title ? { title: extracted.title } : {}),
        ...(extracted.description ? { description: extracted.description } : {}),
        content: extracted.markdown,
        format: "markdown" as const,
        truncated: extracted.truncated
      };
      return { ...base, length: extracted.markdown.length };
    }
    const truncated = truncateWithMarker(text, maxChars);
    return {
      url: initial.href,
      finalUrl: current.href,
      status: result.status,
      contentType: mime,
      content: truncated.text,
      format: kind === "markdown" ? "text" : kind,
      truncated: truncated.truncated,
      length: truncated.text.length
    };
  }
}
