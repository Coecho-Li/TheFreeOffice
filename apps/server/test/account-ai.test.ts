/**
 * Per-user account AI provider settings tests: cookie+CSRF authentication (PAT
 * rejected), account isolation, multi-provider CRUD/defaults/limits, endpoint
 * and key validation, AES-GCM encrypted key storage (never returned), key
 * keep/replace/clear semantics, connection test, same-origin chat proxy for
 * OpenAI-compatible/Ollama + tool calls + error mapping, request size limits,
 * rate limits, audit/log/database redaction, restart persistence and user
 * deletion cascade. Network-free via injected fetch implementation.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type TfoApp } from "../src/app.ts";
import { loadConfig, type ServerConfig } from "../src/config.ts";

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

interface ProviderView {
  id: string;
  name: string;
  provider: "openai-compatible" | "ollama";
  endpoint: string;
  model: string;
  apiKeySet: boolean;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

interface ErrorBody {
  error?: { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> };
}

function cookieOf(res: Response): string {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  return list
    .filter(Boolean)
    .map((c) => c.split(";")[0]!)
    .join("; ");
}

function makeConfig(dir: string, env: Record<string, string> = {}, fetchImpl?: typeof fetch): ServerConfig {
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
  if (fetchImpl) config.aiProxy.fetchImpl = fetchImpl;
  return config;
}

async function startApp(
  dir: string,
  env: Record<string, string> = {},
  fetchImpl?: typeof fetch
): Promise<{ app: TfoApp; base: string }> {
  const app = createApp(makeConfig(dir, env, fetchImpl));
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

async function registerOrLogin(base: string, username: string): Promise<TestClient> {
  const reg = await requestJson<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/register", {
    method: "POST",
    body: { username, password: PASSWORD, displayName: username }
  });
  if (reg.status === 201) return { cookie: cookieOf(reg.res), csrf: reg.body.csrfToken, user: reg.body.user };
  const login = await requestJson<{ user: TestClient["user"]; csrfToken: string }>(base, "/api/auth/login", {
    method: "POST",
    body: { username, password: PASSWORD }
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { cookie: cookieOf(login.res), csrf: login.body.csrfToken, user: login.body.user };
}

function errorOf(body: unknown): { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> } {
  return ((body as ErrorBody | undefined)?.error ?? {}) as {
    code?: string;
    message?: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  };
}

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

interface UpstreamCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function makeUpstream() {
  const calls: UpstreamCall[] = [];
  let handler: (call: UpstreamCall) => Response | Promise<Response> = () =>
    jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders as Record<string, string>)) headers[k.toLowerCase()] = String(v);
    }
    const call: UpstreamCall = {
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      headers,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    };
    calls.push(call);
    return await handler(call);
  };
  return {
    calls,
    fetchImpl,
    setHandler(fn: (call: UpstreamCall) => Response | Promise<Response>) {
      handler = fn;
    }
  };
}

test("U-026: account AI providers CRUD, encrypted write-only keys, defaults, validation and isolation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-account-ai-"));
  const upstream = makeUpstream();
  const { app, base } = await startApp(dir, {}, upstream.fetchImpl);
  try {
    const alice = await registerOrLogin(base, "alice");
    const bob = await registerOrLogin(base, "bob");

    // Anonymous and CSRF/PAT protections.
    const anon = await requestJson(base, "/api/account/ai/providers");
    assert.equal(anon.status, 401);
    const noCsrf = await requestJson(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      body: { name: "NoCSRF", provider: "ollama", endpoint: "http://127.0.0.1:11434", model: "llama3.1" }
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(errorOf(noCsrf.body).code, "E_CSRF");

    const pat = await requestJson<{ token: string }>(base, "/api/auth/tokens", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { label: "ai-test", scopes: ["api"] }
    });
    assert.equal(pat.status, 201, JSON.stringify(pat.body));
    const patGet = await requestJson(base, "/api/account/ai/providers", {
      headers: { authorization: `Bearer ${pat.body.token}` }
    });
    assert.equal(patGet.status, 403);
    assert.equal(errorOf(patGet.body).code, "E_COOKIE_REQUIRED");
    const patChat = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      headers: { authorization: `Bearer ${pat.body.token}` },
      body: { messages: [{ role: "user", content: "hi" }] }
    });
    assert.equal(patChat.status, 403);
    assert.equal(errorOf(patChat.body).code, "E_COOKIE_REQUIRED");

    // Empty list.
    const empty = await requestJson<{ providers: ProviderView[]; defaultProfileId: string | null; maxProviders: number }>(
      base,
      "/api/account/ai/providers",
      { cookie: alice.cookie }
    );
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.providers, []);
    assert.equal(empty.body.defaultProfileId, null);
    assert.equal(empty.body.maxProviders, 20);

    // Validation failures.
    const baseCreate = { name: "Work", provider: "openai-compatible", endpoint: "https://api.example.com", model: "gpt-4o-mini" };
    const missingKey = await requestJson(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: baseCreate
    });
    assert.equal(missingKey.status, 400);
    assert.equal(errorOf(missingKey.body).code, "E_AI_PROVIDER_KEY_REQUIRED");

    for (const [patch, expectedCode] of [
      [{ endpoint: "http://remote.example.com" }, "E_AI_PROVIDER_ENDPOINT_INVALID"],
      [{ endpoint: "https://api.example.com/?key=secret" }, "E_AI_PROVIDER_ENDPOINT_INVALID"],
      [{ endpoint: "https://user:pass@api.example.com" }, "E_AI_PROVIDER_ENDPOINT_INVALID"],
      [{ endpoint: "https://api.example.com/#frag" }, "E_AI_PROVIDER_ENDPOINT_INVALID"],
      [{ endpoint: " https://api.example.com" }, "E_AI_PROVIDER_ENDPOINT_INVALID"],
      [{ provider: "unknown" }, "E_AI_PROVIDER_KIND_INVALID"],
      [{ name: "   " }, "E_AI_PROVIDER_NAME_INVALID"],
      [{ model: "" }, "E_AI_PROVIDER_MODEL_INVALID"],
      [{ apiKey: "bad\nkey" }, "E_AI_PROVIDER_KEY_INVALID"]
    ] as const) {
      const bad = await requestJson(base, "/api/account/ai/providers", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { ...baseCreate, apiKey: "sk-valid", ...patch }
      });
      assert.equal(bad.status, 400, JSON.stringify(patch));
      assert.equal(errorOf(bad.body).code, expectedCode, JSON.stringify(patch));
    }

    // Create first OpenAI-compatible provider: auto-default, key never returned.
    const key1 = "sk-alice-secret-key-111111";
    const created1 = await requestJson<{ provider: ProviderView }>(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { ...baseCreate, endpoint: "https://api.example.com/", apiKey: key1 }
    });
    assert.equal(created1.status, 201, JSON.stringify(created1.body));
    const first = created1.body.provider;
    assert.equal(first.name, "Work");
    assert.equal(first.provider, "openai-compatible");
    assert.equal(first.endpoint, "https://api.example.com");
    assert.equal(first.model, "gpt-4o-mini");
    assert.equal(first.apiKeySet, true);
    assert.equal(first.isDefault, true);
    assert.equal(JSON.stringify(created1.body).includes(key1), false);
    assert.equal("apiKey" in first, false);
    assert.equal("apiKeyEnc" in first, false);

    // Encrypted at rest; plaintext key absent from DB row and DB file.
    const rows = app.db.connection
      .prepare("SELECT id, api_key_enc FROM user_ai_providers WHERE user_id = ?")
      .all(alice.user.id) as { id: string; api_key_enc: string | null }[];
    assert.equal(rows.length, 1);
    assert.ok(rows[0]!.api_key_enc);
    assert.notEqual(rows[0]!.api_key_enc, key1);
    assert.equal(rows[0]!.api_key_enc!.includes(key1), false);
    assert.match(rows[0]!.api_key_enc!, /^v1:/);
    const dbBytes = readFileSync(app.db.path).toString("latin1");
    assert.equal(dbBytes.includes(key1), false);

    // Second provider (Ollama, no key), duplicate name rejected case-insensitively.
    const created2 = await requestJson<{ provider: ProviderView }>(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { name: "Local Ollama", provider: "ollama", endpoint: "http://127.0.0.1:11434", model: "llama3.1" }
    });
    assert.equal(created2.status, 201, JSON.stringify(created2.body));
    const second = created2.body.provider;
    assert.equal(second.apiKeySet, false);
    assert.equal(second.isDefault, false);

    const dup = await requestJson(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { name: "work", provider: "ollama", endpoint: "http://localhost:11434", model: "llama3.1" }
    });
    assert.equal(dup.status, 409);
    assert.equal(errorOf(dup.body).code, "E_AI_PROVIDER_NAME_EXISTS");

    // Update model without apiKey keeps the key; empty apiKey keeps; new key replaces.
    const updatedModel = await requestJson<{ provider: ProviderView }>(base, `/api/account/ai/providers/${first.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { model: "gpt-4.1-mini" }
    });
    assert.equal(updatedModel.status, 200, JSON.stringify(updatedModel.body));
    assert.equal(updatedModel.body.provider.model, "gpt-4.1-mini");
    assert.equal(updatedModel.body.provider.apiKeySet, true);

    const keptEmpty = await requestJson<{ provider: ProviderView }>(base, `/api/account/ai/providers/${first.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { apiKey: "" }
    });
    assert.equal(keptEmpty.status, 200);
    assert.equal(keptEmpty.body.provider.apiKeySet, true);

    // openai-compatible cannot end up without a key.
    const clearedOpenAi = await requestJson(base, `/api/account/ai/providers/${first.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { clearApiKey: true }
    });
    assert.equal(clearedOpenAi.status, 400);
    assert.equal(errorOf(clearedOpenAi.body).code, "E_AI_PROVIDER_KEY_REQUIRED");

    // Ollama may store and clear an optional key.
    const ollamaKey = await requestJson<{ provider: ProviderView }>(base, `/api/account/ai/providers/${second.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { apiKey: "ollama-optional-secret" }
    });
    assert.equal(ollamaKey.status, 200);
    assert.equal(ollamaKey.body.provider.apiKeySet, true);
    const ollamaCleared = await requestJson<{ provider: ProviderView }>(base, `/api/account/ai/providers/${second.id}`, {
      method: "PUT",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { clearApiKey: true }
    });
    assert.equal(ollamaCleared.status, 200);
    assert.equal(ollamaCleared.body.provider.apiKeySet, false);

    // Default switching and fallback after deleting the default.
    const setDefault = await requestJson<{ ok: boolean; provider: ProviderView }>(
      base,
      `/api/account/ai/providers/${second.id}/default`,
      { method: "POST", cookie: alice.cookie, csrf: alice.csrf }
    );
    assert.equal(setDefault.status, 200);
    assert.equal(setDefault.body.provider.isDefault, true);
    const listAfterDefault = await requestJson<{ providers: ProviderView[]; defaultProfileId: string }>(
      base,
      "/api/account/ai/providers",
      { cookie: alice.cookie }
    );
    assert.equal(listAfterDefault.body.defaultProfileId, second.id);
    assert.equal(listAfterDefault.body.providers.filter((p) => p.isDefault).length, 1);

    const removed = await requestJson<{ ok: boolean; defaultProfileId: string | null }>(
      base,
      `/api/account/ai/providers/${second.id}`,
      { method: "DELETE", cookie: alice.cookie, csrf: alice.csrf }
    );
    assert.equal(removed.status, 200);
    assert.equal(removed.body.ok, true);
    assert.equal(removed.body.defaultProfileId, first.id);

    // Account isolation: bob cannot read/update/delete alice's provider.
    const bobList = await requestJson<{ providers: ProviderView[] }>(base, "/api/account/ai/providers", { cookie: bob.cookie });
    assert.equal(bobList.status, 200);
    assert.deepEqual(bobList.body.providers, []);
    for (const method of ["GET", "PATCH", "DELETE"] as const) {
      const r = await requestJson(base, `/api/account/ai/providers/${first.id}`, {
        method,
        cookie: bob.cookie,
        ...(method === "PATCH" ? { csrf: bob.csrf, body: { name: "Stolen" } } : method === "DELETE" ? { csrf: bob.csrf } : {})
      });
      assert.equal(r.status, 404, `${method} cross-account`);
      assert.equal(errorOf(r.body).code, "E_AI_PROVIDER_NOT_FOUND");
    }

    // Audit events never contain the API key or secrets.
    const auditText = readFileSync(app.audit.file, "utf8");
    for (const secret of [key1, "ollama-optional-secret", "sk-valid"]) {
      assert.equal(auditText.includes(secret), false);
    }
    const actions = new Set(app.audit.readAll(200).map((e) => e.action));
    for (const action of [
      "account.ai.provider.create",
      "account.ai.provider.update",
      "account.ai.provider.default",
      "account.ai.provider.delete"
    ]) {
      assert.ok(actions.has(action), `missing audit action ${action}`);
    }

    // Deleting the user cascades to provider rows.
    app.db.connection.prepare("DELETE FROM users WHERE id = ?").run(alice.user.id);
    const aliceRows = app.db.connection.prepare("SELECT COUNT(*) AS n FROM user_ai_providers WHERE user_id = ?").get(alice.user.id) as { n: number };
    assert.equal(aliceRows.n, 0);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-026: chat proxy forwards v0/tool requests with decrypted keys, error mapping, test endpoint and restart persistence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-account-ai-proxy-"));
  const upstream = makeUpstream();
  let appRef: TfoApp | undefined;
  try {
    const started = await startApp(dir, { TFO_AI_PROXY_MAX_REQUEST_BYTES: "65536" }, upstream.fetchImpl);
    appRef = started.app;
    const { base } = started;
    const alice = await registerOrLogin(base, "alice");
    const bob = await registerOrLogin(base, "bob");

    // Unconfigured account gets a structured error.
    const noProvider = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { messages: [{ role: "user", content: "hello" }] }
    });
    assert.equal(noProvider.status, 400);
    assert.equal(errorOf(noProvider.body).code, "E_AI_PROVIDER_UNCONFIGURED");

    const key = "sk-proxy-secret-222222";
    const created = await requestJson<{ provider: ProviderView }>(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { name: "Proxy OpenAI", provider: "openai-compatible", endpoint: "https://llm.example.com/v1", model: "gpt-test", apiKey: key }
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const profile = created.body.provider;

    // v0 chat request.
    upstream.setHandler(() =>
      jsonResponse({ choices: [{ message: { role: "assistant", content: "Hello from upstream." } }] })
    );
    const docMarker = "DOC_SECRET_BODY";
    const chat = await requestJson<{ content: string; toolCalls: unknown[] }>(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { profileId: profile.id, messages: [{ role: "user", content: docMarker }] }
    });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    assert.equal(chat.body.content, "Hello from upstream.");
    assert.deepEqual(chat.body.toolCalls, []);
    assert.equal(JSON.stringify(chat.body).includes(key), false);
    const call = upstream.calls.at(-1)!;
    assert.equal(call.url, "https://llm.example.com/v1/chat/completions");
    assert.equal(call.headers.authorization, `Bearer ${key}`);
    assert.equal(call.body.model, "gpt-test");
    assert.equal(call.body.stream, false);
    assert.equal("tools" in call.body, false);
    assert.equal(JSON.stringify(call.body).includes(key), false);

    // Tool loop request forwards tools/tool_choice and normalizes tool calls.
    upstream.setHandler(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                { id: "call_abc", type: "function", function: { name: "get_current_datetime", arguments: "{\"timeZone\":\"UTC\"}" } }
              ]
            }
          }
        ]
      })
    );
    const toolChat = await requestJson<{ content: string; toolCalls: { id: string; name: string; argumentsText: string }[] }>(
      base,
      "/api/account/ai/chat",
      {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: {
          messages: [
            { role: "system", content: "sys" },
            { role: "user", content: "time?" }
          ],
          tools: [{ name: "get_current_datetime", description: "clock", parameters: { type: "object", properties: {} } }]
        }
      }
    );
    assert.equal(toolChat.status, 200, JSON.stringify(toolChat.body));
    assert.equal(toolChat.body.toolCalls.length, 1);
    assert.deepEqual(toolChat.body.toolCalls[0], {
      id: "call_abc",
      name: "get_current_datetime",
      argumentsText: "{\"timeZone\":\"UTC\"}"
    });
    const toolCall = upstream.calls.at(-1)!;
    assert.equal(toolCall.body.tool_choice, "auto");
    assert.equal((toolCall.body.tools as unknown[]).length, 1);

    // Update key and confirm new key is used + response never leaks it.
    const newKey = "sk-proxy-secret-333333";
    const patched = await requestJson<{ provider: ProviderView }>(base, `/api/account/ai/providers/${profile.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { apiKey: newKey }
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.provider.apiKeySet, true);
    upstream.setHandler(() => jsonResponse({ choices: [{ message: { content: "after-update" } }] }));
    const chat2 = await requestJson<{ content: string }>(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { messages: [{ role: "user", content: "hi" }] }
    });
    assert.equal(chat2.status, 200);
    assert.equal(upstream.calls.at(-1)!.headers.authorization, `Bearer ${newKey}`);

    // Ollama provider uses /api/chat and normalizes message/tool_calls.
    upstream.setHandler(() =>
      jsonResponse({ message: { role: "assistant", content: "ollama says hi", tool_calls: [{ function: { name: "web_search", arguments: { query: "x" } } }] } })
    );
    const ollama = await requestJson<{ provider: ProviderView }>(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { name: "Local", provider: "ollama", endpoint: "http://127.0.0.1:11434", model: "llama3.1" }
    });
    assert.equal(ollama.status, 201);
    const ollamaChat = await requestJson<{ content: string; toolCalls: { name: string; argumentsText: string }[] }>(
      base,
      "/api/account/ai/chat",
      {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { profileId: ollama.body.provider.id, messages: [{ role: "user", content: "hi" }] }
      }
    );
    assert.equal(ollamaChat.status, 200, JSON.stringify(ollamaChat.body));
    assert.equal(ollamaChat.body.content, "ollama says hi");
    assert.equal(ollamaChat.body.toolCalls[0]!.name, "web_search");
    assert.equal(upstream.calls.at(-1)!.url, "http://127.0.0.1:11434/api/chat");
    assert.equal("authorization" in upstream.calls.at(-1)!.headers, false);

    // Connection test uses fixed prompt and returns no upstream body; audited.
    upstream.setHandler((c) => jsonResponse({ message: { role: "assistant", content: "OK" }, echo: c.body }));
    const testRes = await requestJson<{ ok: boolean; latencyMs: number; provider: string; model: string }>(
      base,
      `/api/account/ai/providers/${ollama.body.provider.id}/test`,
      { method: "POST", cookie: alice.cookie, csrf: alice.csrf }
    );
    assert.equal(testRes.status, 200, JSON.stringify(testRes.body));
    assert.equal(testRes.body.ok, true);
    assert.equal(typeof testRes.body.latencyMs, "number");
    assert.equal(testRes.body.provider, "ollama");
    assert.equal(testRes.body.model, "llama3.1");
    const testCall = upstream.calls.at(-1)!;
    const testMessages = testCall.body.messages as { role: string; content: string }[];
    assert.deepEqual(testMessages, [{ role: "user", content: "Reply with OK." }]);
    const testAudit = appRef.audit.readAll(200).find((e) => e.action === "account.ai.provider.test");
    assert.ok(testAudit);

    // Request validation.
    for (const badBody of [
      { messages: [] },
      { messages: [{ role: "user", content: "hi" }], tools: new Array(25).fill({ name: "x", description: "", parameters: {} }) },
      { messages: [{ role: "user", content: "hi" }], profileId: 123 }
    ]) {
      const bad = await requestJson(base, "/api/account/ai/chat", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: badBody
      });
      assert.equal(bad.status, 400);
      assert.equal(errorOf(bad.body).code, "E_AI_REQUEST_INVALID");
    }
    const tooLarge = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { messages: [{ role: "user", content: "x".repeat(70_000) }] }
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(errorOf(tooLarge.body).code, "E_AI_REQUEST_TOO_LARGE");

    // Upstream error mapping.
    const mappings: [() => Response, number, string, boolean][] = [
      [() => new Response("denied", { status: 401 }), 502, "E_AI_PROVIDER_AUTH_FAILED", false],
      [() => new Response("slow down", { status: 429 }), 429, "E_AI_PROVIDER_RATE_LIMITED", true],
      [() => new Response("boom", { status: 500 }), 502, "E_AI_UPSTREAM_FAILED", true],
      [() => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }), 502, "E_AI_UPSTREAM_INVALID_RESPONSE", false],
      [() => jsonResponse({ choices: [{ message: { content: "too much" } }] }, 200, { "content-length": String(3 * 1024 * 1024) }), 502, "E_AI_UPSTREAM_RESPONSE_TOO_LARGE", false]
    ];
    for (const [makeResponse, status, code, retryable] of mappings) {
      upstream.setHandler(() => makeResponse());
      const r = await requestJson(base, "/api/account/ai/chat", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { messages: [{ role: "user", content: "err" }] }
      });
      assert.equal(r.status, status, code);
      assert.equal(errorOf(r.body).code, code);
      assert.equal(Boolean(errorOf(r.body).retryable), retryable, code);
      assert.equal(JSON.stringify(r.body).includes(key), false);
      assert.equal(JSON.stringify(r.body).includes(newKey), false);
    }
    upstream.setHandler(() => {
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    });
    const timeout = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { messages: [{ role: "user", content: "timeout" }] }
    });
    assert.equal(timeout.status, 504);
    assert.equal(errorOf(timeout.body).code, "E_AI_UPSTREAM_TIMEOUT");
    assert.equal(errorOf(timeout.body).retryable, true);

    // Audit never includes message body or keys.
    const auditText = readFileSync(appRef.audit.file, "utf8");
    for (const secret of [key, newKey, docMarker]) assert.equal(auditText.includes(secret), false);
    const chatAudits = appRef.audit.readAll(500).filter((e) => e.action === "ai.chat");
    assert.ok(chatAudits.length > 0);
    assert.ok(chatAudits.every((e) => !e.metadata || !("content" in e.metadata)));

    // Corrupt ciphertext -> explicit 503.
    appRef.db.connection.prepare("UPDATE user_ai_providers SET api_key_enc = ? WHERE id = ?").run("v1:bad:bad:bad", profile.id);
    upstream.setHandler(() => jsonResponse({ choices: [{ message: { content: "unused" } }] }));
    const broken = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { profileId: profile.id, messages: [{ role: "user", content: "hi" }] }
    });
    assert.equal(broken.status, 503);
    assert.equal(errorOf(broken.body).code, "E_AI_PROVIDER_KEY_UNAVAILABLE");
    // Restore valid key via PATCH, then verify persistence across restart.
    const restored = await requestJson(base, `/api/account/ai/providers/${profile.id}`, {
      method: "PATCH",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { apiKey: newKey }
    });
    assert.equal(restored.status, 200);

    await appRef.close();
    appRef = undefined;
    const restarted = await startApp(dir, {}, upstream.fetchImpl);
    appRef = restarted.app;
    const aliceAgain = await registerOrLogin(restarted.base, "alice");
    const list = await requestJson<{ providers: ProviderView[]; defaultProfileId: string }>(
      restarted.base,
      "/api/account/ai/providers",
      { cookie: aliceAgain.cookie }
    );
    assert.equal(list.status, 200);
    const persisted = list.body.providers.find((p) => p.id === profile.id);
    assert.ok(persisted);
    assert.equal(persisted!.apiKeySet, true);
    assert.equal(list.body.defaultProfileId, profile.id);
    upstream.setHandler(() => jsonResponse({ choices: [{ message: { content: "persisted" } }] }));
    const persistedChat = await requestJson<{ content: string }>(restarted.base, "/api/account/ai/chat", {
      method: "POST",
      cookie: aliceAgain.cookie,
      csrf: aliceAgain.csrf,
      body: { profileId: profile.id, messages: [{ role: "user", content: "hi" }] }
    });
    assert.equal(persistedChat.status, 200);
    assert.equal(persistedChat.body.content, "persisted");
    assert.equal(upstream.calls.at(-1)!.headers.authorization, `Bearer ${newKey}`);
    void bob;
  } finally {
    if (appRef) await appRef.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("U-026: AI provider write/test/chat rate limits are enforced per user", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tfo-account-ai-rate-"));
  const upstream = makeUpstream();
  const { app, base } = await startApp(dir, {}, upstream.fetchImpl);
  try {
    const alice = await registerOrLogin(base, "alice");
    upstream.setHandler(() => jsonResponse({ choices: [{ message: { content: "ok" } }] }));
    const created = await requestJson<{ provider: ProviderView }>(base, "/api/account/ai/providers", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { name: "Rate", provider: "openai-compatible", endpoint: "https://api.example.com", model: "m", apiKey: "sk-rate" }
    });
    assert.equal(created.status, 201);
    const id = created.body.provider.id;

    // Connection test limiter: 10/min.
    for (let i = 0; i < 10; i++) {
      const ok = await requestJson(base, `/api/account/ai/providers/${id}/test`, {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf
      });
      assert.equal(ok.status, 200, `test ${i}`);
    }
    const testLimited = await requestJson(base, `/api/account/ai/providers/${id}/test`, {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf
    });
    assert.equal(testLimited.status, 429);
    assert.equal(errorOf(testLimited.body).code, "E_RATE_LIMITED");

    // Chat limiter: 60/min.
    for (let i = 0; i < 60; i++) {
      const ok = await requestJson(base, "/api/account/ai/chat", {
        method: "POST",
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { messages: [{ role: "user", content: `hi ${i}` }] }
      });
      assert.equal(ok.status, 200, `chat ${i}`);
    }
    const chatLimited = await requestJson(base, "/api/account/ai/chat", {
      method: "POST",
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { messages: [{ role: "user", content: "one more" }] }
    });
    assert.equal(chatLimited.status, 429);
    assert.equal(errorOf(chatLimited.body).code, "E_RATE_LIMITED");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
