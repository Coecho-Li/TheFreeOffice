/**
 * Server settings persisted in SQLite (registration switches, default quota,
 * auth method availability). Exposed through admin API and public auth config.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { AuthMethodSettings, PersistedSettings, RegistrationSettings, ServerSettings } from "./models.ts";

export interface SettingsRepository {
  getSettings(): PersistedSettings | undefined;
  saveSettings(settings: PersistedSettings): void;
}

export interface SettingsDefaults {
  quotaBytes: number;
  oidcConfigured: boolean;
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { status: 400, code: "E_INVALID_PAYLOAD" });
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
  return { registration, defaultQuotaBytes, methods };
}

export class SettingsStore {
  constructor(private repo: SettingsRepository, private defaults: SettingsDefaults) {}

  get(): ServerSettings {
    return mergeSettings(this.repo.getSettings(), this.defaults);
  }

  save(settings: ServerSettings): ServerSettings {
    const clean: ServerSettings = {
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
      }
    };
    this.repo.saveSettings(clean);
    return clean;
  }
}

/** Validate and merge a partial admin settings payload onto the current settings. */
export function applySettingsPatch(current: ServerSettings, input: unknown): ServerSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("Settings payload must be an object");
  const raw = input as Record<string, unknown>;
  const next: ServerSettings = {
    registration: { ...current.registration },
    defaultQuotaBytes: current.defaultQuotaBytes,
    methods: { ...current.methods }
  };
  if ("registration" in raw && raw.registration !== undefined) {
    if (!raw.registration || typeof raw.registration !== "object" || Array.isArray(raw.registration)) {
      throw invalid("registration must be an object");
    }
    const reg = raw.registration as Record<string, unknown>;
    if (reg.enabled !== undefined) {
      if (typeof reg.enabled !== "boolean") throw invalid("registration.enabled must be boolean");
      next.registration.enabled = reg.enabled;
    }
    if (reg.requireEmailVerification !== undefined) {
      if (typeof reg.requireEmailVerification !== "boolean") throw invalid("registration.requireEmailVerification must be boolean");
      next.registration.requireEmailVerification = reg.requireEmailVerification;
    }
  }
  if ("defaultQuotaBytes" in raw && raw.defaultQuotaBytes !== undefined) {
    const value = raw.defaultQuotaBytes;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw invalid("defaultQuotaBytes must be a non-negative integer");
    }
    next.defaultQuotaBytes = value;
  }
  if ("methods" in raw && raw.methods !== undefined) {
    if (!raw.methods || typeof raw.methods !== "object" || Array.isArray(raw.methods)) {
      throw invalid("methods must be an object");
    }
    const methods = raw.methods as Record<string, unknown>;
    const keys: (keyof AuthMethodSettings)[] = ["password", "oidc", "passkey", "totp", "emailCode"];
    for (const key of keys) {
      if (methods[key] !== undefined) {
        if (typeof methods[key] !== "boolean") throw invalid(`methods.${key} must be boolean`);
        next.methods[key] = methods[key] as boolean;
      }
    }
  }
  return next;
}
