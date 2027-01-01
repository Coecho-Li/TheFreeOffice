/**
 * Independent user/account system backed by an AuthRepository (SQLite in v0):
 * local password (Argon2id), session Cookie+CSRF, hashed PAT, OIDC state,
 * Nextcloud connector linking, one-time tickets, email verification codes,
 * TOTP/recovery codes and Passkey credentials. Token layers stay separate.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Algorithm, hash, verify } from "@node-rs/argon2";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { isValidUsername, type Permission } from "@tfo/core";
import type { AuthRepository } from "./db.ts";
import type {
  AvatarInfo,
  ConnectorRecord,
  EmailCodePurpose,
  EmailCodeRecord,
  LinkedAccount,
  LoginChallengeRecord,
  PasskeyChallengeRecord,
  PasskeyCredential,
  PatRecord,
  PendingRegistration,
  RecoveryCodeRecord,
  Session,
  User
} from "./models.ts";
import { decryptSecret, decryptTotpSecret, deriveAppKey, encryptSecret, encryptTotpSecret, verifyTotp } from "./totp.ts";
import { constantTimeEqual, randomToken, sha256Hex } from "./utils.ts";

export type {
  AvatarInfo,
  ConnectorRecord,
  EmailCodePurpose,
  EmailCodeRecord,
  LinkedAccount,
  LoginChallengeRecord,
  PasskeyChallengeRecord,
  PasskeyCredential,
  PatRecord,
  PendingRegistration,
  RecoveryCodeRecord,
  Session,
  User
} from "./models.ts";

export interface AuthStoreOptions {
  sessionTtlMs: number;
  bearerTtlMs: number;
  ticketTtlMs: number;
  wsTtlMs: number;
  secretMaterial?: string;
}

export interface AuthContext {
  kind: "cookie" | "pat" | "embed-bearer";
  user: User;
  session?: Session;
  pat?: PatRecord;
  bearer?: { docId: string; permission: Permission; connectorId: string; expiresAt: number };
}

interface EmbedTicket {
  hash: string;
  userId: string;
  docId: string;
  permission: Permission;
  connectorId: string;
  expiresAt: number;
  consumedAt?: number;
}

interface EmbedBearer {
  hash: string;
  userId: string;
  docId: string;
  permission: Permission;
  connectorId: string;
  expiresAt: number;
  revokedAt?: number;
}

interface WsTicket {
  hash: string;
  userId: string;
  docId: string;
  permission: Permission;
  origin: string;
  expiresAt: number;
  consumedAt?: number;
}

const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const PENDING_REGISTRATION_TTL_MS = 30 * 60 * 1000;
const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const TOTP_PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CHALLENGE_ATTEMPTS = 5;

function httpError(status: number, code: string, message: string): Error & { status: number; code: string } {
  return Object.assign(new Error(message), { status, code });
}

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw httpError(400, "E_EMAIL_INVALID", "Invalid email address");
  }
  return normalized;
}

export function isValidEmail(email: string): boolean {
  try {
    normalizeEmail(email);
    return true;
  } catch {
    return false;
  }
}

function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export class AuthStore {
  private users: User[] = [];
  private sessions: Session[] = [];
  private pats: PatRecord[] = [];
  private connectors: ConnectorRecord[] = [];
  private links: LinkedAccount[] = [];
  private embedTickets: EmbedTicket[] = [];
  private embedBearers: EmbedBearer[] = [];
  private wsTickets: WsTicket[] = [];
  private oidcStates = new Map<string, { verifier: string; nonce: string; expiresAt: number }>();
  private readonly secretMaterial: string;

  constructor(
    dataDir: string,
    private opts: AuthStoreOptions,
    private repo: AuthRepository
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.secretMaterial = opts.secretMaterial ?? "dev-secret-material-change-me";
    this.users = repo.listUsers();
    this.sessions = repo.listSessions();
    this.pats = repo.listPats();
    this.connectors = repo.listConnectors().map((connector) => {
      try {
        return { ...connector, secret: decryptSecret(connector.secret, this.secretMaterial, "tfo-connector-v1") };
      } catch {
        return connector;
      }
    });
    this.links = repo.listLinks();
  }

  private persistUser(user: User): void {
    this.repo.saveUser(user);
  }

  private requireUser(userId: string): User {
    const user = this.findUserById(userId);
    if (!user) throw httpError(404, "E_NOT_FOUND", "User not found");
    return user;
  }

  private assertUsernameAvailable(username: string): void {
    if (!isValidUsername(username)) throw httpError(400, "E_INVALID_USERNAME", "Invalid username");
    if (this.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      throw httpError(409, "E_USER_EXISTS", "Username already exists");
    }
  }

  private assertEmailAvailable(email: string, exceptUserId?: string): void {
    const existing = this.findUserByEmail(email);
    if (existing && existing.id !== exceptUserId) {
      throw httpError(409, "E_EMAIL_EXISTS", "Email address already registered");
    }
  }

  private async hashPassword(password: string): Promise<string> {
    return await hash(password, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
  }

  async createUser(username: string, password: string, displayName?: string, role: "user" | "admin" = "user", email?: string): Promise<User> {
    const uname = username.trim();
    this.assertUsernameAvailable(uname);
    if (password.length < 8) throw httpError(400, "E_WEAK_PASSWORD", "Password must be at least 8 characters");
    let normalizedEmail: string | undefined;
    if (email !== undefined && email.trim() !== "") {
      normalizedEmail = normalizeEmail(email);
      this.assertEmailAvailable(normalizedEmail);
    }
    const passwordHash = await this.hashPassword(password);
    return this.createUserWithHash(uname, passwordHash, displayName, role, normalizedEmail);
  }

  createUserWithHash(username: string, passwordHash: string, displayName: string | undefined, role: "user" | "admin", email?: string): User {
    const uname = username.trim();
    this.assertUsernameAvailable(uname);
    let normalizedEmail: string | undefined;
    if (email !== undefined && email.trim() !== "") {
      normalizedEmail = normalizeEmail(email);
      this.assertEmailAvailable(normalizedEmail);
    }
    const user: User = {
      id: randomUUID(),
      username: uname,
      displayName: displayName?.trim() || uname,
      role,
      passwordHash,
      createdAt: Date.now(),
      ...(normalizedEmail ? { email: normalizedEmail, emailVerified: false } : {})
    };
    this.persistUser(user);
    this.users.push(user);
    return user;
  }

  findUserByName(username: string): User | undefined {
    return this.users.find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
  }
  findUserById(id: string): User | undefined {
    return this.users.find((u) => u.id === id);
  }
  findUserByEmail(email: string): User | undefined {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return undefined;
    return this.users.find((u) => u.email?.toLowerCase() === normalized);
  }
  listUsers(): User[] {
    return this.users;
  }
  countUsers(): number {
    return this.users.length;
  }

  updateDisplayName(userId: string, displayName: string): User {
    const user = this.requireUser(userId);
    user.displayName = displayName;
    this.persistUser(user);
    return user;
  }

  setEmail(userId: string, email: string): User {
    const user = this.requireUser(userId);
    const normalized = normalizeEmail(email);
    this.assertEmailAvailable(normalized, userId);
    user.email = normalized;
    user.emailVerified = false;
    this.persistUser(user);
    return user;
  }

  clearEmail(userId: string): User {
    const user = this.requireUser(userId);
    delete user.email;
    delete user.emailVerified;
    this.persistUser(user);
    return user;
  }

  markEmailVerified(userId: string): User {
    const user = this.requireUser(userId);
    if (!user.email) throw httpError(400, "E_EMAIL_INVALID", "No email address to verify");
    user.emailVerified = true;
    this.persistUser(user);
    return user;
  }

  setAvatar(userId: string, avatar: AvatarInfo): User {
    const user = this.requireUser(userId);
    user.avatar = avatar;
    this.persistUser(user);
    return user;
  }

  clearAvatar(userId: string): User {
    const user = this.requireUser(userId);
    delete user.avatar;
    this.persistUser(user);
    return user;
  }

  setQuotaBytes(userId: string, quotaBytes: number | null): User {
    const user = this.requireUser(userId);
    if (quotaBytes === null) delete user.quotaBytes;
    else user.quotaBytes = quotaBytes;
    this.persistUser(user);
    return user;
  }

  setDisabled(userId: string, disabled: boolean): User {
    const user = this.requireUser(userId);
    if (disabled) user.disabled = true;
    else delete user.disabled;
    this.persistUser(user);
    return user;
  }

  setRole(userId: string, role: "user" | "admin"): User {
    const user = this.requireUser(userId);
    user.role = role;
    this.persistUser(user);
    return user;
  }

  async changePassword(userId: string, newPassword: string): Promise<void> {
    if (newPassword.length < 8) throw httpError(400, "E_WEAK_PASSWORD", "Password must be at least 8 characters");
    const user = this.requireUser(userId);
    user.passwordHash = await this.hashPassword(newPassword);
    this.persistUser(user);
  }

  deleteUser(userId: string): boolean {
    const index = this.users.findIndex((u) => u.id === userId);
    if (index < 0) return false;
    this.users.splice(index, 1);
    this.sessions = this.sessions.filter((s) => s.userId !== userId);
    this.pats = this.pats.filter((p) => p.userId !== userId);
    this.links = this.links.filter((l) => l.userId !== userId);
    this.repo.deleteUser(userId);
    return true;
  }

  /** OIDC authorization code + PKCE maps into the same independent account namespace. */
  async findOrCreateOidcUser(sub: string, usernameHint?: string, email?: string): Promise<User> {
    const existing = this.users.find((u) => u.oidcSub === sub);
    if (existing) return existing;
    const rawBase = (usernameHint ?? "oidc-user").replace(/[^a-zA-Z0-9.-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    let base = rawBase || "oidc-user";
    if (!isValidUsername(base)) base = `oidc-${base}`.slice(0, 48);
    let username = base;
    let i = 1;
    while (this.findUserByName(username)) username = `${base}-${++i}`;
    let normalizedEmail: string | undefined;
    if (email && isValidEmail(email) && !this.findUserByEmail(email)) normalizedEmail = normalizeEmail(email);
    const user: User = {
      id: randomUUID(),
      username,
      displayName: usernameHint ?? username,
      role: "user",
      oidcSub: sub,
      createdAt: Date.now(),
      ...(normalizedEmail ? { email: normalizedEmail, emailVerified: false } : {})
    };
    this.persistUser(user);
    this.users.push(user);
    return user;
  }

  async verifyLogin(username: string, password: string): Promise<User | undefined> {
    const user = this.findUserByName(username);
    if (!user?.passwordHash) return undefined;
    try {
      const ok = await verify(user.passwordHash, password, { algorithm: Algorithm.Argon2id });
      return ok ? user : undefined;
    } catch {
      return undefined;
    }
  }

  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const user = this.findUserById(userId);
    if (!user?.passwordHash) return false;
    try {
      return await verify(user.passwordHash, password, { algorithm: Algorithm.Argon2id });
    } catch {
      return false;
    }
  }

  private deriveCsrf(cookieToken: string): string {
    const key = deriveAppKey(this.secretMaterial, "tfo-csrf-v1");
    return createHmac("sha256", key).update(cookieToken).digest("base64url");
  }

  createSession(userId: string, ip?: string, userAgent?: string): Session {
    const now = Date.now();
    const token = randomToken(32);
    const session: Session = {
      id: sha256Hex(token),
      userId,
      csrf: this.deriveCsrf(token),
      createdAt: now,
      expiresAt: now + this.opts.sessionTtlMs,
      ip,
      userAgent,
      cookieToken: token
    };
    this.sessions.push(session);
    this.repo.insertSession(session);
    this.prune();
    return session;
  }

  getSession(cookieToken: string): Session | undefined {
    const tokenHash = sha256Hex(cookieToken);
    const s = this.sessions.find((x) => x.id === tokenHash);
    if (!s) return undefined;
    if (s.expiresAt <= Date.now()) {
      this.sessions = this.sessions.filter((x) => x.id !== s.id);
      this.repo.deleteSession(s.id);
      return undefined;
    }
    s.csrf = this.deriveCsrf(cookieToken);
    return s;
  }

  listSessions(userId: string): Session[] {
    return this.sessions.filter((s) => s.userId === userId && s.expiresAt > Date.now());
  }

  revokeSession(userId: string, sessionId: string): boolean {
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => !(s.id === sessionId && s.userId === userId));
    if (this.sessions.length < before) this.repo.deleteSession(sessionId);
    return this.sessions.length < before;
  }

  revokeAllSessions(userId: string, exceptSessionId?: string): void {
    this.sessions = this.sessions.filter((s) => s.userId !== userId || s.id === exceptSessionId);
    this.repo.deleteSessionsForUser(userId, exceptSessionId);
  }

  /** Password/permission change: rotate session IDs so old cookies are invalid immediately. */
  rotateUserSessions(userId: string): void {
    const now = Date.now();
    const affected: Session[] = [];
    for (const s of this.sessions) {
      if (s.userId !== userId) continue;
      const token = randomToken(32);
      s.id = sha256Hex(token);
      s.csrf = this.deriveCsrf(token);
      s.cookieToken = token;
      s.createdAt = now;
      affected.push(s);
    }
    if (affected.length > 0) this.repo.replaceSessionsForUser(userId, affected);
  }

  createPat(userId: string, label: string, scopes: string[] = ["webdav", "api"], expiresAt?: number): { token: string; record: PatRecord } {
    const token = `tfo_pat_${randomToken(32)}`;
    const record: PatRecord = {
      id: randomUUID(),
      userId,
      label: label.slice(0, 100) || "token",
      hash: sha256Hex(token),
      scopes,
      createdAt: Date.now(),
      ...(expiresAt !== undefined ? { expiresAt } : {})
    };
    this.pats.push(record);
    this.repo.insertPat(record);
    return { token, record };
  }

  listPats(userId: string): Omit<PatRecord, "hash">[] {
    return this.pats.filter((p) => p.userId === userId).map(({ hash: _h, ...rest }) => rest);
  }

  revokePat(userId: string, id: string): boolean {
    const p = this.pats.find((x) => x.userId === userId && x.id === id);
    if (!p) return false;
    p.revokedAt = Date.now();
    this.repo.updatePat(p);
    return true;
  }

  verifyPat(token: string): { user: User; pat: PatRecord } | undefined {
    const h = sha256Hex(token);
    const pat = this.pats.find((p) => p.hash === h);
    if (!pat || pat.revokedAt) return undefined;
    if (pat.expiresAt && pat.expiresAt <= Date.now()) return undefined;
    const user = this.findUserById(pat.userId);
    if (!user || user.disabled) return undefined;
    pat.lastUsedAt = Date.now();
    this.repo.updatePat(pat);
    return { user, pat };
  }

  registerConnector(instanceUuid: string, secret: string, origins: string[]): ConnectorRecord {
    if (!/^[a-zA-Z0-9_.-]{3,128}$/.test(instanceUuid)) throw httpError(400, "E_INVALID_CONNECTOR", "Invalid connector instance UUID");
    const cleanOrigins = origins.map((o) => new URL(o).origin);
    for (const o of cleanOrigins) {
      const u = new URL(o);
      if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
        throw httpError(400, "E_INVALID_ORIGIN", "Connector origins must be HTTPS (except loopback)");
      }
    }
    let rec = this.connectors.find((c) => c.instanceUuid === instanceUuid);
    if (rec) {
      rec.secret = secret;
      rec.origins = cleanOrigins;
    } else {
      rec = { instanceUuid, secret, origins: cleanOrigins, createdAt: Date.now() };
      this.connectors.push(rec);
    }
    this.repo.saveConnector({ ...rec, secret: encryptSecret(rec.secret, this.secretMaterial, "tfo-connector-v1") });
    return rec;
  }

  listConnectorOrigins(): string[] {
    return [...new Set(this.connectors.flatMap((c) => c.origins))];
  }

  getConnector(instanceUuid: string): ConnectorRecord | undefined {
    return this.connectors.find((c) => c.instanceUuid === instanceUuid);
  }

  verifyConnectorSignature(instanceUuid: string, timestamp: string | undefined, signature: string | undefined, body: string): ConnectorRecord | undefined {
    const connector = this.getConnector(instanceUuid);
    if (!connector || !timestamp || !signature) return undefined;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) return undefined;
    const expected = createHmac("sha256", connector.secret).update(`${timestamp}.${body}`).digest("hex");
    if (!constantTimeEqual(expected, signature)) return undefined;
    return connector;
  }

  /** Nextcloud account key = connector instance UUID + Nextcloud user UID. */
  linkNextcloudUser(connectorUuid: string, nextcloudUid: string, displayName?: string, email?: string): { user: User; created: boolean } {
    const existing = this.links.find((l) => l.connectorUuid === connectorUuid && l.nextcloudUid === nextcloudUid);
    if (existing) {
      const user = this.findUserById(existing.userId);
      if (user) return { user, created: false };
    }
    const safeUid = nextcloudUid.replace(/[^a-zA-Z0-9.-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "user";
    const base = `nc-${safeUid}`;
    let username = base;
    let i = 1;
    while (this.findUserByName(username)) username = `${base}-${++i}`;
    let normalizedEmail: string | undefined;
    if (email && isValidEmail(email) && !this.findUserByEmail(email)) normalizedEmail = normalizeEmail(email);
    const user: User = {
      id: randomUUID(),
      username,
      displayName: displayName || nextcloudUid,
      role: "user",
      createdAt: Date.now(),
      ...(normalizedEmail ? { email: normalizedEmail, emailVerified: false } : {})
    };
    const link: LinkedAccount = { connectorUuid, nextcloudUid, userId: user.id, createdAt: Date.now() };
    this.persistUser(user);
    this.users.push(user);
    this.links.push(link);
    this.repo.insertLink(link);
    return { user, created: true };
  }

  // ---- Email verification / pending registrations ----

  async createPendingRegistration(input: { username: string; password: string; displayName?: string; email: string }): Promise<PendingRegistration> {
    const uname = input.username.trim();
    this.assertUsernameAvailable(uname);
    if (input.password.length < 8) throw httpError(400, "E_WEAK_PASSWORD", "Password must be at least 8 characters");
    const email = normalizeEmail(input.email);
    this.assertEmailAvailable(email);
    const passwordHash = await this.hashPassword(input.password);
    const now = Date.now();
    const pending: PendingRegistration = {
      email,
      username: uname,
      passwordHash,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      createdAt: now,
      expiresAt: now + PENDING_REGISTRATION_TTL_MS
    };
    this.repo.savePendingRegistration(pending);
    return pending;
  }

  getPendingRegistration(email: string): PendingRegistration | undefined {
    const normalized = email.trim().toLowerCase();
    const pending = this.repo.getPendingRegistration(normalized);
    if (!pending) return undefined;
    if (pending.expiresAt <= Date.now()) {
      this.repo.deletePendingRegistration(normalized);
      return undefined;
    }
    return pending;
  }

  deletePendingRegistration(email: string): void {
    this.repo.deletePendingRegistration(email.trim().toLowerCase());
  }

  completePendingRegistration(pending: PendingRegistration, role: "user" | "admin"): User {
    const user = this.createUserWithHash(pending.username, pending.passwordHash, pending.displayName, role, pending.email);
    this.repo.deletePendingRegistration(pending.email);
    return user;
  }

  private emailCodeHash(purpose: EmailCodePurpose, email: string, code: string): string {
    const key = deriveAppKey(this.secretMaterial, "tfo-email-code-v1");
    return createHmac("sha256", key).update(`${purpose}:${email.toLowerCase()}:${code.trim()}`).digest("hex");
  }

  issueEmailCode(purpose: EmailCodePurpose, email: string, ttlMs = EMAIL_CODE_TTL_MS): string {
    const normalized = normalizeEmail(email);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const now = Date.now();
    const record: EmailCodeRecord = {
      purpose,
      email: normalized,
      codeHash: this.emailCodeHash(purpose, normalized, code),
      expiresAt: now + ttlMs,
      attempts: 0,
      createdAt: now,
      lastSentAt: now
    };
    this.repo.saveEmailCode(record);
    return code;
  }

  consumeEmailCode(purpose: EmailCodePurpose, email: string, code: string): boolean {
    const normalized = email.trim().toLowerCase();
    const record = this.repo.getEmailCode(purpose, normalized);
    if (!record) return false;
    if (record.expiresAt <= Date.now() || record.attempts >= MAX_CODE_ATTEMPTS) {
      this.repo.deleteEmailCode(purpose, normalized);
      return false;
    }
    const submittedHash = this.emailCodeHash(purpose, record.email, code);
    if (!constantTimeEqual(submittedHash, record.codeHash)) {
      const attempts = record.attempts + 1;
      if (attempts >= MAX_CODE_ATTEMPTS) this.repo.deleteEmailCode(purpose, normalized);
      else this.repo.updateEmailCodeAttempts(purpose, normalized, attempts);
      return false;
    }
    this.repo.deleteEmailCode(purpose, normalized);
    return true;
  }

  deleteEmailCode(purpose: EmailCodePurpose, email: string): void {
    this.repo.deleteEmailCode(purpose, email.trim().toLowerCase());
  }

  // ---- TOTP + recovery codes ----

  setTotpPending(userId: string, secret: string): void {
    const user = this.requireUser(userId);
    const current = user.totp;
    user.totp = {
      enabled: Boolean(current?.enabled),
      ...(current?.secretEnc ? { secretEnc: current.secretEnc } : {}),
      ...(current?.enabledAt ? { enabledAt: current.enabledAt } : {}),
      pendingSecretEnc: encryptTotpSecret(secret, this.secretMaterial),
      pendingCreatedAt: Date.now()
    };
    this.persistUser(user);
  }

  getTotpPending(userId: string): { secret: string; createdAt: number } | undefined {
    const user = this.requireUser(userId);
    const totp = user.totp;
    if (!totp?.pendingSecretEnc || totp.pendingCreatedAt === undefined) return undefined;
    if (Date.now() - totp.pendingCreatedAt > TOTP_PENDING_TTL_MS) {
      const next = { ...totp };
      delete next.pendingSecretEnc;
      delete next.pendingCreatedAt;
      if (!next.enabled && !next.secretEnc) delete user.totp;
      else user.totp = next;
      this.persistUser(user);
      return undefined;
    }
    try {
      return { secret: decryptTotpSecret(totp.pendingSecretEnc, this.secretMaterial), createdAt: totp.pendingCreatedAt };
    } catch {
      return undefined;
    }
  }

  enableTotp(userId: string): string[] {
    const user = this.requireUser(userId);
    const pendingEnc = user.totp?.pendingSecretEnc;
    if (!pendingEnc) throw httpError(400, "E_TOTP_CODE_INVALID", "No pending TOTP setup");
    const now = Date.now();
    user.totp = { enabled: true, secretEnc: pendingEnc, enabledAt: now };
    this.persistUser(user);
    return this.regenerateRecoveryCodes(userId);
  }

  disableTotp(userId: string): void {
    const user = this.requireUser(userId);
    delete user.totp;
    this.persistUser(user);
    this.repo.deleteRecoveryCodes(userId);
  }

  private recoveryCodeHash(userId: string, code: string): string {
    const key = deriveAppKey(this.secretMaterial, "tfo-recovery-v1");
    return createHmac("sha256", key).update(`${userId}:${normalizeRecoveryCode(code)}`).digest("hex");
  }

  regenerateRecoveryCodes(userId: string): string[] {
    const user = this.requireUser(userId);
    if (!user.totp?.enabled) throw httpError(400, "E_TOTP_REQUIRED", "TOTP is not enabled");
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const codes: string[] = [];
    for (let i = 0; i < 10; i++) {
      let raw = "";
      for (let j = 0; j < 10; j++) raw += alphabet[randomInt(0, alphabet.length)] ?? "A";
      codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
    }
    const now = Date.now();
    const records: RecoveryCodeRecord[] = codes.map((code) => ({ hash: this.recoveryCodeHash(userId, code), createdAt: now }));
    this.repo.replaceRecoveryCodes(userId, records);
    return codes;
  }

  recoveryCodesRemaining(userId: string): number {
    return this.repo.listRecoveryCodes(userId).filter((record) => !record.usedAt).length;
  }

  consumeRecoveryCode(userId: string, code: string): boolean {
    if (!normalizeRecoveryCode(code)) return false;
    const hash = this.recoveryCodeHash(userId, code);
    const match = this.repo.listRecoveryCodes(userId).find((record) => !record.usedAt && constantTimeEqual(record.hash, hash));
    if (!match) return false;
    return this.repo.markRecoveryCodeUsed(userId, match.hash, Date.now());
  }

  verifyTotpForUser(userId: string, code: string): boolean {
    const user = this.findUserById(userId);
    if (!user?.totp?.enabled || !user.totp.secretEnc) return false;
    try {
      const secret = decryptTotpSecret(user.totp.secretEnc, this.secretMaterial);
      return verifyTotp(secret, code);
    } catch {
      return false;
    }
  }

  // ---- Login challenges ----

  createLoginChallenge(userId: string): { challengeId: string; expiresAt: number } {
    const challengeId = randomToken(24);
    const now = Date.now();
    const expiresAt = now + LOGIN_CHALLENGE_TTL_MS;
    this.repo.saveLoginChallenge({
      challengeHash: sha256Hex(challengeId),
      userId,
      expiresAt,
      attempts: 0,
      createdAt: now
    });
    return { challengeId, expiresAt };
  }

  getLoginChallenge(challengeId: string): LoginChallengeRecord | undefined {
    const hash = sha256Hex(challengeId);
    const record = this.repo.getLoginChallenge(hash);
    if (!record) return undefined;
    if (record.expiresAt <= Date.now()) {
      this.repo.deleteLoginChallenge(hash);
      return undefined;
    }
    return record;
  }

  recordLoginChallengeFailure(challengeId: string): number {
    const hash = sha256Hex(challengeId);
    const record = this.repo.getLoginChallenge(hash);
    if (!record) return MAX_CHALLENGE_ATTEMPTS;
    const attempts = record.attempts + 1;
    if (attempts >= MAX_CHALLENGE_ATTEMPTS) this.repo.deleteLoginChallenge(hash);
    else this.repo.updateLoginChallengeAttempts(hash, attempts);
    return attempts;
  }

  consumeLoginChallenge(challengeId: string): void {
    this.repo.deleteLoginChallenge(sha256Hex(challengeId));
  }

  // ---- Passkeys ----

  createPasskeyChallenge(purpose: "register" | "login", userId?: string): string {
    const challenge = randomToken(32);
    const now = Date.now();
    this.repo.savePasskeyChallenge({
      challengeHash: sha256Hex(challenge),
      purpose,
      ...(userId ? { userId } : {}),
      expiresAt: now + PASSKEY_CHALLENGE_TTL_MS,
      createdAt: now
    });
    return challenge;
  }

  takePasskeyChallenge(challenge: string): PasskeyChallengeRecord | undefined {
    const hash = sha256Hex(challenge);
    const record = this.repo.getPasskeyChallenge(hash);
    this.repo.deletePasskeyChallenge(hash);
    if (!record || record.expiresAt <= Date.now()) return undefined;
    return record;
  }

  listPasskeys(userId: string): PasskeyCredential[] {
    return this.repo.listPasskeys(userId);
  }

  findPasskeyByCredentialIdHash(hash: string): PasskeyCredential | undefined {
    return this.repo.findPasskeyByCredentialIdHash(hash);
  }

  addPasskey(input: { userId: string; credentialId: string; credentialIdHash: string; publicKeyCose: string; alg: number; signCount: number; name: string; transports?: string[] }): PasskeyCredential {
    const passkey: PasskeyCredential = {
      id: randomUUID(),
      userId: input.userId,
      credentialId: input.credentialId,
      credentialIdHash: input.credentialIdHash,
      publicKeyCose: input.publicKeyCose,
      alg: input.alg,
      signCount: input.signCount,
      name: input.name.slice(0, 100) || "Passkey",
      ...(input.transports ? { transports: input.transports } : {}),
      createdAt: Date.now()
    };
    this.repo.insertPasskey(passkey);
    return passkey;
  }

  updatePasskeyCounter(passkey: PasskeyCredential, signCount: number, lastUsedAt: number): void {
    passkey.signCount = signCount;
    passkey.lastUsedAt = lastUsedAt;
    this.repo.updatePasskey(passkey);
  }

  deletePasskey(userId: string, id: string): boolean {
    return this.repo.deletePasskey(userId, id);
  }

  // ---- Embed/WS tickets (ephemeral in-memory) ----

  issueEmbedTicket(input: { userId: string; docId: string; permission: Permission; connectorId: string; ttlMs?: number }): { ticket: string; expiresAt: number } {
    const ticket = randomToken(32);
    const expiresAt = Date.now() + (input.ttlMs ?? this.opts.ticketTtlMs);
    this.embedTickets.push({ hash: sha256Hex(ticket), userId: input.userId, docId: input.docId, permission: input.permission, connectorId: input.connectorId, expiresAt });
    this.prune();
    return { ticket, expiresAt };
  }

  exchangeEmbedTicket(ticket: string): { token: string; expiresAt: number; userId: string; docId: string; permission: Permission; connectorId: string } | undefined {
    const h = sha256Hex(ticket);
    const rec = this.embedTickets.find((t) => t.hash === h);
    if (!rec || rec.consumedAt || rec.expiresAt <= Date.now()) return undefined;
    const user = this.findUserById(rec.userId);
    if (!user || user.disabled) return undefined;
    rec.consumedAt = Date.now();
    const token = randomToken(32);
    const expiresAt = Date.now() + this.opts.bearerTtlMs;
    this.embedBearers.push({ hash: sha256Hex(token), userId: rec.userId, docId: rec.docId, permission: rec.permission, connectorId: rec.connectorId, expiresAt });
    this.prune();
    return { token, expiresAt, userId: rec.userId, docId: rec.docId, permission: rec.permission, connectorId: rec.connectorId };
  }

  verifyEmbedBearer(token: string): { user: User; docId: string; permission: Permission; connectorId: string; expiresAt: number; hash: string } | undefined {
    const h = sha256Hex(token);
    const b = this.embedBearers.find((x) => x.hash === h);
    if (!b || b.revokedAt || b.expiresAt <= Date.now()) return undefined;
    const user = this.findUserById(b.userId);
    if (!user || user.disabled) return undefined;
    return { user, docId: b.docId, permission: b.permission, connectorId: b.connectorId, expiresAt: b.expiresAt, hash: h };
  }

  refreshEmbedBearer(token: string): { expiresAt: number } | undefined {
    const h = sha256Hex(token);
    const b = this.embedBearers.find((x) => x.hash === h);
    if (!b || b.revokedAt || b.expiresAt <= Date.now()) return undefined;
    b.expiresAt = Date.now() + this.opts.bearerTtlMs;
    return { expiresAt: b.expiresAt };
  }

  revokeEmbedBearersForDoc(docId: string): void {
    for (const b of this.embedBearers) if (b.docId === docId) b.revokedAt = Date.now();
  }

  issueWsTicket(input: { userId: string; docId: string; permission: Permission; origin: string; ttlMs?: number }): { ticket: string; expiresAt: number } {
    const ticket = randomToken(32);
    const expiresAt = Date.now() + (input.ttlMs ?? this.opts.wsTtlMs);
    this.wsTickets.push({ hash: sha256Hex(ticket), userId: input.userId, docId: input.docId, permission: input.permission, origin: input.origin, expiresAt });
    this.prune();
    return { ticket, expiresAt };
  }

  consumeWsTicket(ticket: string, origin: string, docId?: string): { userId: string; docId: string; permission: Permission } | undefined {
    const h = sha256Hex(ticket);
    const rec = this.wsTickets.find((t) => t.hash === h);
    if (!rec || rec.consumedAt || rec.expiresAt <= Date.now()) return undefined;
    if (rec.origin !== origin) return undefined;
    if (docId && rec.docId !== docId) return undefined;
    const user = this.findUserById(rec.userId);
    if (!user || user.disabled) return undefined;
    rec.consumedAt = Date.now();
    return { userId: rec.userId, docId: rec.docId, permission: rec.permission };
  }

  getOidcState(state: string): { verifier: string; nonce: string; expiresAt: number } | undefined {
    const s = this.oidcStates.get(state);
    if (!s || s.expiresAt <= Date.now()) {
      this.oidcStates.delete(state);
      return undefined;
    }
    this.oidcStates.delete(state);
    return s;
  }
  putOidcState(state: string, verifier: string, nonce: string): void {
    this.oidcStates.set(state, { verifier, nonce, expiresAt: Date.now() + 10 * 60 * 1000 });
  }

  private prune(): void {
    const now = Date.now();
    this.embedTickets = this.embedTickets.filter((t) => t.expiresAt > now - 5 * 60 * 1000).slice(-5000);
    this.embedBearers = this.embedBearers.filter((t) => t.expiresAt > now - 5 * 60 * 1000).slice(-5000);
    this.wsTickets = this.wsTickets.filter((t) => t.expiresAt > now - 5 * 60 * 1000).slice(-5000);
  }
}
