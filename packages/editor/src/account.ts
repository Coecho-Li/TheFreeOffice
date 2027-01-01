/**
 * Shared account API helpers, types and WebAuthn encoding utilities.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: string;
  createdAt?: number;
  email?: string | null;
  emailVerified?: boolean;
  disabled?: boolean;
  quotaBytes?: number | null;
  totpEnabled?: boolean;
  avatarUrl?: string | null;
}

export interface AuthConfig {
  registration: { enabled: boolean; requireEmailVerification: boolean };
  methods: { password: boolean; oidc: boolean; passkey: boolean; totp: boolean; emailCode: boolean };
  emailConfigured: boolean;
  passkey: { rpId: string; rpName: string };
}

export interface AccountUsage {
  usedBytes: number;
  docsBytes: number;
  webdavBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  docCount: number;
}

export interface AccountSecurity {
  hasPassword: boolean;
  emailVerified: boolean;
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
  passkeyCount: number;
}

export interface AccountPayload {
  user: PublicUser;
  usage: AccountUsage;
  security: AccountSecurity;
  csrfToken?: string;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: number;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
}

export interface PasskeyInfo {
  id: string;
  credentialId: string;
  name: string;
  alg: number;
  signCount: number;
  createdAt: number;
  lastUsedAt?: number;
  transports?: string[];
}

export interface PatRecord {
  id: string;
  userId: string;
  label: string;
  scopes: string[];
  createdAt: number;
  expiresAt?: number;
  lastUsedAt?: number;
  revokedAt?: number;
}

export interface AdminUser extends PublicUser {
  quotaBytesOverride: number | null;
  effectiveQuotaBytes: number;
  usedBytes: number;
  docsBytes: number;
  webdavBytes: number;
  docCount: number;
  passkeyCount: number;
  recoveryCodesRemaining: number;
}

export interface ServerSettings {
  registration: { enabled: boolean; requireEmailVerification: boolean };
  defaultQuotaBytes: number;
  methods: { password: boolean; oidc: boolean; passkey: boolean; totp: boolean; emailCode: boolean };
}

export interface AuditEvent {
  ts: number;
  action: string;
  outcome: "allow" | "deny" | "info";
  actor?: string;
  target?: string;
  reason?: string;
  correlation_id?: string;
  ip?: string;
  metadata?: Record<string, string | number | boolean>;
}

export type ApiError = Error & { status?: number; code?: string; retryable?: boolean };

export async function jsonFetch<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) }
  });
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; retryable?: boolean } } | undefined)?.error;
    const e = new Error(err?.message ?? `HTTP ${res.status}`) as ApiError;
    e.status = res.status;
    e.code = err?.code;
    e.retryable = err?.retryable;
    throw e;
  }
  return data as T;
}

export function csrfHeader(csrf: string): Record<string, string> {
  return { "x-csrf-token": csrf };
}

const ERROR_KEYS: Record<string, string> = {
  E_INVALID_CREDENTIALS: "authErrorInvalidCredentials",
  E_USER_DISABLED: "authErrorUserDisabled",
  E_METHOD_DISABLED: "authErrorMethodDisabled",
  E_RATE_LIMITED: "authErrorRateLimited",
  E_TOTP_REQUIRED: "authErrorTotpRequired",
  E_TOTP_CODE_INVALID: "authErrorTotpInvalid",
  E_RECOVERY_CODE_INVALID: "authErrorRecoveryInvalid",
  E_EMAIL_CODE_INVALID: "authErrorEmailCodeInvalid",
  E_EMAIL_INVALID: "authErrorEmailInvalid",
  E_EMAIL_NOT_CONFIGURED: "authErrorEmailNotConfigured",
  E_EMAIL_SEND_FAILED: "authErrorEmailSendFailed",
  E_EMAIL_EXISTS: "authErrorEmailExists",
  E_REGISTRATION_DISABLED: "authErrorRegistrationDisabled",
  E_REGISTRATION_EXPIRED: "authErrorRegistrationExpired",
  E_WEAK_PASSWORD: "authErrorWeakPassword",
  E_INVALID_USERNAME: "authErrorInvalidUsername",
  E_USER_EXISTS: "authErrorUserExists",
  E_PASSKEY_FAILED: "authErrorPasskeyFailed",
  E_PASSKEY_EXISTS: "authErrorPasskeyExists",
  E_FORBIDDEN: "authErrorForbidden",
  E_CONFLICT: "authErrorConflict",
  E_LAST_ADMIN: "authErrorLastAdmin",
  E_COOKIE_REQUIRED: "authErrorCookieRequired",
  E_UNAUTHORIZED: "authErrorUnauthorized",
  E_PAYLOAD_TOO_LARGE: "authErrorPayloadTooLarge",
  E_AVATAR_INVALID: "authErrorAvatarInvalid",
  E_INVALID_PAYLOAD: "authErrorInvalidPayload",
  E_INVALID_JSON: "authErrorInvalidPayload",
  E_CSRF: "authErrorCsrf",
  E_LOCKED: "authErrorAccountLocked",
  E_COOKIE_NOT_ACCEPTED: "authErrorCookieNotAccepted",
  E_USER_NOT_FOUND: "authErrorUserNotFound",
  E_QUOTA_EXCEEDED: "authErrorQuotaExceeded",
  E_INTERNAL: "authErrorInternal"
};

export function retryAfterSeconds(err: unknown, fallback = 30): number {
  const e = err as ApiError | undefined;
  if (!e) return 0;
  if (e.code === "E_LOGIN_BACKOFF") {
    const match = /Try again in (\d+)/i.exec(e.message ?? "");
    const raw = match?.[1];
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }
  if (e.code === "E_RATE_LIMITED") return fallback;
  return 0;
}

export function apiErrorMessage(err: unknown, t: Translate): string {
  const e = err as ApiError | undefined;
  if (e?.code === "E_LOGIN_BACKOFF") {
    const seconds = retryAfterSeconds(err, 30);
    return t("authErrorLoginBackoff", { seconds });
  }
  const key = e?.code ? ERROR_KEYS[e.code] : undefined;
  if (key) return t(key);
  if (e?.status === 401) return t("authErrorUnauthorized");
  if (e?.status === 429) return t("authErrorRateLimited");
  if (e instanceof TypeError) return t("authErrorNetwork");
  if (e?.message && !/^HTTP \d+$/.test(e.message)) return e.message;
  return t("authErrorGeneric");
}

export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = index === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  try {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[index] ?? "B"}`;
  } catch {
    return `${value.toFixed(digits)} ${units[index] ?? "B"}`;
  }
}

export function formatDateTime(ts: number | undefined, locale?: string): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString(locale);
  } catch {
    return new Date(ts).toLocaleString();
  }
}

export function quotaPercent(usedBytes: number, quotaBytes: number): number {
  if (!Number.isFinite(usedBytes) || usedBytes <= 0) return 0;
  if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((usedBytes / quotaBytes) * 100)));
}

export function quotasToMegabytes(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

export function megabytesToQuotaMb(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return "invalid";
  return parsed;
}

export function b64urlToBuf(input: string): ArrayBuffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer as ArrayBuffer;
}

export function bufToB64url(value: ArrayBuffer | ArrayBufferView | null | undefined): string {
  if (!value) return "";
  let bytes: Uint8Array;
  if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function passkeyLoginSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials) &&
    typeof navigator.credentials.get === "function"
  );
}

export function passkeyRegistrationSupported(): boolean {
  return (
    passkeyLoginSupported() &&
    typeof navigator.credentials.create === "function"
  );
}

export function isPasskeyCancellation(err: unknown): boolean {
  if (!(err instanceof DOMException)) return false;
  return err.name === "NotAllowedError" || err.name === "AbortError";
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string, mime = "text/plain"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
