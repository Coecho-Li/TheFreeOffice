/**
 * Server configuration from environment.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { join, resolve } from "node:path";

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  publicUrl: string;
  uiDir?: string;
  mobileUiDir?: string;
  cookieSecure: boolean;
  connectorSecret: string;
  secretKey?: string;
  trustedProxies: string[];
  maxUploadBytes: number;
  quotaBytes: number;
  mail: {
    smtpUrl?: string;
    outboxDir?: string;
    from: string;
  };
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
  };
  sessionTtlMs: number;
  embedBearerTtlMs: number;
  ticketTtlMs: number;
  wsTicketTtlMs: number;
}

function resolveDatabasePath(env: NodeJS.ProcessEnv, dataDir: string): string {
  const explicit = env.TFO_DATABASE_PATH ?? env.TFO_DB_PATH;
  if (explicit) return explicit === ":memory:" ? explicit : resolve(explicit);
  const url = env.TFO_DATABASE_URL;
  if (url) {
    if (!url.startsWith("sqlite:")) {
      throw new Error("Unsupported TFO_DATABASE_URL in v0: only sqlite: file URLs are implemented");
    }
    let raw: string;
    if (url.startsWith("sqlite://")) raw = url.slice("sqlite://".length);
    else raw = url.slice("sqlite:".length);
    if (raw === ":memory:" || raw === "/:memory:") return ":memory:";
    if (!raw) throw new Error("TFO_DATABASE_URL is missing a SQLite file path");
    return resolve(raw);
  }
  return join(resolve(dataDir), "tfo.db");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 8787);
  const dataDir = resolve(env.TFO_DATA_DIR ?? ".tfo-data");
  const publicUrl = (env.TFO_PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const outboxRaw = env.TFO_EMAIL_OUTBOX_DIR;
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    dataDir,
    databasePath: resolveDatabasePath(env, dataDir),
    publicUrl,
    uiDir: env.TFO_UI_DIR,
    mobileUiDir: env.TFO_MOBILE_UI_DIR,
    cookieSecure: env.TFO_COOKIE_SECURE ? env.TFO_COOKIE_SECURE === "1" : env.NODE_ENV === "production",
    connectorSecret: env.TFO_CONNECTOR_SECRET ?? "dev-connector-secret-change-me",
    ...(env.TFO_SECRET_KEY ? { secretKey: env.TFO_SECRET_KEY } : {}),
    trustedProxies: (env.TFO_TRUSTED_PROXIES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    maxUploadBytes: Number(env.TFO_MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024),
    quotaBytes: Number(env.TFO_QUOTA_BYTES ?? 256 * 1024 * 1024),
    mail: {
      ...(env.TFO_SMTP_URL ? { smtpUrl: env.TFO_SMTP_URL } : {}),
      ...(outboxRaw ? { outboxDir: resolve(outboxRaw) } : {}),
      from: env.TFO_EMAIL_FROM ?? "TheFreeOffice <no-reply@localhost>"
    },
    oidc:
      env.TFO_OIDC_ISSUER && env.TFO_OIDC_CLIENT_ID
        ? {
            issuer: env.TFO_OIDC_ISSUER,
            clientId: env.TFO_OIDC_CLIENT_ID,
            clientSecret: env.TFO_OIDC_CLIENT_SECRET,
            redirectUri: env.TFO_OIDC_REDIRECT_URI ?? `${publicUrl}/api/auth/oidc/callback`
          }
        : undefined,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    embedBearerTtlMs: 20 * 60 * 1000,
    ticketTtlMs: 60 * 1000,
    wsTicketTtlMs: 60 * 1000
  };
}
