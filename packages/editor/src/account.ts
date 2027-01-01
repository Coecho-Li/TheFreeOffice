/**
 * Shared account API helpers, types and WebAuthn encoding utilities.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { AiProviderKind, AiProviderProfile, AiProvidersResponse } from "@tfo/core";

export type { AiProviderKind, AiProviderProfile, AiProvidersResponse };

export interface AiProviderInput {
  name: string;
  provider: AiProviderKind;
  endpoint: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  isDefault?: boolean;
}

export interface AiProviderTestResult {
  ok: true;
  latencyMs: number;
  provider: AiProviderKind;
  model: string;
}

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

export type SmtpSecurity = "tls" | "starttls" | "none";

export interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  from: string;
  passwordSet: boolean;
}

export interface ServerSettings {
  registration: { enabled: boolean; requireEmailVerification: boolean };
  defaultQuotaBytes: number;
  methods: { password: boolean; oidc: boolean; passkey: boolean; totp: boolean; emailCode: boolean };
  smtp: SmtpSettings;
}

export interface MailFromHeader {
  raw: string;
  displayName: string | null;
  address: string;
}

export interface MailStatus {
  configured: boolean;
  source: "settings" | "env" | "outbox" | "none";
  enabled: boolean;
  host: string | null;
  port: number | null;
  security: SmtpSecurity | null;
  username: string;
  from: MailFromHeader;
  passwordSet: boolean;
  fallback: { envConfigured: boolean; outboxConfigured: boolean; available: boolean };
  capabilities: { registrationEmailVerification: boolean; emailCodeLogin: boolean; emailChangeVerification: boolean };
}

export interface MailStatusResponse {
  mail: MailStatus;
}

export interface MailSettingsResponse {
  settings: ServerSettings;
  mail: MailStatus;
}

export interface MailTestResult {
  ok: true;
  mode: "connection" | "send";
  source: "settings" | "env" | "outbox" | "draft";
  to: string | null;
  host: string | null;
  port: number | null;
  security: SmtpSecurity | null;
  authenticated: boolean;
  sent: boolean;
  latencyMs: number;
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

export type ApiError = Error & {
  status?: number;
  code?: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
};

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
    const err = (
      data as {
        error?: { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> };
      } | undefined
    )?.error;
    const e = new Error(err?.message ?? `HTTP ${res.status}`) as ApiError;
    e.status = res.status;
    e.code = err?.code;
    e.retryable = err?.retryable;
    if (err?.details && typeof err.details === "object") e.details = err.details;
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
  E_EMAIL_CONNECT_FAILED: "authErrorEmailConnectFailed",
  E_EMAIL_AUTH_FAILED: "authErrorEmailAuthFailed",
  E_EMAIL_TIMEOUT: "authErrorEmailTimeout",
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
  E_FILE_EXISTS: "authErrorFileExists",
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
  E_NOT_FOUND: "authErrorNotFound",
  E_DOC_NOT_FOUND: "authErrorNotFound",
  E_TARGET_NOT_FOUND: "authErrorNotFound",
  E_ORIGIN: "authErrorOrigin",
  E_TICKET_INVALID: "authErrorTicketInvalid",
  E_REOPEN_REQUIRED: "authErrorTicketInvalid",
  E_BEARER_REQUIRED: "authErrorTicketInvalid",
  E_BEARER_INVALID: "authErrorTicketInvalid",
  E_IMPORT_FAILED: "authErrorImportFailed",
  E_IMPORT_UNSUPPORTED: "authErrorImportUnsupported",
  E_FORMAT_MISMATCH: "authErrorImportUnsupported",
  E_IMPORT_TOO_LARGE: "authErrorPayloadTooLarge",
  E_INVALID_XML: "authErrorFileCorrupt",
  E_INVALID_ARCHIVE: "authErrorFileCorrupt",
  E_UNSUPPORTED_COMPRESSION: "authErrorUnsupportedCompression",
  E_OIDC_DISABLED: "authErrorOidcDisabled",
  E_OIDC_DISCOVERY: "authErrorOidc",
  E_OIDC_STATE: "authErrorOidc",
  E_OIDC_TOKEN: "authErrorOidc",
  E_CONNECTOR_SIGNATURE: "authErrorConnector",
  E_INVALID_CONNECTOR: "authErrorConnector",
  E_INVALID_ORIGIN: "authErrorOrigin",
  E_INVALID_MESSAGE: "authErrorInvalidPayload",
  E_QUOTA: "authErrorQuotaExceeded",
  E_QUOTA_EXCEEDED: "authErrorQuotaExceeded",
  E_FORMAT_UNSUPPORTED: "authErrorImportUnsupported",
  E_DOC_CORRUPT: "authErrorFileCorrupt",
  E_INVALID_DOC_ID: "authErrorNotFound",
  E_VIEW_NOT_FOUND: "authErrorNotFound",
  E_DOC_DELETED: "authErrorNotFound",
  E_PATH_TRAVERSAL: "authErrorForbidden",
  E_STORE_NOT_READY: "authErrorInternal",
  E_TICKET_REQUIRED: "authErrorTicketInvalid",
  E_SESSION_REVOKED: "authErrorUnauthorized",
  E_NOT_AUTHENTICATED: "authErrorUnauthorized",
  E_DISCONNECTED: "authErrorNetwork",
  E_CONNECT_TIMEOUT: "authErrorNetwork",
  E_FRAME_INVALID: "authErrorInternal",
  E_FRAME_LENGTH: "authErrorInternal",
  E_FRAME_MAGIC: "authErrorInternal",
  E_FRAME_TOO_SHORT: "authErrorInternal",
  E_FRAME_VERSION: "authErrorInternal",
  E_UNKNOWN_MESSAGE: "authErrorInternal",
  E_UNEXPECTED_BINARY: "authErrorInternal",
  E_INTERNAL: "authErrorInternal",
  E_AI_PROVIDER_NOT_FOUND: "authErrorAiProviderNotFound",
  E_AI_PROVIDER_NAME_EXISTS: "authErrorAiProviderNameExists",
  E_AI_PROVIDER_NAME_INVALID: "authErrorAiProviderNameInvalid",
  E_AI_PROVIDER_KIND_INVALID: "authErrorAiProviderKindInvalid",
  E_AI_PROVIDER_ENDPOINT_INVALID: "authErrorAiProviderEndpointInvalid",
  E_AI_PROVIDER_MODEL_INVALID: "authErrorAiProviderModelInvalid",
  E_AI_PROVIDER_KEY_INVALID: "authErrorAiProviderKeyInvalid",
  E_AI_PROVIDER_KEY_REQUIRED: "authErrorAiProviderKeyRequired",
  E_AI_PROVIDER_KEY_UNAVAILABLE: "authErrorAiProviderKeyUnavailable",
  E_AI_PROVIDER_LIMIT: "authErrorAiProviderLimit",
  E_AI_PROVIDER_UNCONFIGURED: "authErrorAiProviderUnconfigured",
  E_AI_PROVIDER_AUTH_FAILED: "authErrorAiProviderAuthFailed",
  E_AI_PROVIDER_RATE_LIMITED: "authErrorAiProviderRateLimited",
  E_AI_REQUEST_INVALID: "authErrorAiRequestInvalid",
  E_AI_REQUEST_TOO_LARGE: "authErrorAiRequestTooLarge",
  E_AI_UPSTREAM_FAILED: "authErrorAiUpstreamFailed",
  E_AI_UPSTREAM_TIMEOUT: "authErrorAiUpstreamTimeout",
  E_AI_UPSTREAM_INVALID_RESPONSE: "authErrorAiUpstreamInvalidResponse",
  E_AI_UPSTREAM_RESPONSE_TOO_LARGE: "authErrorAiUpstreamResponseTooLarge"
};

const ACTION_ERROR_KEYS: Record<string, string> = {
  E_TARGET_NOT_FOUND: "commandErrorTargetNotFound",
  E_NOT_FOUND: "commandErrorTargetNotFound",
  E_DOC_NOT_FOUND: "commandErrorTargetNotFound",
  E_VIEW_NOT_FOUND: "commandErrorTargetNotFound",
  E_DOC_DELETED: "commandErrorTargetNotFound",
  E_INVALID_PAYLOAD: "commandErrorInvalidPayload",
  E_INVALID_MESSAGE: "commandErrorInvalidMessage",
  E_INVALID_PATTERN: "commandErrorInvalidPattern",
  E_PAYLOAD_TOO_LARGE: "commandErrorPayloadTooLarge",
  E_COMMAND_UNSUPPORTED: "commandErrorUnsupported",
  E_UNKNOWN_MESSAGE: "commandErrorInvalidMessage",
  E_UNEXPECTED_BINARY: "commandErrorInvalidMessage"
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
  if (e.code === "E_RATE_LIMITED") {
    const rawMs = e.details?.retryAfterMs;
    if (typeof rawMs === "number" && Number.isFinite(rawMs) && rawMs > 0) {
      return Math.max(1, Math.ceil(rawMs / 1000));
    }
    return fallback;
  }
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
  if (e?.status === 403) return t("authErrorForbidden");
  if (e?.status === 404) return t("authErrorNotFound");
  if (e?.status === 413) return t("authErrorPayloadTooLarge");
  if (e?.status === 429) return t("authErrorRateLimited");
  if (e instanceof TypeError) return t("authErrorNetwork");
  if (e?.message && /[\u4e00-\u9fff]/.test(e.message)) return e.message;
  return t("authErrorGeneric");
}

/** Localized message for document/View API operations (never leaks raw English server errors). */
export function actionErrorMessage(err: unknown, t: Translate): string {
  const e = err as ApiError | undefined;
  if (e?.code && ACTION_ERROR_KEYS[e.code]) return t(ACTION_ERROR_KEYS[e.code]!);
  const message = e?.message ?? "";
  if (message === "View API not connected") return t("viewErrorNotConnected");
  if (message === "No active view") return t("viewErrorNoActiveView");
  if (message === "No previous connection options") return t("viewErrorNoConnectionOptions");
  if (message === "Malformed server message") return t("viewErrorMalformedMessage");
  if (e?.code && ERROR_KEYS[e.code]) return apiErrorMessage(err, t);
  if (e instanceof TypeError) return t("authErrorNetwork");
  if (message && /[\u4e00-\u9fff]/.test(message)) return message;
  if (!e?.code && e?.status && e.status >= 400) return apiErrorMessage(err, t);
  return t("commandErrorGeneric");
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
