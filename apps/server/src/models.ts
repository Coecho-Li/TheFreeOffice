/**
 * Shared persisted account/security models. These shapes map onto the SQLite
 * schema in db.ts and are intentionally free of transport/HTTP concerns.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type Role = "admin" | "user";

export interface AvatarInfo {
  mime: "image/png" | "image/jpeg" | "image/webp";
  file: string;
  updatedAt: number;
}

export interface TotpState {
  enabled: boolean;
  secretEnc?: string;
  pendingSecretEnc?: string;
  pendingCreatedAt?: number;
  enabledAt?: number;
}

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  passwordHash?: string;
  oidcSub?: string;
  createdAt: number;
  email?: string;
  emailVerified?: boolean;
  avatar?: AvatarInfo;
  quotaBytes?: number;
  disabled?: boolean;
  totp?: TotpState;
}

export interface Session {
  /** Opaque session handle (hash of the cookie token); safe to expose as a revoke id. */
  id: string;
  userId: string;
  /** Raw CSRF token in memory; repositories persist only its hash. */
  csrf: string;
  createdAt: number;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
  /** Raw cookie token kept in memory only; repositories persist just the hash. */
  cookieToken?: string;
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

export interface PasskeyCredential {
  id: string;
  userId: string;
  credentialId: string;
  credentialIdHash: string;
  publicKeyCose: string;
  alg: number;
  signCount: number;
  name: string;
  transports?: string[];
  createdAt: number;
  lastUsedAt?: number;
}

export interface RecoveryCodeRecord {
  hash: string;
  createdAt: number;
  usedAt?: number;
}

export type AiProviderKind = "openai-compatible" | "ollama";

/** Persisted per-user AI provider profile. The API key is stored encrypted (apiKeyEnc). */
export interface UserAiProviderRecord {
  id: string;
  userId: string;
  name: string;
  provider: AiProviderKind;
  endpoint: string;
  model: string;
  apiKeyEnc?: string;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Public projection of a user AI provider profile; never includes the API key. */
export interface UserAiProviderProfile {
  id: string;
  name: string;
  provider: AiProviderKind;
  endpoint: string;
  model: string;
  apiKeySet: boolean;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export const AI_PROVIDER_LIMITS = {
  maxProfilesPerUser: 20,
  maxNameChars: 80,
  maxModelChars: 200,
  maxEndpointChars: 2048,
  maxApiKeyChars: 4096
} as const;

export interface PendingRegistration {
  email: string;
  username: string;
  passwordHash: string;
  displayName?: string;
  createdAt: number;
  expiresAt: number;
}

export type EmailCodePurpose = "register" | "login" | "verify-email";

export interface EmailCodeRecord {
  purpose: EmailCodePurpose;
  email: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  createdAt: number;
  lastSentAt: number;
}

export interface LoginChallengeRecord {
  challengeHash: string;
  userId: string;
  expiresAt: number;
  attempts: number;
  createdAt: number;
}

export interface PasskeyChallengeRecord {
  challengeHash: string;
  purpose: "register" | "login";
  userId?: string;
  expiresAt: number;
  createdAt: number;
}

export interface AuthMethodSettings {
  password: boolean;
  oidc: boolean;
  passkey: boolean;
  totp: boolean;
  emailCode: boolean;
}

export interface RegistrationSettings {
  enabled: boolean;
  requireEmailVerification: boolean;
}

export type SmtpSecurity = "tls" | "starttls" | "none";

export const DEFAULT_SMTP_FROM = "TheFreeOffice <no-reply@localhost>";
export const DEFAULT_SMTP_PORT = 587;
export const DEFAULT_SMTP_SECURITY: SmtpSecurity = "starttls";

/** Public (non-secret) SMTP configuration exposed through the admin API. */
export interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  from: string;
  /** Whether an encrypted password is persisted; never exposes the password itself. */
  passwordSet: boolean;
}

/** SMTP fields persisted in the SQLite settings JSON; password is encrypted separately. */
export interface PersistedSmtpSettings {
  enabled?: boolean;
  host?: string;
  port?: number;
  security?: SmtpSecurity;
  username?: string;
  from?: string;
  passwordEnc?: string;
}

export interface ServerSettings {
  registration: RegistrationSettings;
  defaultQuotaBytes: number;
  methods: AuthMethodSettings;
  smtp: SmtpSettings;
}

export interface PersistedSettings {
  registration?: Partial<RegistrationSettings>;
  defaultQuotaBytes?: number;
  methods?: Partial<AuthMethodSettings>;
  smtp?: PersistedSmtpSettings;
}
