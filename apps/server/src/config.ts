/**
 * Server configuration from environment.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { resolve } from "node:path";

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  publicUrl: string;
  uiDir?: string;
  mobileUiDir?: string;
  cookieSecure: boolean;
  connectorSecret: string;
  trustedProxies: string[];
  maxUploadBytes: number;
  quotaBytes: number;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 8787);
  const publicUrl = (env.TFO_PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    dataDir: resolve(env.TFO_DATA_DIR ?? ".tfo-data"),
    publicUrl,
    uiDir: env.TFO_UI_DIR,
    mobileUiDir: env.TFO_MOBILE_UI_DIR,
    cookieSecure: env.TFO_COOKIE_SECURE ? env.TFO_COOKIE_SECURE === "1" : env.NODE_ENV === "production",
    connectorSecret: env.TFO_CONNECTOR_SECRET ?? "dev-connector-secret-change-me",
    trustedProxies: (env.TFO_TRUSTED_PROXIES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    maxUploadBytes: Number(env.TFO_MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024),
    quotaBytes: Number(env.TFO_QUOTA_BYTES ?? 256 * 1024 * 1024),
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
