/**
 * TheFreeOffice server HTTP application: direct-access WebDAV, independent accounts,
 * dual sessions (top-level Cookie+CSRF / Nextcloud iframe ticket->memory Bearer),
 * View API v0 WSS, connectors/WOPI hooks, audit, CSP and security headers.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHmac, randomBytes, randomUUID, timingSafeEqual, createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import {
  can,
  exportDocument,
  exportOfficeFile,
  importDocumentFile,
  isOfficeFormat,
  isReadOnly,
  plainText,
  TfoError,
  type DocKind,
  type ExportFormat,
  type Permission
} from "@tfo/core";
import { AuthStore, type AuthContext, type Session } from "./auth.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig, type ServerConfig } from "./config.ts";
import { LockManager } from "./locks.ts";
import { DocumentStore } from "./store.ts";
import {
  clearCookie,
  constantTimeEqual,
  escapeXml,
  LoginBackoff,
  normalizeIp,
  originOf,
  parseCookies,
  randomToken,
  RateLimiter,
  readBody,
  readJson,
  sanitizeFilename,
  sendJson,
  sendText,
  setCookie,
  sha256Hex
} from "./utils.ts";
import { WebDavHandler, FileStore, type DavUser } from "./webdav.ts";
import { ViewHub, ViewSessionManager, minPermission } from "./view-ws.ts";

export interface TfoApp {
  config: ServerConfig;
  auth: AuthStore;
  store: DocumentStore;
  files: FileStore;
  locks: LockManager;
  audit: AuditLog;
  manager: ViewSessionManager;
  viewHub: ViewHub;
  server: Server;
  listen: (port?: number, host?: string) => Promise<{ url: string; port: number }>;
  close: () => Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".map": "application/json"
};

function publicUser(u: { id: string; username: string; displayName: string; role: string; createdAt: number }) {
  return { id: u.id, username: u.username, displayName: u.displayName, role: u.role, createdAt: u.createdAt };
}

function statusForError(err: unknown): number {
  const e = err as { status?: number; code?: string };
  if (e.status) return e.status;
  const map: Record<string, number> = {
    E_FORBIDDEN: 403,
    E_DOC_NOT_FOUND: 404,
    E_TARGET_NOT_FOUND: 404,
    E_INVALID_PAYLOAD: 400,
    E_INVALID_MESSAGE: 400,
    E_INVALID_JSON: 400,
    E_INVALID_USERNAME: 400,
    E_WEAK_PASSWORD: 400,
    E_USER_EXISTS: 409,
    E_CONFLICT: 409,
    E_LOCKED: 423,
    E_QUOTA: 507,
    E_PAYLOAD_TOO_LARGE: 413,
    E_RATE_LIMITED: 429,
    E_ORIGIN: 403,
    E_TICKET_INVALID: 401,
    E_INVALID_XML: 400,
    E_INVALID_ARCHIVE: 400,
    E_IMPORT_FAILED: 400,
    E_IMPORT_UNSUPPORTED: 415,
    E_IMPORT_TOO_LARGE: 413,
    E_UNSUPPORTED_COMPRESSION: 415,
    E_FORMAT_MISMATCH: 400
  };
  return map[e.code ?? ""] ?? 500;
}

function errorBody(err: unknown) {
  const e = err as { code?: string; message?: string; retryable?: boolean };
  return { code: e.code ?? "E_INTERNAL", message: e.message ?? "Internal error", retryable: Boolean(e.retryable) };
}

function tfo(status: number, code: string, message: string): TfoError & { status: number } {
  return Object.assign(new TfoError(code, message, status === 429), { status });
}

/** Tiny valid PDF for direct export (ASCII fallback; real LO export comes from LOK). */
function makeSimplePdf(text: string): Buffer {
  const lines = text.replace(/[^\x20-\x7e\n]/g, "?").split("\n").slice(0, 200);
  const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  let stream = "BT /F1 11 Tf 50 780 Td 14 TL\n";
  for (const line of lines) stream += `(${escape(line.slice(0, 110))}) Tj T*\n`;
  stream += "ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

export function createApp(config: ServerConfig = loadConfig()): TfoApp {
  mkdirSync(config.dataDir, { recursive: true });
  const auth = new AuthStore(config.dataDir, {
    sessionTtlMs: config.sessionTtlMs,
    bearerTtlMs: config.embedBearerTtlMs,
    ticketTtlMs: config.ticketTtlMs,
    wsTtlMs: config.wsTicketTtlMs
  });
  const store = new DocumentStore(config.dataDir);
  const files = new FileStore(config.dataDir, config.quotaBytes);
  const locks = new LockManager();
  const audit = new AuditLog(config.dataDir);
  const manager = new ViewSessionManager(store, auth, audit);
  const loginBackoff = new LoginBackoff();
  const limiters = {
    login: new RateLimiter(20, 60_000),
    ticket: new RateLimiter(120, 60_000),
    upload: new RateLimiter(60, 60_000),
    export: new RateLimiter(60, 60_000),
    register: new RateLimiter(10, 60_000)
  };

  function isOriginAllowed(origin: string, req?: IncomingMessage): boolean {
    if (!origin) return false;
    const o = originOf(origin);
    if (!o) return false;
    const allowed = new Set<string>();
    const pub = originOf(config.publicUrl);
    if (pub) allowed.add(pub);
    if (req?.headers.host) {
      const p = originOf(`http://${String(req.headers.host)}`);
      const s = originOf(`https://${String(req.headers.host)}`);
      if (p) allowed.add(p);
      if (s) allowed.add(s);
    }
    for (const c of auth.listConnectorOrigins()) allowed.add(c);
    return allowed.has(o);
  }

  const viewHub = new ViewHub(manager, auth, store, { isOriginAllowed });

  function applySecurityHeaders(res: ServerResponse): void {
    const ancestors = auth.listConnectorOrigins();
    res.setHeader("Content-Security-Policy", [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self' ws: wss:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      `frame-ancestors ${ancestors.length > 0 ? ancestors.join(" ") : "'none'"}`,
      "frame-src 'self'"
    ].join("; "));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (config.publicUrl.startsWith("https://")) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  function cookieAuth(req: IncomingMessage, requireCsrf: boolean): { user: AuthContext["user"]; session: Session } | null {
    const cookies = parseCookies(req);
    const sid = cookies["tfo_session"];
    if (!sid) return null;
    const session = auth.getSession(sid);
    if (!session) return null;
    const user = auth.findUserById(session.userId);
    if (!user) return null;
    const mutating = !["GET", "HEAD", "OPTIONS"].includes((req.method ?? "GET").toUpperCase());
    if (requireCsrf && mutating) {
      const csrf = String(req.headers["x-csrf-token"] ?? "");
      if (!csrf || !constantTimeEqual(csrf, session.csrf)) throw tfo(403, "E_CSRF", "CSRF token missing or invalid");
    }
    return { user, session };
  }

  function authenticateTop(req: IncomingMessage, opts: { csrf?: boolean } = {}): AuthContext | null {
    const ah = String(req.headers.authorization ?? "");
    if (ah.startsWith("Bearer ")) {
      const token = ah.slice(7).trim();
      if (!token.startsWith("tfo_pat_")) return null;
      const pat = auth.verifyPat(token);
      if (!pat) throw tfo(401, "E_UNAUTHORIZED", "Invalid or expired token");
      return { kind: "pat", user: pat.user, pat: pat.pat };
    }
    const c = cookieAuth(req, opts.csrf ?? true);
    if (!c) return null;
    return { kind: "cookie", user: c.user, session: c.session };
  }

  function requireTop(req: IncomingMessage, opts: { csrf?: boolean } = {}): AuthContext {
    const ctx = authenticateTop(req, opts);
    if (!ctx) throw tfo(401, "E_UNAUTHORIZED", "Authentication required");
    return ctx;
  }

  function requireEmbedBearer(req: IncomingMessage) {
    const ah = String(req.headers.authorization ?? "");
    if (!ah.startsWith("Bearer ") || parseCookies(req)["tfo_session"]) {
      // Embedded endpoints only accept Bearer; a top-level cookie is never mixed in.
    }
    if (!ah.startsWith("Bearer ")) throw tfo(401, "E_BEARER_REQUIRED", "Embedded endpoint requires in-memory bearer token");
    const token = ah.slice(7).trim();
    const b = auth.verifyEmbedBearer(token);
    if (!b) throw tfo(401, "E_BEARER_INVALID", "Bearer token invalid or expired");
    return { ...b, token };
  }

  async function davAuthenticate(req: IncomingMessage): Promise<DavUser | null> {
    const ah = String(req.headers.authorization ?? "");
    if (ah.startsWith("Bearer ")) {
      const pat = auth.verifyPat(ah.slice(7).trim());
      if (!pat) return null;
      return { userId: pat.user.id, username: pat.user.username, isAdmin: pat.user.role === "admin" };
    }
    if (ah.startsWith("Basic ")) {
      let decoded: string;
      try {
        decoded = Buffer.from(ah.slice(6), "base64").toString("utf8");
      } catch {
        return null;
      }
      const idx = decoded.indexOf(":");
      if (idx < 0) return null;
      const username = decoded.slice(0, idx);
      const password = decoded.slice(idx + 1);
      if (password.startsWith("tfo_pat_")) {
        const pat = auth.verifyPat(password);
        if (!pat) return null;
        return { userId: pat.user.id, username: pat.user.username, isAdmin: pat.user.role === "admin" };
      }
      const user = await auth.verifyLogin(username, password);
      if (!user) return null;
      return { userId: user.id, username: user.username, isAdmin: user.role === "admin" };
    }
    return null;
  }

  function applySessionCookie(res: ServerResponse, session: Session): void {
    setCookie(res, "tfo_session", session.id, {
      maxAge: session.expiresAt - Date.now(),
      httpOnly: true,
      sameSite: "Lax",
      secure: config.cookieSecure,
      path: "/"
    });
  }

  async function handleAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/auth/")) return false;
    const ip = normalizeIp(req, config.trustedProxies);
    const ua = String(req.headers["user-agent"] ?? "").slice(0, 200);
    if (path === "/api/auth/register" && req.method === "POST") {
      if (!limiters.register.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many registrations, try later");
      const body = await readJson<{ username?: string; password?: string; displayName?: string }>(req);
      const role = auth.countUsers() === 0 ? "admin" : "user";
      const user = await auth.createUser(String(body.username ?? ""), String(body.password ?? ""), body.displayName ? String(body.displayName) : undefined, role);
      const session = auth.createSession(user.id, ip, ua);
      applySessionCookie(res, session);
      audit.append({ action: "auth.register", actor: user.id, outcome: "allow", ip });
      sendJson(res, 201, { user: publicUser(user), csrfToken: session.csrf });
      return true;
    }
    if (path === "/api/auth/login" && req.method === "POST") {
      if (!limiters.login.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many login attempts");
      const body = await readJson<{ username?: string; password?: string }>(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");
      const key = `${ip}:${username.toLowerCase()}`;
      const blocked = loginBackoff.isBlocked(key);
      if (blocked > 0) throw tfo(429, "E_LOGIN_BACKOFF", `Try again in ${Math.ceil(blocked / 1000)}s`);
      const user = await auth.verifyLogin(username, password);
      if (!user) {
        loginBackoff.fail(key);
        audit.append({ action: "auth.login", actor: username, outcome: "deny", reason: "invalid_credentials", ip });
        throw tfo(401, "E_INVALID_CREDENTIALS", "Invalid username or password");
      }
      loginBackoff.ok(key);
      const session = auth.createSession(user.id, ip, ua);
      applySessionCookie(res, session);
      audit.append({ action: "auth.login", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { user: publicUser(user), csrfToken: session.csrf });
      return true;
    }
    if (path === "/api/auth/logout" && req.method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      if (ctx.session) auth.revokeSession(ctx.user.id, ctx.session.id);
      manager.closeUserConnections(ctx.user.id);
      clearCookie(res, "tfo_session", "/");
      audit.append({ action: "auth.logout", actor: ctx.user.id, outcome: "info", ip });
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (path === "/api/auth/me" && req.method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      sendJson(res, 200, {
        user: publicUser(ctx.user),
        csrfToken: ctx.session?.csrf ?? null,
        auth_kind: ctx.kind
      });
      return true;
    }
    if (path === "/api/auth/sessions" && req.method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      const sessions = auth.listSessions(ctx.user.id).map((s) => ({
        id: s.id === ctx.session?.id ? "current" : s.id,
        current: s.id === ctx.session?.id,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        ip: s.ip,
        userAgent: s.userAgent
      }));
      sendJson(res, 200, { sessions });
      return true;
    }
    const sessMatch = /^\/api\/auth\/sessions\/([^/]+)$/.exec(path);
    if (sessMatch && req.method === "DELETE") {
      const ctx = requireTop(req, { csrf: true });
      const targetId = decodeURIComponent(sessMatch[1]!);
      const sid = targetId === "current" ? ctx.session?.id ?? "" : targetId;
      const ok = auth.revokeSession(ctx.user.id, sid);
      if (ok) manager.closeUserConnections(ctx.user.id);
      audit.append({ action: "auth.session.revoke", actor: ctx.user.id, target: sid, outcome: ok ? "allow" : "deny" });
      sendJson(res, 200, { ok });
      return true;
    }
    if (path === "/api/auth/password" && req.method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      const body = await readJson<{ currentPassword?: string; newPassword?: string }>(req);
      const user = await auth.verifyLogin(ctx.user.username, String(body.currentPassword ?? ""));
      if (!user) throw tfo(403, "E_INVALID_CREDENTIALS", "Current password is incorrect");
      await auth.changePassword(user.id, String(body.newPassword ?? ""));
      auth.rotateUserSessions(user.id);
      clearCookie(res, "tfo_session", "/");
      manager.closeUserConnections(user.id);
      audit.append({ action: "auth.password.change", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { ok: true, relogin: true });
      return true;
    }
    if (path === "/api/auth/tokens" && req.method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      if (ctx.kind !== "cookie") throw tfo(403, "E_COOKIE_REQUIRED", "Manage tokens from a signed-in browser session");
      sendJson(res, 200, { tokens: auth.listPats(ctx.user.id) });
      return true;
    }
    if (path === "/api/auth/tokens" && req.method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      if (ctx.kind !== "cookie") throw tfo(403, "E_COOKIE_REQUIRED", "Manage tokens from a signed-in browser session");
      const body = await readJson<{ label?: string; scopes?: string[]; expiresAt?: number }>(req);
      const { token, record } = auth.createPat(ctx.user.id, String(body.label ?? "token"), Array.isArray(body.scopes) ? body.scopes.map(String) : ["webdav", "api"], body.expiresAt);
      audit.append({ action: "token.create", actor: ctx.user.id, target: record.id, outcome: "allow" });
      const { hash: _h, ...safe } = record;
      sendJson(res, 201, { token, record: safe });
      return true;
    }
    const tokMatch = /^\/api\/auth\/tokens\/([^/]+)$/.exec(path);
    if (tokMatch && req.method === "DELETE") {
      const ctx = requireTop(req, { csrf: true });
      if (ctx.kind !== "cookie") throw tfo(403, "E_COOKIE_REQUIRED", "Manage tokens from a signed-in browser session");
      const ok = auth.revokePat(ctx.user.id, decodeURIComponent(tokMatch[1]!));
      audit.append({ action: "token.revoke", actor: ctx.user.id, target: tokMatch[1], outcome: ok ? "allow" : "deny" });
      sendJson(res, 200, { ok });
      return true;
    }
    if (path === "/api/auth/oidc/start" && req.method === "GET") {
      if (!config.oidc) throw tfo(404, "E_OIDC_DISABLED", "OIDC is not configured");
      const discoveryUrl = `${config.oidc.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
      const disc = (await fetch(discoveryUrl).then((r) => r.json())) as { authorization_endpoint?: string };
      if (!disc.authorization_endpoint) throw tfo(502, "E_OIDC_DISCOVERY", "OIDC discovery failed");
      const state = randomToken(24);
      const nonce = randomToken(24);
      const verifier = randomToken(48);
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      auth.putOidcState(state, verifier, nonce);
      const authUrl = new URL(disc.authorization_endpoint);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", config.oidc.clientId);
      authUrl.searchParams.set("redirect_uri", config.oidc.redirectUri);
      authUrl.searchParams.set("scope", "openid profile email");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("nonce", nonce);
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      res.writeHead(302, { location: authUrl.toString() });
      res.end();
      return true;
    }
    if (path === "/api/auth/oidc/callback" && req.method === "GET") {
      if (!config.oidc) throw tfo(404, "E_OIDC_DISABLED", "OIDC is not configured");
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      const st = auth.getOidcState(state);
      if (!st || !code) throw tfo(400, "E_OIDC_STATE", "Invalid OIDC state or code");
      const issuer = config.oidc.issuer.replace(/\/+$/, "");
      const disc = (await fetch(`${issuer}/.well-known/openid-configuration`).then((r) => r.json())) as { token_endpoint?: string; jwks_uri?: string; issuer?: string };
      if (!disc.token_endpoint) throw tfo(502, "E_OIDC_DISCOVERY", "OIDC discovery failed");
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.oidc.redirectUri,
        client_id: config.oidc.clientId,
        code_verifier: st.verifier
      });
      if (config.oidc.clientSecret) form.set("client_secret", config.oidc.clientSecret);
      const tokenRes = await fetch(disc.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
      if (!tokenRes.ok) throw tfo(401, "E_OIDC_TOKEN", "OIDC token exchange failed");
      const tokens = (await tokenRes.json()) as { id_token?: string };
      if (!tokens.id_token) throw tfo(401, "E_OIDC_TOKEN", "No id_token returned");
      const claims = await verifyOidcIdToken(tokens.id_token, disc.jwks_uri, issuer, config.oidc.clientId, st.nonce);
      const user = await auth.findOrCreateOidcUser(claims.sub, claims.preferred_username ?? claims.email ?? claims.sub, claims.email);
      const session = auth.createSession(user.id, ip, ua);
      applySessionCookie(res, session);
      audit.append({ action: "auth.oidc.login", actor: user.id, outcome: "allow", ip });
      res.writeHead(302, { location: "/" });
      res.end();
      return true;
    }
    return false;
  }

  async function handleDocs(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/docs")) return false;
    const ip = normalizeIp(req, config.trustedProxies);
    if (path === "/api/docs" && req.method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      const docs = store.listForUser(ctx.user.id, ctx.user.role === "admin").map((rec) => ({
        ...rec.meta,
        permission: rec.meta.ownerId === ctx.user.id ? "owner" : rec.shares[ctx.user.id] ?? "owner",
        shared: Object.keys(rec.shares).length
      }));
      sendJson(res, 200, { docs });
      return true;
    }
    if (path === "/api/docs" && req.method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      const body = await readJson<{ title?: string; kind?: string }>(req);
      const kind = String(body.kind ?? "writer") as DocKind;
      if (!["writer", "calc", "impress", "pdf"].includes(kind)) throw tfo(400, "E_INVALID_PAYLOAD", "Invalid document kind");
      const rec = store.create(ctx.user.id, String(body.title ?? "Untitled").slice(0, 200), kind);
      audit.append({ action: "doc.create", actor: ctx.user.id, target: rec.meta.id, outcome: "allow", ip });
      sendJson(res, 201, { doc: { ...rec.meta, permission: "owner" }, snapshot: rec.snapshots[0] });
      return true;
    }
    if (path === "/api/docs/import" && req.method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      const filename = sanitizeFilename(String(url.searchParams.get("filename") ?? req.headers["x-tfo-filename"] ?? "document.txt"));
      const raw = await readBody(req, 64 * 1024 * 1024);
      const doc = await importDocumentFile(filename, new Uint8Array(raw));
      const titleOverride = (url.searchParams.get("title") ?? "").trim();
      const title = (titleOverride || doc.title || filename.replace(/\.[^.]+$/, "") || "Untitled").slice(0, 200);
      const rec = store.create(ctx.user.id, title, doc.kind, doc);
      audit.append({ action: "doc.import", actor: ctx.user.id, target: rec.meta.id, outcome: "allow", ip, metadata: { filename, kind: doc.kind } });
      sendJson(res, 201, { doc: { ...rec.meta, permission: "owner" }, snapshot: rec.snapshots[0] });
      return true;
    }
    const m = /^\/api\/docs\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (!m) return false;
    const docId = decodeURIComponent(m[1]!);
    const rest = m[2] ?? "";
    const ctx = requireTop(req, { csrf: true });
    const isAdmin = ctx.user.role === "admin";
    const permission = store.permissionFor(docId, ctx.user.id, isAdmin);
    if (!permission) throw tfo(403, "E_FORBIDDEN", "No access to document");
    const rec = store.require(docId);

    if (rest === "" && req.method === "GET") {
      const snap = store.snapshotAt(docId, rec.meta.rev) ?? [...rec.snapshots].sort((a, b) => b.rev - a.rev)[0];
      sendJson(res, 200, { meta: rec.meta, permission, snapshot: snap });
      return true;
    }
    if (rest === "" && req.method === "DELETE") {
      if (!can(permission, "delete")) throw tfo(403, "E_FORBIDDEN", "Only owner may delete");
      store.delete(docId, ctx.user.id);
      manager.closeDoc(docId);
      auth.revokeEmbedBearersForDoc(docId);
      audit.append({ action: "doc.delete", actor: ctx.user.id, target: docId, outcome: "allow", ip });
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (rest === "snapshot" && req.method === "GET") {
      const revParam = url.searchParams.get("rev");
      const snap = revParam !== null ? store.snapshotAt(docId, Number(revParam)) : store.snapshotAt(docId, rec.meta.rev);
      if (!snap) throw tfo(404, "E_NOT_FOUND", "Snapshot not found");
      sendJson(res, 200, { snapshot: snap });
      return true;
    }
    if (rest === "history" && req.method === "GET") {
      sendJson(res, 200, { history: store.history(docId), current_rev: rec.meta.rev });
      return true;
    }
    const histMatch = /^history\/(\d+)$/.exec(rest);
    if (histMatch && req.method === "GET") {
      const snap = store.snapshotAt(docId, Number(histMatch[1]!));
      if (!snap) throw tfo(404, "E_NOT_FOUND", "Snapshot not found or pruned");
      sendJson(res, 200, { snapshot: snap });
      return true;
    }
    if (rest === "share" && req.method === "POST") {
      if (!can(permission, "share")) throw tfo(403, "E_FORBIDDEN", "Only owner may share");
      const body = await readJson<{ username?: string; permission?: string }>(req);
      const target = auth.findUserByName(String(body.username ?? ""));
      if (!target) throw tfo(404, "E_USER_NOT_FOUND", "Target user not found");
      const p = String(body.permission ?? "viewer");
      if (!["editor", "viewer"].includes(p)) throw tfo(400, "E_INVALID_PAYLOAD", "permission must be editor or viewer");
      if (target.id === rec.meta.ownerId) throw tfo(400, "E_INVALID_PAYLOAD", "Owner already has full access");
      store.share(docId, ctx.user.id, target.id, p as Permission);
      manager.notifyPermission(docId, target.id, p as Permission);
      audit.append({ action: "doc.share", actor: ctx.user.id, target: docId, outcome: "allow", metadata: { target_user: target.id, permission: p } });
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (rest === "view-ticket" && req.method === "POST") {
      const rate = limiters.ticket.check(ctx.user.id);
      if (!rate.allowed) throw tfo(429, "E_RATE_LIMITED", "Too many ticket requests");
      const origin = String(req.headers.origin ?? config.publicUrl);
      if (!isOriginAllowed(origin, req)) throw tfo(403, "E_ORIGIN", "Origin not allowed");
      const ticket = auth.issueWsTicket({ userId: ctx.user.id, docId, permission, origin });
      audit.append({ action: "ticket.issue", actor: ctx.user.id, target: docId, outcome: "allow", correlation_id: sha256Hex(ticket.ticket).slice(0, 8) });
      sendJson(res, 200, { ...ticket, subprotocol: "tfo-view.v0" });
      return true;
    }
    if (rest === "save" && req.method === "POST") {
      if (!can(permission, "save")) throw tfo(403, "E_FORBIDDEN", "Read-only permission");
      const result = manager.save(docId, ctx.user.id);
      sendJson(res, 200, result);
      return true;
    }
    if (rest === "export" && req.method === "GET") {
      if (!limiters.export.check(ctx.user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many exports");
      const format = (url.searchParams.get("format") ?? "txt").toLowerCase();
      const snap = store.snapshotAt(docId, rec.meta.rev) ?? [...rec.snapshots].sort((a, b) => b.rev - a.rev)[0]!;
      const base = sanitizeFilename(snap.data.title || docId);
      if (format === "pdf") {
        const pdf = makeSimplePdf(plainText(snap.data));
        res.writeHead(200, { "content-type": "application/pdf", "content-length": pdf.length, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(base)}.pdf`, "cache-control": "no-store" });
        res.end(pdf);
      } else if (isOfficeFormat(format)) {
        const file = exportOfficeFile(snap.data, format);
        const body = Buffer.from(file.bytes);
        res.writeHead(200, { "content-type": file.mime, "content-length": body.length, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`, "cache-control": "no-store" });
        res.end(body);
      } else if (format === "txt" || format === "md" || format === "html" || format === "csv") {
        const exported = exportDocument(snap.data, format as ExportFormat, url.searchParams.get("locale") ?? "en");
        const body = Buffer.from(exported.content, "utf8");
        res.writeHead(200, { "content-type": exported.mime, "content-length": body.length, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(sanitizeFilename(exported.filename))}`, "cache-control": "no-store" });
        res.end(body);
      } else {
        throw tfo(400, "E_INVALID_PAYLOAD", `Unsupported export format: ${format}`);
      }
      audit.append({ action: "doc.export", actor: ctx.user.id, target: docId, outcome: "allow", metadata: { format } });
      return true;
    }
    throw tfo(404, "E_NOT_FOUND", "Unknown document endpoint");
  }

  async function handleEmbed(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/embed/")) return false;
    if (path === "/api/embed/exchange" && req.method === "POST") {
      const body = await readJson<{ ticket?: string }>(req);
      if (parseCookies(req)["tfo_session"]) throw tfo(400, "E_COOKIE_NOT_ACCEPTED", "Embedded ticket exchange must not use top-level cookies");
      const ticket = String(body.ticket ?? "");
      const r = limiters.ticket.check(`embed:${normalizeIp(req, config.trustedProxies)}`);
      if (!r.allowed) throw tfo(429, "E_RATE_LIMITED", "Too many ticket exchanges");
      const exchanged = auth.exchangeEmbedTicket(ticket);
      if (!exchanged) throw tfo(401, "E_TICKET_INVALID", "Ticket invalid, expired or already consumed");
      const user = auth.findUserById(exchanged.userId)!;
      audit.append({ action: "embed.ticket.exchange", actor: user.id, target: exchanged.docId, outcome: "allow", correlation_id: exchanged.connectorId });
      sendJson(res, 200, {
        token: exchanged.token,
        expiresAt: exchanged.expiresAt,
        docId: exchanged.docId,
        permission: exchanged.permission,
        user: publicUser(user)
      });
      return true;
    }
    const bearer = requireEmbedBearer(req);
    if (path === "/api/embed/refresh" && req.method === "POST") {
      const r = auth.refreshEmbedBearer(bearer.token);
      if (!r) throw tfo(401, "E_BEARER_INVALID", "Bearer token invalid");
      sendJson(res, 200, { expiresAt: r.expiresAt });
      return true;
    }
    if (path === "/api/embed/me" && req.method === "GET") {
      sendJson(res, 200, {
        user: publicUser(bearer.user),
        docId: bearer.docId,
        permission: bearer.permission,
        expiresAt: bearer.expiresAt
      });
      return true;
    }
    if (path === "/api/embed/doc" && req.method === "GET") {
      const rec = store.require(bearer.docId);
      const snap = store.snapshotAt(bearer.docId, rec.meta.rev) ?? [...rec.snapshots].sort((a, b) => b.rev - a.rev)[0];
      sendJson(res, 200, { meta: rec.meta, permission: bearer.permission, snapshot: snap, readonly: isReadOnly(bearer.permission) });
      return true;
    }
    if (path === "/api/embed/ws-ticket" && req.method === "POST") {
      const origin = String(req.headers.origin ?? "");
      if (!origin || !isOriginAllowed(origin, req)) throw tfo(403, "E_ORIGIN", "Origin not allowed");
      const ticket = auth.issueWsTicket({ userId: bearer.user.id, docId: bearer.docId, permission: bearer.permission, origin });
      sendJson(res, 200, { ...ticket, subprotocol: "tfo-view.v0" });
      return true;
    }
    if (path === "/api/embed/renew-bearer" && req.method === "POST") {
      // New bearer only from fresh one-time ticket; no long-lived refresh tokens in iframe.
      throw tfo(401, "E_REOPEN_REQUIRED", "Reopen this document from Nextcloud to get a new ticket");
    }
    throw tfo(404, "E_NOT_FOUND", "Unknown embed endpoint");
  }

  async function handleConnectors(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/connectors")) return false;
    if (path === "/api/connectors" && req.method === "POST") {
      const adminSecret = String(req.headers["x-tfo-admin-secret"] ?? "");
      let ok = Boolean(adminSecret && constantTimeEqual(adminSecret, config.connectorSecret));
      if (!ok) {
        const ctx = requireTop(req, { csrf: true });
        if (ctx.user.role !== "admin") throw tfo(403, "E_FORBIDDEN", "Admin required");
        ok = true;
      }
      const body = await readJson<{ instanceUuid?: string; secret?: string; origins?: string[] }>(req);
      const secret = String(body.secret ?? randomToken(32));
      const origins = Array.isArray(body.origins) ? body.origins.map(String) : [];
      if (!body.instanceUuid || origins.length === 0) throw tfo(400, "E_INVALID_PAYLOAD", "instanceUuid and origins required");
      const rec = auth.registerConnector(String(body.instanceUuid), secret, origins);
      audit.append({ action: "connector.register", actor: "admin", target: rec.instanceUuid, outcome: "allow" });
      sendJson(res, 201, { connector: { instanceUuid: rec.instanceUuid, origins: rec.origins, createdAt: rec.createdAt }, ...(body.secret ? {} : { secret }) });
      return true;
    }
    const m = /^\/api\/connectors\/([^/]+)\/embed-ticket$/.exec(path);
    if (m && req.method === "POST") {
      const instanceUuid = decodeURIComponent(m[1]!);
      const raw = (await readBody(req, 1024 * 1024)).toString("utf8");
      const timestamp = String(req.headers["x-tfo-timestamp"] ?? "");
      const signature = String(req.headers["x-tfo-signature"] ?? "");
      const connector = auth.verifyConnectorSignature(instanceUuid, timestamp, signature, raw);
      if (!connector) throw tfo(401, "E_CONNECTOR_SIGNATURE", "Connector authentication failed");
      let body: { nextcloudUid?: string; displayName?: string; email?: string; docId?: string; title?: string; kind?: string; permission?: string };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        throw tfo(400, "E_INVALID_JSON", "Invalid JSON");
      }
      if (!body.nextcloudUid) throw tfo(400, "E_INVALID_PAYLOAD", "nextcloudUid required");
      const linked = auth.linkNextcloudUser(connector.instanceUuid, body.nextcloudUid, body.displayName, body.email);
      let docId = body.docId;
      if (!docId) {
        const kind = (body.kind ?? "writer") as DocKind;
        if (!["writer", "calc", "impress", "pdf"].includes(kind)) throw tfo(400, "E_INVALID_PAYLOAD", "Invalid kind");
        docId = store.create(linked.user.id, body.title ?? "Nextcloud document", kind).meta.id;
      } else {
        store.require(docId);
      }
      const perm = String(body.permission ?? "editor");
      if (!["editor", "viewer"].includes(perm)) throw tfo(400, "E_INVALID_PAYLOAD", "permission must be editor or viewer");
      const ticket = auth.issueEmbedTicket({ userId: linked.user.id, docId, permission: perm as Permission, connectorId: connector.instanceUuid });
      audit.append({ action: "embed.ticket.issue", actor: linked.user.id, target: docId, outcome: "allow", correlation_id: connector.instanceUuid, metadata: { linked_new: linked.created } });
      sendJson(res, 201, {
        ticket: ticket.ticket,
        expiresAt: ticket.expiresAt,
        viewerUrl: `${config.publicUrl}/embed#ticket=${encodeURIComponent(ticket.ticket)}`,
        docId,
        userId: linked.user.id,
        createdAccount: linked.created
      });
      return true;
    }
    throw tfo(404, "E_NOT_FOUND", "Unknown connector endpoint");
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const pathname = url.pathname;
    if (pathname.startsWith("/api/") || pathname.startsWith("/webdav") || pathname === "/view") return false;
    const isMobile = pathname === "/m" || pathname.startsWith("/m/");
    const rootRaw = isMobile ? config.mobileUiDir : config.uiDir;
    if (!rootRaw) return false;
    const root = resolve(rootRaw);
    if (!existsSync(root)) return false;
    let rel = isMobile ? pathname.slice(2) || "/" : pathname;
    if (rel === "/" || rel === "/embed" || !extname(rel)) rel = "/index.html";
    const file = resolve(join(root, "." + rel));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      const fallback = join(root, "index.html");
      if (!existsSync(fallback)) return false;
      const data = readFileSync(fallback);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": data.length, "cache-control": "no-cache" });
      res.end(req.method === "HEAD" ? undefined : data);
      return true;
    }
    const data = readFileSync(file);
    const type = MIME[extname(file)] ?? "application/octet-stream";
    const immutable = rel.startsWith("/assets/");
    res.writeHead(200, {
      "content-type": type,
      "content-length": data.length,
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache"
    });
    res.end(req.method === "HEAD" ? undefined : data);
    return true;
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(res);
    const url = new URL(req.url ?? "/", config.publicUrl);
    // Embedded paths only accept Bearer; top-level paths only Cookie/CSRF or PAT.
    if (url.pathname.startsWith("/api/embed/")) {
      if (await handleEmbed(req, res, url)) return;
    }
    if (await handleAuth(req, res, url)) return;
    if (await handleDocs(req, res, url)) return;
    if (await handleConnectors(req, res, url)) return;
    if (url.pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, name: "TheFreeOffice", version: "0.1.0", protocol: "tfo-view.v0", stats: manager.getStats() });
      return;
    }
    if (url.pathname.startsWith("/webdav")) {
      const user = await davAuthenticate(req);
      if (!user) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="TheFreeOffice", charset="UTF-8"', "content-type": "text/plain; charset=utf-8" });
        res.end("Authentication required");
        return;
      }
      if (req.method === "PUT" && !limiters.upload.check(user.userId).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many uploads");
      await new WebDavHandler(files, locks).handle(req, res, user);
      return;
    }
    if (await serveStatic(req, res, url)) return;
    sendJson(res, 404, { code: "E_NOT_FOUND", message: "Not found" });
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      const status = statusForError(err);
      if (!res.headersSent) {
        if (status === 413) res.setHeader("Connection", "close");
        sendJson(res, status, { error: errorBody(err) });
      } else {
        res.end();
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/view") viewHub.handleUpgrade(req, socket, head);
    else socket.destroy();
  });

  return {
    config,
    auth,
    store,
    files,
    locks,
    audit,
    manager,
    viewHub,
    server,
    async listen(port = config.port, host = config.host) {
      await new Promise<void>((resolveListen, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolveListen());
      });
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      if (config.publicUrl.includes(":0")) config.publicUrl = `http://127.0.0.1:${actualPort}`;
      return { url: config.publicUrl, port: actualPort };
    },
    async close() {
      viewHub.closeAll();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    }
  };
}

// Minimal OIDC ID token verification: RS256 JWKS + iss/aud/exp/nonce claims.
async function verifyOidcIdToken(idToken: string, jwksUri: string | undefined, issuer: string, audience: string, nonce: string): Promise<{ sub: string; preferred_username?: string; email?: string }> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw tfo(401, "E_OIDC_TOKEN", "Malformed id_token");
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: string; kid?: string };
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<string, unknown>;
  if (header.alg !== "RS256" || !jwksUri || !header.kid) throw tfo(401, "E_OIDC_TOKEN", "Unsupported id_token algorithm");
  const jwks = (await fetch(jwksUri).then((r) => r.json())) as { keys?: Record<string, unknown>[] };
  const jwk = jwks.keys?.find((k) => k.kid === header.kid);
  if (!jwk) throw tfo(401, "E_OIDC_TOKEN", "Signing key not found");
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  const ok = cryptoVerify("RSA-SHA256", Buffer.from(`${headerB64}.${payloadB64}`), key, Buffer.from(sigB64, "base64url"));
  if (!ok) throw tfo(401, "E_OIDC_TOKEN", "Invalid id_token signature");
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) throw tfo(401, "E_OIDC_TOKEN", "id_token expired");
  if (payload.iss !== issuer) throw tfo(401, "E_OIDC_TOKEN", "id_token issuer mismatch");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(audience)) throw tfo(401, "E_OIDC_TOKEN", "id_token audience mismatch");
  if (payload.nonce !== nonce) throw tfo(401, "E_OIDC_TOKEN", "id_token nonce mismatch");
  if (typeof payload.sub !== "string" || !payload.sub) throw tfo(401, "E_OIDC_TOKEN", "id_token sub missing");
  return { sub: payload.sub, preferred_username: typeof payload.preferred_username === "string" ? payload.preferred_username : undefined, email: typeof payload.email === "string" ? payload.email : undefined };
}

void timingSafeEqual;
void randomBytes;
void escapeXml;
void randomUUID;
