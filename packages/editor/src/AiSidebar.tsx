/**
 * AI Sidebar thin client: user-supplied provider config stored locally only.
 * No global server-side AI key; server never proxies these requests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useState } from "react";
import { runAi, validateAiEndpoint, type AiAction, type AiConfig } from "@tfo/core";

const STORAGE_KEY = "tfo-ai-config";

function loadConfig(): AiConfig {
  if (typeof localStorage === "undefined") {
    return { provider: "openai-compatible", endpoint: "https://api.openai.com/v1", apiKey: "", model: "gpt-4o-mini", language: "en" };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...JSON.parse(raw), apiKey: sessionStorage.getItem("tfo-ai-key") ?? "" } as AiConfig;
  } catch {
    /* ignore */
  }
  return { provider: "openai-compatible", endpoint: "https://api.openai.com/v1", apiKey: "", model: "gpt-4o-mini", language: "en" };
}

export interface AiSidebarProps {
  t: (key: string, values?: Record<string, string | number>) => string;
  onApply?: (text: string) => void;
  open: boolean;
  onClose: () => void;
  selectedText?: string;
}

export function AiSidebar({ t, onApply, open, onClose, selectedText }: AiSidebarProps) {
  const [config, setConfig] = useState<AiConfig>(loadConfig);
  const [text, setText] = useState(selectedText ?? "");
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);

  if (!open) return null;

  const saveConfig = (next: AiConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...next, apiKey: "" }));
      // API key is kept in sessionStorage only (per-tab, cleared on close), never sent to TFO server.
      sessionStorage.setItem("tfo-ai-key", next.apiKey);
    } catch {
      /* ignore */
    }
  };

  const run = async (action: AiAction) => {
    setError("");
    setBusy(true);
    try {
      const result = await runAi({ config, action, text, language: config.language });
      setOutput(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="tfo-ai-sidebar" aria-label={t("aiAssistant")} data-testid="ai-sidebar">
      <div className="tfo-ai-head">
        <h2>{t("aiAssistant")}</h2>
        <div className="tfo-ai-head-actions">
          <button type="button" onClick={() => setShowSettings((v) => !v)} aria-expanded={showSettings}>
            {t("aiSettings")}
          </button>
          <button type="button" className="icon" aria-label={t("close")} onClick={onClose}>
            ×
          </button>
        </div>
      </div>
      {showSettings && (
        <div className="tfo-ai-settings">
          <label>
            {t("aiEndpoint")}
            <input
              type="url"
              value={config.endpoint}
              onChange={(e) => saveConfig({ ...config, endpoint: e.target.value })}
              aria-invalid={config.endpoint !== "" && !validateAiEndpoint(config.endpoint)}
            />
          </label>
          <label>
            {t("aiKey")}
            <input type="password" autoComplete="off" value={config.apiKey} onChange={(e) => saveConfig({ ...config, apiKey: e.target.value })} />
          </label>
          <label>
            {t("aiModel")}
            <input value={config.model} onChange={(e) => saveConfig({ ...config, model: e.target.value })} />
          </label>
          <label>
            Provider
            <select value={config.provider} onChange={(e) => saveConfig({ ...config, provider: e.target.value as AiConfig["provider"] })}>
              <option value="openai-compatible">OpenAI-compatible</option>
              <option value="ollama">Ollama</option>
            </select>
          </label>
          <label>
            Language
            <input value={config.language} onChange={(e) => saveConfig({ ...config, language: e.target.value })} />
          </label>
          {config.endpoint && !validateAiEndpoint(config.endpoint) && (
            <p className="tfo-error">Endpoint must be HTTPS, or loopback HTTP for Ollama.</p>
          )}
        </div>
      )}
      <label>
        {t("insertText")}
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("aiPlaceholder")} />
      </label>
      <div className="tfo-ai-actions">
        <button type="button" disabled={busy || !text.trim()} onClick={() => run("rewrite")}>
          {t("aiRewrite")}
        </button>
        <button type="button" disabled={busy || !text.trim()} onClick={() => run("translate")}>
          {t("aiTranslate")}
        </button>
        <button type="button" disabled={busy || !text.trim()} onClick={() => run("summarize")}>
          {t("aiSummarize")}
        </button>
      </div>
      {busy && <p role="status">…</p>}
      {error && (
        <p className="tfo-error" role="alert">
          {error}
        </p>
      )}
      {output && (
        <div className="tfo-ai-output">
          <label>
            Result
            <textarea rows={6} value={output} readOnly />
          </label>
          <button type="button" className="primary" onClick={() => onApply?.(output)}>
            Apply
          </button>
        </div>
      )}
    </aside>
  );
}
