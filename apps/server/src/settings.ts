/**
 * Server settings persisted in SQLite (registration switches, default quota,
 * auth method availability and admin-managed SMTP configuration). Exposed
 * through the admin API and public auth config; SMTP passwords are stored
 * encrypted by the server secret and only reported as `passwordSet`.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import {
  DEFAULT_SMTP_FROM,
  DEFAULT_SMTP_PORT,
  DEFAULT_SMTP_SECURITY,
  type AuthMethodSettings,
  type PersistedSettings,
  type PersistedSmtpSettings,
  type RegistrationSettings,
  type ServerSettings,
  type SmtpSecurity,
  type SmtpSettings
} from "./models.ts";

export interface SettingsRepository {
  getSettings(): PersistedSettings | undefined;
  saveSettings(settings: PersistedSettings): void;
}

export interface SettingsDefaults {
  quotaBytes: number;
  oidcConfigured: boolean;
}

type DetailedError = Error & { status: number; code: string; details?: Record<string, string> };

function invalid(message: string, field?: string): DetailedError {
  const err = Object.assign(new Error(message), { status: 400, code: "E_INVALID_PAYLOAD" }) as DetailedError;
  if (field) err.details = { field };
  return err;
}

export interface ParsedFromHeader {
  raw: string;
  displayName: string | null;
  address: string;
}

export type SmtpPasswordAction = { action: "keep" } | { action: "clear" } | { action: "set"; password: string };

export interface SmtpPatchResult {
  smtp: SmtpSettings;
  smtpPassword: SmtpPasswordAction;
}

export interface SettingsPatchResult {
  settings: ServerSettings;
  smtpPassword: SmtpPasswordAction;
}

const SMTP_SECURITIES: readonly SmtpSecurity[] = ["tls", "starttls", "none"];
const FROM_HEADER_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const EMAIL_ADDRESS_RE = /^[^\s<>@,;:"()\\[\]]+@[^\s<>@,;:"()\\[\]]+$/;
const HOST_RE = /^[^\s]+$/;

/** Default public SMTP settings (disabled, env/outbox fallback remains active). */
export function defaultSmtpSettings(): SmtpSettings {
  return {
    enabled: false,
    host: "",
    port: DEFAULT_SMTP_PORT,
    security: DEFAULT_SMTP_SECURITY,
    username: "",
    from: DEFAULT_SMTP_FROM,
    passwordSet: false
  };
}

/** Parse and validate a `Name <address>` or plain address `From` header. */
export function parseFromHeader(input: string): ParsedFromHeader {
  if (typeof input !== "string") throw invalid("smtp.from must be a string", "smtp.from");
  if (!input.trim()) throw invalid("smtp.from must not be empty", "smtp.from");
  if (/[\r\n]/.test(input) || FROM_HEADER_CONTROL_RE.test(input)) {
    throw invalid("smtp.from must not contain control characters or CR/LF", "smtp.from");
  }
  const trimmed = input.trim();
  if (trimmed.length > 400) throw invalid("smtp.from is too long", "smtp.from");
  let displayName: string | null = null;
  let address: string;
  const angle = /^(.*?)\s*<([^<>]+)>\s*$/.exec(trimmed);
  if (angle) {
    let name = angle[1]!.trim();
    if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) name = name.slice(1, -1).trim();
    displayName = name ? name : null;
    address = angle[2]!.trim();
  } else {
    if (/[<>]/.test(trimmed)) throw invalid("smtp.from contains an invalid angle bracket expression", "smtp.from");
    address = trimmed;
  }
  if (!address || address.length > 254 || !EMAIL_ADDRESS_RE.test(address)) {
    throw invalid("smtp.from must contain a valid email address", "smtp.from");
  }
  if (displayName !== null) {
    if (displayName.length > 200 || /[<>]/.test(displayName) || /[\r\n]/.test(displayName)) {
      throw invalid("smtp.from display name is invalid", "smtp.from");
    }
  }
  return {
    raw: displayName ? `${displayName} <${address}>` : address,
    displayName,
    address
  };
}

/** Accept either a header string or `{ displayName?, address }` for `smtp.from`. */
export function parseFromInput(value: unknown, field = "smtp.from"): ParsedFromHeader {
  if (typeof value === "string") return parseFromHeader(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const addressRaw = obj.address;
    if (typeof addressRaw !== "string" || !addressRaw.trim()) {
      throw invalid("smtp.from.address is required", `${field}.address`);
    }
    const address = addressRaw.trim();
    if (address.length > 254 || !EMAIL_ADDRESS_RE.test(address)) {
      throw invalid("smtp.from.address is invalid", `${field}.address`);
    }
    let displayName: string | null = null;
    const nameRaw = obj.displayName !== undefined ? obj.displayName : obj.name;
    if (nameRaw !== undefined && nameRaw !== null) {
      if (typeof nameRaw !== "string") throw invalid("smtp.from.displayName must be a string", `${field}.displayName`);
      const name = nameRaw.trim();
      if (name.length > 200 || /[<>]/.test(name) || /[\r\n]/.test(name) || FROM_HEADER_CONTROL_RE.test(name)) {
        throw invalid("smtp.from.displayName is invalid", `${field}.displayName`);
      }
      displayName = name ? name : null;
    }
    return {
      raw: displayName ? `${displayName} <${address}>` : address,
      displayName,
      address
    };
  }
  throw invalid("smtp.from must be a string or an object with address", field);
}

function readStoredSmtp(stored: PersistedSettings | undefined): SmtpSettings {
  const defaults = defaultSmtpSettings();
  const raw = stored?.smtp;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const host = typeof raw.host === "string" && !/[\r\n]/.test(raw.host) && HOST_RE.test(raw.host) ? raw.host : "";
  const port =
    typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : defaults.port;
  const security = raw.security && SMTP_SECURITIES.includes(raw.security) ? raw.security : defaults.security;
  const username = typeof raw.username === "string" && !/[\r\n]/.test(raw.username) ? raw.username : "";
  let from = defaults.from;
  if (typeof raw.from === "string") {
    try {
      from = parseFromHeader(raw.from).raw;
    } catch {
      from = defaults.from;
    }
  }
  return {
    enabled: Boolean(raw.enabled),
    host,
    port,
    security,
    username,
    from,
    passwordSet: typeof raw.passwordEnc === "string" && raw.passwordEnc.length > 0
  };
}

function mergeSettings(stored: PersistedSettings | undefined, defaults: SettingsDefaults): ServerSettings {
  const registration: RegistrationSettings = {
    enabled: stored?.registration?.enabled ?? true,
    requireEmailVerification: stored?.registration?.requireEmailVerification ?? false
  };
  const methods: AuthMethodSettings = {
    password: stored?.methods?.password ?? true,
    oidc: stored?.methods?.oidc ?? defaults.oidcConfigured,
    passkey: stored?.methods?.passkey ?? true,
    totp: stored?.methods?.totp ?? true,
    emailCode: stored?.methods?.emailCode ?? true
  };
  const defaultQuotaBytes =
    typeof stored?.defaultQuotaBytes === "number" && Number.isFinite(stored.defaultQuotaBytes) && stored.defaultQuotaBytes >= 0
      ? Math.floor(stored.defaultQuotaBytes)
      : defaults.quotaBytes;
  return { registration, defaultQuotaBytes, methods, smtp: readStoredSmtp(stored) };
}

export class SettingsStore {
  constructor(private repo: SettingsRepository, private defaults: SettingsDefaults) {}

  get(): ServerSettings {
    return mergeSettings(this.repo.getSettings(), this.defaults);
  }

  /** Raw encrypted SMTP password payload; never expose this through API responses. */
  getSmtpPasswordEnc(): string | undefined {
    const stored = this.repo.getSettings();
    const enc = stored?.smtp?.passwordEnc;
    return typeof enc === "string" && enc.length > 0 ? enc : undefined;
  }

  /**
   * Persist settings atomically. `smtpPasswordEnc` semantics:
   * - `undefined`: preserve any previously stored encrypted password;
   * - `null`: clear the stored password;
   * - string: replace the stored encrypted password.
   */
  save(settings: ServerSettings, opts: { smtpPasswordEnc?: string | null } = {}): ServerSettings {
    const existingPasswordEnc = this.getSmtpPasswordEnc();
    let passwordEnc: string | undefined;
    if (opts.smtpPasswordEnc === null) passwordEnc = undefined;
    else if (typeof opts.smtpPasswordEnc === "string") passwordEnc = opts.smtpPasswordEnc;
    else passwordEnc = existingPasswordEnc;
    const smtp: PersistedSmtpSettings = {
      enabled: Boolean(settings.smtp.enabled),
      host: String(settings.smtp.host ?? ""),
      port: Number.isInteger(settings.smtp.port) ? settings.smtp.port : DEFAULT_SMTP_PORT,
      security: SMTP_SECURITIES.includes(settings.smtp.security) ? settings.smtp.security : DEFAULT_SMTP_SECURITY,
      username: String(settings.smtp.username ?? ""),
      from: String(settings.smtp.from ?? DEFAULT_SMTP_FROM),
      ...(passwordEnc ? { passwordEnc } : {})
    };
    const clean: PersistedSettings = {
      registration: {
        enabled: Boolean(settings.registration.enabled),
        requireEmailVerification: Boolean(settings.registration.requireEmailVerification)
      },
      defaultQuotaBytes: Math.max(0, Math.floor(settings.defaultQuotaBytes)),
      methods: {
        password: Boolean(settings.methods.password),
        oidc: Boolean(settings.methods.oidc),
        passkey: Boolean(settings.methods.passkey),
        totp: Boolean(settings.methods.totp),
        emailCode: Boolean(settings.methods.emailCode)
      },
      smtp
    };
    this.repo.saveSettings(clean);
    return mergeSettings(clean, this.defaults);
  }

  /** Reset SMTP to defaults (disabled) so env/outbox fallback applies again. */
  resetSmtp(): ServerSettings {
    const current = this.get();
    return this.save(
      {
        ...current,
        smtp: defaultSmtpSettings()
      },
      { smtpPasswordEnc: null }
    );
  }
}

/** Validate and apply a partial SMTP patch onto existing non-secret SMTP settings. */
export function applySmtpPatchDetailed(current: SmtpSettings, input: unknown): SmtpPatchResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("smtp must be an object", "smtp");
  const raw = input as Record<string, unknown>;
  const next: SmtpSettings = { ...current };
  let action: SmtpPasswordAction = { action: "keep" };

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") throw invalid("smtp.enabled must be boolean", "smtp.enabled");
    next.enabled = raw.enabled;
  }
  if (raw.host !== undefined) {
    if (typeof raw.host !== "string") throw invalid("smtp.host must be a string", "smtp.host");
    if (raw.host.length > 253 || /[\r\n]/.test(raw.host) || FROM_HEADER_CONTROL_RE.test(raw.host) || !HOST_RE.test(raw.host)) {
      throw invalid("smtp.host must not contain spaces or control characters", "smtp.host");
    }
    next.host = raw.host;
  }
  if (raw.port !== undefined) {
    if (typeof raw.port !== "number" || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) {
      throw invalid("smtp.port must be an integer between 1 and 65535", "smtp.port");
    }
    next.port = raw.port;
  }
  if (raw.security !== undefined) {
    if (typeof raw.security !== "string" || !SMTP_SECURITIES.includes(raw.security as SmtpSecurity)) {
      throw invalid("smtp.security must be one of tls, starttls, none", "smtp.security");
    }
    next.security = raw.security as SmtpSecurity;
  }
  if (raw.username !== undefined) {
    if (typeof raw.username !== "string") throw invalid("smtp.username must be a string", "smtp.username");
    if (raw.username.length > 320 || /[\r\n]/.test(raw.username) || FROM_HEADER_CONTROL_RE.test(raw.username)) {
      throw invalid("smtp.username must not contain control characters", "smtp.username");
    }
    next.username = raw.username;
  }
  if (raw.from !== undefined) {
    next.from = parseFromInput(raw.from, "smtp.from").raw;
  }

  const hasPasswordField = Object.prototype.hasOwnProperty.call(raw, "password") && raw.password !== undefined;
  let requestedPassword: string | null | undefined;
  if (hasPasswordField) {
    if (raw.password === null) {
      requestedPassword = null;
    } else if (typeof raw.password === "string") {
      if (raw.password.length > 1024 || /[\r\n]/.test(raw.password) || FROM_HEADER_CONTROL_RE.test(raw.password)) {
        throw invalid("smtp.password must not contain control characters", "smtp.password");
      }
      requestedPassword = raw.password;
    } else {
      throw invalid("smtp.password must be a string or null", "smtp.password");
    }
  }
  let clearPassword = false;
  if (raw.clearPassword !== undefined) {
    if (typeof raw.clearPassword !== "boolean") throw invalid("smtp.clearPassword must be boolean", "smtp.clearPassword");
    clearPassword = raw.clearPassword;
  }

  if (clearPassword && typeof requestedPassword === "string" && requestedPassword.length > 0) {
    throw invalid("smtp.password and smtp.clearPassword cannot be combined", "smtp.password");
  }
  if (clearPassword || requestedPassword === null) {
    action = { action: "clear" };
    next.passwordSet = false;
  } else if (typeof requestedPassword === "string" && requestedPassword.length > 0) {
    action = { action: "set", password: requestedPassword };
    next.passwordSet = true;
  }

  if (next.enabled) {
    if (!next.host) throw invalid("smtp.host is required when SMTP is enabled", "smtp.host");
    if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) {
      throw invalid("smtp.port is required when SMTP is enabled", "smtp.port");
    }
    if (!next.from) throw invalid("smtp.from is required when SMTP is enabled", "smtp.from");
  }
  return { smtp: next, smtpPassword: action };
}

/** Validate and merge a partial admin settings payload onto the current settings. */
export function applySettingsPatchDetailed(current: ServerSettings, input: unknown): SettingsPatchResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("Settings payload must be an object");
  const raw = input as Record<string, unknown>;
  const next: ServerSettings = {
    registration: { ...current.registration },
    defaultQuotaBytes: current.defaultQuotaBytes,
    methods: { ...current.methods },
    smtp: { ...current.smtp }
  };
  let smtpPassword: SmtpPasswordAction = { action: "keep" };
  if ("registration" in raw && raw.registration !== undefined) {
    if (!raw.registration || typeof raw.registration !== "object" || Array.isArray(raw.registration)) {
      throw invalid("registration must be an object", "registration");
    }
    const reg = raw.registration as Record<string, unknown>;
    if (reg.enabled !== undefined) {
      if (typeof reg.enabled !== "boolean") throw invalid("registration.enabled must be boolean", "registration.enabled");
      next.registration.enabled = reg.enabled;
    }
    if (reg.requireEmailVerification !== undefined) {
      if (typeof reg.requireEmailVerification !== "boolean") {
        throw invalid("registration.requireEmailVerification must be boolean", "registration.requireEmailVerification");
      }
      next.registration.requireEmailVerification = reg.requireEmailVerification;
    }
  }
  if ("defaultQuotaBytes" in raw && raw.defaultQuotaBytes !== undefined) {
    const value = raw.defaultQuotaBytes;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw invalid("defaultQuotaBytes must be a non-negative integer", "defaultQuotaBytes");
    }
    next.defaultQuotaBytes = value;
  }
  if ("methods" in raw && raw.methods !== undefined) {
    if (!raw.methods || typeof raw.methods !== "object" || Array.isArray(raw.methods)) {
      throw invalid("methods must be an object", "methods");
    }
    const methods = raw.methods as Record<string, unknown>;
    const keys: (keyof AuthMethodSettings)[] = ["password", "oidc", "passkey", "totp", "emailCode"];
    for (const key of keys) {
      if (methods[key] !== undefined) {
        if (typeof methods[key] !== "boolean") throw invalid(`methods.${key} must be boolean`, `methods.${key}`);
        next.methods[key] = methods[key] as boolean;
      }
    }
  }
  if ("smtp" in raw && raw.smtp !== undefined) {
    const result = applySmtpPatchDetailed(current.smtp, raw.smtp);
    next.smtp = result.smtp;
    smtpPassword = result.smtpPassword;
  }
  return { settings: next, smtpPassword };
}

/** Backwards-compatible helper returning the validated public settings projection. */
export function applySettingsPatch(current: ServerSettings, input: unknown): ServerSettings {
  return applySettingsPatchDetailed(current, input).settings;
}
