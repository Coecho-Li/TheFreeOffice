/**
 * Per-user AI provider profiles: validation helpers, public projection and
 * same-origin proxy transport to OpenAI-compatible / Ollama chat endpoints.
 * API keys are encrypted by app.ts with AES-256-GCM (context tfo-ai-key-v1);
 * this module never logs or returns plaintext keys, endpoint query strings or
 * conversation content.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { AiProviderKind, UserAiProviderProfile, UserAiProviderRecord } from "./models.ts";
import { AI_PROVIDER_LIMITS } from "./models.ts";

export const AI_KEY_SECRET_CONTEXT = "tfo-ai-key-v1";

export const AI_PROXY_LIMITS = {
  maxMessages: 64,
  maxMessageChars: 400_000,
  maxToolCallsPerMessage: 32,
  maxTools: 24,
  maxToolDescriptionChars: 2_000,
  maxToolParametersJsonChars: 32_000,
  maxToolArgumentChars: 32_000,
  maxToolIdChars: 128,
  maxToolNameChars: 64
} as const;

export class AiProviderError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, opts: { retryable?: boolean; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "AiProviderError";
    this.status = status;
    this.code = code;
    this.retryable = Boolean(opts.retryable);
    if (opts.details) this.details = opts.details;
  }
}

export interface AiProviderRuntimeConfig {
  timeoutMs: number;
  maxRequestBytes: number;
  maxResponseBytes: number;
  fetchImpl?: typeof fetch;
}

export interface AiProxyToolCall {
  id: string;
  name: string;
  argumentsText: string;
}

export interface AiProxyMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: AiProxyToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface AiProxyTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiProxyChatInput {
  profileId?: string;
  messages: AiProxyMessage[];
  tools?: AiProxyTool[];
}

export function publicAiProvider(record: UserAiProviderRecord): UserAiProviderProfile {
  return {
    id: record.id,
    name: record.name,
    provider: record.provider,
    endpoint: record.endpoint,
    model: record.model,
    apiKeySet: Boolean(record.apiKeyEnc),
    isDefault: record.isDefault,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f\s]/;

/** Only HTTPS endpoints are allowed, except loopback HTTP for local Ollama. */
export function validateAiProviderEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string") return false;
  if (!endpoint || endpoint.length > AI_PROVIDER_LIMITS.maxEndpointChars || /[\u0000-\u001f\u007f\s]/.test(endpoint)) return false;
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.protocol === "https:") return Boolean(parsed.hostname);
  if (parsed.protocol === "http:" && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) return true;
  return false;
}

function normalizeEndpointForStorage(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, "");
}

function invalidProvider(code: string, message: string): AiProviderError {
  return new AiProviderError(400, code, message);
}

export interface ValidatedAiProviderInput {
  name: string;
  provider: AiProviderKind;
  endpoint: string;
  model: string;
  apiKeyAction: "keep" | "set" | "clear";
  apiKey?: string;
}

function readProviderKind(raw: unknown): AiProviderKind {
  if (raw !== "openai-compatible" && raw !== "ollama") {
    throw invalidProvider("E_AI_PROVIDER_KIND_INVALID", "provider must be openai-compatible or ollama");
  }
  return raw;
}

function readName(raw: unknown): string {
  if (typeof raw !== "string") throw invalidProvider("E_AI_PROVIDER_NAME_INVALID", "name must be a string");
  const name = raw.trim();
  if (!name || name.length > AI_PROVIDER_LIMITS.maxNameChars || /[\u0000-\u001f\u007f]/.test(name)) {
    throw invalidProvider("E_AI_PROVIDER_NAME_INVALID", `name must be 1-${AI_PROVIDER_LIMITS.maxNameChars} printable characters`);
  }
  return name;
}

function readModel(raw: unknown): string {
  if (typeof raw !== "string") throw invalidProvider("E_AI_PROVIDER_MODEL_INVALID", "model must be a string");
  const model = raw.trim();
  if (!model || model.length > AI_PROVIDER_LIMITS.maxModelChars || /[\u0000-\u001f\u007f]/.test(model)) {
    throw invalidProvider("E_AI_PROVIDER_MODEL_INVALID", `model must be 1-${AI_PROVIDER_LIMITS.maxModelChars} printable characters`);
  }
  return model;
}

function readEndpoint(raw: unknown): string {
  if (typeof raw !== "string") throw invalidProvider("E_AI_PROVIDER_ENDPOINT_INVALID", "endpoint must be a string");
  if (!raw || raw.length > AI_PROVIDER_LIMITS.maxEndpointChars || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw invalidProvider("E_AI_PROVIDER_ENDPOINT_INVALID", "endpoint must not be empty or contain whitespace or control characters");
  }
  const endpoint = normalizeEndpointForStorage(raw);
  if (!validateAiProviderEndpoint(endpoint)) {
    throw invalidProvider("E_AI_PROVIDER_ENDPOINT_INVALID", "endpoint must use HTTPS (or loopback HTTP for Ollama) without credentials, query or fragment");
  }
  return endpoint;
}

function readApiKey(raw: Record<string, unknown>, existing?: UserAiProviderRecord): { action: "keep" | "set" | "clear"; apiKey?: string } {
  if (raw.clearApiKey === true || raw.apiKey === null) return { action: "clear" };
  if (raw.clearApiKey !== undefined && typeof raw.clearApiKey !== "boolean") {
    throw invalidProvider("E_AI_PROVIDER_KEY_INVALID", "clearApiKey must be a boolean");
  }
  if (raw.apiKey === undefined) return { action: "keep" };
  if (typeof raw.apiKey !== "string") throw invalidProvider("E_AI_PROVIDER_KEY_INVALID", "apiKey must be a string or null");
  if (raw.apiKey === "" && existing) return { action: "keep" };
  if (raw.apiKey === "") return { action: "keep" };
  if (/[\u0000-\u001f\u007f]/.test(raw.apiKey)) {
    throw invalidProvider("E_AI_PROVIDER_KEY_INVALID", "apiKey must not contain control characters");
  }
  const apiKey = raw.apiKey.trim();
  if (!apiKey || apiKey.length > AI_PROVIDER_LIMITS.maxApiKeyChars) {
    throw invalidProvider("E_AI_PROVIDER_KEY_INVALID", `apiKey must be 1-${AI_PROVIDER_LIMITS.maxApiKeyChars} characters`);
  }
  return { action: "set", apiKey };
}

/**
 * Validate a create (partial=false) or update (partial=true) payload.
 * Update fields that are omitted keep the existing stored value.
 */
export function validateAiProviderInput(
  body: unknown,
  opts: { partial: boolean; existing?: UserAiProviderRecord }
): ValidatedAiProviderInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalidProvider("E_INVALID_PAYLOAD", "JSON object required");
  }
  const raw = body as Record<string, unknown>;
  const existing = opts.existing;
  const nameRaw = raw.name !== undefined ? raw.name : existing?.name;
  const providerRaw = raw.provider !== undefined ? raw.provider : existing?.provider;
  const endpointRaw = raw.endpoint !== undefined ? raw.endpoint : existing?.endpoint;
  const modelRaw = raw.model !== undefined ? raw.model : existing?.model;
  if (!opts.partial || raw.name !== undefined) {
    if (nameRaw === undefined) throw invalidProvider("E_AI_PROVIDER_NAME_INVALID", "name is required");
  }
  const name = readName(nameRaw);
  if (!opts.partial || raw.provider !== undefined) {
    if (providerRaw === undefined) throw invalidProvider("E_AI_PROVIDER_KIND_INVALID", "provider is required");
  }
  const provider = readProviderKind(providerRaw);
  if (!opts.partial || raw.endpoint !== undefined) {
    if (endpointRaw === undefined) throw invalidProvider("E_AI_PROVIDER_ENDPOINT_INVALID", "endpoint is required");
  }
  const endpoint = readEndpoint(endpointRaw);
  if (!opts.partial || raw.model !== undefined) {
    if (modelRaw === undefined) throw invalidProvider("E_AI_PROVIDER_MODEL_INVALID", "model is required");
  }
  const model = readModel(modelRaw);
  const key = readApiKey(raw, existing);
  const keySet = key.action === "set" ? true : key.action === "clear" ? false : Boolean(existing?.apiKeyEnc);
  if (provider === "openai-compatible" && !keySet) {
    throw invalidProvider("E_AI_PROVIDER_KEY_REQUIRED", "API key is required for OpenAI-compatible endpoints");
  }
  return {
    name,
    provider,
    endpoint,
    model,
    apiKeyAction: key.action,
    ...(key.apiKey !== undefined ? { apiKey: key.apiKey } : {})
  };
}

export function ensureUniqueProviderName(
  providers: UserAiProviderRecord[],
  name: string,
  excludeId?: string
): void {
  const needle = name.trim().toLowerCase();
  const clash = providers.find((p) => p.id !== excludeId && p.name.trim().toLowerCase() === needle);
  if (clash) throw new AiProviderError(409, "E_AI_PROVIDER_NAME_EXISTS", "An AI provider with this name already exists");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown, maxChars: number, code: string, field: string): string {
  if (typeof value !== "string") throw invalidProvider(code, `${field} must be a string`);
  if (value.length > maxChars) throw invalidProvider(code, `${field} is too long`);
  return value;
}

function validateToolCall(raw: unknown, index: number): AiProxyToolCall {
  const obj = asRecord(raw);
  const idRaw = obj.id === undefined ? `call_${index + 1}` : readString(obj.id, AI_PROXY_LIMITS.maxToolIdChars, "E_AI_REQUEST_INVALID", "toolCalls.id");
  const nameRaw = readString(obj.name, AI_PROXY_LIMITS.maxToolNameChars, "E_AI_REQUEST_INVALID", "toolCalls.name");
  const argumentsText = readString(
    obj.argumentsText,
    AI_PROXY_LIMITS.maxToolArgumentChars,
    "E_AI_REQUEST_INVALID",
    "toolCalls.argumentsText"
  );
  if (!idRaw.trim()) throw invalidProvider("E_AI_REQUEST_INVALID", "toolCalls.id must not be empty");
  if (!nameRaw.trim()) throw invalidProvider("E_AI_REQUEST_INVALID", "toolCalls.name must not be empty");
  return { id: idRaw, name: nameRaw, argumentsText };
}

/** Validate and normalize a same-origin proxy chat request. */
export function validateAiProxyChatRequest(body: unknown): AiProxyChatInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalidProvider("E_AI_REQUEST_INVALID", "JSON object required");
  }
  const raw = body as Record<string, unknown>;
  let profileId: string | undefined;
  if (raw.profileId !== undefined && raw.profileId !== null && raw.profileId !== "") {
    const value = readString(raw.profileId, 100, "E_AI_REQUEST_INVALID", "profileId").trim();
    if (!value) throw invalidProvider("E_AI_REQUEST_INVALID", "profileId must not be empty");
    profileId = value;
  }
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    throw invalidProvider("E_AI_REQUEST_INVALID", "messages must be a non-empty array");
  }
  if (raw.messages.length > AI_PROXY_LIMITS.maxMessages) {
    throw invalidProvider("E_AI_REQUEST_INVALID", `messages must contain at most ${AI_PROXY_LIMITS.maxMessages} entries`);
  }
  const messages: AiProxyMessage[] = raw.messages.map((item, index) => {
    const obj = asRecord(item);
    if (!obj || Object.keys(obj).length === 0) throw invalidProvider("E_AI_REQUEST_INVALID", `messages[${index}] must be an object`);
    const role = obj.role;
    if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
      throw invalidProvider("E_AI_REQUEST_INVALID", `messages[${index}].role is invalid`);
    }
    const content = readString(obj.content, AI_PROXY_LIMITS.maxMessageChars, "E_AI_REQUEST_INVALID", `messages[${index}].content`);
    const out: AiProxyMessage = { role, content };
    if (obj.toolCalls !== undefined) {
      if (!Array.isArray(obj.toolCalls) || obj.toolCalls.length > AI_PROXY_LIMITS.maxToolCallsPerMessage) {
        throw invalidProvider("E_AI_REQUEST_INVALID", `messages[${index}].toolCalls must be an array of at most ${AI_PROXY_LIMITS.maxToolCallsPerMessage}`);
      }
      if (obj.toolCalls.length > 0) out.toolCalls = obj.toolCalls.map((tc, i) => validateToolCall(tc, i));
    }
    if (obj.toolCallId !== undefined) {
      out.toolCallId = readString(obj.toolCallId, AI_PROXY_LIMITS.maxToolIdChars, "E_AI_REQUEST_INVALID", `messages[${index}].toolCallId`);
    }
    if (obj.toolName !== undefined) {
      out.toolName = readString(obj.toolName, AI_PROXY_LIMITS.maxToolNameChars, "E_AI_REQUEST_INVALID", `messages[${index}].toolName`);
    }
    if (role === "tool" && !out.toolCallId) {
      throw invalidProvider("E_AI_REQUEST_INVALID", `messages[${index}].toolCallId is required for tool results`);
    }
    if (out.toolCalls && role !== "assistant") {
      throw invalidProvider("E_AI_REQUEST_INVALID", `messages[${index}].toolCalls is only valid for assistant messages`);
    }
    return out;
  });
  let tools: AiProxyTool[] | undefined;
  if (raw.tools !== undefined) {
    if (!Array.isArray(raw.tools)) throw invalidProvider("E_AI_REQUEST_INVALID", "tools must be an array");
    if (raw.tools.length > AI_PROXY_LIMITS.maxTools) {
      throw invalidProvider("E_AI_REQUEST_INVALID", `tools must contain at most ${AI_PROXY_LIMITS.maxTools} entries`);
    }
    tools = raw.tools.map((item, index) => {
      const obj = asRecord(item);
      if (!obj || Object.keys(obj).length === 0) throw invalidProvider("E_AI_REQUEST_INVALID", `tools[${index}] must be an object`);
      const name = readString(obj.name, AI_PROXY_LIMITS.maxToolNameChars, "E_AI_REQUEST_INVALID", `tools[${index}].name`).trim();
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) {
        throw invalidProvider("E_AI_REQUEST_INVALID", `tools[${index}].name contains unsupported characters`);
      }
      const description = obj.description === undefined ? "" : readString(obj.description, AI_PROXY_LIMITS.maxToolDescriptionChars, "E_AI_REQUEST_INVALID", `tools[${index}].description`);
      const parameters = asRecord(obj.parameters);
      if (!obj.parameters || typeof obj.parameters !== "object" || Array.isArray(obj.parameters)) {
        throw invalidProvider("E_AI_REQUEST_INVALID", `tools[${index}].parameters must be an object`);
      }
      let serialized = "";
      try {
        serialized = JSON.stringify(parameters);
      } catch {
        throw invalidProvider("E_AI_REQUEST_INVALID", `tools[${index}].parameters must be JSON-serializable`);
      }
      if (serialized.length > AI_PROXY_LIMITS.maxToolParametersJsonChars) {
        throw invalidProvider("E_AI_REQUEST_INVALID", `tools[${index}].parameters is too large`);
      }
      return { name, description, parameters: JSON.parse(serialized) as Record<string, unknown> };
    });
  }
  return {
    ...(profileId ? { profileId } : {}),
    messages,
    ...(tools && tools.length > 0 ? { tools } : {})
  };
}

function parseArgumentObject(text: string): unknown {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function toOpenAiMessages(messages: AiProxyMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === "assistant") {
      const out: Record<string, unknown> = {
        role: "assistant",
        content: m.content || (m.toolCalls && m.toolCalls.length > 0 ? null : "")
      };
      if (m.toolCalls && m.toolCalls.length > 0) {
        out.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.argumentsText }
        }));
      }
      return out;
    }
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
    return { role: m.role, content: m.content };
  });
}

function toOllamaMessages(messages: AiProxyMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.toolCalls.map((tc) => ({ function: { name: tc.name, arguments: parseArgumentObject(tc.argumentsText) } }))
      };
    }
    if (m.role === "tool") return { role: "tool", content: m.content, ...(m.toolName ? { tool_name: m.toolName } : {}) };
    return { role: m.role, content: m.content };
  });
}

function toolDefinitions(tools: AiProxyTool[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  }));
}

function providerChatUrl(record: UserAiProviderRecord): string {
  const base = record.endpoint.replace(/\/+$/, "");
  if (record.provider === "ollama") return `${base}/api/chat`;
  if (base.endsWith("/chat/completions")) return base;
  return base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

function buildUpstreamPayload(record: UserAiProviderRecord, request: AiProxyChatInput): Record<string, unknown> {
  const tools = request.tools && request.tools.length > 0 ? toolDefinitions(request.tools) : undefined;
  if (record.provider === "ollama") {
    return {
      model: record.model,
      messages: toOllamaMessages(request.messages),
      stream: false,
      ...(tools ? { tools, tool_choice: "auto" } : {})
    };
  }
  return {
    model: record.model,
    messages: toOpenAiMessages(request.messages),
    stream: false,
    ...(tools ? { tools, tool_choice: "auto" } : {})
  };
}

function normalizeRawToolCall(raw: unknown, index: number): AiProxyToolCall {
  const obj = asRecord(raw);
  const fn = asRecord(obj.function);
  const nameRaw =
    typeof fn.name === "string" ? fn.name : typeof obj.name === "string" ? obj.name : typeof obj.tool_name === "string" ? obj.tool_name : "";
  const rawArgs = fn.arguments !== undefined ? fn.arguments : fn.args !== undefined ? fn.args : obj.arguments !== undefined ? obj.arguments : obj.args;
  let argumentsText: string;
  if (typeof rawArgs === "string") argumentsText = rawArgs;
  else if (rawArgs === undefined || rawArgs === null) argumentsText = "{}";
  else {
    try {
      argumentsText = JSON.stringify(rawArgs);
    } catch {
      argumentsText = "";
    }
  }
  const id = typeof obj.id === "string" && obj.id ? obj.id : `call_${index + 1}`;
  return { id: id.slice(0, AI_PROXY_LIMITS.maxToolIdChars), name: (nameRaw || "__invalid__").slice(0, AI_PROXY_LIMITS.maxToolNameChars), argumentsText };
}

function normalizeOpenAiResponse(data: unknown): { content: string; toolCalls: AiProxyToolCall[] } {
  const root = asRecord(data);
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = asRecord(choices[0]);
  const message = asRecord(first.message);
  if (!message || Object.keys(message).length === 0) {
    throw new AiProviderError(502, "E_AI_UPSTREAM_INVALID_RESPONSE", "AI provider returned an invalid chat completion");
  }
  let content = "";
  if (typeof message.content === "string") content = message.content;
  else if (Array.isArray(message.content)) {
    content = message.content
      .map((part) => {
        const obj = asRecord(part);
        return typeof obj.text === "string" ? obj.text : typeof obj.content === "string" ? obj.content : "";
      })
      .join("");
  }
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return { content, toolCalls: rawCalls.map((raw, index) => normalizeRawToolCall(raw, index)) };
}

function normalizeOllamaResponse(data: unknown): { content: string; toolCalls: AiProxyToolCall[] } {
  const root = asRecord(data);
  const message = asRecord(root.message);
  const content = typeof message.content === "string" ? message.content : typeof root.response === "string" ? root.response : "";
  const rawRaw = message.tool_calls;
  const rawCalls = Array.isArray(rawRaw) ? rawRaw : rawRaw ? [rawRaw] : [];
  return { content, toolCalls: rawCalls.map((raw, index) => normalizeRawToolCall(raw, index)) };
}

async function readResponseTextLimited(res: Response, maxBytes: number): Promise<string> {
  const lengthHeader = res.headers.get("content-length");
  if (lengthHeader) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError(502, "E_AI_UPSTREAM_RESPONSE_TOO_LARGE", "AI provider response is too large");
    }
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new AiProviderError(502, "E_AI_UPSTREAM_RESPONSE_TOO_LARGE", "AI provider response is too large");
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AiProviderError(502, "E_AI_UPSTREAM_RESPONSE_TOO_LARGE", "AI provider response is too large");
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

/**
 * Execute one chat request against the user's saved provider profile.
 * All upstream failures are mapped to stable codes without exposing response
 * bodies, endpoints, query strings or credentials.
 */
export async function runAiProviderChat(opts: {
  profile: UserAiProviderRecord;
  apiKey?: string;
  request: AiProxyChatInput;
  config: AiProviderRuntimeConfig;
  timeoutMs?: number;
}): Promise<{ content: string; toolCalls: AiProxyToolCall[] }> {
  const { profile, request, config } = opts;
  const timeoutMs = Math.max(1000, Math.min(config.timeoutMs, opts.timeoutMs ?? config.timeoutMs));
  const fetchFn = config.fetchImpl ?? fetch;
  const url = providerChatUrl(profile);
  const payload = buildUpstreamPayload(profile, request);
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error"
    });
  } catch (err) {
    clearTimeout(timer);
    if (timedOut || (err as { name?: string } | null)?.name === "AbortError") {
      throw new AiProviderError(504, "E_AI_UPSTREAM_TIMEOUT", "AI provider timed out", { retryable: true });
    }
    throw new AiProviderError(502, "E_AI_UPSTREAM_FAILED", "Could not reach the AI provider", { retryable: true });
  }
  try {
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 401 || res.status === 403) {
        throw new AiProviderError(502, "E_AI_PROVIDER_AUTH_FAILED", `AI provider rejected the API key (HTTP ${res.status})`, {
          details: { upstreamStatus: res.status }
        });
      }
      if (res.status === 429) {
        throw new AiProviderError(429, "E_AI_PROVIDER_RATE_LIMITED", "AI provider rate limit reached; retry later", {
          retryable: true,
          details: { upstreamStatus: 429 }
        });
      }
      if (res.status === 408 || res.status === 504) {
        throw new AiProviderError(504, "E_AI_UPSTREAM_TIMEOUT", `AI provider timed out (HTTP ${res.status})`, {
          retryable: true,
          details: { upstreamStatus: res.status }
        });
      }
      throw new AiProviderError(502, "E_AI_UPSTREAM_FAILED", `AI provider returned HTTP ${res.status}`, {
        retryable: res.status >= 500,
        details: { upstreamStatus: res.status }
      });
    }
    let text: string;
    try {
      text = await readResponseTextLimited(res, config.maxResponseBytes);
    } catch (err) {
      if (err instanceof AiProviderError) throw err;
      if (timedOut || (err as { name?: string } | null)?.name === "AbortError") {
        throw new AiProviderError(504, "E_AI_UPSTREAM_TIMEOUT", "AI provider timed out", { retryable: true });
      }
      throw new AiProviderError(502, "E_AI_UPSTREAM_FAILED", "Failed to read AI provider response", { retryable: true });
    }
    let data: unknown;
    try {
      data = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      throw new AiProviderError(502, "E_AI_UPSTREAM_INVALID_RESPONSE", "AI provider returned malformed JSON");
    }
    const normalized = profile.provider === "ollama" ? normalizeOllamaResponse(data) : normalizeOpenAiResponse(data);
    return {
      content: normalized.content,
      toolCalls: normalized.toolCalls
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Lightweight saved-profile connectivity test (no document content). */
export async function testAiProviderConnection(opts: {
  profile: UserAiProviderRecord;
  apiKey?: string;
  config: AiProviderRuntimeConfig;
}): Promise<{ ok: true; latencyMs: number; provider: AiProviderKind; model: string }> {
  const started = Date.now();
  await runAiProviderChat({
    profile: opts.profile,
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    request: { messages: [{ role: "user", content: "Reply with OK." }] },
    config: opts.config,
    timeoutMs: Math.min(opts.config.timeoutMs, 15000)
  });
  return { ok: true, latencyMs: Date.now() - started, provider: opts.profile.provider, model: opts.profile.model };
}
