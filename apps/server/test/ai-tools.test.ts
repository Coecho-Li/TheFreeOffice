/**
 * AI tools server tests: same-origin config/web-search/web-fetch proxies,
 * auth+CSRF, unconfigured errors, strict SSRF address matrix, DNS validation,
 * redirects, size/timeout/content-type limits, clean-room HTML extraction and
 * web-search provider behavior (Tavily/Brave/SearXNG). Network-free: search
 * providers and web fetch transports are injected.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createApp, type TfoApp } from "../src/app.ts";
import { loadConfig, type AiToolsConfig, type ServerConfig } from "../src/config.ts";
import { aiToolsConfigPayload, runWebSearch, WebSearchError } from "../src/ai-web.ts";
import { extractHtml } from "../src/html-extract.ts";
import {
  fetchWebPage,
  isPublicIpAddress,
  resolvePublicAddresses,
  validatePublicUrl,
  WebFetchError,
  type WebFetchLookup,
  type WebFetchTransport,
  type WebFetchTransportResult
} from "../src/web-fetch.ts";

const PASSWORD = "correct horse battery";

interface TestClient {
  cookie: string;
  csrf: string;
  user: { id: string; username: string; role: string };
}

interface JsonResult<T> {
  status: number;
  body: T;
  res: Response;
}

function cookieOf(res: Response): string {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  return list
    .filter(Boolean)
    .map((c) => c.split(";")[0]!)
    .join("; ");
}

function makeConfig(dir: string, env: Record<string, string> = {}): ServerConfig {
  const config = loadConfig({
    TFO_DATA_DIR: dir,
    PORT: "0",
    TFO_PUBLIC_URL: "http://127.0.0.1:0",
    TFO_CONNECTOR_SECRET: "test-secret-material",
    TFO_SECRET_KEY: "test-app-secret",
    ...env
  });
  config.host = "127.0.0.1";
  config.port = 0;
  return config;
}

async function startApp(dir: string, env: Record<string, string> = {}): Promise<{ app: TfoApp; base: string }> {
  const app = createApp(makeConfig(dir, env));
  const { url } = await app.listen(0, "127.0.0.1");
  return { app, base: url };
}

async function requestJson<T = Record<string, unknown>>(
  base: string,
  path: string,
  opts: { method?: string; cookie?: string; csrf?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<JsonResult<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, { method: opts.method ?? "GET", headers, ...(body !== undefined ? { body } : {}) });
  const raw = await res.text();
  let parsed: unknown;
  try {
    parsed = raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    parsed = raw;
  }
  return { status: res.status, body: parsed as T, res };
}

async function register(base: string, username: string): Promise<TestClient> {
  const r = await requestJson<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register", {
    method: "POST",
    body: { username, password: PASSWORD, displayName: username }
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { cookie: cookieOf(r.res), csrf: r.body.csrfToken, user: r.body.user };
}

function errorOf(body: unknown): { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> } {
  return ((body as { error?: Record<string, unknown> } | undefined)?.error ?? {}) as {
    code?: string;
    message?: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  };
}

function mockFetchResponse(
  status: number,
  headers: Record<string, string> = {},
  body: Buffer = Buffer.alloc(0)
): WebFetchTransportResult {
  return { status, headers, body };
}

function expectWebFetchError(
  fn: () => unknown,
  expected: { code: string; status?: number }
): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof WebFetchError, `expected WebFetchError, got ${String(err)}`);
    assert.equal(err.code, expected.code);
    if (expected.status !== undefined) assert.equal(err.status, expected.status);
    return true;
  });
}

async function expectWebFetchReject(
  fn: () => Promise<unknown>,
  expected: { code: string; status?: number }
): Promise<WebFetchError> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof WebFetchError, `expected WebFetchError, got ${String(caught)}`);
  assert.equal(caught.code, expected.code);
  if (expected.status !== undefined) assert.equal(caught.status, expected.status);
  return caught;
}

async function expectSearchReject(fn: () => Promise<unknown>, expected: { code: string; status?: number }): Promise<WebSearchError> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof WebSearchError, `expected WebSearchError, got ${String(caught)}`);
  assert.equal(caught.code, expected.code);
  if (expected.status !== undefined) assert.equal(caught.status, expected.status);
  return caught;
}

test("AI tools routes: auth, CSRF, config without secrets, validation, errors and audit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-ai-tools-"));
  let app: TfoApp | undefined;
  try {
    const started = await startApp(dir, {
      TFO_TAVILY_API_KEY: "tvly-super-secret-key",
      TFO_AI_WEB_FETCH_ENABLED: "1",
      TFO_AI_WEB_FETCH_MAX_CHARS: "3000"
    });
    app = started.app;
    const base = started.base;

    const unauth = await requestJson<{ error?: { code?: string } }>(base, "/api/ai/tools/config");
    assert.equal(unauth.status, 401);
    assert.equal(errorOf(unauth.body).code, "E_UNAUTHORIZED");

    const alice = await register(base, "alice");
    const cfg = await requestJson<Record<string, unknown>>(base, "/api/ai/tools/config", { cookie: alice.cookie });
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.available, true);
    assert.deepEqual((cfg.body.webSearch as Record<string, unknown>).enabled, true);
    assert.equal((cfg.body.webSearch as Record<string, unknown>).provider, "tavily");
    assert.equal((cfg.body.webFetch as Record<string, unknown>).enabled, true);
    assert.equal((cfg.body.webFetch as Record<string, unknown>).maxChars, 3000);
    assert.equal(JSON.stringify(cfg.body).includes("tvly-super-secret-key"), false);

    const noCsrf = await requestJson(base, "/api/ai/tools/web-search", {
      method: "POST",
      cookie: alice.cookie,
      body: { query: "office" }
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(errorOf(noCsrf.body).code, "E_CSRF");

    const tooLongQuery = "x".repeat(401);
    const badQuery = await requestJson(base, "/api/ai/tools/web-search", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { query: tooLongQuery }
    });
    assert.equal(badQuery.status, 400);
    assert.equal(errorOf(badQuery.body).code, "E_WEB_SEARCH_INVALID_QUERY");

    const badCount = await requestJson(base, "/api/ai/tools/web-search", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { query: "office", count: 11 }
    });
    assert.equal(badCount.status, 400);
    assert.equal(errorOf(badCount.body).code, "E_WEB_SEARCH_INVALID_QUERY");

    const fetchNoCsrf = await requestJson(base, "/api/ai/tools/web-fetch", {
      method: "POST",
      cookie: alice.cookie,
      body: { url: "https://example.com/" }
    });
    assert.equal(fetchNoCsrf.status, 403);
    assert.equal(errorOf(fetchNoCsrf.body).code, "E_CSRF");

    const blocked = await requestJson(base, "/api/ai/tools/web-fetch", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { url: "http://127.0.0.1/" }
    });
    assert.equal(blocked.status, 403);
    assert.equal(errorOf(blocked.body).code, "E_WEB_FETCH_BLOCKED");

    const badMaxChars = await requestJson(base, "/api/ai/tools/web-fetch", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { url: "https://example.com/", maxChars: 0 }
    });
    assert.equal(badMaxChars.status, 400);
    assert.equal(errorOf(badMaxChars.body).code, "E_INVALID_PAYLOAD");

    const tooLongUrl = await requestJson(base, "/api/ai/tools/web-fetch", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { url: `https://example.com/${"a".repeat(2050)}` }
    });
    assert.equal(tooLongUrl.status, 400);
    assert.equal(errorOf(tooLongUrl.body).code, "E_WEB_FETCH_URL_TOO_LONG");

    const auditText = JSON.stringify(app.audit.readAll());
    assert.ok(auditText.includes("ai.tools.web_search"));
    assert.ok(auditText.includes("ai.tools.web_fetch"));
    assert.equal(auditText.includes(tooLongQuery), false);
    assert.equal(auditText.includes("http://127.0.0.1"), false);
    assert.equal(auditText.includes("tvly-super-secret-key"), false);
  } finally {
    if (app) await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unconfigured AI web tools return structured 503 errors; env config is parsed and payload hides keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-ai-tools-off-"));
  let app: TfoApp | undefined;
  try {
    const started = await startApp(dir);
    app = started.app;
    const base = started.base;
    const alice = await register(base, "alice");
    const cfg = await requestJson<Record<string, unknown>>(base, "/api/ai/tools/config", { cookie: alice.cookie });
    assert.equal(cfg.status, 200);
    assert.equal((cfg.body.webSearch as Record<string, unknown>).enabled, false);
    assert.equal((cfg.body.webSearch as Record<string, unknown>).provider, null);
    assert.equal((cfg.body.webFetch as Record<string, unknown>).enabled, false);

    const search = await requestJson(base, "/api/ai/tools/web-search", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { query: "office" }
    });
    assert.equal(search.status, 503);
    assert.equal(errorOf(search.body).code, "E_WEB_SEARCH_UNAVAILABLE");

    const fetched = await requestJson(base, "/api/ai/tools/web-fetch", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { url: "https://example.com/" }
    });
    assert.equal(fetched.status, 503);
    assert.equal(errorOf(fetched.body).code, "E_WEB_FETCH_UNAVAILABLE");
  } finally {
    if (app) await app.close();
    rmSync(dir, { recursive: true, force: true });
  }

  const preferTavily = loadConfig({
    TFO_TAVILY_API_KEY: "tavily-secret",
    TFO_BRAVE_SEARCH_API_KEY: "brave-secret",
    TFO_SEARXNG_URL: "https://searx.example",
    TFO_AI_WEB_SEARCH_MAX_RESULTS: "4",
    TFO_AI_WEB_FETCH_ENABLED: "true"
  });
  assert.equal(preferTavily.aiTools.webSearch.provider, "tavily");
  assert.equal(preferTavily.aiTools.webSearch.enabled, true);
  assert.equal(preferTavily.aiTools.webSearch.maxResults, 4);
  assert.equal(preferTavily.aiTools.webFetch.enabled, true);
  const payloadText = JSON.stringify(aiToolsConfigPayload(preferTavily.aiTools));
  assert.equal(payloadText.includes("tavily-secret"), false);
  assert.equal(payloadText.includes("brave-secret"), false);

  const explicitBrave = loadConfig({
    TFO_TAVILY_API_KEY: "tavily-secret",
    TFO_BRAVE_SEARCH_API_KEY: "brave-secret",
    TFO_AI_WEB_SEARCH_PROVIDER: "brave",
    TFO_AI_WEB_SEARCH_ENABLED: "0"
  });
  assert.equal(explicitBrave.aiTools.webSearch.provider, "brave");
  assert.equal(explicitBrave.aiTools.webSearch.enabled, false);
  assert.equal(aiToolsConfigPayload(explicitBrave.aiTools).webSearch.enabled, false);
  assert.equal(aiToolsConfigPayload(explicitBrave.aiTools).webSearch.provider, null);

  const searxOnly = loadConfig({ TFO_SEARXNG_URL: "https://searx.example/" });
  assert.equal(searxOnly.aiTools.webSearch.provider, "searxng");
  assert.equal(searxOnly.aiTools.webSearch.enabled, true);
  assert.equal(searxOnly.aiTools.webFetch.enabled, false);
});

test("web-fetch URL validation blocks SSRF, metadata, local/private/reserved and non-standard forms", () => {
  const ok = validatePublicUrl("https://example.com/path?q=1#frag");
  assert.equal(ok.href, "https://example.com/path?q=1");
  assert.equal(validatePublicUrl("http://example.org:80/").hostname, "example.org");
  assert.equal(validatePublicUrl("https://[2606:4700:4700::1111]/").hostname, "[2606:4700:4700::1111]");

  const blocked = [
    "http://localhost/",
    "http://foo.localhost/",
    "http://service.local/",
    "http://metadata.google.internal/",
    "http://metadata.goog/",
    "http://127.0.0.1/",
    "http://127.1/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://100.127.255.254/",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0/",
    "http://192.0.0.1/",
    "http://192.0.2.1/",
    "http://198.18.0.1/",
    "http://198.51.100.1/",
    "http://203.0.113.1/",
    "http://224.0.0.1/",
    "http://240.0.0.1/",
    "http://255.255.255.255/",
    "http://2130706433/",
    "http://0177.0.0.1/",
    "http://0x7f000001/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    "http://[ff02::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[2002:7f00:1::1]/",
    "http://[2001:db8::1]/",
    "http://singlelabel/",
    "http://example.com:8080/",
    "https://example.com:80/",
    "ftp://example.com/",
    "file:///etc/passwd",
    "http://user:pass@example.com/",
    "http://example.com\\@127.0.0.1/",
    "http://example.com/a b"
  ];
  for (const url of blocked) {
    assert.throws(
      () => validatePublicUrl(url),
      (err: unknown) => err instanceof WebFetchError && ["E_WEB_FETCH_BLOCKED", "E_WEB_FETCH_INVALID_URL"].includes(err.code),
      `expected blocked URL: ${url}`
    );
  }
  expectWebFetchError(() => validatePublicUrl("http://example.com/\u0000"), { code: "E_WEB_FETCH_INVALID_URL", status: 400 });
  expectWebFetchError(() => validatePublicUrl(`https://example.com/${"a".repeat(2050)}`), {
    code: "E_WEB_FETCH_URL_TOO_LONG",
    status: 400
  });
  expectWebFetchError(() => validatePublicUrl("https://example.com/", { maxUrlChars: 10 }), {
    code: "E_WEB_FETCH_URL_TOO_LONG",
    status: 400
  });

  assert.equal(isPublicIpAddress("93.184.216.34"), true);
  assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
  assert.equal(isPublicIpAddress("10.0.0.1"), false);
  assert.equal(isPublicIpAddress("169.254.169.254"), false);
  assert.equal(isPublicIpAddress("::1"), false);
  assert.equal(isPublicIpAddress("::ffff:127.0.0.1"), false);
  assert.equal(isPublicIpAddress("64:ff9b::7f00:1"), false);
  assert.equal(isPublicIpAddress("[2606:4700:4700::1111]"), true);
});

test("DNS validation requires every resolved address to be public and pins the first validated address", async () => {
  const publicLookup: WebFetchLookup = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "2606:4700:4700::1111", family: 6 }
  ];
  const ok = await resolvePublicAddresses(new URL("https://example.com/"), publicLookup);
  assert.deepEqual(ok, [
    { address: "93.184.216.34", family: 4 },
    { address: "2606:4700:4700::1111", family: 6 }
  ]);

  const mixedLookup: WebFetchLookup = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.5", family: 4 }
  ];
  await assert.rejects(
    () => resolvePublicAddresses(new URL("https://example.com/"), mixedLookup),
    (err: unknown) => err instanceof WebFetchError && err.code === "E_WEB_FETCH_BLOCKED" && err.status === 403
  );
  const metadataLookup: WebFetchLookup = async () => [{ address: "169.254.169.254", family: 4 }];
  await assert.rejects(
    () => resolvePublicAddresses(new URL("https://example.com/"), metadataLookup),
    (err: unknown) => err instanceof WebFetchError && err.code === "E_WEB_FETCH_BLOCKED"
  );
  const emptyLookup: WebFetchLookup = async () => [];
  await assert.rejects(
    () => resolvePublicAddresses(new URL("https://example.com/"), emptyLookup),
    (err: unknown) => err instanceof WebFetchError && err.code === "E_WEB_FETCH_DNS_FAILED"
  );
  const failingLookup: WebFetchLookup = async () => {
    throw new Error("dns failure");
  };
  await assert.rejects(
    () => resolvePublicAddresses(new URL("https://example.com/"), failingLookup),
    (err: unknown) => err instanceof WebFetchError && err.code === "E_WEB_FETCH_DNS_FAILED"
  );

  let seenAddress = "";
  const transport: WebFetchTransport = async (req) => {
    seenAddress = req.address;
    return mockFetchResponse(200, { "content-type": "text/plain" }, Buffer.from("pinned"));
  };
  const page = await fetchWebPage("https://example.com/", { lookup: publicLookup, transport });
  assert.equal(page.content, "pinned");
  assert.equal(seenAddress, "93.184.216.34");
});

test("web-fetch follows bounded redirects, revalidates DNS, blocks downgrade/loops/private hops", async () => {
  const publicLookup: WebFetchLookup = async () => [{ address: "93.184.216.34", family: 4 }];

  let hopCalls = 0;
  const redirectTransport: WebFetchTransport = async (req) => {
    hopCalls += 1;
    if (req.url.pathname === "/start") {
      return mockFetchResponse(302, { location: "/final" });
    }
    return mockFetchResponse(200, { "content-type": "text/plain" }, Buffer.from("final body"));
  };
  const redirected = await fetchWebPage("https://example.com/start", { lookup: publicLookup, transport: redirectTransport });
  assert.equal(hopCalls, 2);
  assert.equal(redirected.finalUrl, "https://example.com/final");
  assert.equal(redirected.content, "final body");

  const downgrade = await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/start", {
        lookup: publicLookup,
        transport: async () => mockFetchResponse(302, { location: "http://example.com/insecure" })
      }),
    { code: "E_WEB_FETCH_DOWNGRADE", status: 403 }
  );
  assert.equal(downgrade.status, 403);

  let loopCalls = 0;
  await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/loop", {
        lookup: publicLookup,
        transport: async () => {
          loopCalls += 1;
          return mockFetchResponse(302, { location: "/loop" });
        }
      }),
    { code: "E_WEB_FETCH_REDIRECT_LOOP", status: 502 }
  );
  assert.equal(loopCalls, 1);

  await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/0", {
        lookup: publicLookup,
        transport: async (req) => {
          const n = Number(req.url.pathname.slice(1)) || 0;
          return mockFetchResponse(302, { location: `/${n + 1}` });
        }
      }),
    { code: "E_WEB_FETCH_TOO_MANY_REDIRECTS", status: 502 }
  );

  await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/", {
        lookup: publicLookup,
        transport: async () => mockFetchResponse(302)
      }),
    { code: "E_WEB_FETCH_REDIRECT_INVALID", status: 502 }
  );

  const splitLookup: WebFetchLookup = async (hostname) =>
    hostname === "public.example" ? [{ address: "93.184.216.34", family: 4 }] : [{ address: "10.0.0.9", family: 4 }];
  let privateHopCalls = 0;
  await expectWebFetchReject(
    () =>
      fetchWebPage("https://public.example/start", {
        lookup: splitLookup,
        transport: async () => {
          privateHopCalls += 1;
          return mockFetchResponse(302, { location: "https://internal.example/secret" });
        }
      }),
    { code: "E_WEB_FETCH_BLOCKED", status: 403 }
  );
  assert.equal(privateHopCalls, 1);
});

test("web-fetch enforces content type, compressed/decoded size, timeout, upstream status and truncation", async () => {
  const lookup: WebFetchLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const textResponse = (body: Buffer | string, headers: Record<string, string> = { "content-type": "text/plain" }): WebFetchTransport => {
    return async () => mockFetchResponse(200, headers, Buffer.isBuffer(body) ? body : Buffer.from(body));
  };

  const gzipBody = gzipSync(Buffer.from("hello compressed world"));
  const decompressed = await fetchWebPage("https://example.com/gzip", {
    lookup,
    transport: textResponse(gzipBody, { "content-type": "text/plain", "content-encoding": "gzip" })
  });
  assert.equal(decompressed.content, "hello compressed world");

  await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/big", {
        lookup,
        maxCompressedBytes: 100,
        transport: textResponse(Buffer.alloc(101, 0x61))
      }),
    { code: "E_WEB_FETCH_TOO_LARGE", status: 413 }
  );

  await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/zipbomb", {
        lookup,
        maxBodyBytes: 200,
        transport: textResponse(gzipSync(Buffer.from("a".repeat(5000))), {
          "content-type": "text/plain",
          "content-encoding": "gzip"
        })
      }),
    { code: "E_WEB_FETCH_TOO_LARGE", status: 413 }
  );

  for (const contentType of ["application/pdf", "image/png", "application/octet-stream", ""]) {
    const err = await expectWebFetchReject(
      () =>
        fetchWebPage("https://example.com/binary", {
          lookup,
          transport: async () => {
            const headers: Record<string, string> = contentType ? { "content-type": contentType } : {};
            return mockFetchResponse(200, headers, Buffer.from([1, 2, 3]));
          }
        }),
      { code: "E_WEB_FETCH_UNSUPPORTED_CONTENT", status: 415 }
    );
    assert.ok(err.details);
  }

  const upstream = await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/missing", {
        lookup,
        transport: async () => mockFetchResponse(404, { "content-type": "text/plain" })
      }),
    { code: "E_WEB_FETCH_HTTP_ERROR", status: 502 }
  );
  assert.equal(upstream.details?.upstreamStatus, 404);

  const timedOut = await expectWebFetchReject(
    () =>
      fetchWebPage("https://example.com/slow", {
        lookup,
        timeoutMs: 20,
        transport: async () => new Promise<never>(() => undefined)
      }),
    { code: "E_WEB_FETCH_TIMEOUT", status: 504 }
  );
  assert.equal(timedOut.status, 504);

  const longText = "word ".repeat(100);
  const truncated = await fetchWebPage("https://example.com/long", {
    lookup,
    maxChars: 40,
    transport: textResponse(longText)
  });
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.format, "text");
  assert.ok(truncated.content.includes("[truncated]"));
  assert.equal(truncated.content.length, 40);
  // Tiny maxChars never returns content longer than requested.
  const tiny = await fetchWebPage("https://example.com/tiny", { lookup, maxChars: 5, transport: textResponse(longText) });
  assert.equal(tiny.truncated, true);
  assert.equal(tiny.content.length, 5);
});

test("clean-room HTML extractor prefers main/article, drops scripts/head, preserves structure and handles malformed HTML", () => {
  const html = [
    "<!doctype html><html><head>",
    "<title>Sample &amp; Page</title>",
    '<meta name="description" content="Desc &amp; more">',
    "<style>.hidden{display:none}</style><script>window.bad = () => 1;</script>",
    "</head><body>",
    "<nav>Skip nav</nav><svg><path d='M0 0'/></svg><noscript>No script fallback</noscript>",
    "<main>",
    "<h1>Hello</h1>",
    '<p>World &amp; <a href="https://example.com/a?b=1">link</a> and <strong>bold</strong>.</p>',
    "<ul><li>One</li><li>Two</li></ul>",
    "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
    "</main><article>Article should not be primary</article>",
    "</body></html>"
  ].join("");
  const extracted = extractHtml(html, 6000);
  assert.equal(extracted.title, "Sample & Page");
  assert.equal(extracted.description, "Desc & more");
  assert.match(extracted.markdown, /# Hello/);
  assert.match(extracted.markdown, /\[link\]\(https:\/\/example\.com\/a\?b=1\)/);
  assert.match(extracted.markdown, /\*\*bold\*\*/);
  assert.match(extracted.markdown, /- One\n- Two/);
  assert.match(extracted.markdown, /A \| B/);
  assert.equal(extracted.markdown.includes("window.bad"), false);
  assert.equal(extracted.markdown.includes("display:none"), false);
  assert.equal(extracted.markdown.includes("No script fallback"), false);
  assert.equal(extracted.markdown.includes("Skip nav"), false);
  assert.equal(extracted.markdown.includes("Article should not be primary"), false);
  assert.equal(extracted.truncated, false);

  const malformed = "<div><p>Unclosed <b>bold</div><script>if (a < b) { }</script><p>After &amp; end";
  const malformedOut = extractHtml(malformed, 6000);
  assert.match(malformedOut.markdown, /Unclosed/);
  assert.match(malformedOut.markdown, /After & end/);
  assert.equal(malformedOut.markdown.includes("if (a"), false);

  const short = extractHtml("<p>Long text for truncation</p>", 10);
  assert.equal(short.truncated, true);
  assert.ok(short.markdown.length <= 10);
});

test("HTML web-fetch extracts title/description/markdown and reports metadata", async () => {
  const lookup: WebFetchLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const html = "<html><head><title>Test</title></head><body><main><h1>Title</h1><p>Body text</p></main></body></html>";
  const page = await fetchWebPage("https://example.com/page", {
    lookup,
    transport: async () => mockFetchResponse(200, { "content-type": "text/html; charset=utf-8" }, Buffer.from(html))
  });
  assert.equal(page.format, "markdown");
  assert.equal(page.contentType, "text/html");
  assert.equal(page.title, "Test");
  assert.match(page.content, /# Title/);
  assert.match(page.content, /Body text/);
  assert.equal(page.length, page.content.length);
  assert.equal(page.truncated, false);

  const json = await fetchWebPage("https://example.com/data.json", {
    lookup,
    transport: async () => mockFetchResponse(200, { "content-type": "application/json" }, Buffer.from('{"a":1}'))
  });
  assert.equal(json.format, "json");
  assert.equal(json.content, '{"a":1}');
});

function searchConfig(overrides: Partial<AiToolsConfig["webSearch"]> = {}): AiToolsConfig["webSearch"] {
  return {
    enabled: true,
    provider: "tavily",
    tavilyApiKey: "tvly-key",
    timeoutMs: 15000,
    maxResults: 5,
    maxQueryChars: 400,
    maxResponseBytes: 1024 * 1024,
    snippetMaxChars: 600,
    ...overrides
  };
}

test("web-search providers normalize URLs/sources, enforce limits, truncate snippets and map upstream errors", async () => {
  const tavilyCalls: { url: string; init?: RequestInit }[] = [];
  const tavilyFetch: typeof fetch = async (input, init) => {
    tavilyCalls.push({ url: String(input), init });
    return new Response(
      JSON.stringify({
        results: [
          { title: "Example", url: "https://www.example.com/doc", content: "A useful summary." },
          { title: "Second", url: "https://second.example/page", content: "More info." }
        ]
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const tavily = await runWebSearch({ query: "  open source office  ", count: 2 }, searchConfig(), { fetchImpl: tavilyFetch });
  assert.equal(tavilyCalls.length, 1);
  assert.equal(tavilyCalls[0]!.url, "https://api.tavily.com/search");
  assert.equal(tavilyCalls[0]!.init?.method, "POST");
  assert.equal((tavilyCalls[0]!.init?.headers as Record<string, string>).authorization, "Bearer tvly-key");
  const tavilyBody = JSON.parse(String(tavilyCalls[0]!.init?.body)) as Record<string, unknown>;
  assert.equal(tavilyBody.query, "open source office");
  assert.equal(tavilyBody.max_results, 2);
  assert.equal(tavily.query, "open source office");
  assert.equal(tavily.provider, "tavily");
  assert.equal(tavily.count, 2);
  assert.equal(tavily.results[0]!.url, "https://www.example.com/doc");
  assert.equal(tavily.results[0]!.source, "example.com");
  assert.equal(tavily.truncated, false);

  const limited = await runWebSearch({ query: "office", count: 1 }, searchConfig(), { fetchImpl: tavilyFetch });
  assert.equal(limited.results.length, 1);
  assert.equal(limited.truncated, true);

  const brave = await runWebSearch({ query: "office" }, searchConfig({ provider: "brave", braveSearchApiKey: "brave-key" }), {
    fetchImpl: async (input, init) => {
      assert.match(String(input), /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?/);
      assert.equal((init?.headers as Record<string, string>)["x-subscription-token"], "brave-key");
      return new Response(
        JSON.stringify({ web: { results: [{ title: "Brave", url: "https://brave.example/", description: "desc" }] } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
  });
  assert.equal(brave.provider, "brave");
  assert.equal(brave.results[0]!.source, "brave.example");

  const searx = await runWebSearch({ query: "office" }, searchConfig({ provider: "searxng", searxngUrl: "https://searx.example" }), {
    fetchImpl: async (input) => {
      assert.match(String(input), /^https:\/\/searx\.example\/search\?q=office&format=json&count=\d+$/);
      return new Response(
        JSON.stringify({ results: [{ title: "Searx", url: "https://searx-result.example/", content: "content" }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
  });
  assert.equal(searx.provider, "searxng");
  assert.equal(searx.results[0]!.source, "searx-result.example");

  const truncatedSnippet = await runWebSearch({ query: "office" }, searchConfig({ snippetMaxChars: 20 }), {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ results: [{ title: "Long", url: "https://example.com/", content: "This snippet is definitely longer than twenty characters." }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
  });
  assert.equal(truncatedSnippet.truncated, true);
  assert.equal(truncatedSnippet.results[0]!.snippet.endsWith("…"), true);
  assert.ok(truncatedSnippet.results[0]!.snippet.length <= 20);

  await expectSearchReject(() => runWebSearch({ query: "x" }, searchConfig({ enabled: false })), {
    code: "E_WEB_SEARCH_UNAVAILABLE",
    status: 503
  });
  await expectSearchReject(() => runWebSearch({ query: "x" }, searchConfig({ provider: null })), {
    code: "E_WEB_SEARCH_UNAVAILABLE",
    status: 503
  });
  await expectSearchReject(() => runWebSearch({ query: "x" }, searchConfig({ tavilyApiKey: undefined })), {
    code: "E_WEB_SEARCH_UNAVAILABLE",
    status: 503
  });
  await expectSearchReject(() => runWebSearch({ query: "" }, searchConfig()), { code: "E_WEB_SEARCH_INVALID_QUERY", status: 400 });
  await expectSearchReject(() => runWebSearch({ query: "x".repeat(401) }, searchConfig()), {
    code: "E_WEB_SEARCH_INVALID_QUERY",
    status: 400
  });
  await expectSearchReject(() => runWebSearch({ query: "x", count: 0 }, searchConfig()), {
    code: "E_WEB_SEARCH_INVALID_QUERY",
    status: 400
  });
  await expectSearchReject(() => runWebSearch({ query: "x", count: 11 }, searchConfig()), {
    code: "E_WEB_SEARCH_INVALID_QUERY",
    status: 400
  });

  await expectSearchReject(
    () => runWebSearch({ query: "x" }, searchConfig(), { fetchImpl: async () => new Response("denied", { status: 401 }) }),
    { code: "E_WEB_SEARCH_AUTH_FAILED", status: 502 }
  );
  await expectSearchReject(
    () => runWebSearch({ query: "x" }, searchConfig(), { fetchImpl: async () => new Response("slow down", { status: 429 }) }),
    { code: "E_WEB_SEARCH_RATE_LIMITED", status: 429 }
  );
  await expectSearchReject(
    () => runWebSearch({ query: "x" }, searchConfig(), { fetchImpl: async () => new Response("boom", { status: 500 }) }),
    { code: "E_WEB_SEARCH_FAILED", status: 502 }
  );
  await expectSearchReject(
    () =>
      runWebSearch({ query: "x" }, searchConfig(), {
        fetchImpl: async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } })
      }),
    { code: "E_WEB_SEARCH_INVALID_RESPONSE", status: 502 }
  );
  await expectSearchReject(
    () =>
      runWebSearch({ query: "x" }, searchConfig({ maxResponseBytes: 10 }), {
        fetchImpl: async () =>
          new Response(JSON.stringify({ results: [{ title: "x", url: "https://example.com/" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
      }),
    { code: "E_WEB_SEARCH_RESPONSE_TOO_LARGE", status: 502 }
  );
  await expectSearchReject(
    () =>
      runWebSearch({ query: "x" }, searchConfig(), {
        fetchImpl: async () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        }
      }),
    { code: "E_WEB_SEARCH_TIMEOUT", status: 504 }
  );
});
