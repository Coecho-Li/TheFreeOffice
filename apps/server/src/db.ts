/**
 * SQLite persistence layer (better-sqlite3, synchronous API) for accounts,
 * sessions, tokens, security credentials, verification codes and settings.
 *
 * The AuthRepository interface is the seam for future PostgreSQL/MySQL
 * adapters; only the SQLite adapter is implemented in v0.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { sha256Hex } from "./utils.ts";
import type {
  ConnectorRecord,
  UserAiProviderRecord,
  EmailCodePurpose,
  EmailCodeRecord,
  LinkedAccount,
  LoginChallengeRecord,
  PasskeyChallengeRecord,
  PasskeyCredential,
  PatRecord,
  PendingRegistration,
  PersistedSettings,
  RecoveryCodeRecord,
  Session,
  User
} from "./models.ts";

type SqliteDb = InstanceType<typeof Database>;

function asBool(value: unknown): boolean {
  return Number(value ?? 0) !== 0;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: string;
  password_hash: string | null;
  oidc_sub: string | null;
  email: string | null;
  email_verified: number;
  avatar_mime: string | null;
  avatar_file: string | null;
  avatar_updated_at: number | null;
  quota_bytes: number | null;
  disabled: number;
  totp_enabled: number;
  totp_secret_enc: string | null;
  totp_pending_secret_enc: string | null;
  totp_pending_created_at: number | null;
  totp_enabled_at: number | null;
  created_at: number;
}

interface SessionRow {
  id: string;
  user_id: string;
  csrf_hash: string;
  created_at: number;
  expires_at: number;
  ip: string | null;
  user_agent: string | null;
}

interface PatRow {
  id: string;
  user_id: string;
  label: string;
  hash: string;
  scopes: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface ConnectorRow {
  instance_uuid: string;
  secret: string;
  origins: string;
  created_at: number;
}

interface LinkRow {
  connector_uuid: string;
  nextcloud_uid: string;
  user_id: string;
  created_at: number;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  credential_id_hash: string;
  public_key_cose: string;
  alg: number;
  sign_count: number;
  name: string;
  transports: string | null;
  created_at: number;
  last_used_at: number | null;
}

interface RecoveryRow {
  hash: string;
  created_at: number;
  used_at: number | null;
}

interface PendingRegistrationRow {
  email: string;
  username: string;
  password_hash: string;
  display_name: string | null;
  created_at: number;
  expires_at: number;
}

interface EmailCodeRow {
  purpose: string;
  email: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  created_at: number;
  last_sent_at: number;
}

interface LoginChallengeRow {
  challenge_hash: string;
  user_id: string;
  expires_at: number;
  attempts: number;
  created_at: number;
}

interface PasskeyChallengeRow {
  challenge_hash: string;
  purpose: string;
  user_id: string | null;
  expires_at: number;
  created_at: number;
}

interface UserAiProviderRow {
  id: string;
  user_id: string;
  name: string;
  provider: string;
  endpoint: string;
  model: string;
  api_key_enc: string | null;
  is_default: number;
  created_at: number;
  updated_at: number;
}

interface SettingsRow {
  data: string;
}

function aiProviderFromRow(row: UserAiProviderRow): UserAiProviderRecord {
  const provider: UserAiProviderRecord["provider"] = row.provider === "ollama" ? "ollama" : "openai-compatible";
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    provider,
    endpoint: row.endpoint,
    model: row.model,
    ...(row.api_key_enc ? { apiKeyEnc: row.api_key_enc } : {}),
    isDefault: asBool(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function userFromRow(row: UserRow): User {
  const user: User = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === "admin" ? "admin" : "user",
    createdAt: row.created_at
  };
  if (row.password_hash) user.passwordHash = row.password_hash;
  if (row.oidc_sub) user.oidcSub = row.oidc_sub;
  if (row.email) user.email = row.email;
  if (asBool(row.email_verified)) user.emailVerified = true;
  if (row.avatar_mime && row.avatar_file && row.avatar_updated_at !== null && (row.avatar_mime === "image/png" || row.avatar_mime === "image/jpeg" || row.avatar_mime === "image/webp")) {
    user.avatar = { mime: row.avatar_mime, file: row.avatar_file, updatedAt: row.avatar_updated_at };
  }
  if (row.quota_bytes !== null) user.quotaBytes = row.quota_bytes;
  if (asBool(row.disabled)) user.disabled = true;
  const totpEnabled = asBool(row.totp_enabled);
  const hasPending = Boolean(row.totp_pending_secret_enc);
  if (totpEnabled || row.totp_secret_enc || hasPending) {
    user.totp = {
      enabled: totpEnabled,
      ...(row.totp_secret_enc ? { secretEnc: row.totp_secret_enc } : {}),
      ...(row.totp_pending_secret_enc ? { pendingSecretEnc: row.totp_pending_secret_enc } : {}),
      ...(row.totp_pending_created_at !== null ? { pendingCreatedAt: row.totp_pending_created_at } : {}),
      ...(row.totp_enabled_at !== null ? { enabledAt: row.totp_enabled_at } : {})
    };
  }
  return user;
}

export interface AuthRepository {
  listUsers(): User[];
  findUserById(id: string): User | undefined;
  findUserByName(username: string): User | undefined;
  findUserByEmail(email: string): User | undefined;
  saveUser(user: User): void;
  deleteUser(id: string): void;

  listSessions(): Session[];
  insertSession(session: Session): void;
  deleteSession(id: string): void;
  deleteSessionsForUser(userId: string, exceptId?: string): void;
  replaceSessionsForUser(userId: string, sessions: Session[]): void;

  listPats(): PatRecord[];
  insertPat(pat: PatRecord): void;
  updatePat(pat: PatRecord): void;

  listConnectors(): ConnectorRecord[];
  saveConnector(connector: ConnectorRecord): void;

  listLinks(): LinkedAccount[];
  insertLink(link: LinkedAccount): void;

  listUserAiProviders(userId: string): UserAiProviderRecord[];
  findUserAiProvider(userId: string, id: string): UserAiProviderRecord | undefined;
  insertUserAiProvider(provider: UserAiProviderRecord): void;
  updateUserAiProvider(provider: UserAiProviderRecord): void;
  deleteUserAiProvider(userId: string, id: string): boolean;
  setDefaultUserAiProvider(userId: string, id: string): boolean;

  listPasskeys(userId: string): PasskeyCredential[];
  findPasskeyByCredentialIdHash(hash: string): PasskeyCredential | undefined;
  insertPasskey(passkey: PasskeyCredential): void;
  updatePasskey(passkey: PasskeyCredential): void;
  deletePasskey(userId: string, id: string): boolean;

  listRecoveryCodes(userId: string): RecoveryCodeRecord[];
  replaceRecoveryCodes(userId: string, codes: RecoveryCodeRecord[]): void;
  markRecoveryCodeUsed(userId: string, hash: string, usedAt: number): boolean;
  deleteRecoveryCodes(userId: string): void;

  getPendingRegistration(email: string): PendingRegistration | undefined;
  savePendingRegistration(pending: PendingRegistration): void;
  deletePendingRegistration(email: string): void;

  getEmailCode(purpose: EmailCodePurpose, email: string): EmailCodeRecord | undefined;
  saveEmailCode(code: EmailCodeRecord): void;
  deleteEmailCode(purpose: EmailCodePurpose, email: string): void;
  updateEmailCodeAttempts(purpose: EmailCodePurpose, email: string, attempts: number): void;

  saveLoginChallenge(challenge: LoginChallengeRecord): void;
  getLoginChallenge(challengeHash: string): LoginChallengeRecord | undefined;
  updateLoginChallengeAttempts(challengeHash: string, attempts: number): void;
  deleteLoginChallenge(challengeHash: string): void;

  savePasskeyChallenge(challenge: PasskeyChallengeRecord): void;
  getPasskeyChallenge(challengeHash: string): PasskeyChallengeRecord | undefined;
  deletePasskeyChallenge(challengeHash: string): void;

  getSettings(): PersistedSettings | undefined;
  saveSettings(settings: PersistedSettings): void;

  close(): void;
}

/**
 * Owns the SQLite connection and schema creation. Pre-release builds use
 * SQLite as the only persistent store for accounts, sessions, credentials
 * and settings; legacy auth.json/settings.json files are not read.
 */
export class AuthDatabase {
  private db: SqliteDb;
  readonly path: string;

  constructor(databasePath: string) {
    this.path = databasePath;
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    }
    this.db = new Database(databasePath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.migrateSchema();
  }

  private migrateSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
        password_hash TEXT,
        oidc_sub TEXT,
        email TEXT,
        email_verified INTEGER NOT NULL DEFAULT 0,
        avatar_mime TEXT,
        avatar_file TEXT,
        avatar_updated_at INTEGER,
        quota_bytes INTEGER,
        disabled INTEGER NOT NULL DEFAULT 0,
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        totp_secret_enc TEXT,
        totp_pending_secret_enc TEXT,
        totp_pending_created_at INTEGER,
        totp_enabled_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase
        ON users(email COLLATE NOCASE) WHERE email IS NOT NULL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT,
        user_agent TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE TABLE IF NOT EXISTS pats (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_pats_user ON pats(user_id);
      CREATE TABLE IF NOT EXISTS connectors (
        instance_uuid TEXT PRIMARY KEY,
        secret TEXT NOT NULL,
        origins TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS links (
        connector_uuid TEXT NOT NULL,
        nextcloud_uid TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (connector_uuid, nextcloud_uid)
      );
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_ai_providers (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        provider TEXT NOT NULL CHECK (provider IN ('openai-compatible', 'ollama')),
        endpoint TEXT NOT NULL,
        model TEXT NOT NULL,
        api_key_enc TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_ai_providers_user ON user_ai_providers(user_id);
      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL,
        credential_id_hash TEXT NOT NULL UNIQUE,
        public_key_cose TEXT NOT NULL,
        alg INTEGER NOT NULL,
        sign_count INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        transports TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
      CREATE TABLE IF NOT EXISTS recovery_codes (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        used_at INTEGER,
        PRIMARY KEY (user_id, hash)
      );
      CREATE TABLE IF NOT EXISTS pending_registrations (
        email TEXT PRIMARY KEY COLLATE NOCASE,
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS email_codes (
        purpose TEXT NOT NULL,
        email TEXT NOT NULL COLLATE NOCASE,
        code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_sent_at INTEGER NOT NULL,
        PRIMARY KEY (purpose, email)
      );
      CREATE TABLE IF NOT EXISTS login_challenges (
        challenge_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS passkey_challenges (
        challenge_hash TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        user_id TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  get connection(): SqliteDb {
    return this.db;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

export class SqliteAuthRepository implements AuthRepository {
  private db: SqliteDb;

  constructor(database: AuthDatabase) {
    this.db = database.connection;
  }

  listUsers(): User[] {
    const rows = this.db.prepare("SELECT * FROM users ORDER BY created_at ASC").all() as UserRow[];
    return rows.map(userFromRow);
  }

  findUserById(id: string): User | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  findUserByName(username: string): User | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username.trim()) as UserRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  findUserByEmail(email: string): User | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE").get(email.trim()) as UserRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  saveUser(user: User): void {
    const totp = user.totp;
    this.db
      .prepare(
        `INSERT INTO users (
          id, username, display_name, role, password_hash, oidc_sub, email, email_verified,
          avatar_mime, avatar_file, avatar_updated_at, quota_bytes, disabled,
          totp_enabled, totp_secret_enc, totp_pending_secret_enc, totp_pending_created_at, totp_enabled_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          username = excluded.username,
          display_name = excluded.display_name,
          role = excluded.role,
          password_hash = excluded.password_hash,
          oidc_sub = excluded.oidc_sub,
          email = excluded.email,
          email_verified = excluded.email_verified,
          avatar_mime = excluded.avatar_mime,
          avatar_file = excluded.avatar_file,
          avatar_updated_at = excluded.avatar_updated_at,
          quota_bytes = excluded.quota_bytes,
          disabled = excluded.disabled,
          totp_enabled = excluded.totp_enabled,
          totp_secret_enc = excluded.totp_secret_enc,
          totp_pending_secret_enc = excluded.totp_pending_secret_enc,
          totp_pending_created_at = excluded.totp_pending_created_at,
          totp_enabled_at = excluded.totp_enabled_at`
      )
      .run(
        user.id,
        user.username,
        user.displayName,
        user.role,
        user.passwordHash ?? null,
        user.oidcSub ?? null,
        user.email ?? null,
        user.emailVerified ? 1 : 0,
        user.avatar?.mime ?? null,
        user.avatar?.file ?? null,
        user.avatar?.updatedAt ?? null,
        user.quotaBytes ?? null,
        user.disabled ? 1 : 0,
        totp?.enabled ? 1 : 0,
        totp?.secretEnc ?? null,
        totp?.pendingSecretEnc ?? null,
        totp?.pendingCreatedAt ?? null,
        totp?.enabledAt ?? null,
        user.createdAt
      );
  }

  deleteUser(id: string): void {
    this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
  }

  listSessions(): Session[] {
    const rows = this.db.prepare("SELECT * FROM sessions ORDER BY created_at ASC").all() as SessionRow[];
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      csrf: row.csrf_hash,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      ...(row.ip ? { ip: row.ip } : {}),
      ...(row.user_agent ? { userAgent: row.user_agent } : {})
    }));
  }

  insertSession(session: Session): void {
    this.db
      .prepare("INSERT INTO sessions (id, user_id, csrf_hash, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(session.id, session.userId, sha256Hex(session.csrf), session.createdAt, session.expiresAt, session.ip ?? null, session.userAgent ?? null);
  }

  deleteSession(id: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  deleteSessionsForUser(userId: string, exceptId?: string): void {
    if (exceptId) this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(userId, exceptId);
    else this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }

  replaceSessionsForUser(userId: string, sessions: Session[]): void {
    const run = this.db.transaction(() => {
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      for (const session of sessions) this.insertSession(session);
    });
    run();
  }

  listPats(): PatRecord[] {
    const rows = this.db.prepare("SELECT * FROM pats ORDER BY created_at ASC").all() as PatRow[];
    return rows.map((row) => {
      const pat: PatRecord = {
        id: row.id,
        userId: row.user_id,
        label: row.label,
        hash: row.hash,
        scopes: JSON.parse(row.scopes) as string[],
        createdAt: row.created_at
      };
      if (row.expires_at !== null) pat.expiresAt = row.expires_at;
      if (row.last_used_at !== null) pat.lastUsedAt = row.last_used_at;
      if (row.revoked_at !== null) pat.revokedAt = row.revoked_at;
      return pat;
    });
  }

  insertPat(pat: PatRecord): void {
    this.db
      .prepare("INSERT INTO pats (id, user_id, label, hash, scopes, created_at, expires_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(pat.id, pat.userId, pat.label, pat.hash, JSON.stringify(pat.scopes), pat.createdAt, pat.expiresAt ?? null, pat.lastUsedAt ?? null, pat.revokedAt ?? null);
  }

  updatePat(pat: PatRecord): void {
    this.db
      .prepare("UPDATE pats SET label = ?, scopes = ?, expires_at = ?, last_used_at = ?, revoked_at = ? WHERE id = ?")
      .run(pat.label, JSON.stringify(pat.scopes), pat.expiresAt ?? null, pat.lastUsedAt ?? null, pat.revokedAt ?? null, pat.id);
  }

  listConnectors(): ConnectorRecord[] {
    const rows = this.db.prepare("SELECT * FROM connectors ORDER BY created_at ASC").all() as ConnectorRow[];
    return rows.map((row) => ({
      instanceUuid: row.instance_uuid,
      secret: row.secret,
      origins: JSON.parse(row.origins) as string[],
      createdAt: row.created_at
    }));
  }

  saveConnector(connector: ConnectorRecord): void {
    this.db
      .prepare(
        `INSERT INTO connectors (instance_uuid, secret, origins, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(instance_uuid) DO UPDATE SET secret = excluded.secret, origins = excluded.origins`
      )
      .run(connector.instanceUuid, connector.secret, JSON.stringify(connector.origins), connector.createdAt);
  }

  listLinks(): LinkedAccount[] {
    const rows = this.db.prepare("SELECT * FROM links ORDER BY created_at ASC").all() as LinkRow[];
    return rows.map((row) => ({
      connectorUuid: row.connector_uuid,
      nextcloudUid: row.nextcloud_uid,
      userId: row.user_id,
      createdAt: row.created_at
    }));
  }

  insertLink(link: LinkedAccount): void {
    this.db
      .prepare("INSERT OR IGNORE INTO links (connector_uuid, nextcloud_uid, user_id, created_at) VALUES (?, ?, ?, ?)")
      .run(link.connectorUuid, link.nextcloudUid, link.userId, link.createdAt);
  }

  listUserAiProviders(userId: string): UserAiProviderRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM user_ai_providers WHERE user_id = ? ORDER BY is_default DESC, created_at ASC, id ASC")
      .all(userId) as UserAiProviderRow[];
    return rows.map(aiProviderFromRow);
  }

  findUserAiProvider(userId: string, id: string): UserAiProviderRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM user_ai_providers WHERE user_id = ? AND id = ?")
      .get(userId, id) as UserAiProviderRow | undefined;
    return row ? aiProviderFromRow(row) : undefined;
  }

  insertUserAiProvider(provider: UserAiProviderRecord): void {
    this.db
      .prepare(
        `INSERT INTO user_ai_providers (id, user_id, name, provider, endpoint, model, api_key_enc, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        provider.id,
        provider.userId,
        provider.name,
        provider.provider,
        provider.endpoint,
        provider.model,
        provider.apiKeyEnc ?? null,
        provider.isDefault ? 1 : 0,
        provider.createdAt,
        provider.updatedAt
      );
  }

  updateUserAiProvider(provider: UserAiProviderRecord): void {
    this.db
      .prepare(
        `UPDATE user_ai_providers
         SET name = ?, provider = ?, endpoint = ?, model = ?, api_key_enc = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .run(
        provider.name,
        provider.provider,
        provider.endpoint,
        provider.model,
        provider.apiKeyEnc ?? null,
        provider.updatedAt,
        provider.userId,
        provider.id
      );
  }

  deleteUserAiProvider(userId: string, id: string): boolean {
    const result = this.db.prepare("DELETE FROM user_ai_providers WHERE user_id = ? AND id = ?").run(userId, id);
    return result.changes > 0;
  }

  setDefaultUserAiProvider(userId: string, id: string): boolean {
    const run = this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT id FROM user_ai_providers WHERE user_id = ? AND id = ?")
        .get(userId, id) as { id: string } | undefined;
      if (!existing) return false;
      this.db.prepare("UPDATE user_ai_providers SET is_default = 0 WHERE user_id = ?").run(userId);
      this.db.prepare("UPDATE user_ai_providers SET is_default = 1 WHERE user_id = ? AND id = ?").run(userId, id);
      return true;
    });
    return run();
  }

  listPasskeys(userId: string): PasskeyCredential[] {
    const rows = this.db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at ASC").all(userId) as PasskeyRow[];
    return rows.map(passkeyFromRow);
  }

  findPasskeyByCredentialIdHash(hash: string): PasskeyCredential | undefined {
    const row = this.db.prepare("SELECT * FROM passkeys WHERE credential_id_hash = ?").get(hash) as PasskeyRow | undefined;
    return row ? passkeyFromRow(row) : undefined;
  }

  insertPasskey(passkey: PasskeyCredential): void {
    this.db
      .prepare(
        `INSERT INTO passkeys (id, user_id, credential_id, credential_id_hash, public_key_cose, alg, sign_count, name, transports, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        passkey.id,
        passkey.userId,
        passkey.credentialId,
        passkey.credentialIdHash,
        passkey.publicKeyCose,
        passkey.alg,
        passkey.signCount,
        passkey.name,
        passkey.transports ? JSON.stringify(passkey.transports) : null,
        passkey.createdAt,
        passkey.lastUsedAt ?? null
      );
  }

  updatePasskey(passkey: PasskeyCredential): void {
    this.db
      .prepare("UPDATE passkeys SET sign_count = ?, last_used_at = ?, name = ? WHERE id = ?")
      .run(passkey.signCount, passkey.lastUsedAt ?? null, passkey.name, passkey.id);
  }

  deletePasskey(userId: string, id: string): boolean {
    const result = this.db.prepare("DELETE FROM passkeys WHERE user_id = ? AND id = ?").run(userId, id);
    return result.changes > 0;
  }

  listRecoveryCodes(userId: string): RecoveryCodeRecord[] {
    const rows = this.db.prepare("SELECT hash, created_at, used_at FROM recovery_codes WHERE user_id = ? ORDER BY created_at ASC").all(userId) as RecoveryRow[];
    return rows.map((row) => ({
      hash: row.hash,
      createdAt: row.created_at,
      ...(row.used_at !== null ? { usedAt: row.used_at } : {})
    }));
  }

  replaceRecoveryCodes(userId: string, codes: RecoveryCodeRecord[]): void {
    const run = this.db.transaction(() => {
      this.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
      const insert = this.db.prepare("INSERT INTO recovery_codes (user_id, hash, created_at, used_at) VALUES (?, ?, ?, ?)");
      for (const code of codes) insert.run(userId, code.hash, code.createdAt, code.usedAt ?? null);
    });
    run();
  }

  markRecoveryCodeUsed(userId: string, hash: string, usedAt: number): boolean {
    const result = this.db.prepare("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND hash = ? AND used_at IS NULL").run(usedAt, userId, hash);
    return result.changes > 0;
  }

  deleteRecoveryCodes(userId: string): void {
    this.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  }

  getPendingRegistration(email: string): PendingRegistration | undefined {
    const row = this.db.prepare("SELECT * FROM pending_registrations WHERE email = ? COLLATE NOCASE").get(email) as PendingRegistrationRow | undefined;
    if (!row) return undefined;
    return {
      email: row.email,
      username: row.username,
      passwordHash: row.password_hash,
      ...(row.display_name ? { displayName: row.display_name } : {}),
      createdAt: row.created_at,
      expiresAt: row.expires_at
    };
  }

  savePendingRegistration(pending: PendingRegistration): void {
    this.db
      .prepare(
        `INSERT INTO pending_registrations (email, username, password_hash, display_name, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           username = excluded.username,
           password_hash = excluded.password_hash,
           display_name = excluded.display_name,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(pending.email, pending.username, pending.passwordHash, pending.displayName ?? null, pending.createdAt, pending.expiresAt);
  }

  deletePendingRegistration(email: string): void {
    this.db.prepare("DELETE FROM pending_registrations WHERE email = ? COLLATE NOCASE").run(email);
  }

  getEmailCode(purpose: EmailCodePurpose, email: string): EmailCodeRecord | undefined {
    const row = this.db.prepare("SELECT * FROM email_codes WHERE purpose = ? AND email = ? COLLATE NOCASE").get(purpose, email) as EmailCodeRow | undefined;
    if (!row) return undefined;
    return {
      purpose: row.purpose as EmailCodePurpose,
      email: row.email,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      attempts: row.attempts,
      createdAt: row.created_at,
      lastSentAt: row.last_sent_at
    };
  }

  saveEmailCode(code: EmailCodeRecord): void {
    this.db
      .prepare(
        `INSERT INTO email_codes (purpose, email, code_hash, expires_at, attempts, created_at, last_sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(purpose, email) DO UPDATE SET
           code_hash = excluded.code_hash,
           expires_at = excluded.expires_at,
           attempts = excluded.attempts,
           created_at = excluded.created_at,
           last_sent_at = excluded.last_sent_at`
      )
      .run(code.purpose, code.email, code.codeHash, code.expiresAt, code.attempts, code.createdAt, code.lastSentAt);
  }

  deleteEmailCode(purpose: EmailCodePurpose, email: string): void {
    this.db.prepare("DELETE FROM email_codes WHERE purpose = ? AND email = ? COLLATE NOCASE").run(purpose, email);
  }

  updateEmailCodeAttempts(purpose: EmailCodePurpose, email: string, attempts: number): void {
    this.db.prepare("UPDATE email_codes SET attempts = ? WHERE purpose = ? AND email = ? COLLATE NOCASE").run(attempts, purpose, email);
  }

  saveLoginChallenge(challenge: LoginChallengeRecord): void {
    this.db
      .prepare(
        `INSERT INTO login_challenges (challenge_hash, user_id, expires_at, attempts, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(challenge_hash) DO UPDATE SET expires_at = excluded.expires_at, attempts = excluded.attempts`
      )
      .run(challenge.challengeHash, challenge.userId, challenge.expiresAt, challenge.attempts, challenge.createdAt);
  }

  getLoginChallenge(challengeHash: string): LoginChallengeRecord | undefined {
    const row = this.db.prepare("SELECT * FROM login_challenges WHERE challenge_hash = ?").get(challengeHash) as LoginChallengeRow | undefined;
    if (!row) return undefined;
    return {
      challengeHash: row.challenge_hash,
      userId: row.user_id,
      expiresAt: row.expires_at,
      attempts: row.attempts,
      createdAt: row.created_at
    };
  }

  updateLoginChallengeAttempts(challengeHash: string, attempts: number): void {
    this.db.prepare("UPDATE login_challenges SET attempts = ? WHERE challenge_hash = ?").run(attempts, challengeHash);
  }

  deleteLoginChallenge(challengeHash: string): void {
    this.db.prepare("DELETE FROM login_challenges WHERE challenge_hash = ?").run(challengeHash);
  }

  savePasskeyChallenge(challenge: PasskeyChallengeRecord): void {
    this.db
      .prepare(
        `INSERT INTO passkey_challenges (challenge_hash, purpose, user_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(challenge_hash) DO UPDATE SET purpose = excluded.purpose, user_id = excluded.user_id, expires_at = excluded.expires_at`
      )
      .run(challenge.challengeHash, challenge.purpose, challenge.userId ?? null, challenge.expiresAt, challenge.createdAt);
  }

  getPasskeyChallenge(challengeHash: string): PasskeyChallengeRecord | undefined {
    const row = this.db.prepare("SELECT * FROM passkey_challenges WHERE challenge_hash = ?").get(challengeHash) as PasskeyChallengeRow | undefined;
    if (!row) return undefined;
    return {
      challengeHash: row.challenge_hash,
      purpose: row.purpose === "register" ? "register" : "login",
      ...(row.user_id ? { userId: row.user_id } : {}),
      expiresAt: row.expires_at,
      createdAt: row.created_at
    };
  }

  deletePasskeyChallenge(challengeHash: string): void {
    this.db.prepare("DELETE FROM passkey_challenges WHERE challenge_hash = ?").run(challengeHash);
  }

  getSettings(): PersistedSettings | undefined {
    const row = this.db.prepare("SELECT data FROM settings WHERE id = 1").get() as SettingsRow | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.data) as PersistedSettings;
    } catch {
      return undefined;
    }
  }

  saveSettings(settings: PersistedSettings): void {
    this.db
      .prepare(
        `INSERT INTO settings (id, data, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(settings), Date.now());
  }

  close(): void {
    this.db.close();
  }
}

function passkeyFromRow(row: PasskeyRow): PasskeyCredential {
  const passkey: PasskeyCredential = {
    id: row.id,
    userId: row.user_id,
    credentialId: row.credential_id,
    credentialIdHash: row.credential_id_hash,
    publicKeyCose: row.public_key_cose,
    alg: row.alg,
    signCount: row.sign_count,
    name: row.name,
    createdAt: row.created_at
  };
  if (row.transports) {
    try {
      passkey.transports = JSON.parse(row.transports) as string[];
    } catch {
      /* ignore malformed transports */
    }
  }
  if (row.last_used_at !== null) passkey.lastUsedAt = row.last_used_at;
  return passkey;
}
