/**
 * Server configuration from environment.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { join, resolve } from "node:path";

export type WebSearchProviderName = "tavily" | "brave" | "searxng";

export interface AiToolsConfig {
  webSearch: {
    enabled: boolean;
    provider: WebSearchProviderName | null;
    tavilyApiKey?: string;
    braveSearchApiKey?: string;
    searxngUrl?: string;
    timeoutMs: number;
    maxResults: number;
    maxQueryChars: number;
    maxResponseBytes: number;
    snippetMaxChars: number;
  };
  webFetch: {
    enabled: boolean;
    timeoutMs: number;
    maxUrlChars: number;
    maxChars: number;
    maxCompressedBytes: number;
    maxBodyBytes: number;
  };
}

export interface AiProxyConfig {
  timeoutMs: number;
  maxRequestBytes: number;
  maxResponseBytes: number;
  /** Optional fetch override for network-free tests. */
  fetchImpl?: typeof fetch;
}

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  publicUrl: string;
  uiDir?: string;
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
    timeoutMs: number;
  };
  aiTools: AiToolsConfig;
  aiProxy: AiProxyConfig;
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

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function loadAiToolsConfig(env: NodeJS.ProcessEnv): AiToolsConfig {
  const providerRaw = (env.TFO_AI_WEB_SEARCH_PROVIDER ?? "").trim().toLowerCase();
  const tavilyApiKey = (env.TFO_TAVILY_API_KEY ?? env.TFO_AI_TAVILY_API_KEY ?? "").trim() || undefined;
  const braveSearchApiKey = (env.TFO_BRAVE_SEARCH_API_KEY ?? env.TFO_AI_BRAVE_SEARCH_API_KEY ?? "").trim() || undefined;
  const searxngRaw = (env.TFO_SEARXNG_URL ?? env.TFO_AI_SEARXNG_URL ?? "").trim() || undefined;
  let searxngUrl: string | undefined;
  if (searxngRaw) {
    try {
      const u = new URL(searxngRaw);
      if (u.protocol === "http:" || u.protocol === "https:") searxngUrl = u.toString().replace(/\/+$/, "");
    } catch {
      searxngUrl = undefined;
    }
  }
  const explicitProvider: WebSearchProviderName | null =
    providerRaw === "tavily" || providerRaw === "brave" || providerRaw === "searxng" ? providerRaw : null;
  // Prefer Tavily when no explicit provider is set, then Brave, then SearXNG.
  const provider: WebSearchProviderName | null =
    explicitProvider ?? (tavilyApiKey ? "tavily" : braveSearchApiKey ? "brave" : searxngUrl ? "searxng" : null);
  const searchSwitch = (env.TFO_AI_WEB_SEARCH_ENABLED ?? "").trim().toLowerCase();
  const searchCredentialReady =
    provider === "tavily" ? Boolean(tavilyApiKey) : provider === "brave" ? Boolean(braveSearchApiKey) : provider === "searxng" ? Boolean(searxngUrl) : false;
  const webSearchEnabled = provider !== null && searchCredentialReady && !["0", "false", "off", "no"].includes(searchSwitch);
  const fetchSwitch = (env.TFO_AI_WEB_FETCH_ENABLED ?? "").trim().toLowerCase();
  const webFetchEnabled = ["1", "true", "on", "yes"].includes(fetchSwitch);
  return {
    webSearch: {
      enabled: webSearchEnabled,
      provider,
      ...(tavilyApiKey ? { tavilyApiKey } : {}),
      ...(braveSearchApiKey ? { braveSearchApiKey } : {}),
      ...(searxngUrl ? { searxngUrl } : {}),
      timeoutMs: boundedInt(env.TFO_AI_WEB_SEARCH_TIMEOUT_MS ?? env.TFO_AI_WEB_TIMEOUT_MS, 15000, 1000, 15000),
      maxResults: boundedInt(env.TFO_AI_WEB_SEARCH_MAX_RESULTS, 5, 1, 10),
      maxQueryChars: 400,
      maxResponseBytes: boundedInt(env.TFO_AI_WEB_SEARCH_MAX_RESPONSE_BYTES, 1024 * 1024, 64 * 1024, 4 * 1024 * 1024),
      snippetMaxChars: boundedInt(env.TFO_AI_WEB_SEARCH_SNIPPET_CHARS, 600, 100, 2000)
    },
    webFetch: {
      enabled: webFetchEnabled,
      timeoutMs: boundedInt(env.TFO_AI_WEB_FETCH_TIMEOUT_MS ?? env.TFO_AI_WEB_TIMEOUT_MS, 12000, 1000, 15000),
      maxUrlChars: 2048,
      maxChars: boundedInt(env.TFO_AI_WEB_FETCH_MAX_CHARS, 6000, 500, 12000),
      maxCompressedBytes: boundedInt(env.TFO_AI_WEB_FETCH_MAX_COMPRESSED_BYTES, 512 * 1024, 16 * 1024, 2 * 1024 * 1024),
      maxBodyBytes: boundedInt(env.TFO_AI_WEB_FETCH_MAX_BODY_BYTES, 1024 * 1024, 32 * 1024, 4 * 1024 * 1024)
    }
  };
}

function loadAiProxyConfig(env: NodeJS.ProcessEnv): AiProxyConfig {
  return {
    timeoutMs: boundedInt(env.TFO_AI_PROXY_TIMEOUT_MS, 60_000, 1000, 120_000),
    maxRequestBytes: boundedInt(env.TFO_AI_PROXY_MAX_REQUEST_BYTES, 4 * 1024 * 1024, 64 * 1024, 8 * 1024 * 1024),
    maxResponseBytes: boundedInt(env.TFO_AI_PROXY_MAX_RESPONSE_BYTES, 2 * 1024 * 1024, 64 * 1024, 8 * 1024 * 1024)
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 8787);
  const dataDir = resolve(env.TFO_DATA_DIR ?? ".tfo-data");
  const publicUrl = (env.TFO_PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const outboxRaw = env.TFO_EMAIL_OUTBOX_DIR;
  const smtpTimeoutRaw = Number(env.TFO_SMTP_TIMEOUT_MS ?? 15000);
  const smtpTimeoutMs = Number.isFinite(smtpTimeoutRaw) && smtpTimeoutRaw > 0 ? Math.floor(smtpTimeoutRaw) : 15000;
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    dataDir,
    databasePath: resolveDatabasePath(env, dataDir),
    publicUrl,
    uiDir: env.TFO_UI_DIR,
    cookieSecure: env.TFO_COOKIE_SECURE ? env.TFO_COOKIE_SECURE === "1" : env.NODE_ENV === "production",
    connectorSecret: env.TFO_CONNECTOR_SECRET ?? "dev-connector-secret-change-me",
    ...(env.TFO_SECRET_KEY ? { secretKey: env.TFO_SECRET_KEY } : {}),
    trustedProxies: (env.TFO_TRUSTED_PROXIES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    maxUploadBytes: Number(env.TFO_MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024),
    quotaBytes: Number(env.TFO_QUOTA_BYTES ?? 256 * 1024 * 1024),
    mail: {
      ...(env.TFO_SMTP_URL ? { smtpUrl: env.TFO_SMTP_URL } : {}),
      ...(outboxRaw ? { outboxDir: resolve(outboxRaw) } : {}),
      from: env.TFO_EMAIL_FROM ?? "TheFreeOffice <no-reply@localhost>",
      timeoutMs: smtpTimeoutMs
    },
    aiTools: loadAiToolsConfig(env),
    aiProxy: loadAiProxyConfig(env),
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
