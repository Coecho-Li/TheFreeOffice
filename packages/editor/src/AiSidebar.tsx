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
  loadAiToolServerConfig,
  newId,
  runAiAgent,
  validateAiEndpoint,
  type AiAttribution,
  type AiChatMessage,
  type AiConfig,
  type AiDocumentCommand,
  type AiToolCallRecord,
  type AiToolServerConfig,
  type DocData
} from "@tfo/core";
import { useFocusTrap } from "./focus.ts";
import { IconCheck, IconClose, IconSettings, IconSparkles, IconStructure, IconSummarize, IconSwap, IconText } from "./icons.tsx";

const STORAGE_KEY = "tfo-ai-config";
const TOOLS_STORAGE_KEY = "tfo-ai-tools";
type SidebarConfig = AiConfig & { attribution: AiAttribution };
interface SidebarToolSettings {
  datetime: boolean;
  webSearch: boolean;
  webFetch: boolean;
}
const DEFAULT_TOOL_SETTINGS: SidebarToolSettings = { datetime: true, webSearch: false, webFetch: false };
type AgentTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  applied?: number;
  errors?: string[];
  tools?: AiToolCallRecord[];
};

function loadToolSettings(): SidebarToolSettings {
  if (typeof localStorage === "undefined") return { ...DEFAULT_TOOL_SETTINGS };
  try {
    const raw = localStorage.getItem(TOOLS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarToolSettings>;
      return {
        datetime: parsed.datetime !== false,
        webSearch: parsed.webSearch === true,
        webFetch: parsed.webFetch === true
      };
    }
  } catch {
    /* ignore corrupt tool settings */
  }
  return { ...DEFAULT_TOOL_SETTINGS };
}

function saveToolSettings(next: SidebarToolSettings): void {
  try {
    localStorage.setItem(TOOLS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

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
  /** CSRF token for same-origin server web-tool proxy requests (server mode only). */
  csrfToken?: string;
  /** False in Host/embed mode where no server web-tool proxy is available. */
  serverToolsAvailable?: boolean;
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

function aiErrorMessage(err: unknown, t: (key: string, values?: Record<string, string | number>) => string): string {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const code = (err as { code?: string } | null | undefined)?.code ?? "";
  if (code === "E_AI_CANCELLED" || (err instanceof DOMException && err.name === "AbortError") || /cancelled/i.test(message)) return t("aiStopped");
  if (code === "E_AI_TIMEOUT" || code === "E_WEB_FETCH_TIMEOUT" || code === "E_WEB_SEARCH_TIMEOUT" || code === "E_AI_TOOL_TIMEOUT") return t("aiTimeout");
  if (code === "E_AI_MAX_STEPS") return t("aiMaxSteps");
  if (code === "E_WEB_SEARCH_UNAVAILABLE") return t("aiWebSearchUnavailable");
  if (code === "E_WEB_SEARCH_AUTH_FAILED") return t("aiWebSearchAuth");
  if (code === "E_WEB_SEARCH_RATE_LIMITED") return t("aiWebSearchRateLimited");
  if (code === "E_WEB_FETCH_UNAVAILABLE") return t("aiWebFetchUnavailable");
  if (code === "E_WEB_FETCH_BLOCKED" || code === "E_WEB_FETCH_DOWNGRADE") return t("aiWebFetchBlocked");
  if (code === "E_WEB_FETCH_INVALID_URL" || code === "E_WEB_FETCH_URL_TOO_LONG") return t("aiWebFetchInvalidUrl");
  if (code === "E_WEB_FETCH_TOO_LARGE") return t("aiWebFetchTooLarge");
  if (code === "E_WEB_FETCH_UNSUPPORTED_CONTENT") return t("aiWebFetchUnsupported");
  if (code === "E_AI_TOOL_UNAVAILABLE") return t("aiToolsUnavailable");
  if (message.includes("AI endpoint must use HTTPS")) return t("aiEndpointInvalid");
  if (message.includes("API key is required")) return t("aiErrorKeyRequired");
  if (message.includes("Model name is required")) return t("aiErrorModelRequired");
  if (message === "No selected text") return t("aiErrorNoText");
  if (message === "No user message") return t("aiErrorNoMessage");
  const http = /HTTP (\d+)/i.exec(message);
  if (http) return t("aiErrorHttp", { status: http[1] ?? "" });
  if (err instanceof TypeError || /fetch|network/i.test(message)) return t("aiErrorNetwork");
  if (err instanceof SyntaxError) return t("aiErrorInvalidReply");
  if (/no content|empty response/i.test(message)) return t("aiErrorEmpty");
  if (code === "E_AI_INVALID_REPLY") return t("aiErrorInvalidReply");
  return t("aiErrorGeneric");
}

function toolNameLabel(name: string, t: (key: string) => string): string {
  if (name === "get_current_datetime") return t("aiToolDatetime");
  if (name === "web_search") return t("aiToolWebSearch");
  if (name === "web_fetch") return t("aiToolWebFetch");
  return name;
}

function toolStatusLabel(status: AiToolCallRecord["status"], t: (key: string) => string): string {
  if (status === "running") return t("aiToolRunning");
  if (status === "done") return t("aiToolDone");
  if (status === "cancelled") return t("aiToolCancelled");
  return t("aiToolFailed");
}

function toolErrorLabel(code: string, t: (key: string) => string): string {
  if (code === "E_AI_CANCELLED") return t("aiStopped");
  if (code === "E_AI_TOOL_TIMEOUT" || code === "E_WEB_FETCH_TIMEOUT" || code === "E_WEB_SEARCH_TIMEOUT") return t("aiTimeout");
  if (code === "E_WEB_SEARCH_UNAVAILABLE") return t("aiWebSearchUnavailable");
  if (code === "E_WEB_SEARCH_AUTH_FAILED") return t("aiWebSearchAuth");
  if (code === "E_WEB_SEARCH_RATE_LIMITED") return t("aiWebSearchRateLimited");
  if (code === "E_WEB_FETCH_UNAVAILABLE") return t("aiWebFetchUnavailable");
  if (code === "E_WEB_FETCH_BLOCKED" || code === "E_WEB_FETCH_DOWNGRADE") return t("aiWebFetchBlocked");
  if (code === "E_WEB_FETCH_INVALID_URL" || code === "E_WEB_FETCH_URL_TOO_LONG") return t("aiWebFetchInvalidUrl");
  if (code === "E_WEB_FETCH_TOO_LARGE") return t("aiWebFetchTooLarge");
  if (code === "E_WEB_FETCH_UNSUPPORTED_CONTENT") return t("aiWebFetchUnsupported");
  if (code === "E_AI_TOOL_UNAVAILABLE") return t("aiToolsUnavailable");
  if (code === "E_AI_TOOL_INVALID_ARGS") return t("aiToolInvalidArgs");
  if (code === "E_AI_TOOL_UNKNOWN") return t("aiToolUnknown");
  if (code === "E_AI_TOOL_INVALID_RESPONSE") return t("aiToolInvalidResponse");
  if (code.startsWith("E_WEB_SEARCH_")) return t("aiWebSearchFailed");
  if (code.startsWith("E_WEB_FETCH_")) return t("aiWebFetchFailed");
  return t("aiToolRequestFailed");
}

function ToolCallList({ calls, t }: { calls: AiToolCallRecord[]; t: (key: string) => string }) {
  if (calls.length === 0) return null;
  return (
    <div className="agent-tool-block">
      <span className="agent-tool-heading">{t("aiToolStatusLabel")}</span>
      <ul className="agent-tool-list">
        {calls.map((call) => (
          <li key={call.id || `${call.name}-${call.status}`} className={`agent-tool-item is-${call.status}`}>
            <span className="agent-tool-name">{toolNameLabel(call.name, t)}</span>
            <span className="agent-tool-state">{toolStatusLabel(call.status, t)}</span>
            {call.truncated && <span className="agent-tool-note">{t("aiToolTruncated")}</span>}
            {call.status === "error" && call.error && (
              <span className="agent-tool-message">
                {toolErrorLabel(call.error.code, t)}
                {call.error.code === "E_WEB_FETCH_UNSUPPORTED_CONTENT" && (
                  <small className="agent-tool-formats">{t("aiWebFetchUnsupportedFormats")}</small>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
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
  csrfToken,
  serverToolsAvailable = false,
  onExecuteCommands
}: AiSidebarProps) {
  const [config, setConfig] = useState<SidebarConfig>(loadConfig);
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [toolSettings, setToolSettings] = useState<SidebarToolSettings>(loadToolSettings);
  const [serverConfig, setServerConfig] = useState<AiToolServerConfig | null>(null);
  const [activeTools, setActiveTools] = useState<AiToolCallRecord[]>([]);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useFocusTrap(open, asideRef, {
    initialFocus: closeRef,
    onEscape: onClose
  });

  useEffect(() => {
    if (!open) return;
    if (!serverToolsAvailable) {
      setServerConfig(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void loadAiToolServerConfig({ signal: controller.signal }).then((cfg) => {
      if (!cancelled) setServerConfig(cfg);
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, serverToolsAvailable]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const webSearchAvailable = Boolean(serverToolsAvailable && serverConfig?.available && serverConfig.webSearch.enabled);
  const webFetchAvailable = Boolean(serverToolsAvailable && serverConfig?.available && serverConfig.webFetch.enabled);
  const webToolsActive =
    (toolSettings.webSearch && webSearchAvailable) || (toolSettings.webFetch && webFetchAvailable);
  const updateToolSettings = (patch: Partial<SidebarToolSettings>) => {
    setToolSettings((prev) => {
      const next = { ...prev, ...patch };
      saveToolSettings(next);
      return next;
    });
  };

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
    items.push({ text: t("suggestionWords", { minutes: Math.max(1, Math.round(words / 220)) }) });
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
    const enabledTools = {
      datetime: toolSettings.datetime,
      webSearch: toolSettings.webSearch && webSearchAvailable,
      webFetch: toolSettings.webFetch && webFetchAvailable
    };
    const anyToolEnabled = enabledTools.datetime || enabledTools.webSearch || enabledTools.webFetch;
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const collected: AiToolCallRecord[] = [];
    const recordTool = (record: AiToolCallRecord) => {
      const index = collected.findIndex((item) => item.id === record.id && item.name === record.name);
      if (index >= 0) collected[index] = record;
      else collected.push(record);
      setActiveTools(collected.slice(-16).map((item) => ({ ...item, arguments: { ...item.arguments }, ...(item.error ? { error: { ...item.error } } : {}) })));
    };
    setActiveTools([]);
    setPrompt("");
    setTurns((prev) => [...prev, { id: newId("msg"), role: "user", content: message }]);
    setBusy(true);
    try {
      const result = await runAiAgent({
        config,
        doc,
        messages: history,
        userMessage: message,
        selection: hasSelection ? selectedText : undefined,
        ...(anyToolEnabled
          ? {
              tools: {
                enabled: enabledTools,
                signal: controller.signal,
                csrfToken: csrfToken || undefined,
                onToolCall: recordTool
              }
            }
          : {})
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
      const content = result.reply || (applied > 0 ? "" : t("aiNoChanges"));
      const usedTools = result.toolCalls && result.toolCalls.length > 0 ? result.toolCalls : collected;
      setTurns((prev) => [
        ...prev,
        {
          id: newId("msg"),
          role: "assistant",
          content,
          ...(applied > 0 ? { applied } : {}),
          ...(errors.length ? { errors } : {}),
          ...(usedTools.length ? { tools: usedTools } : {})
        }
      ]);
    } catch (err) {
      setError(aiErrorMessage(err, t));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const aiIdentityName = username ? `${username}_AI` : t("aiIdentityDefault");
  const userIdentityName = username ?? t("aiUserDefaultName");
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
          <span
            className="agent-attribution-badge"
            data-attribution={config.attribution}
            title={t("aiAttributionAs", { author: config.attribution === "ai" ? aiIdentityName : userIdentityName })}
          >
            {config.attribution === "ai" ? aiIdentityName : userIdentityName}
          </span>
        </div>
        <div className="agent-status-row" data-configured={configured ? "true" : "false"}>
          <span className="agent-status-text">
            {configured
              ? `${config.provider === "ollama" ? t("aiProviderOllama") : t("aiProviderOpenAiCompatible")} · ${config.model}`
              : t("aiNotConfigured")}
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
                  <option value="openai-compatible">{t("aiProviderOpenAiCompatible")}</option>
                  <option value="ollama">{t("aiProviderOllama")}</option>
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
              {t("aiAttributionAs", { author: config.attribution === "ai" ? aiIdentityName : userIdentityName })}
            </p>
            <p className="agent-note">{t("aiAttributionNote")}</p>
          </section>
          <section className="agent-setting-card agent-tools-card" aria-labelledby="tfo-ai-tools-title">
            <h3 className="agent-card-title" id="tfo-ai-tools-title">{t("aiToolsSettings")}</h3>
            <label className="agent-tool-toggle">
              <input
                type="checkbox"
                checked={toolSettings.datetime}
                onChange={(e) => updateToolSettings({ datetime: e.target.checked })}
              />
              <span>
                <strong>{t("aiToolDatetime")}</strong>
                <small>{t("aiToolDatetimeDesc")}</small>
              </span>
            </label>
            <label className="agent-tool-toggle">
              <input
                type="checkbox"
                checked={toolSettings.webSearch && webSearchAvailable}
                disabled={!webSearchAvailable}
                onChange={(e) => updateToolSettings({ webSearch: e.target.checked })}
              />
              <span>
                <strong>{t("aiToolWebSearch")}</strong>
                <small>
                  {webSearchAvailable
                    ? t("aiToolWebSearchDesc", { provider: serverConfig?.webSearch.provider ?? "" })
                    : t("aiToolWebSearchDescPlain")}
                </small>
              </span>
            </label>
            <label className="agent-tool-toggle">
              <input
                type="checkbox"
                checked={toolSettings.webFetch && webFetchAvailable}
                disabled={!webFetchAvailable}
                onChange={(e) => updateToolSettings({ webFetch: e.target.checked })}
              />
              <span>
                <strong>{t("aiToolWebFetch")}</strong>
                <small>{t("aiToolWebFetchDesc")}</small>
              </span>
            </label>
            {!serverToolsAvailable ? (
              <p className="agent-note agent-tool-privacy" role="note">{t("aiToolsModeUnavailableNote")}</p>
            ) : (
              <>
                <p className="agent-note agent-tool-privacy" role="note">{t("aiToolsPrivacyNote")}</p>
                {(!webSearchAvailable || !webFetchAvailable) && (
                  <p className="agent-note" role="note">
                    {!webSearchAvailable && !webFetchAvailable
                      ? t("aiToolsNotConfiguredBoth")
                      : !webSearchAvailable
                        ? t("aiWebSearchNotConfigured")
                        : t("aiWebFetchNotConfigured")}
                  </p>
                )}
              </>
            )}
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
                  <IconCheck size={13} /> {t("aiCommandsApplied", { count: turn.applied })}
                </span>
              ) : null}
              {turn.tools && turn.tools.length > 0 && <ToolCallList calls={turn.tools} t={t} />}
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
            <span>{activeTools.some((call) => call.status === "running") ? t("aiToolCalling") : t("aiWorking")}</span>
          </div>
        )}
        {busy && activeTools.length > 0 && (
          <div className="agent-tool-progress">
            <ToolCallList calls={activeTools} t={t} />
          </div>
        )}
      </div>

      {error && (
        <div className="agent-error-block">
          <p className="tfo-error agent-error" role="alert">
            {error}
            {!configured && (
              <button type="button" className="agent-link-btn" onClick={() => setShowSettings(true)}>
                {t("aiConfigure")}
              </button>
            )}
          </p>
          {error === t("aiWebFetchUnsupported") && (
            <small className="agent-tool-formats">{t("aiWebFetchUnsupportedFormats")}</small>
          )}
          {activeTools.length > 0 && <ToolCallList calls={activeTools} t={t} />}
        </div>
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
            <span className="agent-composer-hint">
              {readOnly ? t("aiReadOnly") : webToolsActive ? t("aiToolsWebPrivacyShort") : t("aiPrivacyNote")}
            </span>
            {busy ? (
              <button
                type="button"
                className="agent-stop"
                onClick={stop}
                aria-label={t("aiStop")}
                title={t("aiStop")}
              >
                <IconClose size={14} />
                <span>{t("aiStop")}</span>
              </button>
            ) : (
              <button
                type="button"
                className="agent-send"
                disabled={Boolean(readOnly) || !prompt.trim()}
                onClick={() => void ask()}
                aria-label={t("aiSend")}
                title={t("aiSend")}
              >
                <IconSparkles size={15} />
                <span>{t("aiSend")}</span>
              </button>
            )}
          </div>
        </div>
      </section>
    </aside>
  );
}
