/**
 * Server-side web search proxy: pluggable providers (Tavily, Brave Search,
 * SearXNG), server-only credentials, query/result limits, response-size cap,
 * structured upstream errors and bounded timeout. Never sends document content.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { AiToolsConfig } from "./config.ts";

export const WEB_SEARCH_MAX_QUERY_CHARS = 400;
export const WEB_SEARCH_MAX_COUNT = 10;

export class WebSearchError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, opts: { retryable?: boolean; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "WebSearchError";
    this.status = status;
    this.code = code;
    this.retryable = Boolean(opts.retryable);
    if (opts.details) this.details = opts.details;
  }
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface WebSearchResponse {
  query: string;
  provider: string;
  results: WebSearchResultItem[];
  count: number;
  truncated: boolean;
}

export function aiToolsConfigPayload(config: AiToolsConfig) {
  const searchOn = config.webSearch.enabled && config.webSearch.provider !== null;
  return {
    available: true,
    datetime: { available: true, localOnly: true },
    webSearch: {
      enabled: searchOn,
      provider: searchOn ? config.webSearch.provider : null,
      maxQueryChars: config.webSearch.maxQueryChars,
      maxCount: WEB_SEARCH_MAX_COUNT,
      timeoutMs: config.webSearch.timeoutMs
    },
    webFetch: {
      enabled: config.webFetch.enabled,
      maxUrlChars: config.webFetch.maxUrlChars,
      maxChars: config.webFetch.maxChars,
      timeoutMs: config.webFetch.timeoutMs
    }
  };
}

function validateQuery(input: unknown, maxQueryChars: number): string {
  if (typeof input !== "string") throw new WebSearchError(400, "E_WEB_SEARCH_INVALID_QUERY", "query must be a string");
  const query = input.trim();
  if (!query) throw new WebSearchError(400, "E_WEB_SEARCH_INVALID_QUERY", "query is required");
  if (query.length > maxQueryChars) throw new WebSearchError(400, "E_WEB_SEARCH_INVALID_QUERY", `query exceeds ${maxQueryChars} characters`);
  if (/[\u0000\u0007\u0008\u000b\u000c\u001b\u007f]/.test(query)) {
    throw new WebSearchError(400, "E_WEB_SEARCH_INVALID_QUERY", "query contains control characters");
  }
  return query;
}

function validateCount(input: unknown, maxResults: number): number {
  if (input === undefined || input === null) return maxResults;
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > WEB_SEARCH_MAX_COUNT) {
    throw new WebSearchError(400, "E_WEB_SEARCH_INVALID_QUERY", `count must be an integer between 1 and ${WEB_SEARCH_MAX_COUNT}`);
  }
  return Math.min(input, maxResults);
}

async function readResponseTextLimited(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new WebSearchError(502, "E_WEB_SEARCH_RESPONSE_TOO_LARGE", "Search provider response exceeds the size limit");
    }
    return text;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new WebSearchError(502, "E_WEB_SEARCH_RESPONSE_TOO_LARGE", "Search provider response exceeds the size limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function providerFetchJson(
  url: string,
  init: RequestInit,
  opts: { timeoutMs: number; maxResponseBytes: number; fetchImpl?: typeof fetch }
): Promise<unknown> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1000, Math.min(15000, opts.timeoutMs)));
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal: controller.signal, redirect: "error" });
  } catch (err) {
    clearTimeout(timer);
    if (timedOut || (err as { name?: string } | null)?.name === "AbortError") {
      throw new WebSearchError(504, "E_WEB_SEARCH_TIMEOUT", "Search provider timed out", { retryable: true });
    }
    throw new WebSearchError(502, "E_WEB_SEARCH_FAILED", "Could not reach the search provider", { retryable: true });
  }
  try {
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new WebSearchError(502, "E_WEB_SEARCH_AUTH_FAILED", `Search provider rejected the server credentials (HTTP ${res.status})`, {
          details: { upstreamStatus: res.status }
        });
      }
      if (res.status === 429) {
        throw new WebSearchError(429, "E_WEB_SEARCH_RATE_LIMITED", "Search provider rate limit reached; retry later", {
          retryable: true,
          details: { upstreamStatus: 429 }
        });
      }
      throw new WebSearchError(502, "E_WEB_SEARCH_FAILED", `Search provider returned HTTP ${res.status}`, {
        retryable: res.status >= 500,
        details: { upstreamStatus: res.status }
      });
    }
    let text: string;
    try {
      text = await readResponseTextLimited(res, opts.maxResponseBytes);
    } catch (err) {
      if (err instanceof WebSearchError) throw err;
      if (timedOut) throw new WebSearchError(504, "E_WEB_SEARCH_TIMEOUT", "Search provider timed out", { retryable: true });
      throw new WebSearchError(502, "E_WEB_SEARCH_FAILED", "Failed to read search provider response", { retryable: true });
    }
    try {
      return text ? JSON.parse(text) : undefined;
    } catch {
      throw new WebSearchError(502, "E_WEB_SEARCH_INVALID_RESPONSE", "Search provider returned malformed JSON");
    }
  } finally {
    clearTimeout(timer);
  }
}

function collapseText(value: unknown, maxChars: number): { text: string; truncated: boolean } {
  const raw = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (raw.length <= maxChars) return { text: raw, truncated: false };
  const marker = "…";
  return { text: raw.slice(0, Math.max(0, maxChars - marker.length)) + marker, truncated: true };
}

function resultSource(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").slice(0, 120);
  } catch {
    return "";
  }
}

function normalizeResults(rawItems: unknown, take: number, snippetMaxChars: number): { results: WebSearchResultItem[]; truncated: boolean } {
  if (!Array.isArray(rawItems)) {
    throw new WebSearchError(502, "E_WEB_SEARCH_INVALID_RESPONSE", "Search provider response is missing a results array");
  }
  const results: WebSearchResultItem[] = [];
  let truncated = false;
  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawUrl = typeof obj.url === "string" ? obj.url.trim() : typeof obj.link === "string" ? obj.link.trim() : "";
    if (!rawUrl || rawUrl.length > 2048 || /[\u0000-\u001f\u007f]/.test(rawUrl)) continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") continue;
    const title = collapseText(obj.title ?? obj.name, 300);
    const snippet = collapseText(obj.content ?? obj.description ?? obj.snippet, snippetMaxChars);
    if (snippet.truncated || title.truncated) truncated = true;
    results.push({
      title: title.text || parsedUrl.hostname,
      url: parsedUrl.toString(),
      snippet: snippet.text,
      source: resultSource(parsedUrl.toString())
    });
    if (results.length >= take) {
      if (results.length < rawItems.length) truncated = true;
      break;
    }
  }
  return { results, truncated };
}

export interface RunWebSearchOptions {
  fetchImpl?: typeof fetch;
}

/** Execute one web search request against the configured provider. */
export async function runWebSearch(input: Record<string, unknown>, config: AiToolsConfig["webSearch"], opts: RunWebSearchOptions = {}): Promise<WebSearchResponse> {
  if (!config.enabled || !config.provider) {
    throw new WebSearchError(503, "E_WEB_SEARCH_UNAVAILABLE", "Web search is not configured on this server");
  }
  const provider = config.provider;
  if (provider === "tavily" && !config.tavilyApiKey) {
    throw new WebSearchError(503, "E_WEB_SEARCH_UNAVAILABLE", "Web search provider credentials are not configured on this server");
  }
  if (provider === "brave" && !config.braveSearchApiKey) {
    throw new WebSearchError(503, "E_WEB_SEARCH_UNAVAILABLE", "Web search provider credentials are not configured on this server");
  }
  if (provider === "searxng" && !config.searxngUrl) {
    throw new WebSearchError(503, "E_WEB_SEARCH_UNAVAILABLE", "Web search provider URL is not configured on this server");
  }
  const query = validateQuery(input.query, config.maxQueryChars);
  const take = validateCount(input.count, config.maxResults);
  let rawItems: unknown;
  if (provider === "tavily") {
    const data = await providerFetchJson(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${config.tavilyApiKey!}` },
        body: JSON.stringify({ query, max_results: take, search_depth: "basic", include_answer: false, include_raw_content: false })
      },
      { timeoutMs: config.timeoutMs, maxResponseBytes: config.maxResponseBytes, fetchImpl: opts.fetchImpl }
    );
    const root = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
    rawItems = root.results;
  } else if (provider === "brave") {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(take));
    const data = await providerFetchJson(
      url.toString(),
      {
        method: "GET",
        headers: { accept: "application/json", "x-subscription-token": config.braveSearchApiKey! }
      },
      { timeoutMs: config.timeoutMs, maxResponseBytes: config.maxResponseBytes, fetchImpl: opts.fetchImpl }
    );
    const root = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
    const web = root.web && typeof root.web === "object" && !Array.isArray(root.web) ? (root.web as Record<string, unknown>) : {};
    rawItems = web.results;
  } else {
    const base = config.searxngUrl!;
    const url = new URL(base.endsWith("/search") ? base : `${base.replace(/\/+$/, "")}/search`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("count", String(take));
    const data = await providerFetchJson(
      url.toString(),
      { method: "GET", headers: { accept: "application/json" } },
      { timeoutMs: config.timeoutMs, maxResponseBytes: config.maxResponseBytes, fetchImpl: opts.fetchImpl }
    );
    const root = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
    rawItems = root.results;
  }
  const normalized = normalizeResults(rawItems, take, config.snippetMaxChars);
  return {
    query,
    provider,
    results: normalized.results,
    count: normalized.results.length,
    truncated: normalized.truncated
  };
}
