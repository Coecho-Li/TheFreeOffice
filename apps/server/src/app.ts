/**
 * TheFreeOffice server HTTP application: direct-access WebDAV, independent accounts,
 * dual sessions (top-level Cookie+CSRF / Nextcloud iframe ticket->memory Bearer),
 * View API v0 WSS, connectors/WOPI hooks, audit, CSP and security headers.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import {
  can,
  exportDocument,
  exportOfficeFile,
  exportPdfDocument,
  importDocumentFile,
  isOfficeFormat,
  isReadOnly,
  TfoError,
  type DocKind,
  type ExportFormat,
  type Permission
} from "@tfo/core";
import { AuthStore, normalizeEmail, type AuthContext, type Session, type User as AccountUser } from "./auth.ts";
import { aiToolsConfigPayload, runWebSearch } from "./ai-web.ts";
import {
  AI_KEY_SECRET_CONTEXT,
  publicAiProvider,
  runAiProviderChat,
  ensureUniqueProviderName,
  testAiProviderConnection,
  validateAiProviderInput,
  validateAiProxyChatRequest
} from "./ai-provider.ts";
import { fetchWebPage, WEB_FETCH_MAX_CHARS } from "./web-fetch.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig, type ServerConfig } from "./config.ts";
import { AuthDatabase, SqliteAuthRepository } from "./db.ts";
import { LockManager } from "./locks.ts";
import { MailService, mailError, type MailTestResult, type SmtpTransportConfig } from "./mail.ts";
import { AI_PROVIDER_LIMITS, type PasskeyCredential, type SmtpSecurity, type SmtpSettings, type UserAiProviderRecord } from "./models.ts";
import { SettingsStore, applySettingsPatchDetailed, applySmtpPatchDetailed, parseFromHeader } from "./settings.ts";
import { DocumentStore } from "./store.ts";
import { buildOtpauthUrl, decryptSecret, encryptSecret, generateTotpSecret, verifyTotp } from "./totp.ts";
import {
  b64urlDecode,
  b64urlEncode,
  parseAttestationObject,
  parseAuthenticatorData,
  parseClientDataJSON,
  parseCosePublicKey,
  sha256,
  verifyAssertionSignature
} from "./webauthn.ts";
import {
  clearCookie,
  constantTimeEqual,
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
  db: AuthDatabase;
  settings: SettingsStore;
  mail: MailService;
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

function avatarUrlOf(u: AccountUser): string | null {
  return u.avatar ? `/api/users/${encodeURIComponent(u.id)}/avatar?v=${u.avatar.updatedAt}` : null;
}

/**
 * Public projection of an account. Email/verification/quota metadata is only
 * included for the account owner and admins (includePrivate=true).
 */
function publicUser(u: AccountUser, opts: { includePrivate?: boolean } = {}) {
  const base: Record<string, unknown> = {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    createdAt: u.createdAt,
    avatarUrl: avatarUrlOf(u)
  };
  if (opts.includePrivate) {
    base.email = u.email ?? null;
    base.emailVerified = Boolean(u.emailVerified);
    base.disabled = Boolean(u.disabled);
    base.quotaBytes = u.quotaBytes ?? null;
    base.totpEnabled = Boolean(u.totp?.enabled);
  }
  return base;
}

function safePasskey(p: PasskeyCredential) {
  return {
    id: p.id,
    credentialId: p.credentialId,
    name: p.name,
    alg: p.alg,
    signCount: p.signCount,
    createdAt: p.createdAt,
    ...(p.lastUsedAt !== undefined ? { lastUsedAt: p.lastUsedAt } : {}),
    ...(p.transports ? { transports: p.transports } : {})
  };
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
    E_EMAIL_EXISTS: 409,
    E_CONFLICT: 409,
    E_LOCKED: 423,
    E_QUOTA: 507,
    E_QUOTA_EXCEEDED: 413,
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
    E_FORMAT_MISMATCH: 400,
    E_REGISTRATION_DISABLED: 403,
    E_REGISTRATION_EXPIRED: 400,
    E_METHOD_DISABLED: 403,
    E_USER_DISABLED: 403,
    E_EMAIL_NOT_CONFIGURED: 400,
    E_EMAIL_SEND_FAILED: 502,
    E_EMAIL_CONNECT_FAILED: 502,
    E_EMAIL_AUTH_FAILED: 502,
    E_EMAIL_TIMEOUT: 504,
    E_EMAIL_INVALID: 400,
    E_EMAIL_CODE_INVALID: 400,
    E_TOTP_REQUIRED: 401,
    E_TOTP_CODE_INVALID: 400,
    E_RECOVERY_CODE_INVALID: 400,
    E_PASSKEY_FAILED: 400,
    E_PASSKEY_EXISTS: 409,
    E_AVATAR_INVALID: 400,
    E_LAST_ADMIN: 409,
    E_METHOD_NOT_ALLOWED: 405,
    E_WEB_SEARCH_INVALID_QUERY: 400,
    E_WEB_SEARCH_UNAVAILABLE: 503,
    E_WEB_SEARCH_AUTH_FAILED: 502,
    E_WEB_SEARCH_RATE_LIMITED: 429,
    E_WEB_SEARCH_FAILED: 502,
    E_WEB_SEARCH_TIMEOUT: 504,
    E_WEB_SEARCH_INVALID_RESPONSE: 502,
    E_WEB_SEARCH_RESPONSE_TOO_LARGE: 502,
    E_WEB_FETCH_INVALID_URL: 400,
    E_WEB_FETCH_URL_TOO_LONG: 400,
    E_WEB_FETCH_BLOCKED: 403,
    E_WEB_FETCH_DOWNGRADE: 403,
    E_WEB_FETCH_DNS_FAILED: 502,
    E_WEB_FETCH_TOO_LARGE: 413,
    E_WEB_FETCH_UNSUPPORTED_CONTENT: 415,
    E_WEB_FETCH_TIMEOUT: 504,
    E_WEB_FETCH_FAILED: 502,
    E_WEB_FETCH_HTTP_ERROR: 502,
    E_WEB_FETCH_TOO_MANY_REDIRECTS: 502,
    E_WEB_FETCH_REDIRECT_LOOP: 502,
    E_WEB_FETCH_REDIRECT_INVALID: 502,
    E_WEB_FETCH_INVALID_CONTENT: 502,
    E_WEB_FETCH_UNAVAILABLE: 503,
    E_AI_PROVIDER_NOT_FOUND: 404,
    E_AI_PROVIDER_NAME_EXISTS: 409,
    E_AI_PROVIDER_NAME_INVALID: 400,
    E_AI_PROVIDER_KIND_INVALID: 400,
    E_AI_PROVIDER_ENDPOINT_INVALID: 400,
    E_AI_PROVIDER_MODEL_INVALID: 400,
    E_AI_PROVIDER_KEY_INVALID: 400,
    E_AI_PROVIDER_KEY_REQUIRED: 400,
    E_AI_PROVIDER_KEY_UNAVAILABLE: 503,
    E_AI_PROVIDER_LIMIT: 409,
    E_AI_PROVIDER_UNCONFIGURED: 400,
    E_AI_PROVIDER_AUTH_FAILED: 502,
    E_AI_PROVIDER_RATE_LIMITED: 429,
    E_AI_REQUEST_INVALID: 400,
    E_AI_REQUEST_TOO_LARGE: 413,
    E_AI_UPSTREAM_FAILED: 502,
    E_AI_UPSTREAM_TIMEOUT: 504,
    E_AI_UPSTREAM_INVALID_RESPONSE: 502,
    E_AI_UPSTREAM_RESPONSE_TOO_LARGE: 502
  };
  return map[e.code ?? ""] ?? 500;
}

function errorBody(err: unknown) {
  const e = err as { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> };
  return {
    code: e.code ?? "E_INTERNAL",
    message: e.message ?? "Internal error",
    retryable: Boolean(e.retryable),
    ...(e.details && typeof e.details === "object" ? { details: e.details } : {})
  };
}

function tfo(status: number, code: string, message: string, details?: Record<string, unknown>): TfoError & { status: number; details?: Record<string, unknown> } {
  const err = Object.assign(new TfoError(code, message, status === 429), { status }) as TfoError & {
    status: number;
    details?: Record<string, unknown>;
  };
  if (details) err.details = details;
  return err;
}

export function createApp(config: ServerConfig = loadConfig()): TfoApp {
  mkdirSync(config.dataDir, { recursive: true });
  const database = new AuthDatabase(config.databasePath);
  const repo = new SqliteAuthRepository(database);
  const secretMaterial = config.secretKey ?? config.connectorSecret;
  const auth = new AuthStore(
    config.dataDir,
    {
      sessionTtlMs: config.sessionTtlMs,
      bearerTtlMs: config.embedBearerTtlMs,
      ticketTtlMs: config.ticketTtlMs,
      wsTtlMs: config.wsTicketTtlMs,
      secretMaterial
    },
    repo
  );
  const settingsStore = new SettingsStore(repo, { quotaBytes: config.quotaBytes, oidcConfigured: Boolean(config.oidc) });
  const SMTP_SECRET_CONTEXT = "tfo-smtp-v1";

  function encryptSmtpPassword(password: string): string {
    return encryptSecret(password, secretMaterial, SMTP_SECRET_CONTEXT);
  }

  function encryptAiProviderKey(apiKey: string): string {
    return encryptSecret(apiKey, secretMaterial, AI_KEY_SECRET_CONTEXT);
  }

  function decryptAiProviderKey(encrypted: string): string {
    try {
      const value = decryptSecret(encrypted, secretMaterial, AI_KEY_SECRET_CONTEXT);
      if (!value) throw new Error("empty secret");
      return value;
    } catch {
      throw tfo(503, "E_AI_PROVIDER_KEY_UNAVAILABLE", "Stored AI provider key could not be decrypted; re-enter it in Account settings");
    }
  }

  function aiProxyRuntimeConfig() {
    return {
      timeoutMs: config.aiProxy.timeoutMs,
      maxRequestBytes: config.aiProxy.maxRequestBytes,
      maxResponseBytes: config.aiProxy.maxResponseBytes,
      ...(config.aiProxy.fetchImpl ? { fetchImpl: config.aiProxy.fetchImpl } : {})
    };
  }

  function decryptStoredSmtpPassword(): string | undefined {
    const encrypted = settingsStore.getSmtpPasswordEnc();
    if (!encrypted) return undefined;
    try {
      return decryptSecret(encrypted, secretMaterial, SMTP_SECRET_CONTEXT);
    } catch {
      return undefined;
    }
  }

  function smtpTransportFromSettings(smtp: SmtpSettings, password: string | undefined): SmtpTransportConfig {
    return {
      host: smtp.host,
      port: smtp.port,
      security: smtp.security,
      ...(smtp.username ? { username: smtp.username } : {}),
      ...(password !== undefined ? { password } : {}),
      from: smtp.from
    };
  }

  const mail = new MailService({
    ...config.mail,
    resolveAdminSmtp: () => {
      const smtp = settingsStore.get().smtp;
      if (!smtp.enabled || !smtp.host) return null;
      const password = smtp.passwordSet ? decryptStoredSmtpPassword() : undefined;
      return smtpTransportFromSettings(smtp, password);
    }
  });
  const store = new DocumentStore(config.dataDir);
  const files = new FileStore(config.dataDir, config.quotaBytes);
  const locks = new LockManager();
  const audit = new AuditLog(config.dataDir);
  const manager = new ViewSessionManager(store, auth, audit);
  const avatarsDir = join(config.dataDir, "avatars");
  mkdirSync(avatarsDir, { recursive: true });
  const loginBackoff = new LoginBackoff();
  const limiters = {
    login: new RateLimiter(20, 60_000),
    ticket: new RateLimiter(120, 60_000),
    upload: new RateLimiter(60, 60_000),
    export: new RateLimiter(60, 60_000),
    register: new RateLimiter(10, 60_000),
    emailCode: new RateLimiter(10, 60_000),
    totp: new RateLimiter(20, 60_000),
    passkey: new RateLimiter(30, 60_000),
    avatar: new RateLimiter(20, 60_000),
    mailTest: new RateLimiter(10, 60_000),
    aiWebSearch: new RateLimiter(30, 60_000),
    aiWebFetch: new RateLimiter(20, 60_000),
    aiProviderWrite: new RateLimiter(30, 60_000),
    aiProviderTest: new RateLimiter(10, 60_000),
    aiChat: new RateLimiter(60, 60_000)
  };

  function effectiveQuota(userId: string): number {
    const user = auth.findUserById(userId);
    if (user && typeof user.quotaBytes === "number") return Math.max(0, user.quotaBytes);
    return Math.max(0, settingsStore.get().defaultQuotaBytes);
  }

  // Total storage (standard-format document revisions + WebDAV files) is capped by one per-user quota.
  store.setQuotaResolver((ownerId) => Math.max(0, effectiveQuota(ownerId) - files.usedBytes(ownerId)));
  files.setQuotaResolver((userId) => Math.max(0, effectiveQuota(userId) - store.usageForUser(userId)));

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

  function relyingPartyId(): string {
    try {
      return new URL(config.publicUrl).hostname || "localhost";
    } catch {
      return "localhost";
    }
  }

  /** WebAuthn origins must match this deployment itself, never registered connector origins. */
  function isRelyingOrigin(origin: string, req?: IncomingMessage): boolean {
    const o = originOf(origin);
    if (!o) return false;
    const pub = originOf(config.publicUrl);
    if (pub && o === pub) return true;
    if (req?.headers.host) {
      const p = originOf(`http://${String(req.headers.host)}`);
      const s = originOf(`https://${String(req.headers.host)}`);
      if ((p && o === p) || (s && o === s)) return true;
    }
    return false;
  }

  function publicAuthConfig() {
    const settings = settingsStore.get();
    return {
      registration: settings.registration,
      methods: settings.methods,
      emailConfigured: mail.configured,
      passkey: { rpId: relyingPartyId(), rpName: "TheFreeOffice" }
    };
  }

  function safeParsedFrom(raw: string) {
    try {
      const parsed = parseFromHeader(raw);
      return { raw: parsed.raw, displayName: parsed.displayName, address: parsed.address };
    } catch {
      return { raw, displayName: null, address: raw };
    }
  }

  function mailStatusPayload() {
    const settings = settingsStore.get();
    const resolved = mail.resolveConfig();
    let host: string | null = null;
    let port: number | null = null;
    let security: SmtpSecurity | null = null;
    let username = "";
    let fromRaw = config.mail.from;
    if ((resolved.source === "settings" || resolved.source === "env") && resolved.smtp) {
      host = resolved.smtp.host;
      port = resolved.smtp.port;
      security = resolved.smtp.security;
      username = resolved.smtp.username ?? "";
      fromRaw = resolved.smtp.from;
    } else if (resolved.source === "outbox") {
      fromRaw = config.mail.from;
    }
    return {
      configured: resolved.configured,
      source: resolved.source,
      enabled: settings.smtp.enabled,
      host,
      port,
      security,
      username,
      from: safeParsedFrom(fromRaw),
      passwordSet: settings.smtp.passwordSet,
      fallback: {
        envConfigured: Boolean(config.mail.smtpUrl),
        outboxConfigured: Boolean(config.mail.outboxDir),
        available: Boolean(config.mail.smtpUrl || config.mail.outboxDir)
      },
      capabilities: {
        registrationEmailVerification: resolved.configured && settings.registration.enabled,
        emailCodeLogin: resolved.configured && settings.methods.emailCode,
        emailChangeVerification: resolved.configured
      }
    };
  }

  function smtpPatchFromBody(body: Record<string, unknown>): unknown {
    if (body.smtp && typeof body.smtp === "object" && !Array.isArray(body.smtp)) return body.smtp;
    if (body.mail && typeof body.mail === "object" && !Array.isArray(body.mail)) return body.mail;
    if (body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)) {
      const inner = body.settings as Record<string, unknown>;
      if (inner.smtp && typeof inner.smtp === "object" && !Array.isArray(inner.smtp)) return inner.smtp;
    }
    return body;
  }

  function authResponseUser(user: AccountUser) {
    return publicUser(user, { includePrivate: true });
  }

  function avatarPath(fileName: string): string {
    const safe = fileName.replace(/[^a-zA-Z0-9._-]/g, "");
    if (!safe) throw tfo(400, "E_AVATAR_INVALID", "Invalid avatar reference");
    const full = resolve(join(avatarsDir, safe));
    if (!full.startsWith(resolve(avatarsDir) + sep)) throw tfo(400, "E_AVATAR_INVALID", "Invalid avatar path");
    return full;
  }

  function detectAvatarMime(data: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
    if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
      return "image/png";
    }
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
    if (data.length >= 12 && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") {
      return "image/webp";
    }
    return null;
  }

  function storeAvatar(user: AccountUser, data: Buffer): AccountUser {
    if (data.length === 0) throw tfo(400, "E_AVATAR_INVALID", "Avatar image is empty");
    if (data.length > 2 * 1024 * 1024) throw tfo(413, "E_PAYLOAD_TOO_LARGE", "Avatar image exceeds 2 MiB");
    const mime = detectAvatarMime(data);
    if (!mime) throw tfo(400, "E_AVATAR_INVALID", "Avatar must be PNG, JPEG or WebP");
    const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
    const old = user.avatar;
    const file = `${user.id}.${ext}`;
    const target = avatarPath(file);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, target);
    if (old && old.file !== file) {
      try {
        unlinkSync(avatarPath(old.file));
      } catch {
        /* previous file already gone */
      }
    }
    return auth.setAvatar(user.id, { mime, file, updatedAt: Date.now() });
  }

  function removeAvatar(user: AccountUser): AccountUser {
    const old = user.avatar;
    const updated = auth.clearAvatar(user.id);
    if (old) {
      try {
        unlinkSync(avatarPath(old.file));
      } catch {
        /* ignore missing file */
      }
    }
    return updated;
  }

  async function issueAndSendEmailCode(purpose: "register" | "login" | "verify-email", email: string): Promise<{ expiresAt: number }> {
    if (!mail.configured) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
    const code = auth.issueEmailCode(purpose, email);
    const subject =
      purpose === "register"
        ? "Verify your TheFreeOffice account"
        : purpose === "login"
          ? "Your TheFreeOffice sign-in code"
          : "Verify your email address";
    const text = `Your TheFreeOffice verification code is ${code}.\nIt expires in 10 minutes. If you did not request this, you can ignore this email.`;
    try {
      await mail.send(email, subject, text);
    } catch (err) {
      auth.deleteEmailCode(purpose, email);
      const failure = err as { code?: unknown; status?: unknown };
      if (typeof failure.code === "string" && failure.code.startsWith("E_EMAIL_") && typeof failure.status === "number") {
        throw err;
      }
      throw tfo(502, "E_EMAIL_SEND_FAILED", "Failed to send verification email");
    }
    return { expiresAt: Date.now() + 10 * 60 * 1000 };
  }

  function safePasskeyRecord(p: PasskeyCredential) {
    return safePasskey(p);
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
    if (user.disabled) {
      auth.revokeSession(user.id, session.id);
      throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
    }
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

  function requireCookie(req: IncomingMessage, opts: { csrf?: boolean } = {}): { ctx: AuthContext; session: Session } {
    const ctx = requireTop(req, opts);
    if (ctx.kind !== "cookie" || !ctx.session) throw tfo(403, "E_COOKIE_REQUIRED", "This endpoint requires a signed-in browser session");
    return { ctx, session: ctx.session };
  }

  function requireEmbedBearer(req: IncomingMessage) {
    const ah = String(req.headers.authorization ?? "");
    // Embedded endpoints only accept Bearer; any top-level cookie is ignored.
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
      if (!user || user.disabled) return null;
      return { userId: user.id, username: user.username, isAdmin: user.role === "admin" };
    }
    return null;
  }

  function applySessionCookie(res: ServerResponse, session: Session): void {
    if (!session.cookieToken) throw tfo(500, "E_INTERNAL", "Session cookie token unavailable");
    setCookie(res, "tfo_session", session.cookieToken, {
      maxAge: session.expiresAt - Date.now(),
      httpOnly: true,
      sameSite: "Lax",
      secure: config.cookieSecure,
      path: "/"
    });
  }

  async function requestLoginEmailCode(emailInput: string, ip: string): Promise<{ expiresAt: number }> {
    if (!settingsStore.get().methods.emailCode) throw tfo(403, "E_METHOD_DISABLED", "Email code sign-in is disabled");
    const email = normalizeEmail(emailInput);
    if (!mail.configured) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
    const user = auth.findUserByEmail(email);
    if (!user || user.disabled) {
      // Uniform response avoids account enumeration; no message is sent for unknown/disabled accounts.
      return { expiresAt: Date.now() + 10 * 60 * 1000 };
    }
    const result = await issueAndSendEmailCode("login", email);
    audit.append({ action: "auth.login.email_code.request", actor: user.id, outcome: "info", ip });
    return result;
  }

  async function completeEmailCodeLogin(
    emailInput: string,
    code: string,
    ip: string,
    ua: string
  ): Promise<{ totpRequired: true; challengeId: string; expiresAt: number } | { totpRequired: false; user: AccountUser; session: Session }> {
    if (!settingsStore.get().methods.emailCode) throw tfo(403, "E_METHOD_DISABLED", "Email code sign-in is disabled");
    const email = normalizeEmail(emailInput);
    if (!auth.consumeEmailCode("login", email, code)) {
      audit.append({ action: "auth.login.email_code", actor: email, outcome: "deny", reason: "invalid_code", ip });
      throw tfo(400, "E_EMAIL_CODE_INVALID", "Invalid or expired email code");
    }
    const user = auth.findUserByEmail(email);
    if (!user) {
      audit.append({ action: "auth.login.email_code", actor: email, outcome: "deny", reason: "no_account", ip });
      throw tfo(400, "E_EMAIL_CODE_INVALID", "Invalid or expired email code");
    }
    if (user.disabled) {
      audit.append({ action: "auth.login.email_code", actor: user.id, outcome: "deny", reason: "disabled", ip });
      throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
    }
    if (user.totp?.enabled) {
      const challenge = auth.createLoginChallenge(user.id);
      audit.append({ action: "auth.login.email_code", actor: user.id, outcome: "info", reason: "totp_required", ip });
      return { totpRequired: true, challengeId: challenge.challengeId, expiresAt: challenge.expiresAt };
    }
    const session = auth.createSession(user.id, ip, ua);
    audit.append({ action: "auth.login.email_code", actor: user.id, outcome: "allow", ip });
    return { totpRequired: false, user, session };
  }

  async function handleAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/auth/")) return false;
    const ip = normalizeIp(req, config.trustedProxies);
    const ua = String(req.headers["user-agent"] ?? "").slice(0, 200);
    const method = req.method ?? "GET";

    const signIn = (user: AccountUser, action: string): Session => {
      const session = auth.createSession(user.id, ip, ua);
      applySessionCookie(res, session);
      audit.append({ action, actor: user.id, outcome: "allow", ip });
      return session;
    };

    if (path === "/api/auth/config" && method === "GET") {
      sendJson(res, 200, publicAuthConfig());
      return true;
    }

    if (path === "/api/auth/register" && method === "POST") {
      if (!limiters.register.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many registrations, try later");
      const settings = settingsStore.get();
      if (!settings.registration.enabled) throw tfo(403, "E_REGISTRATION_DISABLED", "Registration is disabled");
      const body = await readJson<{ username?: string; password?: string; displayName?: string; email?: string }>(req);
      const username = String(body.username ?? "");
      const password = String(body.password ?? "");
      const displayName = body.displayName ? String(body.displayName) : undefined;
      const emailRaw = body.email !== undefined ? String(body.email).trim() : "";
      if (settings.registration.requireEmailVerification) {
        if (!mail.configured) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
        if (!emailRaw) throw tfo(400, "E_EMAIL_INVALID", "Email address is required");
        const pending = await auth.createPendingRegistration({ username, password, displayName, email: emailRaw });
        try {
          const { expiresAt } = await issueAndSendEmailCode("register", pending.email);
          audit.append({ action: "auth.register.pending", actor: pending.email, outcome: "info", ip });
          sendJson(res, 202, { pending: true, verificationRequired: true, email: pending.email, expiresAt });
        } catch (err) {
          auth.deletePendingRegistration(pending.email);
          throw err;
        }
        return true;
      }
      const role = auth.countUsers() === 0 ? "admin" : "user";
      const user = await auth.createUser(username, password, displayName, role, emailRaw || undefined);
      const session = signIn(user, "auth.register");
      sendJson(res, 201, { user: authResponseUser(user), csrfToken: session.csrf });
      return true;
    }

    if ((path === "/api/auth/register/verify" || path === "/api/auth/register/verify-email") && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many verification attempts");
      const body = await readJson<{ email?: string; code?: string }>(req);
      const email = normalizeEmail(String(body.email ?? ""));
      const pending = auth.getPendingRegistration(email);
      if (!pending) throw tfo(400, "E_REGISTRATION_EXPIRED", "Registration expired or not found");
      if (!auth.consumeEmailCode("register", email, String(body.code ?? ""))) {
        audit.append({ action: "auth.register.verify", actor: email, outcome: "deny", reason: "invalid_code", ip });
        throw tfo(400, "E_EMAIL_CODE_INVALID", "Invalid or expired email verification code");
      }
      const role = auth.countUsers() === 0 ? "admin" : "user";
      const user = auth.completePendingRegistration(pending, role);
      const verified = auth.markEmailVerified(user.id);
      const session = signIn(verified, "auth.register.verify");
      sendJson(res, 201, { user: authResponseUser(verified), csrfToken: session.csrf });
      return true;
    }

    if ((path === "/api/auth/register/resend" || path === "/api/auth/register/resend-email") && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many verification attempts");
      if (!settingsStore.get().registration.enabled) throw tfo(403, "E_REGISTRATION_DISABLED", "Registration is disabled");
      if (!mail.configured) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
      const body = await readJson<{ email?: string }>(req);
      const email = normalizeEmail(String(body.email ?? ""));
      const pending = auth.getPendingRegistration(email);
      if (!pending) throw tfo(400, "E_REGISTRATION_EXPIRED", "Registration expired or not found");
      const { expiresAt } = await issueAndSendEmailCode("register", email);
      audit.append({ action: "auth.register.resend", actor: email, outcome: "info", ip });
      sendJson(res, 200, { ok: true, sent: true, email, expiresAt });
      return true;
    }

    if ((path === "/api/auth/email-code/request" || path === "/api/auth/login/email-code/request") && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many email code requests");
      const body = await readJson<{ email?: string }>(req);
      const result = await requestLoginEmailCode(String(body.email ?? ""), ip);
      sendJson(res, 200, { ok: true, sent: true, expiresAt: result.expiresAt });
      return true;
    }

    if (
      (path === "/api/auth/email-code/login" || path === "/api/auth/login/email-code" || path === "/api/auth/login/email-code/verify") &&
      method === "POST"
    ) {
      if (!limiters.login.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many login attempts");
      const body = await readJson<{ email?: string; code?: string; emailCode?: string }>(req);
      const codeValue = body.code ?? body.emailCode;
      if (path === "/api/auth/login/email-code" && codeValue === undefined) {
        const result = await requestLoginEmailCode(String(body.email ?? ""), ip);
        sendJson(res, 200, { ok: true, sent: true, expiresAt: result.expiresAt });
        return true;
      }
      const result = await completeEmailCodeLogin(String(body.email ?? ""), String(codeValue ?? ""), ip, ua);
      if (result.totpRequired) {
        sendJson(res, 200, { totpRequired: true, requiresTotp: true, challengeId: result.challengeId, expiresAt: result.expiresAt });
      } else {
        applySessionCookie(res, result.session);
        sendJson(res, 200, { user: authResponseUser(result.user), csrfToken: result.session.csrf });
      }
      return true;
    }

    if (path === "/api/auth/login" && method === "POST") {
      if (!limiters.login.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many login attempts");
      const body = await readJson<{ username?: string; password?: string; email?: string; code?: string; emailCode?: string }>(req);
      if (!body.username && !body.password && body.email && (body.code !== undefined || body.emailCode !== undefined)) {
        const result = await completeEmailCodeLogin(String(body.email), String(body.code ?? body.emailCode ?? ""), ip, ua);
        if (result.totpRequired) {
          sendJson(res, 200, { totpRequired: true, requiresTotp: true, challengeId: result.challengeId, expiresAt: result.expiresAt });
        } else {
          applySessionCookie(res, result.session);
          sendJson(res, 200, { user: authResponseUser(result.user), csrfToken: result.session.csrf });
        }
        return true;
      }
      if (!settingsStore.get().methods.password) throw tfo(403, "E_METHOD_DISABLED", "Password sign-in is disabled");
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
      if (user.disabled) {
        loginBackoff.fail(key);
        audit.append({ action: "auth.login", actor: user.id, outcome: "deny", reason: "disabled", ip });
        throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
      }
      loginBackoff.ok(key);
      if (user.totp?.enabled) {
        const challenge = auth.createLoginChallenge(user.id);
        audit.append({ action: "auth.login", actor: user.id, outcome: "info", reason: "totp_required", ip });
        sendJson(res, 200, { totpRequired: true, requiresTotp: true, challengeId: challenge.challengeId, expiresAt: challenge.expiresAt });
        return true;
      }
      const session = signIn(user, "auth.login");
      sendJson(res, 200, { user: authResponseUser(user), csrfToken: session.csrf });
      return true;
    }

    if ((path === "/api/auth/login/totp" || path === "/api/auth/totp/verify") && method === "POST") {
      if (!settingsStore.get().methods.totp) throw tfo(403, "E_METHOD_DISABLED", "TOTP sign-in is disabled");
      if (!limiters.login.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many login attempts");
      const body = await readJson<{ challengeId?: string; code?: string; recoveryCode?: string }>(req);
      const challengeId = String(body.challengeId ?? "");
      if (!challengeId) throw tfo(401, "E_TOTP_REQUIRED", "TOTP login challenge required");
      const challenge = auth.getLoginChallenge(challengeId);
      if (!challenge) throw tfo(401, "E_TOTP_REQUIRED", "TOTP login challenge missing or expired");
      const user = auth.findUserById(challenge.userId);
      if (!user) {
        auth.consumeLoginChallenge(challengeId);
        throw tfo(401, "E_TOTP_REQUIRED", "TOTP login challenge invalid");
      }
      if (user.disabled) {
        auth.consumeLoginChallenge(challengeId);
        throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
      }
      const recoveryCode = body.recoveryCode !== undefined ? String(body.recoveryCode) : "";
      const code = body.code !== undefined ? String(body.code) : "";
      let ok = false;
      let failureCode = "E_TOTP_CODE_INVALID";
      if (recoveryCode) {
        failureCode = "E_RECOVERY_CODE_INVALID";
        ok = auth.consumeRecoveryCode(user.id, recoveryCode);
      } else {
        ok = auth.verifyTotpForUser(user.id, code);
      }
      if (!ok) {
        auth.recordLoginChallengeFailure(challengeId);
        audit.append({ action: "auth.login.totp", actor: user.id, outcome: "deny", reason: failureCode, ip });
        throw tfo(400, failureCode, failureCode === "E_RECOVERY_CODE_INVALID" ? "Invalid recovery code" : "Invalid TOTP code");
      }
      auth.consumeLoginChallenge(challengeId);
      const session = signIn(user, "auth.login.totp");
      sendJson(res, 200, { user: authResponseUser(user), csrfToken: session.csrf });
      return true;
    }

    if ((path === "/api/auth/passkey/options" || path === "/api/auth/passkey/login/options") && method === "POST") {
      if (!settingsStore.get().methods.passkey) throw tfo(403, "E_METHOD_DISABLED", "Passkey sign-in is disabled");
      if (!limiters.passkey.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many passkey requests");
      const body = await readJson<{ username?: string; email?: string }>(req);
      let user: AccountUser | undefined;
      if (body.username) user = auth.findUserByName(String(body.username));
      else if (body.email) user = auth.findUserByEmail(String(body.email));
      const allowCredentials = user
        ? auth.listPasskeys(user.id).map((p) => ({
            type: "public-key",
            id: p.credentialId,
            ...(p.transports ? { transports: p.transports } : {})
          }))
        : [];
      const challenge = auth.createPasskeyChallenge("login", user && allowCredentials.length > 0 ? user.id : undefined);
      sendJson(res, 200, {
        challenge,
        rpId: relyingPartyId(),
        timeout: 300000,
        userVerification: "preferred",
        allowCredentials
      });
      return true;
    }

    if ((path === "/api/auth/passkey/login" || path === "/api/auth/passkey/login/verify") && method === "POST") {
      if (!settingsStore.get().methods.passkey) throw tfo(403, "E_METHOD_DISABLED", "Passkey sign-in is disabled");
      if (!limiters.passkey.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many passkey requests");
      const body = await readJson<Record<string, unknown>>(req);
      const challenge = String(body.challenge ?? "");
      if (!challenge) throw tfo(400, "E_PASSKEY_FAILED", "Passkey verification failed");
      const record = auth.takePasskeyChallenge(challenge);
      if (!record || record.purpose !== "login") throw tfo(400, "E_PASSKEY_FAILED", "Passkey verification failed");
      const cred = (body.credential && typeof body.credential === "object" ? body.credential : undefined) as Record<string, unknown> | undefined;
      const responseRaw = cred?.response ?? body.response;
      const response = (responseRaw && typeof responseRaw === "object" ? responseRaw : body) as Record<string, unknown>;
      const credentialId = String(body.credentialId ?? cred?.id ?? cred?.rawId ?? body.id ?? "");
      const clientDataRaw = response.clientDataJSON ?? body.clientDataJSON;
      const authDataRaw = response.authenticatorData ?? body.authenticatorData;
      const signatureRaw = response.signature ?? body.signature;
      const userHandleRaw = response.userHandle ?? body.userHandle;
      try {
        if (!credentialId || typeof clientDataRaw !== "string" || typeof authDataRaw !== "string" || typeof signatureRaw !== "string") {
          throw new Error("missing assertion fields");
        }
        const credentialIdHash = sha256Hex(b64urlDecode(credentialId));
        const passkey = auth.findPasskeyByCredentialIdHash(credentialIdHash);
        if (!passkey) throw new Error("unknown passkey");
        if (record.userId && passkey.userId !== record.userId) throw new Error("user mismatch");
        const user = auth.findUserById(passkey.userId);
        if (!user) throw new Error("user missing");
        if (user.disabled) throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
        const clientData = parseClientDataJSON(clientDataRaw);
        if (
          clientData.type !== "webauthn.get" ||
          clientData.challenge !== challenge ||
          clientData.crossOrigin === true ||
          !isRelyingOrigin(clientData.origin, req)
        ) {
          throw new Error("invalid clientDataJSON");
        }
        const authDataBytes = b64urlDecode(authDataRaw);
        const authData = parseAuthenticatorData(authDataBytes);
        if (!authData.rpIdHash.equals(sha256(relyingPartyId())) || !authData.flags.up) throw new Error("invalid authenticator data");
        const cose = parseCosePublicKey(b64urlDecode(passkey.publicKeyCose));
        if (cose.alg !== passkey.alg) throw new Error("algorithm mismatch");
        const signed = Buffer.concat([authDataBytes, sha256(clientData.raw)]);
        if (!verifyAssertionSignature(passkey.alg, cose.key, signed, b64urlDecode(signatureRaw))) {
          throw new Error("invalid signature");
        }
        if (passkey.signCount > 0 && authData.signCount <= passkey.signCount) throw new Error("sign counter rollback");
        if (typeof userHandleRaw === "string" && userHandleRaw.length > 0) {
          let handle = "";
          try {
            handle = b64urlDecode(userHandleRaw).toString("utf8");
          } catch {
            throw new Error("invalid userHandle");
          }
          if (handle && handle !== passkey.userId) throw new Error("userHandle mismatch");
        }
        auth.updatePasskeyCounter(passkey, authData.signCount, Date.now());
        const session = signIn(user, "auth.passkey.login");
        sendJson(res, 200, { user: authResponseUser(user), csrfToken: session.csrf });
        return true;
      } catch (err) {
        if ((err as { code?: string }).code === "E_USER_DISABLED") throw err;
        audit.append({ action: "auth.passkey.login", actor: "unknown", outcome: "deny", reason: "passkey_failed", ip });
        throw tfo(400, "E_PASSKEY_FAILED", "Passkey verification failed");
      }
    }

    if (path === "/api/auth/logout" && method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      if (ctx.session) auth.revokeSession(ctx.user.id, ctx.session.id);
      manager.closeUserConnections(ctx.user.id);
      clearCookie(res, "tfo_session", "/");
      audit.append({ action: "auth.logout", actor: ctx.user.id, outcome: "info", ip });
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (path === "/api/auth/me" && method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      sendJson(res, 200, {
        user: authResponseUser(ctx.user),
        csrfToken: ctx.session?.csrf ?? null,
        auth_kind: ctx.kind
      });
      return true;
    }
    if (path === "/api/auth/sessions" && method === "GET") {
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
    if (sessMatch && method === "DELETE") {
      const ctx = requireTop(req, { csrf: true });
      const targetId = decodeURIComponent(sessMatch[1]!);
      const sid = targetId === "current" ? ctx.session?.id ?? "" : targetId;
      const ok = auth.revokeSession(ctx.user.id, sid);
      if (ok) manager.closeUserConnections(ctx.user.id);
      audit.append({ action: "auth.session.revoke", actor: ctx.user.id, target: sid, outcome: ok ? "allow" : "deny" });
      sendJson(res, 200, { ok });
      return true;
    }
    if (path === "/api/auth/password" && method === "POST") {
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
    if (path === "/api/auth/tokens" && method === "GET") {
      const ctx = requireTop(req, { csrf: false });
      if (ctx.kind !== "cookie") throw tfo(403, "E_COOKIE_REQUIRED", "Manage tokens from a signed-in browser session");
      sendJson(res, 200, { tokens: auth.listPats(ctx.user.id) });
      return true;
    }
    if (path === "/api/auth/tokens" && method === "POST") {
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
    if (tokMatch && method === "DELETE") {
      const ctx = requireTop(req, { csrf: true });
      if (ctx.kind !== "cookie") throw tfo(403, "E_COOKIE_REQUIRED", "Manage tokens from a signed-in browser session");
      const ok = auth.revokePat(ctx.user.id, decodeURIComponent(tokMatch[1]!));
      audit.append({ action: "token.revoke", actor: ctx.user.id, target: tokMatch[1], outcome: ok ? "allow" : "deny" });
      sendJson(res, 200, { ok });
      return true;
    }
    if (path === "/api/auth/oidc/start" && method === "GET") {
      if (!config.oidc) throw tfo(404, "E_OIDC_DISABLED", "OIDC is not configured");
      if (!settingsStore.get().methods.oidc) throw tfo(403, "E_METHOD_DISABLED", "OIDC sign-in is disabled");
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
    if (path === "/api/auth/oidc/callback" && method === "GET") {
      if (!config.oidc) throw tfo(404, "E_OIDC_DISABLED", "OIDC is not configured");
      if (!settingsStore.get().methods.oidc) throw tfo(403, "E_METHOD_DISABLED", "OIDC sign-in is disabled");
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
      if (user.disabled) throw tfo(403, "E_USER_DISABLED", "This account has been disabled");
      const session = auth.createSession(user.id, ip, ua);
      applySessionCookie(res, session);
      audit.append({ action: "auth.oidc.login", actor: user.id, outcome: "allow", ip });
      res.writeHead(302, { location: "/" });
      res.end();
      return true;
    }
    return false;
  }

  function accountUsage(userId: string) {
    const docsBytes = store.usageForUser(userId);
    const webdavBytes = files.usedBytes(userId);
    const quotaBytes = effectiveQuota(userId);
    const usedBytes = docsBytes + webdavBytes;
    return {
      usedBytes,
      docsBytes,
      webdavBytes,
      quotaBytes,
      remainingBytes: Math.max(0, quotaBytes - usedBytes),
      docCount: store.countForUser(userId)
    };
  }

  function accountPayload(user: AccountUser) {
    return {
      user: authResponseUser(user),
      usage: accountUsage(user.id),
      security: {
        hasPassword: Boolean(user.passwordHash),
        emailVerified: Boolean(user.emailVerified),
        totpEnabled: Boolean(user.totp?.enabled),
        recoveryCodesRemaining: user.totp?.enabled ? auth.recoveryCodesRemaining(user.id) : 0,
        passkeyCount: auth.listPasskeys(user.id).length
      }
    };
  }

  function adminUserPayload(user: AccountUser) {
    const usage = accountUsage(user.id);
    return {
      ...authResponseUser(user),
      quotaBytesOverride: user.quotaBytes ?? null,
      effectiveQuotaBytes: usage.quotaBytes,
      usedBytes: usage.usedBytes,
      docsBytes: usage.docsBytes,
      webdavBytes: usage.webdavBytes,
      docCount: usage.docCount,
      passkeyCount: auth.listPasskeys(user.id).length,
      recoveryCodesRemaining: user.totp?.enabled ? auth.recoveryCodesRemaining(user.id) : 0
    };
  }

  function ensureNotLastAdmin(target: AccountUser, next: { role?: "admin" | "user"; disabled?: boolean }): void {
    if (target.role !== "admin" || target.disabled) return;
    const demoting = next.role !== undefined && next.role !== "admin";
    const disabling = next.disabled === true;
    if (!demoting && !disabling) return;
    const activeAdmins = auth.listUsers().filter((u) => u.role === "admin" && !u.disabled);
    if (activeAdmins.length <= 1) throw tfo(409, "E_LAST_ADMIN", "Cannot remove or disable the last active admin");
  }

  function parseQuotaInput(value: unknown): number | null {
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw tfo(400, "E_INVALID_PAYLOAD", "quotaBytes must be a non-negative integer or null");
    }
    return value;
  }

  async function changeOwnEmail(user: AccountUser, emailInput: string): Promise<{ user: AccountUser; expiresAt: number }> {
    const email = normalizeEmail(emailInput);
    if (!mail.configured) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
    const oldEmail = user.email;
    const oldVerified = Boolean(user.emailVerified);
    if (email === oldEmail) {
      const result = await issueAndSendEmailCode("verify-email", email);
      return { user, expiresAt: result.expiresAt };
    }
    const changed = auth.setEmail(user.id, email);
    try {
      const result = await issueAndSendEmailCode("verify-email", email);
      return { user: changed, expiresAt: result.expiresAt };
    } catch (err) {
      if (oldEmail) {
        const reverted = auth.setEmail(user.id, oldEmail);
        if (oldVerified) auth.markEmailVerified(reverted.id);
      } else {
        auth.clearEmail(user.id);
      }
      throw err;
    }
  }

  async function confirmTotpAction(
    user: AccountUser,
    body: { code?: string; recoveryCode?: string; password?: string },
    allowRecovery: boolean
  ): Promise<void> {
    const hasCode = body.code !== undefined && body.code !== "";
    const hasRecovery = allowRecovery && body.recoveryCode !== undefined && body.recoveryCode !== "";
    const hasPassword = body.password !== undefined && body.password !== "";
    if (!hasCode && !hasRecovery && !hasPassword) throw tfo(400, "E_TOTP_REQUIRED", "TOTP code, recovery code or password required");
    if (hasCode) {
      if (!auth.verifyTotpForUser(user.id, String(body.code))) throw tfo(400, "E_TOTP_CODE_INVALID", "Invalid TOTP code");
      return;
    }
    if (hasRecovery) {
      if (!auth.consumeRecoveryCode(user.id, String(body.recoveryCode))) throw tfo(400, "E_RECOVERY_CODE_INVALID", "Invalid recovery code");
      return;
    }
    if (!(await auth.verifyPassword(user.id, String(body.password)))) throw tfo(403, "E_INVALID_CREDENTIALS", "Invalid password");
  }

  async function handleAccount(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (path !== "/api/account" && !path.startsWith("/api/account/")) return false;
    const ip = normalizeIp(req, config.trustedProxies);
    const method = req.method ?? "GET";
    const { ctx, session } = requireCookie(req, { csrf: true });
    const user = ctx.user;

    if (path === "/api/account" && method === "GET") {
      sendJson(res, 200, { ...accountPayload(user), csrfToken: session.csrf });
      return true;
    }
    if (path === "/api/account/usage" && method === "GET") {
      sendJson(res, 200, { usage: accountUsage(user.id) });
      return true;
    }
    if (path === "/api/account" && method === "PATCH") {
      const body = await readJson<{ displayName?: string; email?: string | null }>(req);
      let updated = user;
      let emailVerificationSent = false;
      let expiresAt: number | undefined;
      const changed: string[] = [];
      let nextDisplayName: string | undefined;
      if (body.displayName !== undefined) {
        nextDisplayName = String(body.displayName).trim();
        if (!nextDisplayName || nextDisplayName.length > 100) throw tfo(400, "E_INVALID_PAYLOAD", "displayName must be 1-100 characters");
      }
      let nextEmail: string | null | undefined;
      if (body.email !== undefined) {
        if (body.email === null) {
          nextEmail = null;
        } else {
          nextEmail = normalizeEmail(String(body.email));
          const existing = auth.findUserByEmail(nextEmail);
          if (existing && existing.id !== user.id) throw tfo(409, "E_EMAIL_EXISTS", "Email address already registered");
        }
      }
      if (nextDisplayName !== undefined) {
        updated = auth.updateDisplayName(user.id, nextDisplayName);
        changed.push("displayName");
      }
      if (nextEmail !== undefined) {
        if (nextEmail === null) {
          updated = auth.clearEmail(user.id);
          changed.push("email");
        } else {
          const result = await changeOwnEmail(updated, nextEmail);
          updated = result.user;
          emailVerificationSent = true;
          expiresAt = result.expiresAt;
          changed.push("email");
        }
      }
      audit.append({ action: "account.update", actor: user.id, outcome: "allow", ip, metadata: { fields: changed.join(",") || "none" } });
      sendJson(res, 200, {
        user: authResponseUser(updated),
        ...(emailVerificationSent ? { emailVerificationSent: true, emailVerified: Boolean(updated.emailVerified), expiresAt } : {})
      });
      return true;
    }
    if (path === "/api/account/email" && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many email requests");
      const body = await readJson<{ email?: string }>(req);
      const result = await changeOwnEmail(user, String(body.email ?? ""));
      audit.append({ action: "account.email.update", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, {
        ok: true,
        user: authResponseUser(result.user),
        emailVerificationSent: true,
        emailVerified: Boolean(result.user.emailVerified),
        expiresAt: result.expiresAt
      });
      return true;
    }
    if (path === "/api/account/email/verify" && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many verification attempts");
      if (!user.email) throw tfo(400, "E_EMAIL_INVALID", "No email address on this account");
      const body = await readJson<{ code?: string }>(req);
      if (!auth.consumeEmailCode("verify-email", user.email, String(body.code ?? ""))) {
        audit.append({ action: "account.email.verify", actor: user.id, outcome: "deny", reason: "invalid_code", ip });
        throw tfo(400, "E_EMAIL_CODE_INVALID", "Invalid or expired email verification code");
      }
      const updated = auth.markEmailVerified(user.id);
      audit.append({ action: "account.email.verify", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { user: authResponseUser(updated), emailVerified: true });
      return true;
    }
    if ((path === "/api/account/email/verify/resend" || path === "/api/account/email/resend") && method === "POST") {
      if (!limiters.emailCode.check(ip).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many email requests");
      if (!user.email) throw tfo(400, "E_EMAIL_INVALID", "No email address on this account");
      const { expiresAt } = await issueAndSendEmailCode("verify-email", user.email);
      audit.append({ action: "account.email.resend", actor: user.id, outcome: "info", ip });
      sendJson(res, 200, { ok: true, sent: true, expiresAt });
      return true;
    }
    if (path === "/api/account/totp" && method === "GET") {
      sendJson(res, 200, {
        enabled: Boolean(user.totp?.enabled),
        recoveryCodesRemaining: user.totp?.enabled ? auth.recoveryCodesRemaining(user.id) : 0
      });
      return true;
    }
    if (path === "/api/account/totp/setup" && method === "POST") {
      if (!settingsStore.get().methods.totp) throw tfo(403, "E_METHOD_DISABLED", "TOTP is disabled");
      if (!limiters.totp.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many TOTP requests");
      if (user.totp?.enabled) throw tfo(409, "E_CONFLICT", "TOTP is already enabled");
      const secret = generateTotpSecret();
      auth.setTotpPending(user.id, secret);
      const pending = auth.getTotpPending(user.id);
      audit.append({ action: "account.totp.setup", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, {
        secret,
        otpauthUrl: buildOtpauthUrl(secret, user.email ?? user.username),
        expiresInSeconds: 600,
        expiresAt: (pending?.createdAt ?? Date.now()) + 10 * 60 * 1000
      });
      return true;
    }
    if (path === "/api/account/totp/enable" && method === "POST") {
      if (!settingsStore.get().methods.totp) throw tfo(403, "E_METHOD_DISABLED", "TOTP is disabled");
      if (!limiters.totp.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many TOTP requests");
      const body = await readJson<{ code?: string }>(req);
      const pending = auth.getTotpPending(user.id);
      if (!pending || !verifyTotp(pending.secret, String(body.code ?? ""))) {
        audit.append({ action: "account.totp.enable", actor: user.id, outcome: "deny", reason: "invalid_code", ip });
        throw tfo(400, "E_TOTP_CODE_INVALID", "Invalid TOTP code");
      }
      const recoveryCodes = auth.enableTotp(user.id);
      audit.append({ action: "account.totp.enable", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { enabled: true, recoveryCodes });
      return true;
    }
    if (path === "/api/account/totp/disable" && method === "POST") {
      if (!limiters.totp.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many TOTP requests");
      if (!user.totp?.enabled) throw tfo(400, "E_TOTP_REQUIRED", "TOTP is not enabled");
      const body = await readJson<{ code?: string; recoveryCode?: string; password?: string }>(req);
      await confirmTotpAction(user, body, true);
      auth.disableTotp(user.id);
      audit.append({ action: "account.totp.disable", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { ok: true, enabled: false });
      return true;
    }
    if ((path === "/api/account/totp/recovery-codes" || path === "/api/account/recovery-codes") && method === "POST") {
      if (!limiters.totp.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many TOTP requests");
      if (!user.totp?.enabled) throw tfo(400, "E_TOTP_REQUIRED", "TOTP is not enabled");
      const body = await readJson<{ code?: string; password?: string }>(req);
      await confirmTotpAction(user, body, false);
      const recoveryCodes = auth.regenerateRecoveryCodes(user.id);
      audit.append({ action: "account.totp.recovery.regenerate", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { recoveryCodes });
      return true;
    }
    if (path === "/api/account/passkeys" && method === "GET") {
      sendJson(res, 200, { passkeys: auth.listPasskeys(user.id).map(safePasskeyRecord) });
      return true;
    }
    if (path === "/api/account/passkeys/options" && method === "POST") {
      if (!settingsStore.get().methods.passkey) throw tfo(403, "E_METHOD_DISABLED", "Passkeys are disabled");
      if (!limiters.passkey.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many passkey requests");
      const challenge = auth.createPasskeyChallenge("register", user.id);
      sendJson(res, 200, {
        challenge,
        rp: { name: "TheFreeOffice", id: relyingPartyId() },
        user: {
          id: b64urlEncode(Buffer.from(user.id, "utf8")),
          name: user.username,
          displayName: user.displayName
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 }
        ],
        timeout: 300000,
        attestation: "none",
        authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
        excludeCredentials: auth.listPasskeys(user.id).map((p) => ({
          type: "public-key",
          id: p.credentialId,
          ...(p.transports ? { transports: p.transports } : {})
        }))
      });
      return true;
    }
    if ((path === "/api/account/passkeys/register" || path === "/api/account/passkeys") && method === "POST") {
      if (!settingsStore.get().methods.passkey) throw tfo(403, "E_METHOD_DISABLED", "Passkeys are disabled");
      if (!limiters.passkey.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many passkey requests");
      const body = await readJson<Record<string, unknown>>(req);
      const challenge = String(body.challenge ?? "");
      const record = challenge ? auth.takePasskeyChallenge(challenge) : undefined;
      if (!record || record.purpose !== "register" || record.userId !== user.id) {
        throw tfo(400, "E_PASSKEY_FAILED", "Passkey registration failed");
      }
      const cred = (body.credential && typeof body.credential === "object" ? body.credential : undefined) as Record<string, unknown> | undefined;
      const responseRaw = cred?.response ?? body.response;
      const response = (responseRaw && typeof responseRaw === "object" ? responseRaw : body) as Record<string, unknown>;
      const clientDataRaw = response.clientDataJSON ?? body.clientDataJSON;
      const attestationRaw = response.attestationObject ?? body.attestationObject;
      const credentialIdInput = String(cred?.id ?? body.credentialId ?? body.id ?? "");
      const transportsRaw = response.transports ?? cred?.transports ?? body.transports;
      const nameRaw = body.name ?? cred?.name;
      try {
        if (typeof clientDataRaw !== "string" || typeof attestationRaw !== "string") throw new Error("missing attestation fields");
        const clientData = parseClientDataJSON(clientDataRaw);
        if (
          clientData.type !== "webauthn.create" ||
          clientData.challenge !== challenge ||
          clientData.crossOrigin === true ||
          !isRelyingOrigin(clientData.origin, req)
        ) {
          throw new Error("invalid clientDataJSON");
        }
        const attestation = parseAttestationObject(b64urlDecode(attestationRaw));
        if (attestation.fmt !== "none" || attestation.attStmt.size > 0) throw new Error("unsupported attestation format");
        const authData = parseAuthenticatorData(attestation.authData);
        if (!authData.rpIdHash.equals(sha256(relyingPartyId())) || !authData.flags.up || !authData.flags.at) {
          throw new Error("invalid authenticator data");
        }
        if (!authData.credentialId || !authData.credentialPublicKeyCose) throw new Error("missing credential data");
        if (credentialIdInput) {
          const given = b64urlDecode(credentialIdInput);
          if (!given.equals(authData.credentialId)) throw new Error("credential id mismatch");
        }
        const credentialIdHash = sha256Hex(authData.credentialId);
        if (auth.findPasskeyByCredentialIdHash(credentialIdHash)) throw tfo(409, "E_PASSKEY_EXISTS", "Passkey already registered");
        const cose = parseCosePublicKey(authData.credentialPublicKeyCose);
        const transports = Array.isArray(transportsRaw)
          ? transportsRaw.map(String).filter((t) => ["usb", "nfc", "ble", "internal", "hybrid"].includes(t))
          : undefined;
        const name =
          typeof nameRaw === "string" && nameRaw.trim()
            ? nameRaw.trim().slice(0, 100)
            : `Passkey ${auth.listPasskeys(user.id).length + 1}`;
        const passkey = auth.addPasskey({
          userId: user.id,
          credentialId: b64urlEncode(authData.credentialId),
          credentialIdHash,
          publicKeyCose: b64urlEncode(authData.credentialPublicKeyCose),
          alg: cose.alg,
          signCount: authData.signCount,
          name,
          ...(transports && transports.length > 0 ? { transports } : {})
        });
        audit.append({ action: "account.passkey.register", actor: user.id, target: passkey.id, outcome: "allow", ip });
        sendJson(res, 201, { passkey: safePasskeyRecord(passkey) });
        return true;
      } catch (err) {
        if ((err as { code?: string }).code === "E_PASSKEY_EXISTS") throw err;
        audit.append({ action: "account.passkey.register", actor: user.id, outcome: "deny", reason: "passkey_failed", ip });
        throw tfo(400, "E_PASSKEY_FAILED", "Passkey registration failed");
      }
    }
    const passkeyMatch = /^\/api\/account\/passkeys\/([^/]+)$/.exec(path);
    if (passkeyMatch && method === "DELETE") {
      const ok = auth.deletePasskey(user.id, decodeURIComponent(passkeyMatch[1]!));
      audit.append({ action: "account.passkey.delete", actor: user.id, target: passkeyMatch[1], outcome: ok ? "allow" : "deny", ip });
      sendJson(res, 200, { ok });
      return true;
    }
    if (path === "/api/account/avatar" && method === "POST") {
      if (!limiters.avatar.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many avatar updates");
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      let data: Buffer;
      if (contentType.includes("application/json")) {
        const body = await readJson<{ dataUrl?: string; image?: string; base64?: string }>(req, 4 * 1024 * 1024);
        const raw = String(body.dataUrl ?? body.image ?? body.base64 ?? "");
        const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(raw);
        if (!match) throw tfo(400, "E_AVATAR_INVALID", "dataUrl must be a base64 PNG, JPEG or WebP image");
        data = Buffer.from(match[2]!.replace(/\s+/g, ""), "base64");
      } else {
        data = await readBody(req, 2 * 1024 * 1024);
      }
      const updated = storeAvatar(user, data);
      audit.append({ action: "account.avatar.update", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { user: authResponseUser(updated), avatarUrl: avatarUrlOf(updated) });
      return true;
    }
    if (path === "/api/account/avatar" && method === "DELETE") {
      const updated = removeAvatar(user);
      audit.append({ action: "account.avatar.delete", actor: user.id, outcome: "allow", ip });
      sendJson(res, 200, { user: authResponseUser(updated), avatarUrl: null });
      return true;
    }

    // ----- Per-user AI provider profiles (encrypted keys, write-only) -----
    if (path === "/api/account/ai/providers" && method === "GET") {
      const list = repo.listUserAiProviders(user.id);
      const def = list.find((p) => p.isDefault) ?? list[0];
      sendJson(res, 200, {
        providers: list.map(publicAiProvider),
        defaultProfileId: def ? def.id : null,
        maxProviders: AI_PROVIDER_LIMITS.maxProfilesPerUser
      });
      return true;
    }
    if (path === "/api/account/ai/providers" && method === "POST") {
      if (!limiters.aiProviderWrite.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI provider updates, try later");
      const body = await readJson<Record<string, unknown>>(req, 32 * 1024);
      if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") {
        throw tfo(400, "E_INVALID_PAYLOAD", "isDefault must be a boolean");
      }
      const existing = repo.listUserAiProviders(user.id);
      if (existing.length >= AI_PROVIDER_LIMITS.maxProfilesPerUser) {
        throw tfo(409, "E_AI_PROVIDER_LIMIT", `At most ${AI_PROVIDER_LIMITS.maxProfilesPerUser} AI provider profiles are allowed per account`);
      }
      const input = validateAiProviderInput(body, { partial: false });
      ensureUniqueProviderName(existing, input.name);
      const now = Date.now();
      const record: UserAiProviderRecord = {
        id: `aip_${randomToken(12)}`,
        userId: user.id,
        name: input.name,
        provider: input.provider,
        endpoint: input.endpoint,
        model: input.model,
        ...(input.apiKeyAction === "set" && input.apiKey !== undefined ? { apiKeyEnc: encryptAiProviderKey(input.apiKey) } : {}),
        isDefault: false,
        createdAt: now,
        updatedAt: now
      };
      repo.insertUserAiProvider(record);
      const makeDefault = existing.length === 0 || body.isDefault === true;
      if (makeDefault) repo.setDefaultUserAiProvider(user.id, record.id);
      const saved = repo.findUserAiProvider(user.id, record.id) ?? { ...record, isDefault: makeDefault };
      audit.append({
        action: "account.ai.provider.create",
        actor: user.id,
        target: record.id,
        outcome: "allow",
        ip,
        metadata: { provider: saved.provider, apiKeySet: Boolean(saved.apiKeyEnc), isDefault: saved.isDefault }
      });
      sendJson(res, 201, { provider: publicAiProvider(saved) });
      return true;
    }
    const aiProviderDefaultMatch = /^\/api\/account\/ai\/providers\/([^/]+)\/default$/.exec(path);
    if (aiProviderDefaultMatch && (method === "POST" || method === "PUT")) {
      if (!limiters.aiProviderWrite.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI provider updates, try later");
      const id = decodeURIComponent(aiProviderDefaultMatch[1]!);
      const current = repo.findUserAiProvider(user.id, id);
      if (!current) throw tfo(404, "E_AI_PROVIDER_NOT_FOUND", "AI provider not found");
      repo.setDefaultUserAiProvider(user.id, id);
      const updated = repo.findUserAiProvider(user.id, id) ?? { ...current, isDefault: true };
      audit.append({
        action: "account.ai.provider.default",
        actor: user.id,
        target: id,
        outcome: "allow",
        ip,
        metadata: { provider: updated.provider }
      });
      sendJson(res, 200, { ok: true, provider: publicAiProvider(updated) });
      return true;
    }
    const aiProviderTestMatch = /^\/api\/account\/ai\/providers\/([^/]+)\/test$/.exec(path);
    if (aiProviderTestMatch && method === "POST") {
      if (!limiters.aiProviderTest.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI provider tests, try later");
      const id = decodeURIComponent(aiProviderTestMatch[1]!);
      const current = repo.findUserAiProvider(user.id, id);
      if (!current) throw tfo(404, "E_AI_PROVIDER_NOT_FOUND", "AI provider not found");
      if (current.provider === "openai-compatible" && !current.apiKeyEnc) {
        throw tfo(400, "E_AI_PROVIDER_KEY_REQUIRED", "API key is required for OpenAI-compatible endpoints");
      }
      try {
        const apiKey = current.apiKeyEnc ? decryptAiProviderKey(current.apiKeyEnc) : undefined;
        const result = await testAiProviderConnection({
          profile: current,
          ...(apiKey !== undefined ? { apiKey } : {}),
          config: aiProxyRuntimeConfig()
        });
        audit.append({
          action: "account.ai.provider.test",
          actor: user.id,
          target: id,
          outcome: "allow",
          ip,
          metadata: { provider: current.provider }
        });
        sendJson(res, 200, result);
      } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? "error";
        audit.append({
          action: "account.ai.provider.test",
          actor: user.id,
          target: id,
          outcome: "deny",
          reason: code,
          ip,
          metadata: { provider: current.provider }
        });
        throw err;
      }
      return true;
    }
    const aiProviderMatch = /^\/api\/account\/ai\/providers\/([^/]+)$/.exec(path);
    if (aiProviderMatch) {
      const id = decodeURIComponent(aiProviderMatch[1]!);
      if (method === "GET") {
        const current = repo.findUserAiProvider(user.id, id);
        if (!current) throw tfo(404, "E_AI_PROVIDER_NOT_FOUND", "AI provider not found");
        sendJson(res, 200, { provider: publicAiProvider(current) });
        return true;
      }
      if (method === "PATCH" || method === "PUT") {
        if (!limiters.aiProviderWrite.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI provider updates, try later");
        const current = repo.findUserAiProvider(user.id, id);
        if (!current) throw tfo(404, "E_AI_PROVIDER_NOT_FOUND", "AI provider not found");
        const body = await readJson<Record<string, unknown>>(req, 32 * 1024);
        if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") {
          throw tfo(400, "E_INVALID_PAYLOAD", "isDefault must be a boolean");
        }
        const input = validateAiProviderInput(body, { partial: true, existing: current });
        ensureUniqueProviderName(repo.listUserAiProviders(user.id), input.name, current.id);
        const fields: string[] = [];
        if (input.name !== current.name) fields.push("name");
        if (input.provider !== current.provider) fields.push("provider");
        if (input.endpoint !== current.endpoint) fields.push("endpoint");
        if (input.model !== current.model) fields.push("model");
        let apiKeyEnc: string | undefined = current.apiKeyEnc;
        if (input.apiKeyAction === "set" && input.apiKey !== undefined) {
          apiKeyEnc = encryptAiProviderKey(input.apiKey);
          fields.push("apiKey");
        } else if (input.apiKeyAction === "clear") {
          apiKeyEnc = undefined;
          fields.push("apiKey");
        }
        const updated: UserAiProviderRecord = {
          id: current.id,
          userId: current.userId,
          name: input.name,
          provider: input.provider,
          endpoint: input.endpoint,
          model: input.model,
          ...(apiKeyEnc ? { apiKeyEnc } : {}),
          isDefault: current.isDefault,
          createdAt: current.createdAt,
          updatedAt: Date.now()
        };
        repo.updateUserAiProvider(updated);
        if (body.isDefault === true) {
          repo.setDefaultUserAiProvider(user.id, current.id);
          fields.push("isDefault");
        }
        const saved = repo.findUserAiProvider(user.id, current.id) ?? updated;
        audit.append({
          action: "account.ai.provider.update",
          actor: user.id,
          target: current.id,
          outcome: "allow",
          ip,
          metadata: { provider: saved.provider, fields: fields.join(",") || "none" }
        });
        sendJson(res, 200, { provider: publicAiProvider(saved) });
        return true;
      }
      if (method === "DELETE") {
        if (!limiters.aiProviderWrite.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI provider updates, try later");
        const current = repo.findUserAiProvider(user.id, id);
        if (!current) throw tfo(404, "E_AI_PROVIDER_NOT_FOUND", "AI provider not found");
        const removed = repo.deleteUserAiProvider(user.id, id);
        let defaultProfileId: string | null = null;
        if (removed) {
          const remaining = repo.listUserAiProviders(user.id);
          if (remaining.length > 0 && !remaining.some((p) => p.isDefault)) {
            repo.setDefaultUserAiProvider(user.id, remaining[0]!.id);
          }
          const after = repo.listUserAiProviders(user.id);
          const def = after.find((p) => p.isDefault) ?? after[0];
          defaultProfileId = def ? def.id : null;
        }
        audit.append({
          action: "account.ai.provider.delete",
          actor: user.id,
          target: id,
          outcome: removed ? "allow" : "deny",
          ip,
          metadata: { wasDefault: current.isDefault }
        });
        sendJson(res, 200, { ok: removed, defaultProfileId });
        return true;
      }
    }
    if (path === "/api/account/ai/chat" && method === "POST") {
      if (!limiters.aiChat.check(user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many AI chat requests, try later");
      let body: unknown;
      try {
        body = await readJson<Record<string, unknown>>(req, config.aiProxy.maxRequestBytes);
      } catch (err) {
        if ((err as { status?: number } | null)?.status === 413) {
          throw tfo(413, "E_AI_REQUEST_TOO_LARGE", "AI request is too large");
        }
        throw err;
      }
      const input = validateAiProxyChatRequest(body);
      const list = repo.listUserAiProviders(user.id);
      const profile = input.profileId
        ? list.find((p) => p.id === input.profileId)
        : list.find((p) => p.isDefault) ?? list[0];
      if (!profile) {
        audit.append({ action: "ai.chat", actor: user.id, outcome: "deny", reason: "no_provider", ip });
        throw tfo(400, "E_AI_PROVIDER_UNCONFIGURED", "No AI provider is configured for this account; configure one in Account settings");
      }
      const metadata = {
        providerId: profile.id,
        provider: profile.provider,
        messages: input.messages.length,
        tools: input.tools?.length ?? 0
      };
      if (profile.provider === "openai-compatible" && !profile.apiKeyEnc) {
        audit.append({ action: "ai.chat", actor: user.id, target: profile.id, outcome: "deny", reason: "key_required", ip });
        throw tfo(400, "E_AI_PROVIDER_KEY_REQUIRED", "API key is required for OpenAI-compatible endpoints");
      }
      try {
        const apiKey = profile.apiKeyEnc ? decryptAiProviderKey(profile.apiKeyEnc) : undefined;
        const result = await runAiProviderChat({
          profile,
          ...(apiKey !== undefined ? { apiKey } : {}),
          request: input,
          config: aiProxyRuntimeConfig()
        });
        audit.append({
          action: "ai.chat",
          actor: user.id,
          target: profile.id,
          outcome: "allow",
          ip,
          metadata
        });
        sendJson(res, 200, result);
      } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? "error";
        audit.append({
          action: "ai.chat",
          actor: user.id,
          target: profile.id,
          outcome: "deny",
          reason: code,
          ip,
          metadata
        });
        throw err;
      }
      return true;
    }
    return false;
  }

  async function handleAvatar(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    let match = /^\/api\/users\/([^/]+)\/avatar$/.exec(path);
    if (!match) match = /^\/api\/avatars\/([^/]+)$/.exec(path);
    if (!match) return false;
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") return false;
    const user = auth.findUserById(decodeURIComponent(match[1]!));
    if (!user?.avatar) throw tfo(404, "E_NOT_FOUND", "Avatar not found");
    let data: Buffer;
    try {
      data = readFileSync(avatarPath(user.avatar.file));
    } catch {
      throw tfo(404, "E_NOT_FOUND", "Avatar not found");
    }
    res.writeHead(200, {
      "content-type": user.avatar.mime,
      "content-length": data.length,
      "cache-control": "private, max-age=300"
    });
    res.end(method === "HEAD" ? undefined : data);
    return true;
  }

  async function handleAdmin(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/admin/") && path !== "/api/admin") return false;
    const ip = normalizeIp(req, config.trustedProxies);
    const method = req.method ?? "GET";
    const { ctx } = requireCookie(req, { csrf: true });
    if (ctx.user.role !== "admin") throw tfo(403, "E_FORBIDDEN", "Admin required");
    const actor = ctx.user.id;

    if (path === "/api/admin/settings" && method === "GET") {
      sendJson(res, 200, {
        settings: settingsStore.get(),
        emailConfigured: mail.configured,
        runtime: { quotaBytes: config.quotaBytes, oidcConfigured: Boolean(config.oidc), database: "sqlite" }
      });
      return true;
    }
    if (path === "/api/admin/settings" && (method === "PATCH" || method === "PUT")) {
      const body = await readJson<Record<string, unknown>>(req);
      const raw = body.settings !== undefined ? body.settings : body;
      const result = applySettingsPatchDetailed(settingsStore.get(), raw);
      let smtpPasswordEnc: string | null | undefined;
      if (result.smtpPassword.action === "set") smtpPasswordEnc = encryptSmtpPassword(result.smtpPassword.password);
      else if (result.smtpPassword.action === "clear") smtpPasswordEnc = null;
      const saved = settingsStore.save(result.settings, { smtpPasswordEnc });
      const rawObj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const smtpUpdated = Object.prototype.hasOwnProperty.call(rawObj, "smtp") && rawObj.smtp !== undefined;
      audit.append({
        action: "admin.settings.update",
        actor,
        outcome: "allow",
        ip,
        metadata: {
          registration_enabled: saved.registration.enabled,
          require_email_verification: saved.registration.requireEmailVerification,
          default_quota_bytes: saved.defaultQuotaBytes,
          smtp_updated: smtpUpdated,
          smtp_enabled: saved.smtp.enabled,
          smtp_password_changed: result.smtpPassword.action !== "keep"
        }
      });
      sendJson(res, 200, { settings: saved, emailConfigured: mail.configured });
      return true;
    }
    if (path === "/api/admin/mail" && method === "GET") {
      sendJson(res, 200, { mail: mailStatusPayload() });
      return true;
    }
    if (path === "/api/admin/mail" && (method === "PATCH" || method === "PUT")) {
      const body = await readJson<Record<string, unknown>>(req);
      const raw = smtpPatchFromBody(body);
      const current = settingsStore.get();
      const result = applySmtpPatchDetailed(current.smtp, raw);
      let smtpPasswordEnc: string | null | undefined;
      if (result.smtpPassword.action === "set") smtpPasswordEnc = encryptSmtpPassword(result.smtpPassword.password);
      else if (result.smtpPassword.action === "clear") smtpPasswordEnc = null;
      const saved = settingsStore.save({ ...current, smtp: result.smtp }, { smtpPasswordEnc });
      audit.append({
        action: "admin.mail.update",
        actor,
        outcome: "allow",
        ip,
        metadata: {
          enabled: saved.smtp.enabled,
          port: saved.smtp.port,
          security: saved.smtp.security,
          password_set: saved.smtp.passwordSet,
          password_changed: result.smtpPassword.action !== "keep"
        }
      });
      sendJson(res, 200, { settings: saved, mail: mailStatusPayload() });
      return true;
    }
    if ((path === "/api/admin/mail" && method === "DELETE") || (path === "/api/admin/mail/reset" && method === "POST")) {
      const saved = settingsStore.resetSmtp();
      const status = mailStatusPayload();
      audit.append({
        action: "admin.mail.reset",
        actor,
        outcome: "allow",
        ip,
        metadata: { configured: status.configured, source: status.source }
      });
      sendJson(res, 200, { settings: saved, mail: status });
      return true;
    }
    if (path === "/api/admin/mail/test" && method === "POST") {
      let auditMode = "send";
      let auditSource: string = mail.source;
      try {
        const rate = limiters.mailTest.check(ip);
        if (!rate.allowed) {
          auditMode = "rate_limited";
          throw tfo(429, "E_RATE_LIMITED", "Too many mail test requests", { retryAfterMs: rate.retryAfterMs });
        }
        const body = await readJson<{ mode?: unknown; to?: unknown; config?: unknown }>(req);
        const mode = body.mode === undefined ? "send" : body.mode;
        if (typeof mode === "string") auditMode = mode;
        if (mode !== "connection" && mode !== "send") {
          throw tfo(400, "E_INVALID_PAYLOAD", "mode must be connection or send", { field: "mode" });
        }
        let to: string | undefined;
        if (mode === "send") {
          let recipient: unknown = body.to;
          if (recipient === undefined || recipient === null || (typeof recipient === "string" && recipient.trim() === "")) {
            recipient = ctx.user.email;
          }
          if (typeof recipient !== "string" || !recipient.trim()) {
            throw tfo(400, "E_EMAIL_INVALID", "Recipient email is required", { field: "to" });
          }
          try {
            to = normalizeEmail(recipient);
          } catch {
            throw tfo(400, "E_EMAIL_INVALID", "Recipient email is invalid", { field: "to" });
          }
        }
        let draftSmtp: SmtpTransportConfig | undefined;
        if (body.config !== undefined) {
          if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) {
            throw tfo(400, "E_INVALID_PAYLOAD", "config must be an object", { field: "config" });
          }
          const current = settingsStore.get().smtp;
          const result = applySmtpPatchDetailed(current, body.config);
          if (!result.smtp.host) throw tfo(400, "E_EMAIL_NOT_CONFIGURED", "Email delivery is not configured");
          let password: string | undefined;
          if (result.smtpPassword.action === "set") password = result.smtpPassword.password;
          else if (result.smtpPassword.action === "clear") password = undefined;
          else password = result.smtp.passwordSet ? decryptStoredSmtpPassword() : undefined;
          draftSmtp = smtpTransportFromSettings(result.smtp, password);
          auditSource = "draft";
        }
        const result: MailTestResult = await mail.test({
          mode,
          ...(to ? { to } : {}),
          ...(draftSmtp ? { draftSmtp } : {})
        });
        audit.append({
          action: "admin.mail.test",
          actor,
          outcome: "allow",
          ip,
          metadata: { mode: result.mode, source: result.source, sent: result.sent, ok: true }
        });
        sendJson(res, 200, result);
      } catch (err) {
        const code = typeof (err as { code?: unknown }).code === "string" ? String((err as { code: string }).code) : "E_EMAIL_SEND_FAILED";
        audit.append({
          action: "admin.mail.test",
          actor,
          outcome: "deny",
          reason: code,
          ip,
          metadata: { mode: auditMode, source: auditSource, ok: false, error_code: code }
        });
        if (err && typeof (err as { status?: unknown }).status === "number") throw err;
        throw mailError("E_EMAIL_SEND_FAILED");
      }
      return true;
    }
    if (path === "/api/admin/users" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      let users = auth.listUsers();
      if (q) {
        users = users.filter(
          (u) => u.username.toLowerCase().includes(q) || u.displayName.toLowerCase().includes(q) || (u.email ?? "").toLowerCase().includes(q)
        );
      }
      const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0);
      const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "100", 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, limitRaw)) : 100;
      const page = users.slice(offset, offset + limit).map(adminUserPayload);
      sendJson(res, 200, { users: page, total: users.length, offset, limit });
      return true;
    }
    if (path === "/api/admin/users" && method === "POST") {
      const body = await readJson<{
        username?: string;
        password?: string;
        displayName?: string;
        email?: string;
        role?: string;
        quotaBytes?: number | null;
        disabled?: boolean;
      }>(req);
      const role = body.role === undefined ? "user" : body.role;
      if (role !== "user" && role !== "admin") throw tfo(400, "E_INVALID_PAYLOAD", "role must be user or admin");
      if (body.disabled !== undefined && typeof body.disabled !== "boolean") throw tfo(400, "E_INVALID_PAYLOAD", "disabled must be boolean");
      const quotaOverride = body.quotaBytes !== undefined ? parseQuotaInput(body.quotaBytes) : undefined;
      const email = body.email !== undefined && body.email !== null && String(body.email).trim() !== "" ? String(body.email) : undefined;
      let user = await auth.createUser(
        String(body.username ?? ""),
        String(body.password ?? ""),
        body.displayName ? String(body.displayName) : undefined,
        role,
        email
      );
      if (quotaOverride !== undefined) user = auth.setQuotaBytes(user.id, quotaOverride);
      if (body.disabled === true) user = auth.setDisabled(user.id, true);
      audit.append({ action: "admin.user.create", actor, target: user.id, outcome: "allow", ip, metadata: { role: user.role } });
      sendJson(res, 201, { user: adminUserPayload(user) });
      return true;
    }
    if (path === "/api/admin/audit" && method === "GET") {
      const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "200", 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(1000, Math.max(1, limitRaw)) : 200;
      const action = url.searchParams.get("action") ?? "";
      const actorFilter = url.searchParams.get("actor") ?? "";
      const outcome = url.searchParams.get("outcome") ?? "";
      let events = audit.readAll(1000);
      if (action) events = events.filter((e) => e.action === action);
      if (actorFilter) events = events.filter((e) => e.actor === actorFilter);
      if (outcome) events = events.filter((e) => e.outcome === outcome);
      events = events.slice(-limit);
      sendJson(res, 200, { events });
      return true;
    }
    const resetMatch = /^\/api\/admin\/users\/([^/]+)\/reset-password$/.exec(path);
    if (resetMatch && method === "POST") {
      const target = auth.findUserById(decodeURIComponent(resetMatch[1]!));
      if (!target) throw tfo(404, "E_USER_NOT_FOUND", "User not found");
      const body = await readJson<{ newPassword?: string }>(req);
      let newPassword: string;
      let generated = false;
      if (body.newPassword === undefined) {
        newPassword = randomToken(18);
        generated = true;
      } else {
        newPassword = String(body.newPassword);
      }
      await auth.changePassword(target.id, newPassword);
      auth.rotateUserSessions(target.id);
      manager.closeUserConnections(target.id);
      audit.append({ action: "admin.user.reset_password", actor, target: target.id, outcome: "allow", ip });
      sendJson(res, 200, { ok: true, ...(generated ? { password: newPassword } : {}) });
      return true;
    }
    const userMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(path);
    if (userMatch) {
      const target = auth.findUserById(decodeURIComponent(userMatch[1]!));
      if (!target) throw tfo(404, "E_USER_NOT_FOUND", "User not found");
      if (method === "GET") {
        sendJson(res, 200, {
          user: adminUserPayload(target),
          sessions: auth.listSessions(target.id).map((s) => ({
            id: s.id,
            current: false,
            createdAt: s.createdAt,
            expiresAt: s.expiresAt,
            ip: s.ip,
            userAgent: s.userAgent
          })),
          passkeys: auth.listPasskeys(target.id).map(safePasskeyRecord)
        });
        return true;
      }
      if (method === "PATCH") {
        const body = await readJson<{
          displayName?: string;
          email?: string | null;
          role?: string;
          disabled?: boolean;
          quotaBytes?: number | null;
        }>(req);
        let nextRole: "admin" | "user" | undefined;
        if (body.role !== undefined) {
          if (body.role !== "admin" && body.role !== "user") throw tfo(400, "E_INVALID_PAYLOAD", "role must be user or admin");
          nextRole = body.role;
        }
        let nextDisabled: boolean | undefined;
        if (body.disabled !== undefined) {
          if (typeof body.disabled !== "boolean") throw tfo(400, "E_INVALID_PAYLOAD", "disabled must be boolean");
          nextDisabled = body.disabled;
        }
        ensureNotLastAdmin(target, {
          ...(nextRole ? { role: nextRole } : {}),
          ...(nextDisabled !== undefined ? { disabled: nextDisabled } : {})
        });
        const nextQuota = body.quotaBytes !== undefined ? parseQuotaInput(body.quotaBytes) : undefined;
        let nextDisplayName: string | undefined;
        if (body.displayName !== undefined) {
          nextDisplayName = String(body.displayName).trim();
          if (!nextDisplayName || nextDisplayName.length > 100) throw tfo(400, "E_INVALID_PAYLOAD", "displayName must be 1-100 characters");
        }
        let nextEmail: string | null | undefined;
        if (body.email !== undefined) {
          if (body.email === null) {
            nextEmail = null;
          } else {
            nextEmail = normalizeEmail(String(body.email));
            const existing = auth.findUserByEmail(nextEmail);
            if (existing && existing.id !== target.id) throw tfo(409, "E_EMAIL_EXISTS", "Email address already registered");
          }
        }
        let updated = target;
        const changed: string[] = [];
        if (nextDisplayName !== undefined) {
          updated = auth.updateDisplayName(target.id, nextDisplayName);
          changed.push("displayName");
        }
        if (nextEmail !== undefined) {
          if (nextEmail === null) {
            updated = auth.clearEmail(target.id);
            changed.push("email");
          } else if (nextEmail !== updated.email) {
            updated = auth.setEmail(target.id, nextEmail);
            changed.push("email");
          }
        }
        if (nextRole && nextRole !== updated.role) {
          updated = auth.setRole(target.id, nextRole);
          auth.rotateUserSessions(target.id);
          manager.closeUserConnections(target.id);
          changed.push("role");
        }
        if (nextDisabled !== undefined && Boolean(updated.disabled) !== nextDisabled) {
          updated = auth.setDisabled(target.id, nextDisabled);
          if (nextDisabled) {
            auth.revokeAllSessions(target.id);
            manager.closeUserConnections(target.id);
          }
          changed.push("disabled");
        }
        if (nextQuota !== undefined) {
          updated = auth.setQuotaBytes(target.id, nextQuota);
          changed.push("quotaBytes");
        }
        audit.append({ action: "admin.user.update", actor, target: target.id, outcome: "allow", ip, metadata: { fields: changed.join(",") || "none" } });
        sendJson(res, 200, { user: adminUserPayload(updated) });
        return true;
      }
      if (method === "DELETE") {
        if (target.id === actor) throw tfo(400, "E_INVALID_PAYLOAD", "Cannot delete your own account");
        ensureNotLastAdmin(target, { disabled: true });
        const oldAvatar = target.avatar;
        const ok = auth.deleteUser(target.id);
        if (oldAvatar) {
          try {
            unlinkSync(avatarPath(oldAvatar.file));
          } catch {
            /* ignore missing file */
          }
        }
        manager.closeUserConnections(target.id);
        audit.append({ action: "admin.user.delete", actor, target: target.id, outcome: ok ? "allow" : "deny", ip });
        sendJson(res, 200, { ok });
        return true;
      }
    }
    return false;
  }

  async function handleDocs(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (path !== "/api/docs" && !path.startsWith("/api/docs/")) return false;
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
        const pdf = Buffer.from(exportPdfDocument(snap.data));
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

  async function handleAiTools(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/ai/tools/")) return false;
    const method = req.method ?? "GET";
    const ip = normalizeIp(req, config.trustedProxies);
    if (path === "/api/ai/tools/config" && method === "GET") {
      requireTop(req, { csrf: false });
      sendJson(res, 200, aiToolsConfigPayload(config.aiTools));
      return true;
    }
    if (path === "/api/ai/tools/web-search" && method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      if (!limiters.aiWebSearch.check(ctx.user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many web search requests, try later");
      const body = await readJson<Record<string, unknown>>(req, 16 * 1024);
      try {
        const result = await runWebSearch(body, config.aiTools.webSearch);
        audit.append({
          action: "ai.tools.web_search",
          actor: ctx.user.id,
          outcome: "allow",
          ip,
          metadata: { provider: result.provider, resultCount: result.count, truncated: result.truncated }
        });
        sendJson(res, 200, result);
      } catch (err) {
        audit.append({
          action: "ai.tools.web_search",
          actor: ctx.user.id,
          outcome: "deny",
          reason: (err as { code?: string }).code ?? "error",
          ip
        });
        throw err;
      }
      return true;
    }
    if (path === "/api/ai/tools/web-fetch" && method === "POST") {
      const ctx = requireTop(req, { csrf: true });
      if (!limiters.aiWebFetch.check(ctx.user.id).allowed) throw tfo(429, "E_RATE_LIMITED", "Too many web fetch requests, try later");
      const body = await readJson<Record<string, unknown>>(req, 16 * 1024);
      if (!config.aiTools.webFetch.enabled) throw tfo(503, "E_WEB_FETCH_UNAVAILABLE", "Web fetch is not enabled on this server");
      let maxChars = config.aiTools.webFetch.maxChars;
      if (body.maxChars !== undefined && body.maxChars !== null) {
        if (typeof body.maxChars !== "number" || !Number.isInteger(body.maxChars) || body.maxChars < 1 || body.maxChars > WEB_FETCH_MAX_CHARS) {
          throw tfo(400, "E_INVALID_PAYLOAD", `maxChars must be an integer between 1 and ${WEB_FETCH_MAX_CHARS}`);
        }
        maxChars = Math.min(body.maxChars, config.aiTools.webFetch.maxChars);
      }
      try {
        const result = await fetchWebPage(body.url, {
          timeoutMs: config.aiTools.webFetch.timeoutMs,
          maxChars,
          maxUrlChars: config.aiTools.webFetch.maxUrlChars,
          maxCompressedBytes: config.aiTools.webFetch.maxCompressedBytes,
          maxBodyBytes: config.aiTools.webFetch.maxBodyBytes
        });
        let host = "";
        try {
          host = new URL(result.finalUrl).hostname.slice(0, 200);
        } catch {
          host = "";
        }
        audit.append({
          action: "ai.tools.web_fetch",
          actor: ctx.user.id,
          outcome: "allow",
          ip,
          metadata: { host, upstreamStatus: result.status, contentType: result.contentType, truncated: result.truncated }
        });
        sendJson(res, 200, result);
      } catch (err) {
        audit.append({
          action: "ai.tools.web_fetch",
          actor: ctx.user.id,
          outcome: "deny",
          reason: (err as { code?: string }).code ?? "error",
          ip
        });
        throw err;
      }
      return true;
    }
    if (path === "/api/ai/tools/config" || path === "/api/ai/tools/web-search" || path === "/api/ai/tools/web-fetch") {
      res.setHeader("Allow", path === "/api/ai/tools/config" ? "GET" : "POST");
      throw tfo(405, "E_METHOD_NOT_ALLOWED", "Method not allowed");
    }
    return false;
  }

  async function handleConnectors(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    if (path !== "/api/connectors" && !path.startsWith("/api/connectors/")) return false;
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
    if (pathname === "/m" || pathname.startsWith("/m/")) {
      res.writeHead(301, { location: "/", "cache-control": "no-cache" });
      res.end();
      return true;
    }
    const rootRaw = config.uiDir;
    if (!rootRaw) return false;
    const root = resolve(rootRaw);
    if (!existsSync(root)) return false;
    let rel = pathname;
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
    if (await handleAccount(req, res, url)) return;
    if (await handleAvatar(req, res, url)) return;
    if (await handleAdmin(req, res, url)) return;
    if (await handleDocs(req, res, url)) return;
    if (await handleAiTools(req, res, url)) return;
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
    db: database,
    settings: settingsStore,
    mail,
    manager,
    viewHub,
    server,
    async listen(port = config.port, host = config.host) {
      // Restore/migrate persisted documents from standard-format files before any HTTP/WS request.
      await store.ready();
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
      database.close();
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
