/**
 * Independent user system: local password (Argon2id), session Cookie+CSRF,
 * hashed PAT, OIDC state, Nextcloud connector linking, one-time embed tickets
 * and tab-memory bearer tokens. Token layers stay strictly separate.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Algorithm, hash, verify } from "@node-rs/argon2";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidUsername, type Permission } from "@tfo/core";
import { constantTimeEqual, randomToken, sha256Hex } from "./utils.ts";

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: "user" | "admin";
  passwordHash?: string;
  oidcSub?: string;
  createdAt: number;
}

export interface Session {
  id: string;
  userId: string;
  csrf: string;
  createdAt: number;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
}

export interface PatRecord {
  id: string;
  userId: string;
  label: string;
  hash: string;
  scopes: string[];
  createdAt: number;
  expiresAt?: number;
  lastUsedAt?: number;
  revokedAt?: number;
}

export interface ConnectorRecord {
  instanceUuid: string;
  secret: string;
  origins: string[];
  createdAt: number;
}

export interface LinkedAccount {
  connectorUuid: string;
  nextcloudUid: string;
  userId: string;
  createdAt: number;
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

interface AuthState {
  users: User[];
  sessions: Session[];
  pats: PatRecord[];
  connectors: ConnectorRecord[];
  links: LinkedAccount[];
}

export interface AuthContext {
  kind: "cookie" | "pat" | "embed-bearer";
  user: User;
  session?: Session;
  pat?: PatRecord;
  bearer?: { docId: string; permission: Permission; connectorId: string; expiresAt: number };
}

export class AuthStore {
  private users: User[];
  private sessions: Session[];
  private pats: PatRecord[];
  private connectors: ConnectorRecord[];
  private links: LinkedAccount[];
  private embedTickets: EmbedTicket[] = [];
  private embedBearers: EmbedBearer[] = [];
  private wsTickets: WsTicket[] = [];
  private oidcStates = new Map<string, { verifier: string; nonce: string; expiresAt: number }>();
  private file: string;

  constructor(private dataDir: string, private opts: { sessionTtlMs: number; bearerTtlMs: number; ticketTtlMs: number; wsTtlMs: number }) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "auth.json");
    if (existsSync(this.file)) {
      const s = JSON.parse(readFileSync(this.file, "utf8")) as Partial<AuthState>;
      this.users = s.users ?? [];
      this.sessions = s.sessions ?? [];
      this.pats = s.pats ?? [];
      this.connectors = s.connectors ?? [];
      this.links = s.links ?? [];
    } else {
      this.users = [];
      this.sessions = [];
      this.pats = [];
      this.connectors = [];
      this.links = [];
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const state: AuthState = {
      users: this.users,
      sessions: this.sessions,
      pats: this.pats,
      connectors: this.connectors,
      links: this.links
    };
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    writeFileSync(this.file, readFileSync(tmp));
  }

  async createUser(username: string, password: string, displayName?: string, role: "user" | "admin" = "user"): Promise<User> {
    const uname = username.trim();
    if (!isValidUsername(uname)) throw Object.assign(new Error("Invalid username"), { status: 400, code: "E_INVALID_USERNAME" });
    if (password.length < 8) throw Object.assign(new Error("Password must be at least 8 characters"), { status: 400, code: "E_WEAK_PASSWORD" });
    if (this.users.some((u) => u.username.toLowerCase() === uname.toLowerCase())) {
      throw Object.assign(new Error("Username already exists"), { status: 409, code: "E_USER_EXISTS" });
    }
    const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
    const user: User = {
      id: randomUUID(),
      username: uname,
      displayName: displayName ?? uname,
      role,
      passwordHash,
      createdAt: Date.now()
    };
    this.users.push(user);
    this.save();
    return user;
  }

  findUserByName(username: string): User | undefined {
    return this.users.find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
  }
  findUserById(id: string): User | undefined {
    return this.users.find((u) => u.id === id);
  }
  listUsers(): User[] {
    return this.users;
  }
  countUsers(): number {
    return this.users.length;
  }

  async changePassword(userId: string, newPassword: string): Promise<void> {
    if (newPassword.length < 8) throw Object.assign(new Error("Password must be at least 8 characters"), { status: 400, code: "E_WEAK_PASSWORD" });
    const user = this.findUserById(userId);
    if (!user) throw Object.assign(new Error("User not found"), { status: 404, code: "E_NOT_FOUND" });
    user.passwordHash = await hash(newPassword, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
    this.save();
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
    const user: User = {
      id: randomUUID(),
      username,
      displayName: usernameHint ?? username,
      role: "user",
      oidcSub: sub,
      createdAt: Date.now()
    };
    void email;
    this.users.push(user);
    this.save();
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

  createSession(userId: string, ip?: string, userAgent?: string): Session {
    const now = Date.now();
    const session: Session = {
      id: randomToken(32),
      userId,
      csrf: randomToken(24),
      createdAt: now,
      expiresAt: now + this.opts.sessionTtlMs,
      ip,
      userAgent
    };
    this.sessions.push(session);
    this.prune();
    this.save();
    return session;
  }

  getSession(id: string): Session | undefined {
    const s = this.sessions.find((x) => x.id === id);
    if (!s) return undefined;
    if (s.expiresAt <= Date.now()) {
      this.sessions = this.sessions.filter((x) => x.id !== id);
      this.save();
      return undefined;
    }
    return s;
  }

  listSessions(userId: string): Session[] {
    return this.sessions.filter((s) => s.userId === userId && s.expiresAt > Date.now());
  }

  revokeSession(userId: string, sessionId: string): boolean {
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => !(s.id === sessionId && s.userId === userId));
    this.save();
    return this.sessions.length < before;
  }

  revokeAllSessions(userId: string, exceptSessionId?: string): void {
    this.sessions = this.sessions.filter((s) => s.userId !== userId || s.id === exceptSessionId);
    this.save();
  }

  /** Password/permission change: rotate session IDs so old cookies are invalid immediately. */
  rotateUserSessions(userId: string): void {
    const now = Date.now();
    for (const s of this.sessions) {
      if (s.userId !== userId) continue;
      s.id = randomToken(32);
      s.csrf = randomToken(24);
      s.createdAt = now;
    }
    this.save();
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
      expiresAt
    };
    this.pats.push(record);
    this.save();
    return { token, record };
  }

  listPats(userId: string): Omit<PatRecord, "hash">[] {
    return this.pats.filter((p) => p.userId === userId).map(({ hash: _h, ...rest }) => rest);
  }

  revokePat(userId: string, id: string): boolean {
    const p = this.pats.find((x) => x.userId === userId && x.id === id);
    if (!p) return false;
    p.revokedAt = Date.now();
    this.save();
    return true;
  }

  verifyPat(token: string): { user: User; pat: PatRecord } | undefined {
    const h = sha256Hex(token);
    const pat = this.pats.find((p) => p.hash === h);
    if (!pat || pat.revokedAt) return undefined;
    if (pat.expiresAt && pat.expiresAt <= Date.now()) return undefined;
    const user = this.findUserById(pat.userId);
    if (!user) return undefined;
    pat.lastUsedAt = Date.now();
    return { user, pat };
  }

  registerConnector(instanceUuid: string, secret: string, origins: string[]): ConnectorRecord {
    if (!/^[a-zA-Z0-9_.-]{3,128}$/.test(instanceUuid)) throw Object.assign(new Error("Invalid connector instance UUID"), { status: 400, code: "E_INVALID_CONNECTOR" });
    const cleanOrigins = origins.map((o) => new URL(o).origin);
    for (const o of cleanOrigins) {
      const u = new URL(o);
      if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
        throw Object.assign(new Error("Connector origins must be HTTPS (except loopback)"), { status: 400, code: "E_INVALID_ORIGIN" });
      }
    }
    const existing = this.connectors.find((c) => c.instanceUuid === instanceUuid);
    if (existing) {
      existing.secret = secret;
      existing.origins = cleanOrigins;
    } else {
      this.connectors.push({ instanceUuid, secret, origins: cleanOrigins, createdAt: Date.now() });
    }
    this.save();
    return this.connectors.find((c) => c.instanceUuid === instanceUuid)!;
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
    const user: User = {
      id: randomUUID(),
      username,
      displayName: displayName || nextcloudUid,
      role: "user",
      createdAt: Date.now()
    };
    void email;
    this.users.push(user);
    this.links.push({ connectorUuid, nextcloudUid, userId: user.id, createdAt: Date.now() });
    this.save();
    return { user, created: true };
  }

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
    if (!user) return undefined;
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
    if (!user) return undefined;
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
