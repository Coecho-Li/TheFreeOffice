/**
 * User-configured AI thin client (no global server key).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type AiAction = "rewrite" | "translate" | "summarize";
export type AiProviderKind = "openai-compatible" | "ollama";

export interface AiConfig {
  provider: AiProviderKind;
  endpoint: string;
  apiKey: string;
  model: string;
  language: string;
}

export interface AiRequest {
  config: AiConfig;
  action: AiAction;
  text: string;
  language?: string;
  fetchImpl?: typeof fetch;
}

export function buildMessages(action: AiAction, text: string, language = "en"): { role: "system" | "user"; content: string }[] {
  const system =
    action === "translate"
      ? `You are a professional translator. Translate the user's text into ${language}. Return only the translated text.`
      : action === "summarize"
        ? "You are a concise editor. Summarize the user's text in the same language. Return only the summary."
        : "You are a precise writing assistant. Rewrite the user's text to improve clarity and style while preserving meaning. Return only the rewritten text.";
  return [
    { role: "system", content: system },
    { role: "user", content: text }
  ];
}

/** Only HTTPS endpoints are allowed, except loopback HTTP for local Ollama. */
export function validateAiEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export async function runAi(req: AiRequest): Promise<string> {
  const { config, action, text } = req;
  if (!text.trim()) throw new Error("No selected text");
  if (!validateAiEndpoint(config.endpoint)) throw new Error("AI endpoint must use HTTPS (or loopback HTTP for Ollama)");
  if (config.provider === "openai-compatible" && !config.apiKey) throw new Error("API key is required for OpenAI-compatible endpoints");
  if (!config.model) throw new Error("Model name is required");
  const fetchFn = req.fetchImpl ?? fetch;
  const messages = buildMessages(action, text, req.language ?? config.language);
  if (config.provider === "ollama") {
    const url = config.endpoint.replace(/\/+$/, "") + "/api/chat";
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.model, messages, stream: false })
    });
    if (!res.ok) throw new Error(`Ollama error: HTTP ${res.status}`);
    const data = (await res.json()) as { message?: { content?: string }; response?: string };
    return data.message?.content ?? data.response ?? "";
  }
  const base = config.endpoint.replace(/\/+$/, "");
  const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model: config.model, messages })
  });
  if (!res.ok) throw new Error(`AI endpoint error: HTTP ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}
