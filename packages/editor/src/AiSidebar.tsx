/**
 * Conversational AI document agent sidebar. The model proposes semantic
 * View API document commands, which the workspace applies directly through the
 * same authoritative edit stream as user edits. Provider config and the
 * user-only attribution switch stay local and can never be changed by AI.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_AI_CONFIG,
  newId,
  runAiAgent,
  validateAiEndpoint,
  type AiAction,
  type AiAttribution,
  type AiChatMessage,
  type AiConfig,
  type AiDocumentCommand,
  type DocData
} from "@tfo/core";
import { IconCheck, IconClose, IconSettings, IconSparkles } from "./icons.tsx";

const STORAGE_KEY = "tfo-ai-config";
type SidebarConfig = AiConfig & { attribution: AiAttribution };
type AgentTurn = { id: string; role: "user" | "assistant"; content: string; applied?: number; errors?: string[] };

function loadConfig(): SidebarConfig {
  if (typeof localStorage === "undefined") return { ...DEFAULT_AI_CONFIG };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarConfig>;
      return {
        ...DEFAULT_AI_CONFIG,
        ...parsed,
        apiKey: sessionStorage.getItem("tfo-ai-key") ?? "",
        attribution: parsed.attribution === "ai" ? "ai" : "user"
      };
    }
  } catch {
    /* ignore corrupt local config */
  }
  return { ...DEFAULT_AI_CONFIG };
}

export interface AiSidebarProps {
  t: (key: string, values?: Record<string, string | number>) => string;
  open: boolean;
  onClose: () => void;
  selectedText?: string;
  doc?: DocData | null;
  locale?: string;
  username?: string;
  readOnly?: boolean;
  onExecuteCommands?: (commands: AiDocumentCommand[], attribution: AiAttribution) => Promise<{ applied: number; errors: string[] }> | { applied: number; errors: string[] };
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

export function AiSidebar({ t, open, onClose, selectedText, doc, locale = "en", username, readOnly, onExecuteCommands }: AiSidebarProps) {
  const [config, setConfig] = useState<SidebarConfig>(loadConfig);
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!open) return;
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, turns, busy]);

  if (!open) return null;

  const saveConfig = (next: SidebarConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...next, apiKey: "" }));
      // API key is kept in sessionStorage only (per-tab, cleared on close), never sent to TFO server.
      sessionStorage.setItem("tfo-ai-key", next.apiKey);
    } catch {
      /* ignore */
    }
  };

  const ask = async (raw?: string) => {
    const message = (raw ?? prompt).trim();
    if (!message || busy) return;
    setError("");
    if (readOnly) {
      setError(t("aiReadOnly"));
      return;
    }
    if (!configured) {
      setShowSettings(true);
      setError(t("aiNoKey"));
      return;
    }
    if (!doc) return;
    const history: AiChatMessage[] = turns.slice(-12).map(({ role, content }) => ({ role, content }));
    setPrompt("");
    setTurns((prev) => [...prev, { id: newId("msg"), role: "user", content: message }]);
    setBusy(true);
    try {
      const result = await runAiAgent({
        config,
        doc,
        messages: history,
        userMessage: message,
        selection: selectedText
      });
      let applied = 0;
      let errors: string[] = [];
      if (result.commands.length > 0) {
        if (onExecuteCommands) {
          const outcome = await onExecuteCommands(result.commands, config.attribution);
          applied = outcome.applied;
          errors = outcome.errors;
        } else {
          errors = [t("aiReadOnly")];
        }
      }
      const content = result.reply || (applied > 0 ? t("aiAppliedCommands", { count: applied }) : t("aiNoChanges"));
      setTurns((prev) => [
        ...prev,
        { id: newId("msg"), role: "assistant", content, ...(applied > 0 ? { applied } : {}), ...(errors.length ? { errors } : {}) }
      ]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const aiIdentityName = `${username ?? "username"}_AI`;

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

      <div className="ai-status-line" data-configured={configured ? "true" : "false"} data-attribution={config.attribution}>
        <span className="tfo-status-dot" data-tone={configured ? "ok" : "muted"} aria-hidden="true" />
        <span>{configured ? `${config.provider === "ollama" ? "Ollama" : "OpenAI-compatible"} · ${config.model}` : t("aiNotConfigured")}</span>
        <span className="ai-attribution-pill">{config.attribution === "ai" ? aiIdentityName : t("username")}</span>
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
          <label>
            {t("aiAttribution")}
            <select
              value={config.attribution}
              onChange={(e) => saveConfig({ ...config, attribution: e.target.value === "ai" ? "ai" : "user" })}
              data-testid="ai-attribution-select"
            >
              <option value="user">{t("aiAttributionUser")}</option>
              <option value="ai">{t("aiAttributionAi", { name: aiIdentityName })}</option>
            </select>
            <span className="ai-settings-note">{t("aiAttributionNote")}</span>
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
                <button type="button" className="ai-inline-action" disabled={busy || readOnly} onClick={() => void ask(t("aiPromptTighten"))}>
                  {t("fixWithAi")}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <div className="ai-chat" ref={threadRef} aria-live="polite">
        {turns.length === 0 && <p className="ai-empty">{t("aiIntro")}</p>}
        {turns.map((turn) => (
          <div key={turn.id} className={`ai-turn ai-turn-${turn.role}`}>
            {turn.role === "assistant" && (
              <span className="ai-turn-avatar" aria-hidden="true">
                <IconSparkles size={13} />
              </span>
            )}
            <div className="ai-turn-body">
              {turn.content && <p>{turn.content}</p>}
              {turn.applied ? (
                <span className="ai-applied">
                  <IconCheck size={13} /> {t("aiAppliedCommands", { count: turn.applied })}
                </span>
              ) : null}
              {turn.errors?.map((message, i) => (
                <p className="ai-turn-error" role="alert" key={i}>
                  {t("aiCommandFailed", { message })}
                </p>
              ))}
            </div>
          </div>
        ))}
        {busy && (
          <p className="ai-thinking" role="status">
            <span className="ai-spinner" aria-hidden="true" />
            {t("aiWorking")}
          </p>
        )}
      </div>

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

      <section className="ai-compose" aria-label={t("aiChatLabel")}>
        <div className="tfo-ai-actions">
          <button type="button" className="chip-button" disabled={busy || Boolean(readOnly)} onClick={() => void ask(t("aiPromptRewrite"))}>
            {t("quickRewrite")}
          </button>
          <button
            type="button"
            className="chip-button"
            disabled={busy || Boolean(readOnly)}
            onClick={() => void ask(t("aiPromptTranslate", { language: config.language }))}
          >
            {t("quickTranslate")}
          </button>
          <button type="button" className="chip-button" disabled={busy} onClick={() => void ask(t("aiPromptSummarize"))}>
            {t("quickSummarize")}
          </button>
          {turns.length > 0 && (
            <button type="button" className="chip-button chip-button-ghost" disabled={busy} onClick={() => { setTurns([]); setError(""); }}>
              {t("aiClearChat")}
            </button>
          )}
        </div>
        <p className="ai-settings-note">{t("aiPrivacyNote")}</p>
        <label className="ai-field-label">
          {t("aiChatLabel")}
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("aiChatPlaceholder")}
            disabled={Boolean(readOnly)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void ask();
              }
            }}
          />
        </label>
        <button type="button" className="primary ai-send-btn" disabled={busy || Boolean(readOnly) || !prompt.trim()} onClick={() => void ask()}>
          <IconSparkles size={14} /> {t("aiSend")}
        </button>
      </section>
    </aside>
  );
}
