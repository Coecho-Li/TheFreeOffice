/**
 * U-022 admin SMTP/mail management tests: full-field validation, admin/CSRF
 * permissions, encrypted write-only password semantics, dynamic runtime
 * precedence (admin settings > outbox > env SMTP > none), env URL mapping,
 * reset/fallback, restart persistence, audit redaction, outbox and local
 * fake SMTP server connection/send tests (auth failure, connect failure,
 * timeout, send failure), rate limiting and dynamic verification emails.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type TfoApp } from "../src/app.ts";
import { loadConfig, type ServerConfig } from "../src/config.ts";
import { SqliteAuthRepository } from "../src/db.ts";

const PASSWORD = "correct horse battery";

interface TestClient {
  cookie: string;
  csrf: string;
  user: { id: string; username: string; role: string; email?: string | null; emailVerified?: boolean };
}

interface JsonResult<T> {
  status: number;
  body: T;
  res: Response;
}

interface SmtpView {
  enabled: boolean;
  host: string;
  port: number;
  security: "tls" | "starttls" | "none";
  username: string;
  from: string;
  passwordSet: boolean;
}

interface MailView {
  configured: boolean;
  source: "settings" | "env" | "outbox" | "none";
  enabled: boolean;
  host: string | null;
  port: number | null;
  security: "tls" | "starttls" | "none" | null;
  username: string;
  from: { raw: string; displayName: string | null; address: string };
  passwordSet: boolean;
  fallback: { envConfigured: boolean; outboxConfigured: boolean; available: boolean };
  capabilities: {
    registrationEmailVerification: boolean;
    emailCodeLogin: boolean;
    emailChangeVerification: boolean;
  };
}

interface SettingsView {
  registration: { enabled: boolean; requireEmailVerification: boolean };
  defaultQuotaBytes: number;
  methods: { password: boolean; oidc: boolean; passkey: boolean; totp: boolean; emailCode: boolean };
  smtp: SmtpView;
}

interface MailStatusResponse {
  mail: MailView;
}

interface MailSettingsResponse {
  settings: SettingsView;
  mail: MailView;
}

interface SettingsResponse {
  settings: SettingsView;
  emailConfigured: boolean;
  runtime: { quotaBytes: number; oidcConfigured: boolean; database: string };
}

interface AuthConfigResponse {
  emailConfigured: boolean;
  registration: { enabled: boolean; requireEmailVerification: boolean };
  methods: { password: boolean; oidc: boolean; passkey: boolean; totp: boolean; emailCode: boolean };
}

interface ErrorResponse {
  error: { code: string; message: string; retryable: boolean; details?: Record<string, unknown> };
}

interface AuditResponse {
  events: { action: string; outcome: string; reason?: string; metadata?: Record<string, string | number | boolean> }[];
}

interface MailTestSuccess {
  ok: true;
  mode: "connection" | "send";
  source: "settings" | "env" | "outbox" | "draft";
  to: string | null;
  host: string | null;
  port: number | null;
  security: "tls" | "starttls" | "none" | null;
  authenticated: boolean;
  sent: boolean;
  latencyMs: number;
}

function cookieOf(res: Response): string {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  return list
    .filter(Boolean)
    .map((c) => c.split(";")[0]!)
    .join("; ");
}

function makeConfig(dir: string, env: Record<string, string> = {}): ServerConfig {
  const config = loadConfig({
    TFO_DATA_DIR: dir,
    PORT: "0",
    TFO_PUBLIC_URL: "http://127.0.0.1:0",
    TFO_CONNECTOR_SECRET: "test-secret-material",
    TFO_SECRET_KEY: "test-app-secret",
    ...env
  });
  config.host = "127.0.0.1";
  config.port = 0;
  return config;
}

async function startApp(dir: string, env: Record<string, string> = {}): Promise<{ app: TfoApp; base: string }> {
  const app = createApp(makeConfig(dir, env));
  const { url } = await app.listen(0, "127.0.0.1");
  return { app, base: url };
}

async function jsonRequest<T = Record<string, unknown>>(
  base: string,
  path: string,
  opts: { method?: string; cookie?: string; csrf?: string; body?: unknown } = {}
): Promise<JsonResult<T>> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? "GET",
    headers,
    ...(body !== undefined ? { body } : {})
  });
  const raw = await res.text();
  let parsed: unknown;
  try {
    parsed = raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    parsed = raw;
  }
  return { status: res.status, body: parsed as T, res };
}

async function register(
  base: string,
  username: string,
  opts: { password?: string; email?: string } = {}
): Promise<TestClient> {
  const r = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register", {
    method: "POST",
    body: {
      username,
      password: opts.password ?? PASSWORD,
      displayName: username,
      ...(opts.email ? { email: opts.email } : {})
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { cookie: cookieOf(r.res), csrf: r.body.csrfToken, user: r.body.user };
}

async function login(base: string, username: string, password = PASSWORD): Promise<TestClient> {
  const r = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/login", {
    method: "POST",
    body: { username, password }
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { cookie: cookieOf(r.res), csrf: r.body.csrfToken, user: r.body.user };
}

interface OutboxMail {
  to: string;
  from: string;
  subject: string;
  text: string;
}

function outboxMail(outboxDir: string, to?: string): OutboxMail[] {
  const file = join(outboxDir, "outbox.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutboxMail)
    .filter((mail) => to === undefined || mail.to === to);
}

function latestEmailCodeFromText(text: string): string {
  const match = /code is (\d{6})/.exec(text);
  assert.ok(match, `expected verification code in mail text: ${text}`);
  return match[1]!;
}

interface FakeMessage {
  from: string;
  to: string;
  raw: string;
}

interface FakeSmtpOptions {
  authMechanisms?: "PLAIN" | "LOGIN" | "NONE";
  rejectAuth?: boolean;
  rejectRcpt?: boolean;
  rejectData?: boolean;
  silent?: boolean;
  starttlsAdvertised?: boolean;
}

interface FakeSmtpServer {
  port: number;
  messages: FakeMessage[];
  connectionCount(): number;
  close(): Promise<void>;
}

/** Minimal plain-SMTP test double supporting AUTH PLAIN/LOGIN and DATA capture. */
async function startFakeSmtp(opts: FakeSmtpOptions = {}): Promise<FakeSmtpServer> {
  const messages: FakeMessage[] = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const server: NetServer = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    if (opts.silent) return;
    socket.write("220 fake.local ESMTP TheFreeOffice test\r\n");
    let buffer = "";
    let inData = false;
    let dataLines: string[] = [];
    let from = "";
    let to = "";
    let authStage: "none" | "login-user" | "login-pass" = "none";
    let pendingAuthPlain = false;
    let pendingLoginUser = "";
    const mechanism = opts.authMechanisms ?? "PLAIN";
    const write = (line: string) => socket.write(`${line}\r\n`);
    const finishAuth = (user: string, pass: string) => {
      if (!opts.rejectAuth && user === "mailer@example.com" && pass === "s3cret-pass") {
        write("235 2.7.0 Authentication successful");
      } else {
        write("535 5.7.8 Authentication credentials invalid");
      }
    };
    const writeEhlo = () => {
      const capabilities: string[] = [];
      if (opts.starttlsAdvertised) capabilities.push("STARTTLS");
      if (mechanism === "PLAIN") capabilities.push("AUTH PLAIN");
      else if (mechanism === "LOGIN") capabilities.push("AUTH LOGIN");
      if (capabilities.length === 0) {
        write("250 fake.local");
        return;
      }
      write("250-fake.local");
      capabilities.forEach((cap, index) => {
        write(`${index === capabilities.length - 1 ? "250 " : "250-"}${cap}`);
      });
    };
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        if (inData) {
          if (line === ".") {
            inData = false;
            if (opts.rejectData) {
              write("550 message rejected");
            } else {
              messages.push({ from, to, raw: dataLines.join("\r\n") });
              write("250 OK queued");
            }
            dataLines = [];
          } else {
            dataLines.push(line);
          }
          continue;
        }
        if (authStage === "login-user") {
          pendingLoginUser = Buffer.from(line, "base64").toString("utf8");
          authStage = "login-pass";
          write("334 UGFzc3dvcmQ6");
          continue;
        }
        if (authStage === "login-pass") {
          authStage = "none";
          finishAuth(pendingLoginUser, Buffer.from(line, "base64").toString("utf8"));
          continue;
        }
        if (pendingAuthPlain) {
          pendingAuthPlain = false;
          const parts = Buffer.from(line, "base64").toString("utf8").split("\0");
          finishAuth(parts[1] ?? "", parts[2] ?? "");
          continue;
        }
        const upper = line.toUpperCase();
        if (upper === "EHLO LOCALHOST" || upper === "HELO LOCALHOST") {
          writeEhlo();
          continue;
        }
        if (upper === "STARTTLS") {
          write("220 Ready to start TLS");
          continue;
        }
        if (upper.startsWith("AUTH PLAIN")) {
          const token = line.slice("AUTH PLAIN".length).trim();
          if (!token) {
            pendingAuthPlain = true;
            write("334 ");
            continue;
          }
          const parts = Buffer.from(token, "base64").toString("utf8").split("\0");
          finishAuth(parts[1] ?? "", parts[2] ?? "");
          continue;
        }
        if (upper === "AUTH LOGIN") {
          authStage = "login-user";
          write("334 VXNlcm5hbWU6");
          continue;
        }
        if (upper.startsWith("MAIL FROM:")) {
          from = line.slice(10).trim();
          write("250 OK");
          continue;
        }
        if (upper.startsWith("RCPT TO:")) {
          if (opts.rejectRcpt) {
            write("550 mailbox unavailable");
            continue;
          }
          to = line.slice(8).trim();
          write("250 OK");
          continue;
        }
        if (upper === "DATA") {
          inData = true;
          dataLines = [];
          write("354 End data with <CR><LF>.<CR><LF>");
          continue;
        }
        if (upper === "QUIT") {
          write("221 Bye");
          socket.end();
          continue;
        }
        if (upper === "RSET") {
          write("250 OK");
          continue;
        }
        write("250 OK");
      }
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    messages,
    connectionCount: () => connections,
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolveClose());
      })
  };
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  return port;
}

function assertNoSecret(value: unknown, ...secrets: string[]): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `response/audit leaked secret ${secret}`);
  }
}

test("U-022: admin mail API validates fields, encrypts passwords, preserves/clears/resets and falls back to outbox", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-settings-"));
  const outbox = join(dir, "outbox");
  const { app, base } = await startApp(dir, { TFO_EMAIL_OUTBOX_DIR: outbox, TFO_SMTP_TIMEOUT_MS: "500" });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    assert.equal(admin.user.role, "admin");
    const bob = await register(base, "bob", { email: "bob@example.com" });

    // Unauthenticated, non-admin and missing CSRF are rejected.
    const unauth = await jsonRequest<ErrorResponse>(base, "/api/admin/mail");
    assert.equal(unauth.status, 401);
    assert.equal(unauth.body.error.code, "E_UNAUTHORIZED");
    const forbidden = await jsonRequest<ErrorResponse>(base, "/api/admin/mail", { cookie: bob.cookie });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, "E_FORBIDDEN");
    const noCsrf = await jsonRequest<ErrorResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      body: { enabled: false }
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.error.code, "E_CSRF");

    // Defaults: admin SMTP disabled, outbox fallback active.
    const status0 = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(status0.status, 200, JSON.stringify(status0.body));
    assert.equal(status0.body.mail.configured, true);
    assert.equal(status0.body.mail.source, "outbox");
    assert.equal(status0.body.mail.enabled, false);
    assert.equal(status0.body.mail.host, null);
    assert.equal(status0.body.mail.port, null);
    assert.equal(status0.body.mail.security, null);
    assert.equal(status0.body.mail.username, "");
    assert.deepEqual(status0.body.mail.from, {
      raw: "TheFreeOffice <no-reply@localhost>",
      displayName: "TheFreeOffice",
      address: "no-reply@localhost"
    });
    assert.equal(status0.body.mail.passwordSet, false);
    assert.deepEqual(status0.body.mail.fallback, { envConfigured: false, outboxConfigured: true, available: true });
    assert.deepEqual(status0.body.mail.capabilities, {
      registrationEmailVerification: true,
      emailCodeLogin: true,
      emailChangeVerification: true
    });

    const authConfig0 = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfig0.status, 200);
    assert.equal(authConfig0.body.emailConfigured, true);

    const settings0 = await jsonRequest<SettingsResponse>(base, "/api/admin/settings", { cookie: admin.cookie });
    assert.equal(settings0.status, 200);
    assert.equal(settings0.body.emailConfigured, true);
    assert.deepEqual(settings0.body.settings.smtp, {
      enabled: false,
      host: "",
      port: 587,
      security: "starttls",
      username: "",
      from: "TheFreeOffice <no-reply@localhost>",
      passwordSet: false
    });

    // Field-level validation failures return E_INVALID_PAYLOAD with details.field and persist nothing.
    const invalidCases: { body: unknown; field: string }[] = [
      { body: { port: 0 }, field: "smtp.port" },
      { body: { port: 65536 }, field: "smtp.port" },
      { body: { port: 1.5 }, field: "smtp.port" },
      { body: { port: "587" }, field: "smtp.port" },
      { body: { host: "bad host" }, field: "smtp.host" },
      { body: { host: "" }, field: "smtp.host" },
      { body: { host: "smtp.example.com\r\nX: y" }, field: "smtp.host" },
      { body: { security: "ssl" }, field: "smtp.security" },
      { body: { from: "not-an-email" }, field: "smtp.from" },
      { body: { from: "Name <a@example.com>\r\nBcc: evil@example.com" }, field: "smtp.from" },
      { body: { from: { displayName: "Bad<Name", address: "a@example.com" } }, field: "smtp.from.displayName" },
      { body: { from: { address: "not-an-email" } }, field: "smtp.from.address" },
      { body: { enabled: true }, field: "smtp.host" },
      { body: { username: "bad\nuser" }, field: "smtp.username" },
      { body: { password: "bad\npass" }, field: "smtp.password" },
      { body: { password: "abc", clearPassword: true }, field: "smtp.password" },
      { body: { enabled: "yes" }, field: "smtp.enabled" }
    ];
    for (const item of invalidCases) {
      const res = await jsonRequest<ErrorResponse>(base, "/api/admin/mail", {
        method: "PATCH",
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: item.body
      });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(item.body)}, got ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, "E_INVALID_PAYLOAD");
      assert.equal(res.body.error.details?.field, item.field);
    }
    const invalidSettings = await jsonRequest<ErrorResponse>(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { settings: { smtp: { port: 70000 } } }
    });
    assert.equal(invalidSettings.status, 400);
    assert.equal(invalidSettings.body.error.code, "E_INVALID_PAYLOAD");
    assert.equal(invalidSettings.body.error.details?.field, "smtp.port");
    const stillDefault = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(stillDefault.body.mail.source, "outbox");
    assert.equal(stillDefault.body.mail.passwordSet, false);

    // Save full SMTP configuration with password; response never contains the password.
    const saved = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        enabled: true,
        host: "smtp.example.com",
        port: 587,
        security: "starttls",
        username: "mailer@example.com",
        password: "s3cret-pass",
        from: { displayName: "Support", address: "support@example.com" }
      }
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.settings.smtp, {
      enabled: true,
      host: "smtp.example.com",
      port: 587,
      security: "starttls",
      username: "mailer@example.com",
      from: "Support <support@example.com>",
      passwordSet: true
    });
    assert.equal(saved.body.mail.configured, true);
    assert.equal(saved.body.mail.source, "settings");
    assert.equal(saved.body.mail.enabled, true);
    assert.equal(saved.body.mail.host, "smtp.example.com");
    assert.equal(saved.body.mail.port, 587);
    assert.equal(saved.body.mail.security, "starttls");
    assert.equal(saved.body.mail.username, "mailer@example.com");
    assert.deepEqual(saved.body.mail.from, {
      raw: "Support <support@example.com>",
      displayName: "Support",
      address: "support@example.com"
    });
    assert.equal(saved.body.mail.passwordSet, true);
    assertNoSecret(saved.body, "s3cret-pass", "passwordEnc");

    // Password is encrypted in SQLite, never stored as plaintext and never audited.
    const enc1 = app.settings.getSmtpPasswordEnc();
    assert.ok(enc1, "expected encrypted SMTP password");
    assert.equal(enc1.startsWith("v1:"), true);
    assertNoSecret(enc1, "s3cret-pass");
    const repo = new SqliteAuthRepository(app.db);
    const persisted = repo.getSettings();
    if (!persisted?.smtp) throw new Error("expected persisted SMTP settings");
    assert.equal(persisted.smtp.passwordEnc, enc1);
    assertNoSecret(persisted, "s3cret-pass");
    const auditFile = app.audit.file;
    assert.equal(readFileSync(auditFile, "utf8").includes("s3cret-pass"), false);
    const fetched = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.mail.source, "settings");
    assert.equal(fetched.body.mail.passwordSet, true);
    assertNoSecret(fetched.body, "s3cret-pass", "passwordEnc");
    const settingsAfter = await jsonRequest<SettingsResponse>(base, "/api/admin/settings", { cookie: admin.cookie });
    assert.equal(settingsAfter.status, 200);
    assert.equal(settingsAfter.body.settings.smtp.passwordSet, true);
    assertNoSecret(settingsAfter.body, "s3cret-pass", "passwordEnc");

    // Blank/omitted password preserves the stored encrypted password across PATCH/PUT/settings updates.
    const blankPwd = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { host: "smtp2.example.com", port: 465, security: "tls", password: "" }
    });
    assert.equal(blankPwd.status, 200, JSON.stringify(blankPwd.body));
    assert.equal(blankPwd.body.settings.smtp.passwordSet, true);
    assert.equal(blankPwd.body.settings.smtp.host, "smtp2.example.com");
    assert.equal(blankPwd.body.settings.smtp.port, 465);
    assert.equal(blankPwd.body.settings.smtp.security, "tls");
    assert.equal(blankPwd.body.settings.smtp.username, "mailer@example.com");
    assert.equal(blankPwd.body.settings.smtp.from, "Support <support@example.com>");
    assert.equal(app.settings.getSmtpPasswordEnc(), enc1);
    assertNoSecret(blankPwd.body, "s3cret-pass");

    const omittedPwd = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PUT",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { username: "other@example.com" }
    });
    assert.equal(omittedPwd.status, 200, JSON.stringify(omittedPwd.body));
    assert.equal(omittedPwd.body.settings.smtp.username, "other@example.com");
    assert.equal(omittedPwd.body.settings.smtp.passwordSet, true);
    assert.equal(app.settings.getSmtpPasswordEnc(), enc1);

    const nested = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { smtp: { host: "smtp3.example.com" } }
    });
    assert.equal(nested.status, 200);
    assert.equal(nested.body.settings.smtp.host, "smtp3.example.com");
    assert.equal(nested.body.settings.smtp.passwordSet, true);
    assert.equal(app.settings.getSmtpPasswordEnc(), enc1);

    const viaSettings = await jsonRequest<{ settings: SettingsView; emailConfigured: boolean }>(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        settings: {
          smtp: { port: 2525, from: "Plain <plain@example.com>" },
          defaultQuotaBytes: 134217728
        }
      }
    });
    assert.equal(viaSettings.status, 200, JSON.stringify(viaSettings.body));
    assert.equal(viaSettings.body.emailConfigured, true);
    assert.equal(viaSettings.body.settings.smtp.port, 2525);
    assert.equal(viaSettings.body.settings.smtp.from, "Plain <plain@example.com>");
    assert.equal(viaSettings.body.settings.smtp.passwordSet, true);
    assert.equal(app.settings.getSmtpPasswordEnc(), enc1);
    assertNoSecret(viaSettings.body, "s3cret-pass");
    const afterSettings = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(afterSettings.body.mail.source, "settings");
    assert.equal(afterSettings.body.mail.port, 2525);
    assert.equal(afterSettings.body.mail.from.address, "plain@example.com");
    assert.equal(afterSettings.body.mail.from.displayName, "Plain");

    // Clear password via clearPassword and via password:null; other fields remain.
    const cleared = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { clearPassword: true }
    });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.settings.smtp.passwordSet, false);
    assert.equal(cleared.body.mail.passwordSet, false);
    assert.equal(cleared.body.settings.smtp.host, "smtp3.example.com");
    assert.equal(cleared.body.settings.smtp.port, 2525);
    assert.equal(app.settings.getSmtpPasswordEnc(), undefined);

    const resetPassword = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { password: "another-secret" }
    });
    assert.equal(resetPassword.status, 200);
    assert.equal(resetPassword.body.settings.smtp.passwordSet, true);
    const enc2 = app.settings.getSmtpPasswordEnc();
    assert.ok(enc2);
    assert.notEqual(enc2, enc1);
    assertNoSecret(enc2, "another-secret");
    const clearedNull = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { password: null }
    });
    assert.equal(clearedNull.status, 200);
    assert.equal(clearedNull.body.settings.smtp.passwordSet, false);
    assert.equal(app.settings.getSmtpPasswordEnc(), undefined);

    // Capability flags combine active mail with effective policy switches.
    const policy = await jsonRequest<{ settings: SettingsView }>(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { settings: { registration: { enabled: true, requireEmailVerification: false }, methods: { emailCode: false } } }
    });
    assert.equal(policy.status, 200);
    const capSettings = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(capSettings.body.mail.source, "settings");
    assert.deepEqual(capSettings.body.mail.capabilities, {
      registrationEmailVerification: true,
      emailCodeLogin: false,
      emailChangeVerification: true
    });

    // Disabling admin SMTP falls back to outbox without clearing the stored password.
    const third = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { password: "third-secret", enabled: false }
    });
    assert.equal(third.status, 200);
    assert.equal(third.body.settings.smtp.enabled, false);
    assert.equal(third.body.settings.smtp.passwordSet, true);
    assert.equal(third.body.mail.enabled, false);
    assert.equal(third.body.mail.source, "outbox");
    assert.equal(third.body.mail.configured, true);
    assert.equal(third.body.mail.host, null);
    assert.equal(third.body.mail.port, null);
    assert.equal(third.body.mail.security, null);
    assert.equal(third.body.mail.passwordSet, true);
    assert.equal(third.body.mail.from.raw, "TheFreeOffice <no-reply@localhost>");
    const authConfigFallback = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfigFallback.body.emailConfigured, true);
    const outboxFile = join(outbox, "outbox.jsonl");
    assert.equal(existsSync(outboxFile), false);

    // Re-enable and reset defaults: clears password, resets SMTP fields, preserves other settings, falls back to outbox.
    const reenabled = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        enabled: true,
        host: "smtp4.example.com",
        port: 2526,
        security: "none",
        username: "reset@example.com",
        password: "reset-secret",
        from: "Reset <reset@example.com>"
      }
    });
    assert.equal(reenabled.status, 200, JSON.stringify(reenabled.body));
    assert.equal(reenabled.body.mail.source, "settings");
    const reset = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "DELETE",
      cookie: admin.cookie,
      csrf: admin.csrf
    });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.deepEqual(reset.body.settings.smtp, {
      enabled: false,
      host: "",
      port: 587,
      security: "starttls",
      username: "",
      from: "TheFreeOffice <no-reply@localhost>",
      passwordSet: false
    });
    assert.equal(reset.body.settings.defaultQuotaBytes, 134217728);
    assert.equal(reset.body.settings.methods.emailCode, false);
    assert.equal(reset.body.mail.source, "outbox");
    assert.equal(reset.body.mail.passwordSet, false);
    assert.equal(reset.body.mail.configured, true);
    assert.equal(app.settings.getSmtpPasswordEnc(), undefined);
    assertNoSecret(reset.body, "reset-secret");

    const resetPost = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail/reset", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf
    });
    assert.equal(resetPost.status, 200, JSON.stringify(resetPost.body));
    assert.equal(resetPost.body.mail.source, "outbox");
    assert.equal(resetPost.body.settings.smtp.passwordSet, false);

    // Audit events exist for updates/resets and contain only non-secret metadata.
    const auditUpdates = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.mail.update", {
      cookie: admin.cookie
    });
    assert.equal(auditUpdates.status, 200);
    assert.ok(auditUpdates.body.events.length > 0);
    for (const event of auditUpdates.body.events) {
      assert.equal(event.outcome, "allow");
      assert.equal(typeof event.metadata?.password_set, "boolean");
      assert.equal(typeof event.metadata?.password_changed, "boolean");
    }
    assertNoSecret(auditUpdates.body, "s3cret-pass", "another-secret", "third-secret", "reset-secret");
    const auditReset = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.mail.reset", {
      cookie: admin.cookie
    });
    assert.equal(auditReset.status, 200);
    assert.ok(auditReset.body.events.length >= 2);
    assert.equal(auditReset.body.events[0]?.metadata?.source, "outbox");
    const auditSettings = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.settings.update", {
      cookie: admin.cookie
    });
    assert.equal(auditSettings.status, 200);
    assert.ok(auditSettings.body.events.some((event) => event.metadata?.smtp_updated === true));
    assertNoSecret(auditSettings.body, "s3cret-pass", "another-secret", "third-secret", "reset-secret");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: admin SMTP test API uses drafts, sends via saved config, and verification flows follow dynamic config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-runtime-"));
  const fake = await startFakeSmtp({ authMechanisms: "PLAIN" });
  const { app, base } = await startApp(dir, { TFO_SMTP_TIMEOUT_MS: "2000" });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    const authConfig0 = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfig0.body.emailConfigured, false);
    const unconfigured = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(unconfigured.body.mail.configured, false);
    assert.equal(unconfigured.body.mail.source, "none");
    assert.deepEqual(unconfigured.body.mail.capabilities, {
      registrationEmailVerification: false,
      emailCodeLogin: false,
      emailChangeVerification: false
    });

    // Draft send tests unsaved config using the admin's email by default and is never persisted.
    const draftSend = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        mode: "send",
        config: {
          enabled: true,
          host: "127.0.0.1",
          port: fake.port,
          security: "none",
          username: "mailer@example.com",
          password: "s3cret-pass",
          from: "Draft <draft@example.com>"
        }
      }
    });
    assert.equal(draftSend.status, 200, JSON.stringify(draftSend.body));
    assert.equal(draftSend.body.ok, true);
    assert.equal(draftSend.body.mode, "send");
    assert.equal(draftSend.body.source, "draft");
    assert.equal(draftSend.body.to, "alice@example.com");
    assert.equal(draftSend.body.host, "127.0.0.1");
    assert.equal(draftSend.body.port, fake.port);
    assert.equal(draftSend.body.security, "none");
    assert.equal(draftSend.body.authenticated, true);
    assert.equal(draftSend.body.sent, true);
    assert.ok(draftSend.body.latencyMs >= 0);
    assertNoSecret(draftSend.body, "s3cret-pass");
    const draftMsg = fake.messages.at(-1);
    assert.ok(draftMsg, "expected fake SMTP message for draft send");
    assert.equal(draftMsg.from, "<draft@example.com>");
    assert.equal(draftMsg.to, "<alice@example.com>");
    assert.match(draftMsg.raw, /From: Draft <draft@example\.com>/);
    assert.match(draftMsg.raw, /Subject: TheFreeOffice test email/);
    assert.match(draftMsg.raw, /This is a test email sent from TheFreeOffice administration settings\./);
    const afterDraft = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(afterDraft.body.mail.configured, false);
    assert.equal(afterDraft.body.mail.source, "none");

    // Save admin SMTP; runtime and /api/auth/config update immediately without restart.
    const saved = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        enabled: true,
        host: "127.0.0.1",
        port: fake.port,
        security: "none",
        username: "mailer@example.com",
        password: "s3cret-pass",
        from: "Admin <no-reply@example.com>"
      }
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.mail.source, "settings");
    assert.equal(saved.body.mail.configured, true);
    const authConfigSaved = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfigSaved.body.emailConfigured, true);

    const connection = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(connection.status, 200, JSON.stringify(connection.body));
    assert.equal(connection.body.mode, "connection");
    assert.equal(connection.body.source, "settings");
    assert.equal(connection.body.to, null);
    assert.equal(connection.body.host, "127.0.0.1");
    assert.equal(connection.body.port, fake.port);
    assert.equal(connection.body.security, "none");
    assert.equal(connection.body.authenticated, true);
    assert.equal(connection.body.sent, false);

    const sendDefault = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "send" }
    });
    assert.equal(sendDefault.status, 200, JSON.stringify(sendDefault.body));
    assert.equal(sendDefault.body.source, "settings");
    assert.equal(sendDefault.body.to, "alice@example.com");
    assert.equal(sendDefault.body.sent, true);
    assert.equal(sendDefault.body.authenticated, true);
    assert.equal(fake.messages.at(-1)?.to, "<alice@example.com>");
    assert.match(fake.messages.at(-1)?.raw ?? "", /From: Admin <no-reply@example\.com>/);

    const sendExplicit = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "send", to: "other@example.com" }
    });
    assert.equal(sendExplicit.status, 200, JSON.stringify(sendExplicit.body));
    assert.equal(sendExplicit.body.to, "other@example.com");
    assert.equal(fake.messages.at(-1)?.to, "<other@example.com>");

    // Draft config with blank/omitted password reuses the stored encrypted password (decrypted).
    const draftStoredPassword = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        mode: "send",
        to: "other2@example.com",
        config: {
          host: "127.0.0.1",
          port: fake.port,
          security: "none",
          username: "mailer@example.com",
          from: "Draft2 <draft2@example.com>"
        }
      }
    });
    assert.equal(draftStoredPassword.status, 200, JSON.stringify(draftStoredPassword.body));
    assert.equal(draftStoredPassword.body.source, "draft");
    assert.equal(draftStoredPassword.body.authenticated, true);
    assert.equal(draftStoredPassword.body.to, "other2@example.com");
    assert.equal(fake.messages.at(-1)?.from, "<draft2@example.com>");
    assert.equal(fake.messages.at(-1)?.to, "<other2@example.com>");

    // Registration email verification and email-code login use the current dynamic SMTP config.
    const regSettings = await jsonRequest(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { registration: { enabled: true, requireEmailVerification: true } }
    });
    assert.equal(regSettings.status, 200);
    const pending = await jsonRequest<{ pending: boolean; email: string }>(base, "/api/auth/register", {
      method: "POST",
      body: { username: "bob", password: PASSWORD, email: "bob@example.com" }
    });
    assert.equal(pending.status, 202, JSON.stringify(pending.body));
    const bobMail = fake.messages.find((msg) => msg.to === "<bob@example.com>");
    assert.ok(bobMail, "expected verification email to bob via fake SMTP");
    assert.match(bobMail.raw, /Subject: Verify your TheFreeOffice account/);
    const bobCode = latestEmailCodeFromText(bobMail.raw);
    const verifyBob = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register/verify", {
      method: "POST",
      body: { email: "bob@example.com", code: bobCode }
    });
    assert.equal(verifyBob.status, 201, JSON.stringify(verifyBob.body));
    assert.equal(verifyBob.body.user.emailVerified, true);

    const codeRequest = await jsonRequest(base, "/api/auth/email-code/request", {
      method: "POST",
      body: { email: "alice@example.com" }
    });
    assert.equal(codeRequest.status, 200, JSON.stringify(codeRequest.body));
    const aliceMail = fake.messages.filter((msg) => msg.to === "<alice@example.com>").at(-1);
    assert.ok(aliceMail, "expected email-code sign-in mail to alice");
    assert.match(aliceMail.raw, /Subject: Your TheFreeOffice sign-in code/);
    const aliceCode = latestEmailCodeFromText(aliceMail.raw);
    const emailLogin = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/email-code/login", {
      method: "POST",
      body: { email: "alice@example.com", code: aliceCode }
    });
    assert.equal(emailLogin.status, 200, JSON.stringify(emailLogin.body));
    assert.equal(emailLogin.body.user.username, "alice");

    // Audit records allow outcomes for tests without credentials.
    const auditTest = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.mail.test", {
      cookie: admin.cookie
    });
    assert.equal(auditTest.status, 200);
    assert.equal(auditTest.body.events.length, 5);
    for (const event of auditTest.body.events) {
      assert.equal(event.outcome, "allow");
      assert.equal(event.metadata?.ok, true);
    }
    assertNoSecret(auditTest.body, "s3cret-pass");

    // Disabling admin SMTP with no env/outbox makes mail unconfigured immediately.
    const disabled = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { enabled: false }
    });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.mail.configured, false);
    assert.equal(disabled.body.mail.source, "none");
    const authConfigDisabled = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfigDisabled.body.emailConfigured, false);
    const codeRequestDisabled = await jsonRequest<ErrorResponse>(base, "/api/auth/email-code/request", {
      method: "POST",
      body: { email: "alice@example.com" }
    });
    assert.equal(codeRequestDisabled.status, 400);
    assert.equal(codeRequestDisabled.body.error.code, "E_EMAIL_NOT_CONFIGURED");
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: SMTP test errors are classified, sanitized and audited; connections use env fallback until overridden", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-errors-"));
  const rejectingAuth = await startFakeSmtp({ rejectAuth: true });
  const rejectingRcpt = await startFakeSmtp({ rejectRcpt: true });
  const silent = await startFakeSmtp({ silent: true });
  const closed = await closedPort();
  const { app, base } = await startApp(dir, { TFO_SMTP_TIMEOUT_MS: "300" });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    const baseDraft = {
      enabled: true,
      host: "127.0.0.1",
      port: rejectingAuth.port,
      security: "none",
      username: "mailer@example.com",
      password: "wrong-secret-pass",
      from: "Errors <errors@example.com>"
    };

    const notConfigured = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(notConfigured.status, 400);
    assert.equal(notConfigured.body.error.code, "E_EMAIL_NOT_CONFIGURED");

    const invalidMode = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "bogus" }
    });
    assert.equal(invalidMode.status, 400);
    assert.equal(invalidMode.body.error.code, "E_INVALID_PAYLOAD");
    assert.equal(invalidMode.body.error.details?.field, "mode");

    const invalidTo = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "send", to: "not-an-email", config: baseDraft }
    });
    assert.equal(invalidTo.status, 400);
    assert.equal(invalidTo.body.error.code, "E_EMAIL_INVALID");
    assert.equal(invalidTo.body.error.details?.field, "to");

    const authFailed = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection", config: baseDraft }
    });
    assert.equal(authFailed.status, 502, JSON.stringify(authFailed.body));
    assert.equal(authFailed.body.error.code, "E_EMAIL_AUTH_FAILED");
    assert.equal(authFailed.body.error.message, "SMTP authentication failed");
    assert.equal(authFailed.body.error.retryable, false);
    assertNoSecret(authFailed.body, "wrong-secret-pass");

    const connectFailed = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        mode: "connection",
        config: { ...baseDraft, port: closed, password: "wrong-secret-pass" }
      }
    });
    assert.equal(connectFailed.status, 502, JSON.stringify(connectFailed.body));
    assert.equal(connectFailed.body.error.code, "E_EMAIL_CONNECT_FAILED");
    assert.equal(connectFailed.body.error.message, "Could not connect to the SMTP server");
    assert.equal(connectFailed.body.error.retryable, true);
    assertNoSecret(connectFailed.body, "wrong-secret-pass");

    const timedOut = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        mode: "connection",
        config: { ...baseDraft, port: silent.port, password: "wrong-secret-pass" }
      }
    });
    assert.equal(timedOut.status, 504, JSON.stringify(timedOut.body));
    assert.equal(timedOut.body.error.code, "E_EMAIL_TIMEOUT");
    assert.equal(timedOut.body.error.message, "SMTP operation timed out");
    assert.equal(timedOut.body.error.retryable, true);
    assertNoSecret(timedOut.body, "wrong-secret-pass");

    const sendFailed = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        mode: "send",
        to: "admin@example.com",
        config: { ...baseDraft, port: rejectingRcpt.port, password: "s3cret-pass" }
      }
    });
    assert.equal(sendFailed.status, 502, JSON.stringify(sendFailed.body));
    assert.equal(sendFailed.body.error.code, "E_EMAIL_SEND_FAILED");
    assert.equal(sendFailed.body.error.retryable, true);
    assertNoSecret(sendFailed.body, "wrong-secret-pass", "s3cret-pass");

    const emptyHostDraft = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection", config: { username: "mailer@example.com" } }
    });
    assert.equal(emptyHostDraft.status, 400);
    assert.equal(emptyHostDraft.body.error.code, "E_EMAIL_NOT_CONFIGURED");

    const badConfig = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection", config: "invalid" }
    });
    assert.equal(badConfig.status, 400);
    assert.equal(badConfig.body.error.code, "E_INVALID_PAYLOAD");
    assert.equal(badConfig.body.error.details?.field, "config");

    const badModeType = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: 5 }
    });
    assert.equal(badModeType.status, 400);
    assert.equal(badModeType.body.error.code, "E_INVALID_PAYLOAD");
    assert.equal(badModeType.body.error.details?.field, "mode");

    // No request was sent for invalid recipients/configs, and all failures are audited without secrets.
    assert.equal(rejectingAuth.connectionCount(), 1);
    assert.equal(rejectingAuth.messages.length, 0);
    assert.equal(rejectingRcpt.messages.length, 0);
    const audit = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.mail.test", {
      cookie: admin.cookie
    });
    assert.equal(audit.status, 200);
    const reasons = new Set(audit.body.events.map((event) => event.reason));
    for (const code of [
      "E_EMAIL_NOT_CONFIGURED",
      "E_INVALID_PAYLOAD",
      "E_EMAIL_INVALID",
      "E_EMAIL_AUTH_FAILED",
      "E_EMAIL_CONNECT_FAILED",
      "E_EMAIL_TIMEOUT",
      "E_EMAIL_SEND_FAILED"
    ]) {
      assert.equal(reasons.has(code), true, `expected audited deny reason ${code}`);
    }
    for (const event of audit.body.events) {
      assert.equal(event.outcome, "deny");
      assert.equal(event.metadata?.ok, false);
      assert.equal(typeof event.metadata?.error_code, "string");
    }
    assertNoSecret(audit.body, "wrong-secret-pass", "s3cret-pass");
  } finally {
    await app.close();
    await rejectingAuth.close();
    await rejectingRcpt.close();
    await silent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: mail test endpoint is rate limited per IP with retryAfterMs and audited denials", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-ratelimit-"));
  const { app, base } = await startApp(dir, { TFO_SMTP_TIMEOUT_MS: "500" });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    for (let index = 0; index < 10; index += 1) {
      const res = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
        method: "POST",
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: { mode: "bogus" }
      });
      assert.equal(res.status, 400, `attempt ${index + 1} should pass the limiter and fail validation`);
      assert.equal(res.body.error.code, "E_INVALID_PAYLOAD");
    }
    const limited = await jsonRequest<ErrorResponse>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(limited.status, 429, JSON.stringify(limited.body));
    assert.equal(limited.body.error.code, "E_RATE_LIMITED");
    assert.equal(limited.body.error.retryable, true);
    const retryAfterMs = limited.body.error.details?.retryAfterMs;
    assert.equal(typeof retryAfterMs, "number");
    assert.ok(typeof retryAfterMs === "number" && retryAfterMs > 0);

    const audit = await jsonRequest<AuditResponse>(base, "/api/admin/audit?action=admin.mail.test", {
      cookie: admin.cookie
    });
    assert.equal(audit.status, 200);
    const last = audit.body.events.at(-1);
    assert.ok(last);
    assert.equal(last.outcome, "deny");
    assert.equal(last.reason, "E_RATE_LIMITED");
    assert.equal(last.metadata?.mode, "rate_limited");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: saved SMTP config and encrypted password survive restart and work without restart on env override", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-restart-"));
  const fake = await startFakeSmtp({ authMechanisms: "PLAIN" });
  let app: TfoApp | undefined;
  try {
    const first = await startApp(dir, { TFO_SMTP_TIMEOUT_MS: "2000" });
    app = first.app;
    const admin = await register(first.base, "alice", { email: "alice@example.com" });
    const saved = await jsonRequest<MailSettingsResponse>(first.base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        enabled: true,
        host: "127.0.0.1",
        port: fake.port,
        security: "none",
        username: "mailer@example.com",
        password: "s3cret-pass",
        from: "Restart <no-reply@example.com>"
      }
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.mail.source, "settings");
    await app.close();
    app = undefined;

    const second = await startApp(dir, { TFO_SMTP_TIMEOUT_MS: "2000" });
    app = second.app;
    const relogin = await login(second.base, "alice");
    const status = await jsonRequest<MailStatusResponse>(second.base, "/api/admin/mail", { cookie: relogin.cookie });
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.mail.configured, true);
    assert.equal(status.body.mail.source, "settings");
    assert.equal(status.body.mail.enabled, true);
    assert.equal(status.body.mail.host, "127.0.0.1");
    assert.equal(status.body.mail.port, fake.port);
    assert.equal(status.body.mail.security, "none");
    assert.equal(status.body.mail.username, "mailer@example.com");
    assert.equal(status.body.mail.from.raw, "Restart <no-reply@example.com>");
    assert.equal(status.body.mail.passwordSet, true);
    assertNoSecret(status.body, "s3cret-pass", "passwordEnc");
    const authConfig = await jsonRequest<AuthConfigResponse>(second.base, "/api/auth/config");
    assert.equal(authConfig.body.emailConfigured, true);

    const connection = await jsonRequest<MailTestSuccess>(second.base, "/api/admin/mail/test", {
      method: "POST",
      cookie: relogin.cookie,
      csrf: relogin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(connection.status, 200, JSON.stringify(connection.body));
    assert.equal(connection.body.source, "settings");
    assert.equal(connection.body.authenticated, true);

    const send = await jsonRequest<MailTestSuccess>(second.base, "/api/admin/mail/test", {
      method: "POST",
      cookie: relogin.cookie,
      csrf: relogin.csrf,
      body: { mode: "send" }
    });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    assert.equal(send.body.to, "alice@example.com");
    assert.equal(send.body.sent, true);
    assert.equal(fake.messages.at(-1)?.to, "<alice@example.com>");
    assert.match(fake.messages.at(-1)?.raw ?? "", /From: Restart <no-reply@example\.com>/);
  } finally {
    if (app) await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: env SMTP URL fallback maps security modes, never exposes credentials and yields to admin settings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-env-"));
  const fake = await startFakeSmtp({ authMechanisms: "NONE" });
  const { app, base } = await startApp(dir, {
    TFO_SMTP_TIMEOUT_MS: "2000",
    TFO_SMTP_URL: `smtp://127.0.0.1:${fake.port}`,
    TFO_EMAIL_FROM: "Env Sender <env@example.com>"
  });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    const envStatus = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
    assert.equal(envStatus.status, 200, JSON.stringify(envStatus.body));
    assert.equal(envStatus.body.mail.configured, true);
    assert.equal(envStatus.body.mail.source, "env");
    assert.equal(envStatus.body.mail.enabled, false);
    assert.equal(envStatus.body.mail.host, "127.0.0.1");
    assert.equal(envStatus.body.mail.port, fake.port);
    assert.equal(envStatus.body.mail.security, "none");
    assert.equal(envStatus.body.mail.username, "");
    assert.equal(envStatus.body.mail.from.raw, "Env Sender <env@example.com>");
    assert.deepEqual(envStatus.body.mail.fallback, { envConfigured: true, outboxConfigured: false, available: true });
    const authConfigEnv = await jsonRequest<AuthConfigResponse>(base, "/api/auth/config");
    assert.equal(authConfigEnv.body.emailConfigured, true);

    const envConnection = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(envConnection.status, 200, JSON.stringify(envConnection.body));
    assert.equal(envConnection.body.source, "env");
    assert.equal(envConnection.body.authenticated, false);
    assert.equal(envConnection.body.host, "127.0.0.1");
    assert.equal(envConnection.body.port, fake.port);
    assert.equal(envConnection.body.security, "none");

    // Admin SMTP overrides env fallback immediately; disabling restores env fallback.
    const override = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        enabled: true,
        host: "127.0.0.1",
        port: fake.port,
        security: "none",
        username: "",
        from: "Admin <admin@example.com>"
      }
    });
    assert.equal(override.status, 200, JSON.stringify(override.body));
    assert.equal(override.body.mail.source, "settings");
    assert.equal(override.body.mail.from.raw, "Admin <admin@example.com>");
    const sendOverride = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "send" }
    });
    assert.equal(sendOverride.status, 200, JSON.stringify(sendOverride.body));
    assert.equal(sendOverride.body.source, "settings");
    assert.equal(sendOverride.body.to, "alice@example.com");
    assert.match(fake.messages.at(-1)?.raw ?? "", /From: Admin <admin@example\.com>/);

    const disable = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { enabled: false }
    });
    assert.equal(disable.status, 200);
    assert.equal(disable.body.mail.source, "env");
    assert.equal(disable.body.mail.host, "127.0.0.1");
    assert.equal(disable.body.mail.from.raw, "Env Sender <env@example.com>");

    const reset = await jsonRequest<MailSettingsResponse>(base, "/api/admin/mail/reset", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.mail.source, "env");
    assert.equal(reset.body.settings.smtp.enabled, false);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-022: env SMTP URL schemes resolve TLS/STARTTLS/plain and redact env credentials", async () => {
  const cases: {
    url: string;
    host: string;
    port: number;
    security: "tls" | "starttls" | "none";
    username: string;
    secret?: string;
  }[] = [
    { url: "smtps://envuser:envpass@mail.example.com", host: "mail.example.com", port: 465, security: "tls", username: "envuser", secret: "envpass" },
    { url: "smtp://mail.example.com:587", host: "mail.example.com", port: 587, security: "starttls", username: "" },
    { url: "smtp://mail.example.com:25", host: "mail.example.com", port: 25, security: "none", username: "" },
    { url: "smtp://mail.example.com?starttls=1", host: "mail.example.com", port: 25, security: "starttls", username: "" }
  ];
  for (const item of cases) {
    const dir = mkdtempSync(join(tmpdir(), "tfo-mail-envurl-"));
    const { app, base } = await startApp(dir, { TFO_SMTP_URL: item.url });
    try {
      const admin = await register(base, "alice", { email: "alice@example.com" });
      const status = await jsonRequest<MailStatusResponse>(base, "/api/admin/mail", { cookie: admin.cookie });
      assert.equal(status.status, 200, JSON.stringify(status.body));
      assert.equal(status.body.mail.configured, true);
      assert.equal(status.body.mail.source, "env");
      assert.equal(status.body.mail.host, item.host);
      assert.equal(status.body.mail.port, item.port);
      assert.equal(status.body.mail.security, item.security);
      assert.equal(status.body.mail.username, item.username);
      if (item.secret) assertNoSecret(status.body, item.secret);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("U-022: outbox fallback delivers verification and test emails and records JSONL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-mail-outbox-"));
  const outbox = join(dir, "outbox");
  const { app, base } = await startApp(dir, { TFO_EMAIL_OUTBOX_DIR: outbox });
  try {
    const admin = await register(base, "alice", { email: "alice@example.com" });
    const connection = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "connection" }
    });
    assert.equal(connection.status, 200, JSON.stringify(connection.body));
    assert.equal(connection.body.source, "outbox");
    assert.equal(connection.body.host, null);
    assert.equal(connection.body.port, null);
    assert.equal(connection.body.security, null);
    assert.equal(connection.body.authenticated, false);
    assert.equal(connection.body.sent, false);
    assert.equal(outboxMail(outbox).length, 0);

    const send = await jsonRequest<MailTestSuccess>(base, "/api/admin/mail/test", {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { mode: "send" }
    });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    assert.equal(send.body.source, "outbox");
    assert.equal(send.body.to, "alice@example.com");
    assert.equal(send.body.sent, true);
    const mails = outboxMail(outbox, "alice@example.com");
    assert.equal(mails.length, 1);
    assert.equal(mails[0]?.subject, "TheFreeOffice test email");
    assert.equal(mails[0]?.from, "TheFreeOffice <no-reply@localhost>");
    assert.match(mails[0]?.text ?? "", /This is a test email sent from TheFreeOffice administration settings\./);

    // Verification email flows through the outbox fallback dynamically once verification is required.
    const requireVerify = await jsonRequest(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { registration: { enabled: true, requireEmailVerification: true } }
    });
    assert.equal(requireVerify.status, 200);
    const pending = await jsonRequest(base, "/api/auth/register", {
      method: "POST",
      body: { username: "bob", password: PASSWORD, email: "bob@example.com" }
    });
    assert.equal(pending.status, 202, JSON.stringify(pending.body));
    const bobMails = outboxMail(outbox, "bob@example.com");
    assert.equal(bobMails.length, 1);
    const code = latestEmailCodeFromText(bobMails[0]?.text ?? "");
    const verify = await jsonRequest(base, "/api/auth/register/verify", {
      method: "POST",
      body: { email: "bob@example.com", code }
    });
    assert.equal(verify.status, 201, JSON.stringify(verify.body));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
