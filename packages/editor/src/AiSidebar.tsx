/**
 * Smart AI assistant sidebar: user-supplied provider config stored locally only.
 * No global server-side AI key; server never proxies these requests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useMemo, useState } from "react";
import { runAi, validateAiEndpoint, type AiAction, type AiConfig, type DocData } from "@tfo/core";
import { IconCheck, IconClose, IconSettings, IconSparkles } from "./icons.tsx";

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
  open: boolean;
  onClose: () => void;
  selectedText?: string;
  doc?: DocData | null;
  locale?: string;
  onReplace?: (text: string) => void;
  onInsert?: (text: string) => void;
  onApply?: (text: string) => void;
}

function docPlain(doc?: DocData | null): string {
  if (!doc) return "";
  if (doc.kind === "writer") return (doc.writer?.blocks ?? []).map((b) => b.text).filter(Boolean).join("\n\n");
  if (doc.kind === "calc") {
    return Object.entries(doc.calc?.sheet.cells ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
  }
  if (doc.kind === "impress") return (doc.impress?.slides ?? []).map((s) => `${s.title}\n${s.body}`).join("\n\n");
  return (doc.pdf?.pages ?? []).map((p) => p.text).join("\n\n");
}

function countWords(text: string, locale: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (locale.startsWith("zh")) return trimmed.replace(/\s+/g, "").length;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function AiSidebar({ t, open, onClose, selectedText, doc, locale = "en", onReplace, onInsert, onApply }: AiSidebarProps) {
  const [config, setConfig] = useState<AiConfig>(loadConfig);
  const [text, setText] = useState(selectedText ?? "");
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [applied, setApplied] = useState(false);

  useEffect(() => {
    if (open && selectedText) {
      setText(selectedText);
      setApplied(false);
    }
  }, [open, selectedText]);

  const fullText = useMemo(() => docPlain(doc), [doc]);
  const words = useMemo(() => countWords(fullText, locale), [fullText, locale]);
  const insights = useMemo(() => {
    const items: { text: string; action?: AiAction; useDoc?: boolean }[] = [];
    if (!fullText.trim()) items.push({ text: t("suggestionEmptyDoc") });
    if (doc?.kind === "writer") {
      const blocks = doc.writer?.blocks ?? [];
      const hasHeading = blocks.some((b) => b.type === "heading");
      if (!hasHeading && fullText.trim()) items.push({ text: t("suggestionNoTitle") });
      const longOnes = blocks.filter((b) => b.type !== "heading" && b.text.length > 260).length;
      if (longOnes > 0) items.push({ text: t("suggestionLongParagraph", { count: longOnes }), action: "rewrite", useDoc: true });
    }
    items.push({ text: t("suggestionWords", { words, minutes: Math.max(1, Math.round(words / 220)) }) });
    return items;
  }, [doc, fullText, t, words]);

  const configured = validateAiEndpoint(config.endpoint) && config.model.trim() !== "" && (config.provider === "ollama" || config.apiKey.trim() !== "");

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

  const run = async (action: AiAction, source?: string) => {
    setError("");
    setApplied(false);
    if (!configured) {
      setShowSettings(true);
      setError(t("aiNoKey"));
      return;
    }
    const input = (source ?? text).trim();
    if (!input) return;
    setBusy(true);
    try {
      const result = await runAi({ config, action, text: input, language: config.language });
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
        <div className="tfo-ai-title">
          <span className="ai-spark-badge" aria-hidden="true">
            <IconSparkles size={16} />
          </span>
          <h2>{t("aiAssistant")}</h2>
        </div>
        <div className="tfo-ai-head-actions">
          <button
            type="button"
            className="icon"
            onClick={() => setShowSettings((v) => !v)}
            aria-expanded={showSettings}
            aria-label={t("aiSettings")}
            title={t("aiSettings")}
          >
            <IconSettings size={18} />
          </button>
          <button type="button" className="icon" onClick={onClose} aria-label={t("close")} title={t("close")}>
            <IconClose size={18} />
          </button>
        </div>
      </div>

      <div className="ai-status-line" data-configured={configured ? "true" : "false"}>
        <span className="tfo-status-dot" data-tone={configured ? "ok" : "muted"} aria-hidden="true" />
        <span>{configured ? `${config.provider === "ollama" ? "Ollama" : "OpenAI-compatible"} · ${config.model}` : t("aiNotConfigured")}</span>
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
          {config.provider !== "ollama" && (
            <label>
              {t("aiKey")}
              <input type="password" autoComplete="off" value={config.apiKey} onChange={(e) => saveConfig({ ...config, apiKey: e.target.value })} />
            </label>
          )}
          <div className="ai-settings-row">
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
          </div>
          <label>
            {t("aiLanguage")}
            <input value={config.language} onChange={(e) => saveConfig({ ...config, language: e.target.value })} />
          </label>
          {config.endpoint && !validateAiEndpoint(config.endpoint) && (
            <p className="tfo-error">Endpoint must be HTTPS, or loopback HTTP for Ollama.</p>
          )}
        </div>
      )}

      <section className="ai-insights" aria-label={t("smartSuggestions")}>
        <h3 className="ai-section-title">{t("suggestionsTitle")}</h3>
        <ul>
          {insights.map((item, i) => (
            <li key={i}>
              <span>{item.text}</span>
              {item.action && (
                <button type="button" className="ai-inline-action" disabled={busy} onClick={() => run(item.action!, fullText)}>
                  {t("fixWithAi")}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="ai-compose" aria-label={t("aiSelected")}>
        <label className="ai-field-label">
          {t("aiSelected")}
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("aiPlaceholder")} />
        </label>
        <div className="tfo-ai-actions">
          <button type="button" className="chip-button" disabled={busy || !text.trim()} onClick={() => run("rewrite")}>
            {t("quickRewrite")}
          </button>
          <button type="button" className="chip-button" disabled={busy || !text.trim()} onClick={() => run("translate")}>
            {t("quickTranslate")}
          </button>
          <button type="button" className="chip-button" disabled={busy || !text.trim()} onClick={() => run("summarize")}>
            {t("quickSummarize")}
          </button>
        </div>
        {!text.trim() && fullText.trim() && (
          <button type="button" className="ai-whole-doc" disabled={busy} onClick={() => run("summarize", fullText)}>
            <IconSparkles size={14} /> {t("summaryOfDocument")}
          </button>
        )}
      </section>

      {busy && (
        <p className="ai-thinking" role="status">
          <span className="ai-spinner" aria-hidden="true" />
          {t("aiThinking")}
        </p>
      )}
      {error && (
        <p className="tfo-error ai-error" role="alert">
          {error}
          {!configured && (
            <button type="button" className="ai-inline-action" onClick={() => setShowSettings(true)}>
              {t("aiConfigure")}
            </button>
          )}
        </p>
      )}
      {output && (
        <section className="tfo-ai-output" aria-label={t("aiResult")}>
          <div className="ai-output-head">
            <span>{t("aiResult")}</span>
            {applied && (
              <span className="ai-applied">
                <IconCheck size={14} /> {t("applied")}
              </span>
            )}
          </div>
          <textarea rows={6} value={output} onChange={(e) => setOutput(e.target.value)} />
          <div className="ai-output-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                (onReplace ?? onApply)?.(output);
                setApplied(true);
              }}
            >
              {t("applyReplace")}
            </button>
            <button
              type="button"
              onClick={() => {
                onInsert?.(output);
                setApplied(true);
              }}
            >
              {t("applyInsert")}
            </button>
          </div>
        </section>
      )}
    </aside>
  );
}
