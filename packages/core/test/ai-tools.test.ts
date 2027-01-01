/**
 * AI tools tests: local date/time, timezone validation, native OpenAI/Ollama
 * tool calling loop, weak-model structured errors, repeat/call limits,
 * truncation, no-tool/unsupported fallback, cancellation and timeout.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_AGENT_MAX_STEPS,
  AiAgentError,
  buildAgentSystemPrompt,
  createAiTools,
  createDocData,
  getCurrentDateTime,
  isValidIanaTimeZone,
  loadAiToolServerConfig,
  runAi,
  runAiAgent,
  validateAiEndpoint,
  validateToolArguments,
  type DocData
} from "../src/index.ts";
import { runAiToolCall, truncateToolText } from "../src/ai-tools.ts";

const config = {
  provider: "openai-compatible" as const,
  endpoint: "https://api.example.com/v1",
  apiKey: "user-key",
  model: "test-model",
  language: "en"
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("get_current_datetime returns host-clock fields and validates IANA time zones", () => {
  const fixed = new Date("2027-01-01T15:04:05.250Z");
  const shanghai = getCurrentDateTime({ timeZone: "Asia/Shanghai" }, { now: fixed });
  assert.equal(shanghai.iso, "2027-01-01T15:04:05.250Z");
  assert.equal(shanghai.unixMs, fixed.getTime());
  assert.equal(shanghai.timeZone, "Asia/Shanghai");
  assert.equal(shanghai.utcOffsetMinutes, 480);
  assert.equal(shanghai.localDate, "2027-01-01");
  assert.equal(shanghai.localTime, "23:04:05");
  assert.equal(shanghai.weekday, "Friday");
  assert.equal(shanghai.source, "host-clock");

  const utc = getCurrentDateTime({}, { now: fixed, timeZone: "UTC" });
  assert.equal(utc.timeZone, "UTC");
  assert.equal(utc.utcOffsetMinutes, 0);
  assert.equal(utc.localTime, "15:04:05");

  // Invalid time zones and unknown arguments are rejected with structured input errors.
  assert.equal(isValidIanaTimeZone("Asia/Shanghai"), true);
  assert.equal(isValidIanaTimeZone("UTC"), true);
  assert.equal(isValidIanaTimeZone("+08:00"), false);
  assert.equal(isValidIanaTimeZone("Mars/Olympus"), false);
  assert.equal(isValidIanaTimeZone(""), false);
  assert.throws(() => getCurrentDateTime({ timeZone: "Not/AZone" }, { now: fixed }), /IANA/);
  assert.throws(() => getCurrentDateTime({ extra: 1 }, { now: fixed }), /Unknown argument/);
  assert.throws(() => getCurrentDateTime("bad", { now: fixed }), /must be an object/);
  assert.equal(validateToolArguments({ timeZone: 7 }, createAiTools({ enabled: { datetime: true } })[0]!.parameters).length > 0, true);
});

test("system prompt injects host clock, timezone, weekday and truthfulness rules", () => {
  const doc = createDocData("writer", "Clock");
  const fixed = new Date("2027-01-01T15:04:05.000Z");
  const prompt = buildAgentSystemPrompt(doc, undefined, {
    now: fixed,
    timeZone: "Asia/Shanghai",
    tools: [{ name: "get_current_datetime", description: "Host clock" }]
  });
  assert.match(prompt, /host clock/i);
  assert.match(prompt, /2027-01-01 23:04:05/);
  assert.match(prompt, /Friday/);
  assert.match(prompt, /Asia\/Shanghai/);
  assert.match(prompt, /Never fabricate dates, times, numbers/);
  assert.match(prompt, /<untrusted_web_search>/);
  assert.match(prompt, /get_current_datetime/);
  assert.match(prompt, /Current document JSON/);
  assert.match(prompt, /user-only settings/);
});

test("OpenAI-compatible native tool loop executes datetime tool and parses only final reply", async () => {
  const doc = createDocData("writer", "Agent");
  const requests: Record<string, unknown>[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push(body);
    if (requests.length === 1) {
      return jsonResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: "intermediate text",
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "get_current_datetime", arguments: JSON.stringify({ timeZone: "Asia/Shanghai" }) }
                }
              ]
            }
          }
        ]
      });
    }
    return jsonResponse({
      choices: [
        {
          message: {
            role: "assistant",
            content: JSON.stringify({
              message: "The host date is 2027-01-01.",
              commands: [{ kind: "doc.setTitle", payload: { title: "Dated" } }]
            })
          }
        }
      ]
    });
  };
  const updates: string[] = [];
  const result = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "What is today's date?",
    fetchImpl: fakeFetch,
    tools: {
      enabled: { datetime: true },
      now: new Date("2027-01-01T15:04:05.000Z"),
      timeZone: "Asia/Shanghai",
      onToolCall: (record) => updates.push(record.status)
    }
  });
  assert.equal(requests.length, 2);
  assert.ok(Array.isArray(requests[0]!.tools));
  assert.equal(requests[0]!.tool_choice, "auto");
  const firstMessages = requests[0]!.messages as Array<Record<string, unknown>>;
  assert.match(String(firstMessages[0]!.content), /AI document editing agent embedded in TheFreeOffice/);
  assert.match(String(firstMessages[0]!.content), /2027-01-01 23:04:05/);
  const secondMessages = requests[1]!.messages as Array<Record<string, unknown>>;
  const toolMessage = secondMessages.find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.equal(toolMessage!.tool_call_id, "call_1");
  assert.match(String(toolMessage!.content), /"source":"host-clock"/);
  assert.match(String(toolMessage!.content), /"localDate":"2027-01-01"/);
  assert.equal(result.protocol, "tfo-ai-agent.v1");
  assert.equal(result.reply, "The host date is 2027-01-01.");
  assert.deepEqual(result.commands, [{ kind: "doc.setTitle", payload: { title: "Dated" } }]);
  assert.equal(result.toolCalls?.length, 1);
  assert.equal(result.toolCalls?.[0]?.status, "done");
  assert.equal(result.toolCalls?.[0]?.name, "get_current_datetime");
  assert.deepEqual(updates, ["running", "done"]);
});

test("Ollama native tool calling accepts object arguments and role=tool messages", async () => {
  const doc = createDocData("writer", "Ollama");
  const bodies: Record<string, unknown>[] = [];
  let calls = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    assert.match(String(input), /\/api\/chat$/);
    calls += 1;
    if (calls === 1) {
      return jsonResponse({
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{ function: { name: "get_current_datetime", arguments: { timeZone: "UTC" } } }]
        }
      });
    }
    return jsonResponse({
      message: {
        role: "assistant",
        content: JSON.stringify({ message: "UTC time noted.", commands: [] })
      }
    });
  };
  const result = await runAiAgent({
    config: { ...config, provider: "ollama", endpoint: "http://127.0.0.1:11434", apiKey: "" },
    doc,
    messages: [],
    userMessage: "What time is it in UTC?",
    fetchImpl: fakeFetch,
    tools: { enabled: { datetime: true }, now: new Date("2027-01-01T15:04:05.000Z"), timeZone: "UTC" }
  });
  assert.equal(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0]!.tools));
  assert.equal(bodies[0]!.tool_choice, "auto");
  const toolMessage = (bodies[1]!.messages as Array<Record<string, unknown>>).find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.match(String(toolMessage!.content), /"timeZone":"UTC"/);
  // Assistant tool_calls echo uses Ollama's object arguments shape.
  const assistantCall = (bodies[1]!.messages as Array<Record<string, unknown>>).find(
    (m) => m.role === "assistant" && Array.isArray(m.tool_calls)
  );
  assert.ok(assistantCall);
  assert.deepEqual(
    ((assistantCall!.tool_calls as Array<{ function: { arguments: unknown } }>)[0]!).function.arguments,
    { timeZone: "UTC" }
  );
  assert.equal(result.protocol, "tfo-ai-agent.v1");
  assert.equal(result.reply, "UTC time noted.");
});

test("weak models: malformed arguments, unknown tools, extra per-step calls and repeats return structured errors", async () => {
  const doc = createDocData("writer", "Weak");
  const toolMessages: string[] = [];
  let step = 0;
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const messages = body.messages as Array<Record<string, unknown>>;
    for (const m of messages) if (m.role === "tool") toolMessages.push(String(m.content));
    step += 1;
    if (step === 1) {
      return jsonResponse({
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                { id: "bad_json", function: { name: "get_current_datetime", arguments: "{not json" } },
                { id: "unknown", function: { name: "rm_rf", arguments: "{}" } },
                { id: "bad_tz", function: { name: "get_current_datetime", arguments: "{\"timeZone\":\"Nope/Nope\"}" } },
                { id: "missing_name", function: { arguments: "{}" } },
                { id: "fifth", function: { name: "get_current_datetime", arguments: "{}" } }
              ]
            }
          }
        ]
      });
    }
    if (step === 2) {
      // Repeat the same valid call three times across steps to hit the repeat limit.
      return jsonResponse({
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                { id: "repeat_a", function: { name: "get_current_datetime", arguments: "{\"timeZone\":\"UTC\"}" } },
                { id: "repeat_b", function: { name: "get_current_datetime", arguments: "{\"timeZone\":\"UTC\"}" } },
                { id: "repeat_c", function: { name: "get_current_datetime", arguments: "{\"timeZone\":\"UTC\"}" } }
              ]
            }
          }
        ]
      });
    }
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify({ message: "Recovered after tool errors.", commands: [] }) } }]
    });
  };
  const result = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "Try tools",
    fetchImpl: fakeFetch,
    tools: { enabled: { datetime: true }, now: new Date("2027-01-01T00:00:00.000Z"), timeZone: "UTC" }
  });
  assert.equal(result.protocol, "tfo-ai-agent.v1");
  assert.equal(result.reply, "Recovered after tool errors.");
  const codes = (result.toolCalls ?? []).map((c) => c.error?.code ?? c.status);
  assert.ok(codes.includes("E_AI_TOOL_INVALID_ARGS"));
  assert.ok(codes.includes("E_AI_TOOL_UNKNOWN"));
  assert.ok(codes.includes("E_AI_TOOL_CALL_LIMIT"));
  assert.ok(codes.includes("E_AI_TOOL_REPEAT_LIMIT"));
  assert.ok(toolMessages.some((m) => m.includes("\"ok\":false")));
  assert.ok(toolMessages.some((m) => m.includes("E_AI_TOOL_CALL_LIMIT")));

  // Provider malformed tool-call entries become structured unknown-tool errors, not crashes.
  let malformedCalls = 0;
  const malformedFetch: typeof fetch = async () => {
    malformedCalls += 1;
    if (malformedCalls === 1) {
      return jsonResponse({ choices: [{ message: { content: "", tool_calls: [null] } }] });
    }
    return jsonResponse({ choices: [{ message: { content: JSON.stringify({ message: "Handled malformed call.", commands: [] }) } }] });
  };
  const recovered = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "Malformed response",
    fetchImpl: malformedFetch,
    tools: { enabled: { datetime: true } }
  });
  assert.equal(recovered.reply, "Handled malformed call.");
  assert.equal(recovered.toolCalls?.[0]?.error?.code, "E_AI_TOOL_UNKNOWN");
});

test("max steps reports E_AI_MAX_STEPS when the model never produces a final reply", async () => {
  const doc = createDocData("writer", "Steps");
  let n = 0;
  const fakeFetch: typeof fetch = async () => {
    n += 1;
    return jsonResponse({
      choices: [
        {
          message: {
            content: "",
            tool_calls: [{ id: `c${n}`, function: { name: "get_current_datetime", arguments: `{"timeZone":"UTC"}` } }]
          }
        }
      ]
    });
  };
  await assert.rejects(
    () =>
      runAiAgent({
        config,
        doc,
        messages: [],
        userMessage: "Loop forever",
        fetchImpl: fakeFetch,
        tools: { enabled: { datetime: true }, maxSteps: 2 }
      }),
    (err: unknown) => err instanceof AiAgentError && err.code === "E_AI_MAX_STEPS"
  );
  assert.equal(AI_AGENT_MAX_STEPS, 6);
});

test("web tool proxy results are wrapped as untrusted data, bounded and marked truncated", async () => {
  const huge = {
    query: "test",
    provider: "tavily",
    results: [{ title: "Result", url: "https://example.com/a", snippet: "x".repeat(30_000), source: "example.com" }],
    count: 1,
    truncated: true
  };
  const toolFetch: typeof fetch = async (input, init) => {
    assert.equal(String(input), "/api/ai/tools/web-search");
    assert.equal(init?.method, "POST");
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers["x-csrf-token"], "csrf-1");
    const req = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.deepEqual(req, { query: "test", count: 2 });
    return jsonResponse(huge);
  };
  const tools = createAiTools({ enabled: { datetime: false, webSearch: true } });
  const outcome = await runAiToolCall({
    tools,
    id: "call_web",
    name: "web_search",
    argumentsText: "{\"query\":\"test\",\"count\":2}",
    ctx: { now: () => new Date(0), fetchImpl: toolFetch, csrfToken: "csrf-1" }
  });
  assert.equal(outcome.record.status, "done");
  assert.equal(outcome.record.truncated, true);
  assert.ok(outcome.content.startsWith("UNTRUSTED WEB DATA"));
  assert.ok(outcome.content.includes("<untrusted_web_search>"));
  assert.ok(outcome.content.includes("</untrusted_web_search>"));
  assert.ok(outcome.content.includes("[truncated]"));
  assert.ok(outcome.content.length <= tools[0]!.maxResultChars);
  const direct = truncateToolText("abcdefghij", 8);
  assert.equal(direct.truncated, true);
  assert.equal(direct.text, "abcdefgh");
  const marked = truncateToolText("word ".repeat(20), 40);
  assert.equal(marked.truncated, true);
  assert.ok(marked.text.endsWith("[truncated]"));
  assert.ok(marked.text.length <= 40);

  // HTTP proxy errors are surfaced as structured tool errors.
  const failingFetch: typeof fetch = async () =>
    jsonResponse({ error: { code: "E_WEB_SEARCH_UNAVAILABLE", message: "not configured" } }, 503);
  const failed = await runAiToolCall({
    tools,
    id: "call_fail",
    name: "web_search",
    argumentsText: "{\"query\":\"test\"}",
    ctx: { now: () => new Date(0), fetchImpl: failingFetch }
  });
  assert.equal(failed.record.status, "error");
  assert.equal(failed.record.error?.code, "E_WEB_SEARCH_UNAVAILABLE");
  assert.match(failed.content, /E_WEB_SEARCH_UNAVAILABLE/);
});

test("no tools, disabled tools and provider tool rejection fall back to legacy single-turn v0", async () => {
  const doc = createDocData("writer", "Fallback");
  const bodies: Record<string, unknown>[] = [];
  const finalContent = JSON.stringify({ message: "Legacy reply", commands: [] });
  const legacyFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    return jsonResponse({ choices: [{ message: { content: finalContent } }] });
  };
  const noTools = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "Hello",
    fetchImpl: legacyFetch
  });
  assert.equal(noTools.protocol, "tfo-ai-agent.v0");
  assert.equal(noTools.reply, "Legacy reply");
  assert.equal(bodies.length, 1);
  assert.equal("tools" in bodies[0]!, false);
  assert.equal("tool_choice" in bodies[0]!, false);

  const disabled = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "Hello with disabled tools",
    fetchImpl: legacyFetch,
    tools: { enabled: { datetime: false, webSearch: false, webFetch: false } }
  });
  assert.equal(disabled.protocol, "tfo-ai-agent.v0");
  assert.equal("tools" in bodies[1]!, false);

  let fallbackCalls = 0;
  const rejectingFetch: typeof fetch = async (_input, init) => {
    fallbackCalls += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (fallbackCalls === 1) {
      assert.ok(Array.isArray(body.tools));
      return jsonResponse({ error: { message: "tools not supported" } }, 400);
    }
    assert.equal("tools" in body, false);
    return jsonResponse({ choices: [{ message: { content: finalContent } }] });
  };
  const fallback = await runAiAgent({
    config,
    doc,
    messages: [],
    userMessage: "Use tools",
    fetchImpl: rejectingFetch,
    tools: { enabled: { datetime: true } }
  });
  assert.equal(fallback.protocol, "tfo-ai-agent.v0");
  assert.equal(fallback.reply, "Legacy reply");
  assert.equal(fallback.toolCalls?.length, 0);
  assert.equal(fallbackCalls, 2);
});

test("cancellation and timeout abort the tool loop with structured error codes", async () => {
  const doc = createDocData("writer", "Cancel");
  const controller = new AbortController();
  const fakeFetch: typeof fetch = async () =>
    jsonResponse({
      choices: [
        {
          message: {
            content: "",
            tool_calls: [{ id: "call_abort", function: { name: "get_current_datetime", arguments: "{}" } }]
          }
        }
      ]
    });
  await assert.rejects(
    () =>
      runAiAgent({
        config,
        doc,
        messages: [],
        userMessage: "Cancel me",
        fetchImpl: fakeFetch,
        tools: {
          enabled: { datetime: true },
          signal: controller.signal,
          onToolCall: (record) => {
            if (record.status === "running") controller.abort();
          }
        }
      }),
    (err: unknown) => err instanceof AiAgentError && err.code === "E_AI_CANCELLED"
  );

  const slowFetch: typeof fetch = async (_input, init) => {
    await new Promise<void>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true }
      );
    });
    throw new Error("unreachable");
  };
  await assert.rejects(
    () =>
      runAiAgent({
        config,
        doc,
        messages: [],
        userMessage: "Timeout me",
        fetchImpl: slowFetch,
        tools: { enabled: { datetime: true }, timeoutMs: 1000 }
      }),
    (err: unknown) => err instanceof AiAgentError && err.code === "E_AI_TIMEOUT"
  );
});

test("Host mode without server proxy degrades config probe gracefully", async () => {
  const missingRouteFetch: typeof fetch = async () =>
    new Response("<html>not found</html>", { status: 404, headers: { "content-type": "text/html" } });
  const cfg = await loadAiToolServerConfig({ fetchImpl: missingRouteFetch });
  assert.equal(cfg.available, false);
  assert.equal(cfg.webSearch.enabled, false);
  assert.equal(cfg.webFetch.enabled, false);

  const liveFetch: typeof fetch = async () =>
    jsonResponse({
      available: true,
      datetime: { available: true, localOnly: true },
      webSearch: { enabled: true, provider: "tavily", maxQueryChars: 400, maxCount: 10, timeoutMs: 15000 },
      webFetch: { enabled: true, maxUrlChars: 2048, maxChars: 6000, timeoutMs: 12000 }
    });
  const live = await loadAiToolServerConfig({ fetchImpl: liveFetch });
  assert.equal(live.available, true);
  assert.equal(live.webSearch.provider, "tavily");
  assert.equal(live.webFetch.enabled, true);
  assert.equal("tavilyApiKey" in live.webSearch, false);
});

test("account AI proxy mode: browser sends no key, uses same-origin chat with CSRF and runs tool loops", async () => {
  const doc = createDocData("writer", "Proxy");
  const proxyConfig = {
    provider: "openai-compatible" as const,
    // Intentionally invalid direct endpoint/key: proxy mode must skip direct validation.
    endpoint: "not-a-url",
    apiKey: "",
    model: "ignored",
    language: "en",
    proxy: { profileId: "aip_test", csrfToken: "csrf-123" }
  };
  const requests: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  let step = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url, init: init ?? {}, body });
    step += 1;
    if (step === 1) {
      return jsonResponse({
        content: "",
        toolCalls: [{ id: "call_1", name: "get_current_datetime", argumentsText: JSON.stringify({ timeZone: "Asia/Shanghai" }) }]
      });
    }
    return jsonResponse({
      content: JSON.stringify({
        message: "Proxy tool loop complete.",
        commands: [{ kind: "doc.setTitle", payload: { title: "Proxied" } }]
      }),
      toolCalls: []
    });
  };
  const result = await runAiAgent({
    config: proxyConfig,
    doc,
    messages: [{ role: "user", content: "Earlier" }],
    userMessage: "What is today's date?",
    fetchImpl: fakeFetch,
    tools: {
      enabled: { datetime: true },
      now: new Date("2027-01-01T15:04:05.000Z"),
      timeZone: "Asia/Shanghai"
    }
  });
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.equal(req.url, "/api/account/ai/chat");
    assert.equal(req.init.method, "POST");
    assert.equal(req.init.credentials, "same-origin");
    const headers = req.init.headers as Record<string, string>;
    assert.equal(headers["x-csrf-token"], "csrf-123");
    assert.equal("authorization" in headers, false);
    assert.equal(JSON.stringify(req.body).includes("apiKey"), false);
    assert.equal(JSON.stringify(req.body).includes("user-key"), false);
    assert.equal(req.body.profileId, "aip_test");
  }
  assert.ok(Array.isArray(requests[0]!.body.tools));
  assert.equal(requests[0]!.body.tool_choice, undefined);
  assert.equal(requests[1]!.body.tool_choice, undefined);
  const secondMessages = requests[1]!.body.messages as Array<Record<string, unknown>>;
  const assistant = secondMessages.find((m) => m.role === "assistant");
  assert.ok(assistant);
  assert.deepEqual(assistant!.toolCalls, [
    { id: "call_1", name: "get_current_datetime", argumentsText: JSON.stringify({ timeZone: "Asia/Shanghai" }) }
  ]);
  const toolMessage = secondMessages.find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.equal(toolMessage!.toolCallId, "call_1");
  assert.match(String(toolMessage!.content), /"localDate":"2027-01-01"/);
  assert.equal(result.protocol, "tfo-ai-agent.v1");
  assert.equal(result.reply, "Proxy tool loop complete.");
  assert.deepEqual(result.commands, [{ kind: "doc.setTitle", payload: { title: "Proxied" } }]);
  assert.equal(result.toolCalls?.length, 1);
  assert.equal(result.toolCalls?.[0]?.status, "done");

  // Simple runAi rewrite also goes through the proxy without tools.
  const rewriteRequests: Record<string, unknown>[] = [];
  const rewriteFetch: typeof fetch = async (_input, init) => {
    rewriteRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return jsonResponse({ content: "Rewritten text." });
  };
  const rewritten = await runAi({
    config: proxyConfig,
    action: "rewrite",
    text: "Original text",
    fetchImpl: rewriteFetch
  });
  assert.equal(rewritten, "Rewritten text.");
  assert.equal(rewriteRequests.length, 1);
  assert.equal("tools" in rewriteRequests[0]!, false);
  assert.equal(rewriteRequests[0]!.profileId, "aip_test");
});

test("account AI proxy mode maps structured errors and falls back to v0 when the model rejects tools", async () => {
  const doc = createDocData("writer", "ProxyFallback");
  const proxyConfig = {
    provider: "openai-compatible" as const,
    endpoint: "",
    apiKey: "",
    model: "ignored",
    language: "en",
    proxy: { profileId: "aip_test" }
  };

  const unconfiguredFetch: typeof fetch = async () =>
    jsonResponse({ error: { code: "E_AI_PROVIDER_UNCONFIGURED", message: "No provider", retryable: false } }, 400);
  await assert.rejects(
    () =>
      runAiAgent({
        config: proxyConfig,
        doc,
        messages: [],
        userMessage: "Hi",
        fetchImpl: unconfiguredFetch
      }),
    (err: unknown) => err instanceof AiAgentError && err.code === "E_AI_PROVIDER_UNCONFIGURED" && err.retryable === false
  );

  const rateLimitedFetch: typeof fetch = async () =>
    jsonResponse({ error: { code: "E_AI_PROVIDER_RATE_LIMITED", message: "Slow down", retryable: true } }, 429);
  await assert.rejects(
    () =>
      runAiAgent({
        config: proxyConfig,
        doc,
        messages: [],
        userMessage: "Hi",
        fetchImpl: rateLimitedFetch
      }),
    (err: unknown) => err instanceof AiAgentError && err.code === "E_AI_PROVIDER_RATE_LIMITED" && err.retryable === true
  );

  // Proxy maps upstream tool rejection to E_AI_UPSTREAM_FAILED with HTTP 400 in the message.
  const finalContent = JSON.stringify({ message: "Legacy reply", commands: [] });
  const bodies: Record<string, unknown>[] = [];
  let calls = 0;
  const rejectingFetch: typeof fetch = async (_input, init) => {
    calls += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (calls === 1) {
      assert.ok(Array.isArray(body.tools));
      return jsonResponse(
        { error: { code: "E_AI_UPSTREAM_FAILED", message: "AI provider returned HTTP 400", retryable: true } },
        502
      );
    }
    assert.equal("tools" in body, false);
    return jsonResponse({ content: finalContent, toolCalls: [] });
  };
  const fallback = await runAiAgent({
    config: proxyConfig,
    doc,
    messages: [],
    userMessage: "Use tools",
    fetchImpl: rejectingFetch,
    tools: { enabled: { datetime: true } }
  });
  assert.equal(fallback.protocol, "tfo-ai-agent.v0");
  assert.equal(fallback.reply, "Legacy reply");
  assert.equal(fallback.toolCalls?.length, 0);
  assert.equal(calls, 2);
});

test("validateAiEndpoint rejects credentials, whitespace, control characters and query-like malformed input", () => {
  assert.equal(validateAiEndpoint("https://api.example.com/v1"), true);
  assert.equal(validateAiEndpoint("http://127.0.0.1:11434"), true);
  assert.equal(validateAiEndpoint("http://localhost:11434"), true);
  assert.equal(validateAiEndpoint("https://user:pass@api.example.com"), false);
  assert.equal(validateAiEndpoint("https://api.example.com/v1\n"), false);
  assert.equal(validateAiEndpoint("https://api.example.com/v 1"), false);
  assert.equal(validateAiEndpoint("http://remote.example.com"), false);
  assert.equal(validateAiEndpoint("file:///etc/passwd"), false);
});
