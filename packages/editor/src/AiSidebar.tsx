/**
 * Conversational AI document agent sidebar. The model proposes semantic
 * View API document commands, which the workspace applies directly through the
 * same authoritative edit stream as user edits. Provider config and the
 * user-only attribution switch stay local and can never be changed by AI.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_AI_CONFIG,
  newId,
  runAiAgent,
  validateAiEndpoint,
  type AiAttribution,
  type AiChatMessage,
  type AiConfig,
  type AiDocumentCommand,
  type DocData
} from "@tfo/core";
import { useFocusTrap } from "./focus.ts";
import { IconCheck, IconClose, IconSettings, IconSparkles, IconStructure, IconSummarize, IconSwap, IconText } from "./icons.tsx";

const STORAGE_KEY = "tfo-ai-config";
type SidebarConfig = AiConfig & { attribution: AiAttribution };
type AgentTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  applied?: number;
  errors?: string[];
};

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
  onExecuteCommands?: (
    commands: AiDocumentCommand[],
    attribution: AiAttribution
  ) => Promise<{ applied: number; errors: string[] }> | { applied: number; errors: string[] };
}

function docPlain(doc?: DocData | null): string {
  if (!doc) return "";
  if (doc.kind === "writer") {
    return (doc.writer?.blocks ?? [])
      .map((b) => (b.type === "table" ? (b.rows ?? []).map((r) => r.join(" ")).join("\n") : b.text))
      .filter(Boolean)
      .join("\n\n");
  }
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
  if (locale.startsWith("zh") || locale.startsWith("ja") || locale.startsWith("ko")) return trimmed.replace(/\s+/g, "").length;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function AiSidebar({
  t,
  open,
  onClose,
  selectedText,
  doc,
  locale = "en",
  username,
  readOnly,
  onExecuteCommands
}: AiSidebarProps) {
  const [config, setConfig] = useState<SidebarConfig>(loadConfig);
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useFocusTrap(open, asideRef, {
    initialFocus: closeRef,
    onEscape: onClose
  });

  const fullText = useMemo(() => docPlain(doc), [doc]);
  const lastAssistant = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]!.role === "assistant") return turns[i]!.content;
    }
    return "";
  }, [turns]);
  const words = useMemo(() => countWords(fullText, locale), [fullText, locale]);
  const hasSelection = Boolean(selectedText && selectedText.trim());
  const insights = useMemo(() => {
    const items: { text: string; action?: boolean }[] = [];
    if (!fullText.trim()) items.push({ text: t("suggestionEmptyDoc") });
    if (doc?.kind === "writer") {
      const blocks = doc.writer?.blocks ?? [];
      const hasHeading = blocks.some((b) => b.type === "heading");
      if (!hasHeading && fullText.trim()) items.push({ text: t("suggestionNoTitle") });
      const longOnes = blocks.filter((b) => b.type !== "heading" && b.text.length > 260).length;
      if (longOnes > 0) items.push({ text: t("suggestionLongParagraph", { count: longOnes }), action: true });
    }
    items.push({ text: t("suggestionWords", { words, minutes: Math.max(1, Math.round(words / 220)) }) });
    return items;
  }, [doc, fullText, t, words]);

  const configured =
    validateAiEndpoint(config.endpoint) &&
    config.model.trim() !== "" &&
    (config.provider === "ollama" || config.apiKey.trim() !== "");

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
        selection: hasSelection ? selectedText : undefined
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
        {
          id: newId("msg"),
          role: "assistant",
          content,
          ...(applied > 0 ? { applied } : {}),
          ...(errors.length ? { errors } : {})
        }
      ]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const aiIdentityName = `${username ?? "username"}_AI`;
  const quickActions: { id: string; icon: ReactNode; label: string; desc: string; prompt: string }[] = [
    {
      id: "rewrite",
      icon: <IconText size={15} />,
      label: t("quickRewrite"),
      desc: t("aiRewriteDesc"),
      prompt: t("aiPromptRewrite")
    },
    {
      id: "translate",
      icon: <IconSwap size={15} />,
      label: t("quickTranslate"),
      desc: t("aiTranslateDesc", { language: config.language }),
      prompt: t("aiPromptTranslate", { language: config.language })
    },
    {
      id: "summarize",
      icon: <IconSummarize size={15} />,
      label: t("quickSummarize"),
      desc: t("aiSummarizeDesc"),
      prompt: t("aiPromptSummarize")
    },
    {
      id: "structure",
      icon: <IconStructure size={15} />,
      label: t("aiStructureAction"),
      desc: t("aiStructureDesc"),
      prompt: t("aiPromptStructure")
    }
  ];

  return (
    <aside className="tfo-ai-sidebar agent-panel" aria-label={t("aiAssistant")} data-testid="ai-sidebar" ref={asideRef} tabIndex={-1}>
      <div className="tfo-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {busy ? t("aiWorking") : lastAssistant}
      </div>
      <div className="agent-hero">
        <div className="agent-hero-top">
          <div className="agent-brand">
            <span className="agent-orb" aria-hidden="true">
              <IconSparkles size={18} />
            </span>
            <div className="agent-brand-text">
              <h2>{t("aiAssistant")}</h2>
              <p>{t("aiAgentTagline")}</p>
            </div>
          </div>
          <div className="agent-hero-actions">
            {turns.length > 0 && (
              <button
                type="button"
                className="agent-ghost-btn"
                disabled={busy}
                onClick={() => {
                  setTurns([]);
                  setError("");
                }}
              >
                {t("aiClearChat")}
              </button>
            )}
            <button
              type="button"
              className={`agent-icon-btn${showSettings ? " is-active" : ""}`}
              onClick={() => setShowSettings((v) => !v)}
              aria-expanded={showSettings}
              aria-controls="tfo-ai-settings"
              aria-label={t("aiSettings")}
              title={t("aiSettings")}
            >
              <IconSettings size={17} />
            </button>
            <button
              type="button"
              className="agent-icon-btn"
              onClick={onClose}
              aria-label={t("close")}
              title={t("close")}
              ref={closeRef}
            >
              <IconClose size={17} />
            </button>
          </div>
        </div>
        <div className="agent-context-strip">
          <span className="agent-context-label">{t("aiContextLabel")}</span>
          <span className={`agent-scope-chip${hasSelection ? " is-selection" : ""}`}>
            {hasSelection ? t("aiSelectionScope") : t("aiEntireDocScope")}
          </span>
          <span className="agent-context-meta">
            {words} {t("words")}
          </span>
          <span
            className="agent-attribution-badge"
            data-attribution={config.attribution}
            title={t("aiAttributionAs", { author: config.attribution === "ai" ? aiIdentityName : username ?? t("username") })}
          >
            {config.attribution === "ai" ? aiIdentityName : t("username")}
          </span>
        </div>
        <div className="agent-status-row" data-configured={configured ? "true" : "false"}>
          <span className="agent-status-text">
            {configured ? `${config.provider === "ollama" ? "Ollama" : "OpenAI-compatible"} · ${config.model}` : t("aiNotConfigured")}
          </span>
          <span className="agent-local-pill">{t("aiLocalOnly")}</span>
        </div>
      </div>

      {showSettings && (
        <div className="agent-settings" id="tfo-ai-settings" role="region" aria-label={t("aiSettings")}>
          <section className="agent-setting-card">
            <h3 className="agent-card-title">{t("aiSettingsModel")}</h3>
            <label>
              {t("aiEndpoint")}
              <input
                type="url"
                value={config.endpoint}
                onChange={(e) => saveConfig({ ...config, endpoint: e.target.value })}
                aria-invalid={config.endpoint !== "" && !validateAiEndpoint(config.endpoint)}
              />
            </label>
            {config.endpoint !== "" && !validateAiEndpoint(config.endpoint) && (
              <p className="tfo-error agent-field-error">{t("aiEndpointInvalid")}</p>
            )}
            {config.provider !== "ollama" && (
              <label>
                {t("aiKey")}
                <input
                  type="password"
                  autoComplete="off"
                  value={config.apiKey}
                  onChange={(e) => saveConfig({ ...config, apiKey: e.target.value })}
                />
              </label>
            )}
            <div className="agent-settings-grid">
              <label>
                {t("aiModel")}
                <input value={config.model} onChange={(e) => saveConfig({ ...config, model: e.target.value })} />
              </label>
              <label>
                {t("aiProvider")}
                <select
                  value={config.provider}
                  onChange={(e) => saveConfig({ ...config, provider: e.target.value as AiConfig["provider"] })}
                >
                  <option value="openai-compatible">OpenAI-compatible</option>
                  <option value="ollama">Ollama</option>
                </select>
              </label>
            </div>
            <label>
              {t("aiLanguage")}
              <input value={config.language} onChange={(e) => saveConfig({ ...config, language: e.target.value })} />
            </label>
          </section>
          <section className="agent-setting-card agent-identity-card">
            <h3 className="agent-card-title">{t("aiSettingsIdentity")}</h3>
            <div
              className="agent-seg"
              role="radiogroup"
              aria-label={t("aiAttribution")}
              data-testid="ai-attribution-select"
              data-value={config.attribution}
              onKeyDown={(e) => {
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
                const radios = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
                if (radios.length === 0) return;
                e.preventDefault();
                const currentIndex = radios.indexOf(document.activeElement as HTMLButtonElement);
                let next = 0;
                if (e.key === "End") next = radios.length - 1;
                else if (e.key === "Home") next = 0;
                else {
                  const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
                  const from = currentIndex >= 0 ? currentIndex : delta > 0 ? -1 : radios.length;
                  next = (from + delta + radios.length) % radios.length;
                }
                const value = radios[next]?.dataset.value === "ai" ? "ai" : "user";
                saveConfig({ ...config, attribution: value });
                requestAnimationFrame(() => radios[next]?.focus());
              }}
            >
              <button
                type="button"
                role="radio"
                data-value="user"
                tabIndex={config.attribution === "user" ? 0 : -1}
                aria-checked={config.attribution === "user"}
                className={config.attribution === "user" ? "is-active" : ""}
                onClick={() => saveConfig({ ...config, attribution: "user" })}
              >
                {t("aiAttributionUser")}
              </button>
              <button
                type="button"
                role="radio"
                data-value="ai"
                tabIndex={config.attribution === "ai" ? 0 : -1}
                aria-checked={config.attribution === "ai"}
                className={config.attribution === "ai" ? "is-active" : ""}
                onClick={() => saveConfig({ ...config, attribution: "ai" })}
              >
                {t("aiAttributionAi", { name: aiIdentityName })}
              </button>
            </div>
            <p className="agent-attribution-summary">
              {t("aiAttributionAs", { author: config.attribution === "ai" ? aiIdentityName : username ?? t("username") })}
            </p>
            <p className="agent-note">{t("aiAttributionNote")}</p>
          </section>
        </div>
      )}

      <div className="agent-thread" ref={threadRef} role="region" aria-label={t("aiChatLabel")} aria-busy={busy}>
        {turns.length === 0 && (
          <div className="agent-welcome">
            <div className="agent-welcome-art" aria-hidden="true">
              <span className="agent-welcome-ring" />
              <span className="agent-welcome-orb">
                <IconSparkles size={24} />
              </span>
            </div>
            <h3>{t("aiWelcomeTitle")}</h3>
            <p>{t("aiWelcomeBody")}</p>
            <div className="agent-quick-grid" role="group" aria-label={t("aiQuickActions")}>
              {quickActions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="agent-quick-card"
                  disabled={busy || Boolean(readOnly)}
                  onClick={() => void ask(action.prompt)}
                  data-quick-action={action.id}
                >
                  <span className="agent-quick-glyph" aria-hidden="true">
                    {action.icon}
                  </span>
                  <span className="agent-quick-text">
                    <strong>{action.label}</strong>
                    <span>{action.desc}</span>
                  </span>
                </button>
              ))}
            </div>
            <div className="agent-insights">
              <h4>{t("suggestionsTitle")}</h4>
              <ul>
                {insights.map((item, i) => (
                  <li key={i}>
                    <span>{item.text}</span>
                    {item.action && (
                      <button
                        type="button"
                        className="agent-link-btn"
                        disabled={busy || readOnly}
                        onClick={() => void ask(t("aiPromptTighten"))}
                      >
                        {t("fixWithAi")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {turns.map((turn) => (
          <div key={turn.id} className={`agent-msg agent-msg-${turn.role}`}>
            {turn.role === "assistant" && (
              <span className="agent-msg-avatar" aria-hidden="true">
                <IconSparkles size={13} />
              </span>
            )}
            <div className="agent-msg-body">
              {turn.role === "assistant" && <span className="agent-msg-author">{aiIdentityName}</span>}
              {turn.content && <p>{turn.content}</p>}
              {turn.applied ? (
                <span className="agent-applied-chip">
                  <IconCheck size={13} /> {t("aiCommandsApplied")} · {turn.applied}
                </span>
              ) : null}
              {turn.errors?.map((message, i) => (
                <p className="agent-msg-error" role="alert" key={i}>
                  {t("aiCommandFailed", { message })}
                </p>
              ))}
            </div>
          </div>
        ))}
        {busy && (
          <div className="agent-typing">
            <span className="agent-msg-avatar" aria-hidden="true">
              <IconSparkles size={13} />
            </span>
            <span className="agent-typing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>{t("aiWorking")}</span>
          </div>
        )}
      </div>

      {error && (
        <p className="tfo-error agent-error" role="alert">
          {error}
          {!configured && (
            <button type="button" className="agent-link-btn" onClick={() => setShowSettings(true)}>
              {t("aiConfigure")}
            </button>
          )}
        </p>
      )}

      <section className="agent-composer" aria-label={t("aiChatLabel")}>
        <div className="agent-composer-box">
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("aiChatPlaceholder")}
            aria-label={t("aiChatLabel")}
            disabled={Boolean(readOnly)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void ask();
              }
            }}
          />
          <div className="agent-composer-foot">
            <span className="agent-composer-hint">{readOnly ? t("aiReadOnly") : t("aiPrivacyNote")}</span>
            <button
              type="button"
              className="agent-send"
              disabled={busy || Boolean(readOnly) || !prompt.trim()}
              onClick={() => void ask()}
              aria-label={t("aiSend")}
              title={t("aiSend")}
            >
              <IconSparkles size={15} />
              <span>{t("aiSend")}</span>
            </button>
          </div>
        </div>
      </section>
    </aside>
  );
}
