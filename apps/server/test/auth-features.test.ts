/**
 * U-016 account/security API tests: SQLite-backed auth, registration email
 * verification, email-code login, TOTP + recovery codes, Passkeys (ES256 and
 * RS256), avatars, quotas, admin APIs and restart persistence.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type TfoApp } from "../src/app.ts";
import { loadConfig, type ServerConfig } from "../src/config.ts";
import { totpAt } from "../src/totp.ts";
import { b64urlEncode, sha256 } from "../src/webauthn.ts";

const PASSWORD = "correct horse battery";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface TestClient {
  cookie: string;
  csrf: string;
  user: {
    id: string;
    username: string;
    displayName?: string;
    role: string;
    email?: string | null;
    emailVerified?: boolean;
    avatarUrl?: string | null;
  };
}

interface JsonResult<T> {
  status: number;
  body: T;
  res: Response;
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
  opts: { method?: string; cookie?: string; csrf?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<JsonResult<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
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
  opts: { password?: string; email?: string; displayName?: string } = {}
): Promise<TestClient> {
  const r = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register", {
    method: "POST",
    body: {
      username,
      password: opts.password ?? PASSWORD,
      displayName: opts.displayName ?? username,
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
  subject: string;
  text: string;
}

function outboxMail(outboxDir: string, to: string): OutboxMail[] {
  const file = join(outboxDir, "outbox.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutboxMail)
    .filter((mail) => mail.to === to);
}

function latestEmailCode(outboxDir: string, to: string): string {
  const mails = outboxMail(outboxDir, to);
  const last = mails.at(-1);
  assert.ok(last, `expected outbox mail for ${to}`);
  const match = /code is (\d{6})/.exec(last.text);
  assert.ok(match, `expected verification code in mail: ${last.text}`);
  return match[1]!;
}

function cborHead(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(length, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(length, 1);
  return out;
}

function cborInt(value: number): Buffer {
  return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
}

function cborBytes(value: Buffer): Buffer {
  return Buffer.concat([cborHead(2, value.length), value]);
}

function cborText(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([cborHead(3, bytes.length), bytes]);
}

function cborMap(entries: [Buffer, Buffer][]): Buffer {
  return Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([key, value]) => [key, value])]);
}

interface PasskeyFixture {
  alg: number;
  credentialId: Buffer;
  coseKey: Buffer;
  sign(data: Buffer): Buffer;
}

function makeEsc256Fixture(credentialId: Buffer): PasskeyFixture {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  assert.ok(jwk.x && jwk.y);
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(x)],
    [cborInt(-3), cborBytes(y)]
  ]);
  return {
    alg: -7,
    credentialId,
    coseKey,
    sign(data) {
      return cryptoSign("sha256", data, privateKey);
    }
  };
}

function makeRsaFixture(credentialId: Buffer): PasskeyFixture {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as { n?: string; e?: string };
  assert.ok(jwk.n && jwk.e);
  const n = Buffer.from(jwk.n, "base64url");
  const e = Buffer.from(jwk.e, "base64url");
  const coseKey = cborMap([
    [cborInt(1), cborInt(3)],
    [cborInt(3), cborInt(-257)],
    [cborInt(-1), cborBytes(n)],
    [cborInt(-2), cborBytes(e)]
  ]);
  return {
    alg: -257,
    credentialId,
    coseKey,
    sign(data) {
      return cryptoSign("sha256", data, privateKey);
    }
  };
}

function authenticatorData(rpId: string, flags: number, signCount: number, credential?: { id: Buffer; coseKey: Buffer }): Buffer {
  const head = Buffer.alloc(37);
  sha256(rpId).copy(head, 0);
  head[32] = flags;
  head.writeUInt32BE(signCount, 33);
  if (!credential) return head;
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credential.id.length, 0);
  return Buffer.concat([head, Buffer.alloc(16), length, credential.id, credential.coseKey]);
}

function clientData(type: string, challenge: string, origin: string): { raw: Buffer; encoded: string } {
  const raw = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), "utf8");
  return { raw, encoded: b64urlEncode(raw) };
}

test("U-016: email verification, email-code login, account settings, avatar and admin APIs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-auth-features-"));
  const outbox = join(dir, "outbox");
  const { app, base } = await startApp(dir, { TFO_EMAIL_OUTBOX_DIR: outbox });
  try {
    const publicConfig = await jsonRequest<{
      registration: { enabled: boolean; requireEmailVerification: boolean };
      methods: Record<string, boolean>;
      emailConfigured: boolean;
    }>(base, "/api/auth/config");
    assert.equal(publicConfig.status, 200);
    assert.equal(publicConfig.body.registration.enabled, true);
    assert.equal(publicConfig.body.registration.requireEmailVerification, false);
    assert.equal(publicConfig.body.emailConfigured, true);

    const alice = await register(base, "alice", { email: "alice@example.com" });
    assert.equal(alice.user.role, "admin");
    assert.equal(alice.user.email, "alice@example.com");
    assert.equal(alice.user.emailVerified, false);
    assert.equal(alice.user.avatarUrl, null);

    const settingsPatch = await jsonRequest<{ settings: { registration: { requireEmailVerification: boolean } } }>(
      base,
      "/api/admin/settings",
      {
        method: "PATCH",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { registration: { enabled: true, requireEmailVerification: true } }
      }
    );
    assert.equal(settingsPatch.status, 200, JSON.stringify(settingsPatch.body));
    assert.equal(settingsPatch.body.settings.registration.requireEmailVerification, true);

    // Missing CSRF on admin mutations is rejected.
    const noCsrf = await jsonRequest<{ error: { code: string } }>(base, "/api/admin/settings", {
      method: "PATCH",
      cookie: alice.cookie,
      body: { registration: { enabled: false } }
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.error.code, "E_CSRF");

    // Pending registration with email verification.
    const pendingBob = await jsonRequest<{ pending: boolean; verificationRequired: boolean; email: string }>(
      base,
      "/api/auth/register",
      { method: "POST", body: { username: "bob", password: PASSWORD, email: "bob@example.com" } }
    );
    assert.equal(pendingBob.status, 202, JSON.stringify(pendingBob.body));
    assert.equal(pendingBob.body.pending, true);
    assert.equal(pendingBob.body.email, "bob@example.com");
    assert.equal(pendingBob.body.verificationRequired, true);
    assert.equal(cookieOf(pendingBob.res), "");

    const bobCode = latestEmailCode(outbox, "bob@example.com");
    const verifyBob = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register/verify", {
      method: "POST",
      body: { email: "bob@example.com", code: bobCode }
    });
    assert.equal(verifyBob.status, 201, JSON.stringify(verifyBob.body));
    assert.equal(verifyBob.body.user.emailVerified, true);
    let bob: TestClient = { cookie: cookieOf(verifyBob.res), csrf: verifyBob.body.csrfToken, user: verifyBob.body.user };
    assert.equal(bob.user.role, "user");
    assert.ok(bob.cookie);

    // Resend pending registration code.
    const pendingCharlie = await jsonRequest(base, "/api/auth/register", {
      method: "POST",
      body: { username: "charlie", password: PASSWORD, email: "charlie@example.com" }
    });
    assert.equal(pendingCharlie.status, 202);
    const resend = await jsonRequest(base, "/api/auth/register/resend", {
      method: "POST",
      body: { email: "charlie@example.com" }
    });
    assert.equal(resend.status, 200);
    const secondCharlieCode = latestEmailCode(outbox, "charlie@example.com");
    const verifyCharlie = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register/verify", {
      method: "POST",
      body: { email: "charlie@example.com", code: secondCharlieCode }
    });
    assert.equal(verifyCharlie.status, 201, JSON.stringify(verifyCharlie.body));

    // Email-code sign-in (request code, reject wrong code, consume right code).
    const codeRequest = await jsonRequest(base, "/api/auth/email-code/request", {
      method: "POST",
      body: { email: "bob@example.com" }
    });
    assert.equal(codeRequest.status, 200);
    const bobLoginCode = latestEmailCode(outbox, "bob@example.com");
    const wrongCode = bobLoginCode === "000000" ? "111111" : "000000";
    const badEmailLogin = await jsonRequest<{ error: { code: string } }>(base, "/api/auth/email-code/login", {
      method: "POST",
      body: { email: "bob@example.com", code: wrongCode }
    });
    assert.equal(badEmailLogin.status, 400);
    assert.equal(badEmailLogin.body.error.code, "E_EMAIL_CODE_INVALID");
    const emailLogin = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/email-code/login", {
      method: "POST",
      body: { email: "bob@example.com", code: bobLoginCode }
    });
    assert.equal(emailLogin.status, 200, JSON.stringify(emailLogin.body));
    bob = { cookie: cookieOf(emailLogin.res), csrf: emailLogin.body.csrfToken, user: emailLogin.body.user };

    // Account update + email change verification.
    const account = await jsonRequest<{
      user: TestClient["user"];
      security: { emailVerified: boolean; hasPassword: boolean };
      usage: { quotaBytes: number; usedBytes: number };
    }>(base, "/api/account", { cookie: bob.cookie });
    assert.equal(account.status, 200);
    assert.equal(account.body.user.username, "bob");
    assert.equal(account.body.security.emailVerified, true);
    assert.ok(account.body.usage.quotaBytes > 0);

    const patchAccount = await jsonRequest<{
      user: TestClient["user"];
      emailVerificationSent: boolean;
      emailVerified: boolean;
    }>(base, "/api/account", {
      method: "PATCH",
      cookie: bob.cookie,
      csrf: bob.csrf,
      body: { displayName: "Bobby", email: "bobby@example.com" }
    });
    assert.equal(patchAccount.status, 200, JSON.stringify(patchAccount.body));
    assert.equal(patchAccount.body.user.displayName, "Bobby");
    assert.equal(patchAccount.body.user.email, "bobby@example.com");
    assert.equal(patchAccount.body.emailVerificationSent, true);
    assert.equal(patchAccount.body.emailVerified, false);
    const bobbyCode = latestEmailCode(outbox, "bobby@example.com");
    const verifyAccountEmail = await jsonRequest<{ user: TestClient["user"]; emailVerified: boolean }>(
      base,
      "/api/account/email/verify",
      { method: "POST", cookie: bob.cookie, csrf: bob.csrf, body: { code: bobbyCode } }
    );
    assert.equal(verifyAccountEmail.status, 200, JSON.stringify(verifyAccountEmail.body));
    assert.equal(verifyAccountEmail.body.emailVerified, true);
    assert.equal(verifyAccountEmail.body.user.emailVerified, true);

    // Avatar upload/read/remove.
    const avatarUpload = await jsonRequest<{ user: TestClient["user"]; avatarUrl: string | null }>(base, "/api/account/avatar", {
      method: "POST",
      cookie: bob.cookie,
      csrf: bob.csrf,
      body: { dataUrl: `data:image/png;base64,${PNG_BASE64}` }
    });
    assert.equal(avatarUpload.status, 200, JSON.stringify(avatarUpload.body));
    assert.ok(avatarUpload.body.avatarUrl?.startsWith("/api/users/"));
    const avatarGet = await fetch(`${base}${avatarUpload.body.avatarUrl}`);
    assert.equal(avatarGet.status, 200);
    assert.equal(avatarGet.headers.get("content-type"), "image/png");
    if (Buffer.byteLength(PNG_BASE64, "base64") === 68) {
      assert.deepEqual(Buffer.from(await avatarGet.arrayBuffer()), Buffer.from(PNG_BASE64, "base64"));
    }
    const avatarDelete = await jsonRequest<{ avatarUrl: string | null }>(base, "/api/account/avatar", {
      method: "DELETE",
      cookie: bob.cookie,
      csrf: bob.csrf
    });
    assert.equal(avatarDelete.status, 200);
    assert.equal(avatarDelete.body.avatarUrl, null);
    assert.equal((await fetch(`${base}${avatarUpload.body.avatarUrl}`)).status, 404);

    // Non-admin cannot use admin API; admin can list/search users.
    const forbidden = await jsonRequest<{ error: { code: string } }>(base, "/api/admin/users", { cookie: bob.cookie });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, "E_FORBIDDEN");
    const users = await jsonRequest<{ users: { id: string; username: string; email: string | null }[]; total: number }>(
      base,
      "/api/admin/users?q=bobby",
      { cookie: alice.cookie }
    );
    assert.equal(users.status, 200);
    assert.equal(users.body.total, 1);
    assert.equal(users.body.users[0]!.username, "bob");
    assert.equal(users.body.users[0]!.email, "bobby@example.com");

    // Admin reset password rotates sessions and invalidates old password.
    const reset = await jsonRequest<{ ok: boolean }>(base, `/api/admin/users/${bob.user.id}/reset-password`, {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { newPassword: "new secret password" }
    });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    const oldSession = await jsonRequest(base, "/api/auth/me", { cookie: bob.cookie });
    assert.equal(oldSession.status, 401);
    const oldPasswordLogin = await jsonRequest(base, "/api/auth/login", {
      method: "POST",
      body: { username: "bob", password: PASSWORD }
    });
    assert.equal(oldPasswordLogin.status, 401);
    const newPasswordLogin = await login(base, "bob", "new secret password");
    assert.equal(newPasswordLogin.user.username, "bob");

    // Admin creates, disables, enables and deletes users.
    const createdDave = await jsonRequest<{ user: { id: string; username: string; role: string; quotaBytes: number | null } }>(
      base,
      "/api/admin/users",
      {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { username: "dave", password: "initial pass", email: "dave@example.com", role: "user", quotaBytes: 123456 }
      }
    );
    assert.equal(createdDave.status, 201, JSON.stringify(createdDave.body));
    assert.equal(createdDave.body.user.role, "user");
    assert.equal(createdDave.body.user.quotaBytes, 123456);
    const daveId = createdDave.body.user.id;
    const daveLogin = await login(base, "dave", "initial pass");
    assert.equal(daveLogin.user.id, daveId);

    const disableDave = await jsonRequest<{ user: { disabled: boolean } }>(base, `/api/admin/users/${daveId}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { disabled: true }
    });
    assert.equal(disableDave.status, 200);
    assert.equal(disableDave.body.user.disabled, true);
    const disabledLogin = await jsonRequest<{ error: { code: string } }>(base, "/api/auth/login", {
      method: "POST",
      body: { username: "dave", password: "initial pass" }
    });
    assert.equal(disabledLogin.status, 403);
    assert.equal(disabledLogin.body.error.code, "E_USER_DISABLED");
    const reenable = await jsonRequest<{ user: { disabled: boolean } }>(base, `/api/admin/users/${daveId}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { disabled: false }
    });
    assert.equal(reenable.status, 200);
    assert.equal(reenable.body.user.disabled, false);
    assert.equal((await login(base, "dave", "initial pass")).user.id, daveId);

    // Last-admin protection and self-delete prevention.
    const lastAdminRole = await jsonRequest<{ error: { code: string } }>(base, `/api/admin/users/${alice.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { role: "user" }
    });
    assert.equal(lastAdminRole.status, 409);
    assert.equal(lastAdminRole.body.error.code, "E_LAST_ADMIN");
    const lastAdminDisable = await jsonRequest<{ error: { code: string } }>(base, `/api/admin/users/${alice.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { disabled: true }
    });
    assert.equal(lastAdminDisable.status, 409);
    assert.equal(lastAdminDisable.body.error.code, "E_LAST_ADMIN");
    const selfDelete = await jsonRequest<{ error: { code: string } }>(base, `/api/admin/users/${alice.user.id}`, {
      method: "DELETE",
      cookie: alice.cookie,
      csrf: alice.csrf
    });
    assert.equal(selfDelete.status, 400);

    const deleteDave = await jsonRequest<{ ok: boolean }>(base, `/api/admin/users/${daveId}`, {
      method: "DELETE",
      cookie: alice.cookie,
      csrf: alice.csrf
    });
    assert.equal(deleteDave.status, 200);
    assert.equal(deleteDave.body.ok, true);
    const missingDave = await jsonRequest<{ error: { code: string } }>(base, `/api/admin/users/${daveId}`, { cookie: alice.cookie });
    assert.equal(missingDave.status, 404);
    assert.equal(missingDave.body.error.code, "E_USER_NOT_FOUND");

    // Registration can be disabled through admin settings.
    const disableRegistration = await jsonRequest<{ settings: { registration: { enabled: boolean } } }>(
      base,
      "/api/admin/settings",
      {
        method: "PATCH",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { registration: { enabled: false } }
      }
    );
    assert.equal(disableRegistration.status, 200);
    const blockedRegister = await jsonRequest<{ error: { code: string } }>(base, "/api/auth/register", {
      method: "POST",
      body: { username: "eve", password: PASSWORD }
    });
    assert.equal(blockedRegister.status, 403);
    assert.equal(blockedRegister.body.error.code, "E_REGISTRATION_DISABLED");

    // Audit log is admin-only and records account/admin actions.
    assert.equal((await jsonRequest(base, "/api/admin/audit", { cookie: newPasswordLogin.cookie })).status, 403);
    const audit = await jsonRequest<{ events: { action: string }[] }>(base, "/api/admin/audit?limit=500", {
      cookie: alice.cookie
    });
    assert.equal(audit.status, 200);
    assert.ok(audit.body.events.some((event) => event.action === "admin.user.create"));
    assert.ok(audit.body.events.some((event) => event.action === "admin.user.reset_password"));
    assert.ok(audit.body.events.some((event) => event.action === "auth.login"));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-016: TOTP enrollment, login challenges, recovery codes and disable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-auth-totp-"));
  const { app, base } = await startApp(dir);
  try {
    const alice = await register(base, "alice");
    const setup = await jsonRequest<{ secret: string; otpauthUrl: string }>(base, "/api/account/totp/setup", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: {}
    });
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\//);
    const secret = setup.body.secret;

    const validEnableCode = totpAt(secret);
    const wrongEnable = await jsonRequest<{ error: { code: string } }>(base, "/api/account/totp/enable", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { code: validEnableCode === "000000" ? "111111" : "000000" }
    });
    assert.equal(wrongEnable.status, 400);
    assert.equal(wrongEnable.body.error.code, "E_TOTP_CODE_INVALID");

    const enable = await jsonRequest<{ enabled: boolean; recoveryCodes: string[] }>(base, "/api/account/totp/enable", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { code: validEnableCode }
    });
    assert.equal(enable.status, 200, JSON.stringify(enable.body));
    assert.equal(enable.body.enabled, true);
    assert.equal(enable.body.recoveryCodes.length, 10);
    for (const code of enable.body.recoveryCodes) assert.match(code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);

    // Password login now yields a challenge instead of a session.
    const challengeRes = await jsonRequest<{ totpRequired: boolean; challengeId: string }>(base, "/api/auth/login", {
      method: "POST",
      body: { username: "alice", password: PASSWORD }
    });
    assert.equal(challengeRes.status, 200);
    assert.equal(challengeRes.body.totpRequired, true);
    assert.ok(challengeRes.body.challengeId);
    assert.equal(cookieOf(challengeRes.res), "");
    const totpLogin = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/login/totp", {
      method: "POST",
      body: { challengeId: challengeRes.body.challengeId, code: totpAt(secret) }
    });
    assert.equal(totpLogin.status, 200, JSON.stringify(totpLogin.body));
    assert.equal(totpLogin.body.user.username, "alice");
    const aliceTotp: TestClient = {
      cookie: cookieOf(totpLogin.res),
      csrf: totpLogin.body.csrfToken,
      user: totpLogin.body.user
    };

    const status = await jsonRequest<{ enabled: boolean; recoveryCodesRemaining: number }>(base, "/api/account/totp", {
      cookie: aliceTotp.cookie
    });
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.recoveryCodesRemaining, 10);

    // Recovery code sign-in and single-use enforcement.
    const recoveryChallenge = await jsonRequest<{ challengeId: string }>(base, "/api/auth/login", {
      method: "POST",
      body: { username: "alice", password: PASSWORD }
    });
    const recoveryLogin = await jsonRequest<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/login/totp", {
      method: "POST",
      body: { challengeId: recoveryChallenge.body.challengeId, recoveryCode: enable.body.recoveryCodes[0] }
    });
    assert.equal(recoveryLogin.status, 200, JSON.stringify(recoveryLogin.body));
    const afterRecovery: TestClient = {
      cookie: cookieOf(recoveryLogin.res),
      csrf: recoveryLogin.body.csrfToken,
      user: recoveryLogin.body.user
    };
    const remaining = await jsonRequest<{ recoveryCodesRemaining: number }>(base, "/api/account/totp", {
      cookie: afterRecovery.cookie
    });
    assert.equal(remaining.body.recoveryCodesRemaining, 9);

    const replayChallenge = await jsonRequest<{ challengeId: string }>(base, "/api/auth/login", {
      method: "POST",
      body: { username: "alice", password: PASSWORD }
    });
    const replay = await jsonRequest<{ error: { code: string } }>(base, "/api/auth/login/totp", {
      method: "POST",
      body: { challengeId: replayChallenge.body.challengeId, recoveryCode: enable.body.recoveryCodes[0] }
    });
    assert.equal(replay.status, 400);
    assert.equal(replay.body.error.code, "E_RECOVERY_CODE_INVALID");

    // Regenerate recovery codes with password confirmation.
    const regenerated = await jsonRequest<{ recoveryCodes: string[] }>(base, "/api/account/totp/recovery-codes", {
      method: "POST",
      cookie: afterRecovery.cookie,
      csrf: afterRecovery.csrf,
      body: { password: PASSWORD }
    });
    assert.equal(regenerated.status, 200);
    assert.equal(regenerated.body.recoveryCodes.length, 10);

    const disable = await jsonRequest<{ enabled: boolean }>(base, "/api/account/totp/disable", {
      method: "POST",
      cookie: afterRecovery.cookie,
      csrf: afterRecovery.csrf,
      body: { password: PASSWORD }
    });
    assert.equal(disable.status, 200);
    assert.equal(disable.body.enabled, false);
    const afterDisable = await login(base, "alice");
    assert.equal(afterDisable.user.username, "alice");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-016: Passkey ES256 and RS256 registration and assertion login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-auth-passkey-"));
  const { app, base } = await startApp(dir);
  try {
    const alice = await register(base, "alice");
    const origin = new URL(base).origin;
    const rpId = new URL(base).hostname;

    async function registerPasskey(fixture: PasskeyFixture, name: string): Promise<{ id: string; alg: number; credentialId: string }> {
      const options = await jsonRequest<{ challenge: string; rp: { id: string }; pubKeyCredParams: { alg: number }[] }>(
        base,
        "/api/account/passkeys/options",
        { method: "POST", cookie: alice.cookie, csrf: alice.csrf, body: {} }
      );
      assert.equal(options.status, 200, JSON.stringify(options.body));
      assert.equal(options.body.rp.id, rpId);
      assert.deepEqual(
        options.body.pubKeyCredParams.map((param) => param.alg),
        [-7, -257]
      );
      const client = clientData("webauthn.create", options.body.challenge, origin);
      const authData = authenticatorData(rpId, 0x45, 0, { id: fixture.credentialId, coseKey: fixture.coseKey });
      const attestation = cborMap([
        [cborText("fmt"), cborText("none")],
        [cborText("attStmt"), cborMap([])],
        [cborText("authData"), cborBytes(authData)]
      ]);
      const registered = await jsonRequest<{ passkey: { id: string; alg: number; credentialId: string } }>(
        base,
        "/api/account/passkeys/register",
        {
          method: "POST",
          cookie: alice.cookie,
          csrf: alice.csrf,
          body: {
            challenge: options.body.challenge,
            credential: {
              id: b64urlEncode(fixture.credentialId),
              name,
              response: {
                clientDataJSON: client.encoded,
                attestationObject: b64urlEncode(attestation),
                transports: ["internal"]
              }
            }
          }
        }
      );
      assert.equal(registered.status, 201, JSON.stringify(registered.body));
      assert.equal(registered.body.passkey.alg, fixture.alg);
      assert.equal(registered.body.passkey.credentialId, b64urlEncode(fixture.credentialId));
      return registered.body.passkey;
    }

    async function passkeyLogin(fixture: PasskeyFixture, signCount: number, userId: string, corrupt = false): Promise<JsonResult<Record<string, unknown>>> {
      const options = await jsonRequest<{ challenge: string; allowCredentials: { id: string }[] }>(base, "/api/auth/passkey/options", {
        method: "POST",
        body: { username: "alice" }
      });
      assert.equal(options.status, 200, JSON.stringify(options.body));
      assert.ok(options.body.allowCredentials.some((cred) => cred.id === b64urlEncode(fixture.credentialId)));
      const client = clientData("webauthn.get", options.body.challenge, origin);
      const authData = authenticatorData(rpId, 0x05, signCount);
      const signature = fixture.sign(Buffer.concat([authData, sha256(client.raw)]));
      if (corrupt) signature[0] = (signature[0]! + 1) % 256;
      return await jsonRequest<Record<string, unknown>>(base, "/api/auth/passkey/login", {
        method: "POST",
        body: {
          challenge: options.body.challenge,
          credentialId: b64urlEncode(fixture.credentialId),
          response: {
            clientDataJSON: client.encoded,
            authenticatorData: b64urlEncode(authData),
            signature: b64urlEncode(signature),
            userHandle: b64urlEncode(Buffer.from(userId, "utf8"))
          }
        }
      });
    }

    const ec = makeEsc256Fixture(Buffer.from("credential-ec-256"));
    const rsa = makeRsaFixture(Buffer.from("credential-rsa-257"));
    const ecPasskey = await registerPasskey(ec, "Laptop");
    const rsaPasskey = await registerPasskey(rsa, "Security key");

    const list = await jsonRequest<{ passkeys: { id: string }[] }>(base, "/api/account/passkeys", { cookie: alice.cookie });
    assert.equal(list.status, 200);
    assert.equal(list.body.passkeys.length, 2);

    const ecLogin = await passkeyLogin(ec, 1, alice.user.id);
    assert.equal(ecLogin.status, 200, JSON.stringify(ecLogin.body));
    assert.equal((ecLogin.body.user as { username: string }).username, "alice");
    assert.ok(cookieOf(ecLogin.res));
    const rsaLogin = await passkeyLogin(rsa, 2, alice.user.id);
    assert.equal(rsaLogin.status, 200, JSON.stringify(rsaLogin.body));
    assert.equal((rsaLogin.body.user as { username: string }).username, "alice");

    const afterLogins = await jsonRequest<{ passkeys: { id: string; signCount: number; lastUsedAt?: number }[] }>(
      base,
      "/api/account/passkeys",
      { cookie: alice.cookie }
    );
    const ecRecord = afterLogins.body.passkeys.find((passkey) => passkey.id === ecPasskey.id);
    const rsaRecord = afterLogins.body.passkeys.find((passkey) => passkey.id === rsaPasskey.id);
    assert.equal(ecRecord?.signCount, 1);
    assert.equal(rsaRecord?.signCount, 2);
    assert.ok(typeof ecRecord?.lastUsedAt === "number");

    const bad = await passkeyLogin(ec, 3, alice.user.id, true);
    assert.equal(bad.status, 400);
    assert.equal((bad.body.error as { code: string }).code, "E_PASSKEY_FAILED");

    const removeEc = await jsonRequest<{ ok: boolean }>(base, `/api/account/passkeys/${ecPasskey.id}`, {
      method: "DELETE",
      cookie: alice.cookie,
      csrf: alice.csrf
    });
    assert.equal(removeEc.status, 200);
    assert.equal(removeEc.body.ok, true);
    const afterDelete = await jsonRequest<{ passkeys: { id: string }[] }>(base, "/api/account/passkeys", { cookie: alice.cookie });
    assert.equal(afterDelete.body.passkeys.length, 1);
    assert.equal(afterDelete.body.passkeys[0]!.id, rsaPasskey.id);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-016: SQLite persistence across restart and hashed/encrypted secrets at rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-auth-sqlite-"));
  const dbPath = join(dir, "custom", "accounts.db");
  const env = { TFO_DATABASE_PATH: dbPath, TFO_EMAIL_OUTBOX_DIR: join(dir, "outbox") };
  try {
    const explicit = loadConfig({ TFO_DATA_DIR: dir, TFO_DATABASE_PATH: dbPath });
    assert.equal(explicit.databasePath, dbPath);
    const urlResolved = loadConfig({ TFO_DATA_DIR: dir, TFO_DATABASE_URL: `sqlite://${dbPath}` });
    assert.equal(urlResolved.databasePath, dbPath);
    assert.throws(() => loadConfig({ TFO_DATA_DIR: dir, TFO_DATABASE_URL: "postgres://localhost/tfo" }));

    let alice: TestClient;
    let patToken = "";
    let totpSecret = "";
    let recoveryCode = "";
    const app1 = createApp(makeConfig(dir, env));
    const base1 = (await app1.listen(0, "127.0.0.1")).url;
    try {
      alice = await register(base1, "alice", { email: "alice@example.com" });
      assert.equal(existsSync(dbPath), true);

      const patchSettings = await jsonRequest<{ settings: { registration: { enabled: boolean }; defaultQuotaBytes: number } }>(
        base1,
        "/api/admin/settings",
        {
          method: "PATCH",
          cookie: alice.cookie,
          csrf: alice.csrf,
          body: { registration: { enabled: false }, defaultQuotaBytes: 1234567 }
        }
      );
      assert.equal(patchSettings.status, 200, JSON.stringify(patchSettings.body));
      assert.equal(patchSettings.body.settings.defaultQuotaBytes, 1234567);

      const pat = await jsonRequest<{ token: string; record: { id: string } }>(base1, "/api/auth/tokens", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { label: "restart", scopes: ["webdav", "api"] }
      });
      assert.equal(pat.status, 201, JSON.stringify(pat.body));
      patToken = pat.body.token;

      const setup = await jsonRequest<{ secret: string }>(base1, "/api/account/totp/setup", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: {}
      });
      assert.equal(setup.status, 200);
      totpSecret = setup.body.secret;
      const enable = await jsonRequest<{ recoveryCodes: string[] }>(base1, "/api/account/totp/enable", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { code: totpAt(totpSecret) }
      });
      assert.equal(enable.status, 200, JSON.stringify(enable.body));
      recoveryCode = enable.body.recoveryCodes[0]!;

      // At-rest inspection: schema exists and no raw token/code/secret is stored.
      const rawCookie = alice.cookie.split("=")[1]!;
      const sessions = app1.db.connection.prepare("SELECT id, csrf_hash FROM sessions").all() as { id: string; csrf_hash: string }[];
      assert.ok(sessions.length >= 1);
      for (const session of sessions) {
        assert.notEqual(session.id, rawCookie);
        assert.notEqual(session.id, alice.csrf);
        assert.notEqual(session.csrf_hash, alice.csrf);
        assert.match(session.id, /^[0-9a-f]{64}$/);
        assert.match(session.csrf_hash, /^[0-9a-f]{64}$/);
      }
      const userRow = app1.db.connection
        .prepare("SELECT password_hash, totp_secret_enc FROM users WHERE username = ?")
        .get("alice") as { password_hash: string; totp_secret_enc: string };
      assert.match(userRow.password_hash, /^\$argon2id\$/);
      assert.equal(userRow.password_hash.includes(PASSWORD), false);
      assert.match(userRow.totp_secret_enc, /^v1:/);
      assert.equal(userRow.totp_secret_enc.includes(totpSecret), false);
      const patRow = app1.db.connection.prepare("SELECT hash FROM pats WHERE id = ?").get(pat.body.record.id) as { hash: string };
      assert.notEqual(patRow.hash, patToken);
      assert.equal(patRow.hash.length, 64);
    } finally {
      await app1.close();
    }

    const app2 = createApp(makeConfig(dir, env));
    const base2 = (await app2.listen(0, "127.0.0.1")).url;
    try {
      const configAfter = await jsonRequest<{ registration: { enabled: boolean }; methods: { emailCode: boolean } }>(
        base2,
        "/api/auth/config"
      );
      assert.equal(configAfter.status, 200);
      assert.equal(configAfter.body.registration.enabled, false);

      // Existing session cookie and CSRF survive restart (stored as hashes).
      const meAfter = await jsonRequest<{ user: { username: string }; csrfToken: string }>(base2, "/api/auth/me", {
        cookie: alice.cookie
      });
      assert.equal(meAfter.status, 200, JSON.stringify(meAfter.body));
      assert.equal(meAfter.body.user.username, "alice");
      assert.equal(meAfter.body.csrfToken, alice.csrf);

      const adminSettings = await jsonRequest<{ settings: { defaultQuotaBytes: number } }>(base2, "/api/admin/settings", {
        cookie: alice.cookie
      });
      assert.equal(adminSettings.status, 200);
      assert.equal(adminSettings.body.settings.defaultQuotaBytes, 1234567);

      // PAT still authenticates top-level API after restart.
      const docs = await jsonRequest<{ docs: unknown[] }>(base2, "/api/docs", {
        headers: { authorization: `Bearer ${patToken}` }
      });
      assert.equal(docs.status, 200);

      // TOTP secret was persisted encrypted and still decrypts; recovery code hash persisted.
      const challenge = await jsonRequest<{ totpRequired: boolean; challengeId: string }>(base2, "/api/auth/login", {
        method: "POST",
        body: { username: "alice", password: PASSWORD }
      });
      assert.equal(challenge.status, 200);
      assert.equal(challenge.body.totpRequired, true);
      const totpLogin = await jsonRequest<{ user: { username: string }; csrfToken: string }>(base2, "/api/auth/login/totp", {
        method: "POST",
        body: { challengeId: challenge.body.challengeId, code: totpAt(totpSecret) }
      });
      assert.equal(totpLogin.status, 200, JSON.stringify(totpLogin.body));

      const recoveryChallenge = await jsonRequest<{ challengeId: string }>(base2, "/api/auth/login", {
        method: "POST",
        body: { username: "alice", password: PASSWORD }
      });
      const recoveryLogin = await jsonRequest<{ user: { username: string } }>(base2, "/api/auth/login/totp", {
        method: "POST",
        body: { challengeId: recoveryChallenge.body.challengeId, recoveryCode }
      });
      assert.equal(recoveryLogin.status, 200, JSON.stringify(recoveryLogin.body));
    } finally {
      await app2.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-016: per-user and default quotas cover documents and WebDAV", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-auth-quota-"));
  const { app, base } = await startApp(dir, { TFO_QUOTA_BYTES: String(400 * 1024) });
  try {
    const alice = await register(base, "alice");
    const bob = await register(base, "bob");

    const tinyQuota = await jsonRequest<{ user: { quotaBytes: number | null } }>(base, `/api/admin/users/${bob.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { quotaBytes: 1 }
    });
    assert.equal(tinyQuota.status, 200);
    assert.equal(tinyQuota.body.user.quotaBytes, 1);

    const blockedCreate = await jsonRequest<{ error: { code: string } }>(base, "/api/docs", {
      method: "POST",
      cookie: bob.cookie,
      csrf: bob.csrf,
      body: { title: "Too big", kind: "writer" }
    });
    assert.equal(blockedCreate.status, 413);
    assert.equal(blockedCreate.body.error.code, "E_QUOTA_EXCEEDED");

    const clearQuota = await jsonRequest<{ user: { quotaBytes: number | null } }>(base, `/api/admin/users/${bob.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { quotaBytes: null }
    });
    assert.equal(clearQuota.status, 200);
    const created = await jsonRequest<{ doc: { id: string } }>(base, "/api/docs", {
      method: "POST",
      cookie: bob.cookie,
      csrf: bob.csrf,
      body: { title: "Quota doc", kind: "writer" }
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const usage = await jsonRequest<{
      usage: { usedBytes: number; docsBytes: number; webdavBytes: number; quotaBytes: number; remainingBytes: number; docCount: number };
    }>(base, "/api/account/usage", { cookie: bob.cookie });
    assert.equal(usage.status, 200);
    assert.equal(usage.body.usage.docCount, 1);
    assert.ok(usage.body.usage.docsBytes > 0);
    assert.equal(usage.body.usage.webdavBytes, 0);
    assert.equal(usage.body.usage.quotaBytes, 400 * 1024);
    assert.equal(usage.body.usage.usedBytes, usage.body.usage.docsBytes);
    assert.equal(usage.body.usage.remainingBytes, usage.body.usage.quotaBytes - usage.body.usage.usedBytes);

    // Combined quota: leave room for one 4-byte WebDAV file, but not a copy of it.
    const tightQuota = usage.body.usage.usedBytes + 5;
    await jsonRequest(base, `/api/admin/users/${bob.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { quotaBytes: tightQuota }
    });
    const basic = `Basic ${Buffer.from(`bob:${PASSWORD}`, "utf8").toString("base64")}`;
    const put = await fetch(`${base}/webdav/a.txt`, {
      method: "PUT",
      headers: { authorization: basic },
      body: "1234"
    });
    assert.equal(put.status, 201);
    const copy = await fetch(`${base}/webdav/a.txt`, {
      method: "COPY",
      headers: { authorization: basic, destination: `${base}/webdav/b.txt` }
    });
    assert.equal(copy.status, 413);
    assert.match(await copy.text(), /Quota exceeded/);

    const tooBig = await fetch(`${base}/webdav/c.txt`, {
      method: "PUT",
      headers: { authorization: basic },
      body: "1234567890"
    });
    assert.equal(tooBig.status, 413);
    assert.match(await tooBig.text(), /Quota exceeded/);

    const usageAfterWebdav = await jsonRequest<{
      usage: { usedBytes: number; docsBytes: number; webdavBytes: number; quotaBytes: number };
    }>(base, "/api/account/usage", { cookie: bob.cookie });
    assert.equal(usageAfterWebdav.status, 200);
    assert.equal(usageAfterWebdav.body.usage.webdavBytes, 4);
    assert.equal(usageAfterWebdav.body.usage.usedBytes, usageAfterWebdav.body.usage.docsBytes + 4);

    const adminView = await jsonRequest<{
      users: { id: string; quotaBytesOverride: number | null; effectiveQuotaBytes: number; usedBytes: number; webdavBytes: number; docCount: number }[];
    }>(base, "/api/admin/users?q=bob", { cookie: alice.cookie });
    assert.equal(adminView.status, 200);
    const adminBob = adminView.body.users.find((user) => user.id === bob.user.id);
    assert.ok(adminBob);
    assert.equal(adminBob.quotaBytesOverride, tightQuota);
    assert.equal(adminBob.effectiveQuotaBytes, tightQuota);
    assert.equal(adminBob.usedBytes, usageAfterWebdav.body.usage.usedBytes);
    assert.equal(adminBob.webdavBytes, 4);
    assert.equal(adminBob.docCount, 1);

    // Raising the quota lets subsequent writes through.
    await jsonRequest(base, `/api/admin/users/${bob.user.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { quotaBytes: null }
    });
    const afterRaise = await fetch(`${base}/webdav/d.txt`, {
      method: "PUT",
      headers: { authorization: basic },
      body: "1234567890"
    });
    assert.equal(afterRaise.status, 201);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
