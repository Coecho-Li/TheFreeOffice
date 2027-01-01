/**
 * Shared office application shell logic for desktop and mobile UIs.
 * Talks only to the direct server API, host gateway API, or embedded Bearer API.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCALE_OPTIONS, officeFormatsForKind, ViewApiClient, type DocKind, type Locale } from "@tfo/core";
import { EditorWorkspace } from "./EditorWorkspace.tsx";
import { useFocusTrap } from "./focus.ts";
import { useT, useTheme } from "./hooks.ts";
import { useDetectedShell, type ShellPreference } from "./shell.ts";
import {
  IconCalc,
  IconCheck,
  IconClose,
  IconDownload,
  IconFolder,
  IconGlobe,
  IconImpress,
  IconLogo,
  IconMoon,
  IconPdf,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSun,
  IconTrash,
  IconUpload,
  IconUser,
  IconWriter
} from "./icons.tsx";

interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: string;
  createdAt?: number;
}

interface DocSummary {
  id: string;
  title: string;
  kind: DocKind;
  rev: number;
  updatedAt: number;
  permission?: string;
  shared?: number;
  email?: string;
}

interface ServerDoc {
  id: string;
  title: string;
  kind: DocKind;
  rev: number;
  updatedAt: number;
}

type Mode =
  | { kind: "loading" }
  | { kind: "host"; user: PublicUser; csrf: string }
  | { kind: "server"; user: PublicUser; csrf: string }
  | { kind: "embed"; user: PublicUser; bearer: string; docId: string; permission: string }
  | { kind: "auth" }
  | { kind: "unsupported" };

interface OpenState {
  client: ViewApiClient;
  connect: () => Promise<void>;
  docId: string;
  title: string;
  save?: () => Promise<unknown>;
}

type HubFilter = "all" | DocKind;

function defaultDocTitle(kind: DocKind, t: (key: string) => string): string {
  switch (kind) {
    case "writer":
      return t("untitledWriter");
    case "calc":
      return t("untitledCalc");
    case "impress":
      return t("untitledImpress");
    case "pdf":
      return t("untitledPdf");
  }
}

function baseUrl(): string {
  return window.location.origin;
}

async function jsonFetch<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) }
  });
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | undefined)?.error;
    const e = new Error(err?.message ?? `HTTP ${res.status}`) as Error & { status?: number; code?: string };
    e.status = res.status;
    e.code = err?.code;
    throw e;
  }
  return data as T;
}

function checkBrowserSupport(): boolean {
  if (typeof window === "undefined") return false;
  const c = document.createElement("canvas");
  return Boolean(c.getContext && c.getContext("2d")) && typeof WebSocket !== "undefined";
}

function KindIcon({ kind, size = 20 }: { kind: DocKind; size?: number }) {
  if (kind === "calc") return <IconCalc size={size} />;
  if (kind === "impress") return <IconImpress size={size} />;
  if (kind === "pdf") return <IconPdf size={size} />;
  return <IconWriter size={size} />;
}

function userInitials(user: PublicUser): string {
  const source = (user.displayName || user.username || "?").trim();
  return source.slice(0, 2).toUpperCase();
}

export interface OfficeAppProps {
  shell?: ShellPreference;
}

export function OfficeApp({ shell: shellPreference = "auto" }: OfficeAppProps) {
  const shell = useDetectedShell(shellPreference);
  const { t, locale, setLocale } = useT();
  const { theme, setTheme } = useTheme();
  const [mode, setMode] = useState<Mode>({ kind: "loading" });
  const [openDoc, setOpenDoc] = useState<OpenState | null>(null);
  const [error, setError] = useState("");
  // Embedded ticket comes from the URL fragment and is exchanged once for a memory-only bearer.
  const embedTicketRef = useRef<string | null>(null);

  // Keep the shell sized to the visual viewport (mobile soft keyboard / dynamic toolbars).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const root = document.documentElement;
    const vv = window.visualViewport;
    const update = () => {
      const height = vv ? vv.height : window.innerHeight;
      const top = vv ? vv.offsetTop : 0;
      root.style.setProperty("--tfo-vvh", `${Math.round(height)}px`);
      root.style.setProperty("--tfo-keyboard-inset", `${Math.round(Math.max(0, window.innerHeight - height - top))}px`);
    };
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const tag = target.tagName;
      if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return;
      window.setTimeout(() => {
        if (!target.isConnected) return;
        const vvNow = window.visualViewport;
        const visibleHeight = vvNow ? vvNow.height : window.innerHeight;
        const rect = target.getBoundingClientRect();
        if (rect.bottom > visibleHeight - 16 || rect.top < 0) {
          target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }, 260);
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      document.removeEventListener("focusin", onFocusIn);
      root.style.removeProperty("--tfo-vvh");
      root.style.removeProperty("--tfo-keyboard-inset");
    };
  }, []);

  const boot = useCallback(async () => {
    setError("");
    if (!checkBrowserSupport()) {
      setMode({ kind: "unsupported" });
      return;
    }
    const path = window.location.pathname;
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (path.startsWith("/embed") && hash.get("ticket")) {
      embedTicketRef.current = hash.get("ticket");
      // Remove ticket from URL/history immediately.
      window.history.replaceState(null, "", path);
      try {
        const exch = await jsonFetch<{ token: string; docId: string; permission: string; user: PublicUser }>("/api/embed/exchange", {
          method: "POST",
          body: JSON.stringify({ ticket: embedTicketRef.current })
        });
        embedTicketRef.current = null;
        setMode({ kind: "embed", user: exch.user, bearer: exch.token, docId: exch.docId, permission: exch.permission });
      } catch (err) {
        embedTicketRef.current = null;
        setError((err as Error).message);
        setMode({ kind: "auth" });
      }
      return;
    }
    // Detect host gateway first (local mode has no independent accounts).
    try {
      const host = await jsonFetch<{ user: PublicUser; csrfToken: string }>("/host/me", { credentials: "same-origin" });
      setMode({ kind: "host", user: host.user, csrf: host.csrfToken });
      return;
    } catch {
      /* fall through to server */
    }
    try {
      const me = await jsonFetch<{ user: PublicUser; csrfToken: string | null }>("/api/auth/me");
      setMode({ kind: "server", user: me.user, csrf: me.csrfToken ?? "" });
    } catch {
      setMode({ kind: "auth" });
    }
  }, []);

  useEffect(() => {
    boot().catch(() => setMode({ kind: "auth" }));
  }, [boot]);

  // Embedded document opens directly with a fresh WS ticket from the memory bearer.
  useEffect(() => {
    if (mode.kind !== "embed") return;
    let cancelled = false;
    (async () => {
      try {
        const ticketRes = await jsonFetch<{ ticket: string }>("/api/embed/ws-ticket", {
          method: "POST",
          headers: { authorization: `Bearer ${mode.bearer}`, "content-type": "application/json" },
          body: "{}"
        });
        const docRes = await jsonFetch<{ meta: ServerDoc }>("/api/embed/doc", { headers: { authorization: `Bearer ${mode.bearer}` } });
        if (cancelled) return;
        const client = new ViewApiClient();
        const connect = () => client.connect({ baseUrl: baseUrl(), ticket: ticketRes.ticket, docId: mode.docId });
        setOpenDoc({ client, connect, docId: docRes.meta.id, title: docRes.meta.title });
      } catch (err) {
        setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  const logout = async () => {
    setOpenDoc(null);
    try {
      if (mode.kind === "server") await jsonFetch("/api/auth/logout", { method: "POST", headers: { "x-csrf-token": mode.csrf } });
      if (mode.kind === "host") await jsonFetch("/host/logout", { method: "POST", headers: { "x-csrf-token": mode.csrf } });
    } catch {
      /* ignore */
    }
    setMode({ kind: "auth" });
  };

  const shellClass = `tfo-shell tfo-shell-${shell}`;

  if (mode.kind === "loading") {
    return (
      <div className={shellClass}>
        <main className="tfo-hub-loading">
          <span className="loading-spinner" aria-hidden="true" />
          <p role="status">Loading TheFreeOffice…</p>
        </main>
      </div>
    );
  }
  if (mode.kind === "unsupported") {
    return (
      <div className={shellClass}>
        <main className="tfo-hub-loading">
          <div className="unsupported-card tfo-card">
            <span className="unsupported-icon" aria-hidden="true">
              <IconClose size={28} />
            </span>
            <h1>{t("unsupported")}</h1>
            <p role="alert" className="tfo-error">
              {t("unsupportedBrowser")}
            </p>
          </div>
        </main>
      </div>
    );
  }
  if (mode.kind === "auth") {
    return (
      <div className={shellClass}>
        <AuthPanel
          t={t}
          locale={locale}
          setLocale={setLocale}
          error={error}
          onAuthed={(user, csrf) => setMode({ kind: "server", user, csrf })}
        />
      </div>
    );
  }

  const nextTheme = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
  const themeLabel = theme === "system" ? t("system") : theme === "light" ? t("light") : t("dark");

  const topbar = (
    <header className="tfo-topbar">
      <div className="tfo-brand">
        <span className="brand-logo" aria-hidden="true">
          <IconLogo size={24} />
        </span>
        <span className="brand-name">{t("appName")}</span>
        {mode.kind === "host" && (
          <span className="tfo-badge offline-badge">
            <span className="tfo-status-dot" data-tone="muted" aria-hidden="true" />
            {t("offline")}
          </span>
        )}
        {mode.kind === "embed" && <span className="tfo-badge">Nextcloud</span>}
      </div>
      <div className="tfo-topbar-spacer" />
      {mode.kind !== "embed" && (
        <div className="user-chip" title={mode.user.displayName || mode.user.username}>
          <span className="avatar" aria-hidden="true">
            {userInitials(mode.user)}
          </span>
          <span className="user-name">{mode.user.displayName || mode.user.username}</span>
          {mode.user.role === "admin" && <span className="role-chip">Admin</span>}
        </div>
      )}
      <div className="topbar-controls">
        <button
          type="button"
          className="topbar-button"
          onClick={() => setTheme(nextTheme)}
          aria-label={`${t("theme")}: ${themeLabel}`}
          title={`${t("theme")}: ${themeLabel}`}
        >
          {theme === "dark" ? <IconMoon size={16} /> : <IconSun size={16} />}
          <span className="topbar-button-label">{themeLabel}</span>
        </button>
        <label className="locale-control topbar-button" title={t("language")}>
          <IconGlobe size={16} />
          <select
            className="locale-select"
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
            aria-label={t("language")}
            data-testid="locale-select"
          >
            {LOCALE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.nativeName}
              </option>
            ))}
          </select>
        </label>
        {mode.kind !== "embed" && (
          <button type="button" className="topbar-button" onClick={() => void logout()} aria-label={t("logout")} title={t("logout")}>
            <IconUser size={16} />
            <span className="topbar-button-label">{t("logout")}</span>
          </button>
        )}
      </div>
    </header>
  );

  if (mode.kind === "embed") {
    return (
      <div className={shellClass}>
        {topbar}
        {error && (
          <p className="tfo-banner tfo-error" role="alert">
            {error}
          </p>
        )}
        {openDoc ? (
          <EditorWorkspace
            client={openDoc.client}
            connect={openDoc.connect}
            mode={shell}
            t={t}
            locale={locale}
            title={openDoc.title}
            username={mode.user.username}
          />
        ) : (
          <div className="tfo-editor-loading" role="status">
            <span className="loading-spinner" aria-hidden="true" />
            {t("loadingDocument")}
          </div>
        )}
      </div>
    );
  }

  if (openDoc) {
    return (
      <div className={shellClass}>
        {topbar}
        <EditorWorkspace
          client={openDoc.client}
          connect={openDoc.connect}
          mode={shell}
          t={t}
          locale={locale}
          title={openDoc.title}
          username={mode.user.username}
          onClose={() => setOpenDoc(null)}
          onSave={openDoc.save}
        />
      </div>
    );
  }

  return (
    <div className={shellClass}>
      <a className="tfo-skip-link" href="#tfo-hub-content">
        {t("skipToContent")}
      </a>
      {topbar}
      {mode.kind === "host" ? (
        <HostHub
          t={t}
          csrf={mode.csrf}
          shell={shell}
          onOpen={(state) => setOpenDoc(state)}
          onError={setError}
          error={error}
        />
      ) : (
        <ServerHub
          t={t}
          csrf={mode.csrf}
          shell={shell}
          onOpen={(state) => setOpenDoc(state)}
          onError={setError}
          error={error}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Authentication panel (server mode only)                             */
/* ------------------------------------------------------------------ */
function AuthPanel({
  t,
  locale,
  setLocale,
  error,
  onAuthed
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  locale: Locale;
  setLocale: (l: Locale) => void;
  error: string;
  onAuthed: (user: PublicUser, csrf: string) => void;
}) {
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setLocalError("");
    try {
      const body = tab === "login" ? { username, password } : { username, password, displayName: displayName || undefined };
      const res = await jsonFetch<{ user: PublicUser; csrfToken: string }>(`/api/auth/${tab}`, { method: "POST", body: JSON.stringify(body) });
      onAuthed(res.user, res.csrfToken);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const features = [t("featureFree"), t("featureOffline"), t("featureCollab"), t("featureAi")];

  return (
    <>
      <a className="tfo-skip-link" href="#tfo-auth-main">
        {t("skipToContent")}
      </a>
      <main className="auth-page">
      <section className="auth-hero" aria-label={t("appName")}>
        <div className="auth-hero-top">
          <span className="auth-hero-logo" aria-hidden="true">
            <IconLogo size={34} />
          </span>
          <span className="auth-hero-name">{t("appName")}</span>
        </div>
        <h1>{t("tagline")}</h1>
        <p className="auth-hero-sub">{t("authHeroSubtitle")}</p>
        <ul className="auth-feature-list">
          {features.map((f) => (
            <li key={f}>
              <span className="auth-check" aria-hidden="true">
                <IconCheck size={14} />
              </span>
              {f}
            </li>
          ))}
        </ul>
        <div className="auth-hero-art" aria-hidden="true">
          <div className="art-sheet art-sheet-a">
            <div className="art-line art-line-title" />
            <div className="art-line" />
            <div className="art-line short" />
            <div className="art-line" />
            <div className="art-line mid" />
          </div>
          <div className="art-sheet art-sheet-b">
            <div className="art-line art-line-title" />
            <div className="art-line" />
            <div className="art-line short" />
          </div>
          <div className="art-badge">
            <IconCheck size={16} />
          </div>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card" id="tfo-auth-main" tabIndex={-1}>
          <div className="auth-card-head">
            <div>
              <h2 id="tfo-auth-title">{tab === "login" ? t("welcomeBack") : t("createAccount")}</h2>
              <p className="tfo-muted">{tab === "login" ? t("signInSubtitle") : t("registerSubtitle")}</p>
            </div>
            <label className="locale-control topbar-button compact" title={t("language")}>
              <IconGlobe size={15} />
              <select
                className="locale-select"
                value={locale}
                onChange={(e) => setLocale(e.target.value as Locale)}
                aria-label={t("language")}
              >
                {LOCALE_OPTIONS.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.nativeName}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="tfo-auth-tabs" role="group" aria-label={t("authMode")}>
            <button type="button" aria-pressed={tab === "login"} onClick={() => { setTab("login"); setLocalError(""); }}>
              {t("signIn")}
            </button>
            <button type="button" aria-pressed={tab === "register"} onClick={() => { setTab("register"); setLocalError(""); }}>
              {t("register")}
            </button>
          </div>
          <form onSubmit={submit} className="auth-form" aria-labelledby="tfo-auth-title">
            <label>
              {t("username")}
              <input autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} placeholder={t("username")} />
            </label>
            {tab === "register" && (
              <label>
                {t("displayName")}
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t("displayName")} />
              </label>
            )}
            <label>
              {t("password")}
              <input
                type="password"
                autoComplete={tab === "login" ? "current-password" : "new-password"}
                required
                minLength={tab === "register" ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("password")}
              />
            </label>
            {tab === "register" && <p className="auth-hint">{t("firstUserAdminHint")}</p>}
            {(localError || error) && (
              <p className="tfo-error auth-error" role="alert">
                {localError || error}
              </p>
            )}
            <button type="submit" className="primary auth-submit" disabled={busy} aria-busy={busy}>
              {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
              {busy ? "…" : tab === "login" ? t("signIn") : t("createAccount")}
            </button>
            <a href="/api/auth/oidc/start" className="auth-oidc-link">
              <IconGlobe size={14} /> Continue with OIDC
            </a>
          </form>
        </div>
      </section>
      </main>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Shared hub components                                               */
/* ------------------------------------------------------------------ */
function HubSidebar({
  t,
  filter,
  onFilter,
  storageLabel,
  count
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  filter: HubFilter;
  onFilter: (f: "all" | DocKind) => void;
  storageLabel: string;
  count: number;
}) {
  const items: { id: "all" | DocKind; label: string; icon: React.ReactNode }[] = [
    { id: "all", label: t("allFiles"), icon: <IconFolder size={18} /> },
    { id: "writer", label: t("writer"), icon: <IconWriter size={18} /> },
    { id: "calc", label: t("calc"), icon: <IconCalc size={18} /> },
    { id: "impress", label: t("impress"), icon: <IconImpress size={18} /> },
    { id: "pdf", label: t("pdf"), icon: <IconPdf size={18} /> }
  ];
  return (
    <aside className="hub-sidebar" aria-label={t("files")}>
      <nav className="hub-nav" aria-label={t("allFiles")}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`hub-nav-item${filter === item.id ? " is-active" : ""}`}
            aria-current={filter === item.id ? "page" : undefined}
            onClick={() => onFilter(item.id)}
          >
            <span className="hub-nav-icon">{item.icon}</span>
            <span>{item.label}</span>
            {item.id === "all" && <span className="hub-nav-count">{count}</span>}
          </button>
        ))}
      </nav>
      <div className="hub-sidebar-foot">
        <div className="storage-card">
          <span className="storage-icon" aria-hidden="true">
            <IconFolder size={18} />
          </span>
          <div>
            <strong>{storageLabel}</strong>
            <span>{count} {t("files")}</span>
          </div>
        </div>
      </div>
    </aside>
  );
}

function TemplateGallery({
  t,
  onCreate,
  disabled
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  onCreate: (kind: DocKind) => void;
  disabled?: boolean;
}) {
  const templates: { kind: DocKind; key: string }[] = [
    { kind: "writer", key: "blankWriter" },
    { kind: "calc", key: "blankCalc" },
    { kind: "impress", key: "blankImpress" },
    { kind: "pdf", key: "blankPdf" }
  ];
  return (
    <section className="template-section" aria-label={t("newFromTemplate")}>
      <div className="section-head">
        <h2>{t("newFromTemplate")}</h2>
      </div>
      <div className="template-row">
        {templates.map((tpl) => (
          <button key={tpl.kind} type="button" className="template-card" onClick={() => onCreate(tpl.kind)} disabled={disabled}>
            <span className={`template-icon kind-${tpl.kind}`}>
              <KindIcon kind={tpl.kind} size={26} />
            </span>
            <span className="template-label">{t(tpl.key)}</span>
            <span className="template-plus" aria-hidden="true">
              <IconPlus size={18} />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function DocKindBadge({ kind, t }: { kind: DocKind; t: (k: string) => string }) {
  return (
    <span className={`doc-kind-badge kind-${kind}`}>
      <KindIcon kind={kind} size={15} />
      {t(kind)}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Server document hub                                                 */
/* ------------------------------------------------------------------ */
function ServerHub({
  t,
  csrf,
  shell,
  onOpen,
  onError,
  error
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  csrf: string;
  shell: "desktop" | "mobile";
  onOpen: (s: OpenState) => void;
  onError: (s: string) => void;
  error: string;
}) {
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<DocKind>("writer");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<HubFilter>("all");
  const [query, setQuery] = useState("");
  const [shareDoc, setShareDoc] = useState<string | null>(null);
  const [shareName, setShareName] = useState("");
  const [sharePerm, setSharePerm] = useState("viewer");
  const [shareMsg, setShareMsg] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const shareDialogRef = useRef<HTMLFormElement | null>(null);
  const shareNameRef = useRef<HTMLInputElement | null>(null);

  useFocusTrap(Boolean(shareDoc), shareDialogRef, {
    initialFocus: shareNameRef,
    onEscape: () => setShareDoc(null)
  });

  const refresh = useCallback(async () => {
    try {
      const res = await jsonFetch<{ docs: DocSummary[] }>("/api/docs");
      setDocs(res.docs);
    } catch (err) {
      onError((err as Error).message);
    }
  }, [onError]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const createDocument = async (docKind: DocKind, docTitle?: string) => {
    setBusy(true);
    onError("");
    try {
      const res = await jsonFetch<{ doc: DocSummary }>("/api/docs", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ title: (docTitle ?? title).trim() || defaultDocTitle(docKind, t), kind: docKind })
      });
      setTitle("");
      await refresh();
      await openDoc(res.doc);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    await createDocument(kind);
  };

  const openDoc = async (doc: DocSummary) => {
    onError("");
    try {
      const ticket = await jsonFetch<{ ticket: string }>(`/api/docs/${encodeURIComponent(doc.id)}/view-ticket`, {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: "{}"
      });
      const client = new ViewApiClient();
      const connect = () => client.connect({ baseUrl: baseUrl(), ticket: ticket.ticket, docId: doc.id });
      onOpen({ client, connect, docId: doc.id, title: doc.title });
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const remove = async (doc: DocSummary) => {
    if (!window.confirm(`Delete "${doc.title}"?`)) return;
    try {
      await jsonFetch(`/api/docs/${encodeURIComponent(doc.id)}`, { method: "DELETE", headers: { "x-csrf-token": csrf } });
      await refresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const exportDoc = async (doc: DocSummary, format = "txt") => {
    try {
      const res = await fetch(`/api/docs/${encodeURIComponent(doc.id)}/export?format=${encodeURIComponent(format)}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
      const filename = match ? decodeURIComponent(match[1]!) : `${doc.title}.${format}`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const importFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    onError("");
    try {
      const res = await jsonFetch<{ doc: DocSummary }>(`/api/docs/import?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "x-csrf-token": csrf, "content-type": file.type || "application/octet-stream" },
        body: await file.arrayBuffer()
      });
      await refresh();
      await openDoc(res.doc);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareDoc) return;
    setShareMsg("");
    try {
      await jsonFetch(`/api/docs/${encodeURIComponent(shareDoc)}/share`, {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ username: shareName, permission: sharePerm })
      });
      setShareMsg(t("sharedFiles"));
      setShareName("");
      await refresh();
    } catch (err) {
      setShareMsg((err as Error).message);
    }
  };

  const visibleDocs = useMemo(
    () =>
      docs.filter((d) => {
        if (filter !== "all" && d.kind !== filter) return false;
        const q = query.trim().toLowerCase();
        if (!q) return true;
        return d.title.toLowerCase().includes(q);
      }),
    [docs, filter, query]
  );

  return (
    <div className="hub-layout">
      <HubSidebar t={t} filter={filter} onFilter={setFilter} storageLabel={t("storageServer")} count={docs.length} />
      <main className="hub-main" id="tfo-hub-content" tabIndex={-1} aria-label={t("files")}>
        <header className="hub-header">
          <div>
            <h1>{t("files")}</h1>
            <p className="tfo-muted hub-subtitle">{t("storageServer")} · {docs.length} {t("recent")}</p>
          </div>
          <div className="hub-header-actions">
            <div className="hub-search">
              <IconSearch size={16} />
              <input aria-label={t("searchFiles")} placeholder={t("searchFiles")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <input
              ref={fileInputRef}
              type="file"
              style={{ display: "none" }}
              accept=".docx,.xlsx,.pptx,.odt,.ods,.odp,.txt,.md,.csv,.html,.htm"
              onChange={(e) => void importFile(e)}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button type="button" className="small" onClick={() => fileInputRef.current?.click()} disabled={busy}>
              <IconUpload size={16} /> {t("importFile")}
            </button>
            <button type="button" className="icon" onClick={() => void refresh()} aria-label={t("refresh")} title={t("refresh")}>
              <IconRefresh size={17} />
            </button>
          </div>
        </header>
        {error && (
          <p className="tfo-banner tfo-error" role="alert">
            {error}
          </p>
        )}
        <TemplateGallery t={t} onCreate={(k) => void createDocument(k, "")} disabled={busy} />
        <form className="quick-create" onSubmit={create}>
          <span className="quick-create-icon" aria-hidden="true">
            <IconPlus size={17} />
          </span>
          <input aria-label={t("titleLabel")} placeholder={t("newDocument")} value={title} onChange={(e) => setTitle(e.target.value)} />
          <select aria-label={t("kindLabel")} value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
            <option value="writer">{t("writer")}</option>
            <option value="calc">{t("calc")}</option>
            <option value="impress">{t("impress")}</option>
            <option value="pdf">{t("pdf")}</option>
          </select>
          <button type="submit" className="primary" disabled={busy}>
            {t("createNew")}
          </button>
        </form>
        <section aria-label={t("recentDocuments")}>
          <div className="section-head">
            <h2>{t("recentDocuments")}</h2>
            <span className="section-count">{visibleDocs.length}</span>
          </div>
          {visibleDocs.length === 0 ? (
            <div className="hub-empty">
              <span className="hub-empty-icon" aria-hidden="true">
                <IconFolder size={34} />
              </span>
              <p>{docs.length === 0 ? t("noDocuments") : t("noCommands")}</p>
            </div>
          ) : (
            <ul className="doc-list">
              {visibleDocs.map((d) => (
                <li key={d.id} className="doc-card tfo-card is-clickable">
                  <button
                    type="button"
                    className="doc-card-open"
                    onClick={() => void openDoc(d)}
                    aria-label={`${t("open")} ${d.title}`}
                  />
                  <span className={`doc-card-icon kind-${d.kind}`} aria-hidden="true">
                    <KindIcon kind={d.kind} size={24} />
                  </span>
                  <div className="doc-card-main">
                    <div className="doc-card-title-row">
                      <h3>{d.title}</h3>
                      <DocKindBadge kind={d.kind} t={t} />
                    </div>
                    <p className="doc-card-meta">
                      rev {d.rev} · {new Date(d.updatedAt).toLocaleString()}
                    </p>
                    <div className="doc-card-actions">
                      <button type="button" className="primary small" onClick={() => void openDoc(d)}>
                        {t("open")}
                      </button>
                      <button type="button" className="small" onClick={() => { setShareDoc(d.id); setShareMsg(""); }}>
                        {t("share")}
                      </button>
                      {officeFormatsForKind(d.kind).map((format) => (
                        <button
                          key={format}
                          type="button"
                          className="small"
                          title={t("exportOfficeFormat", { format: format.toUpperCase() })}
                          aria-label={t("exportOfficeFormat", { format: format.toUpperCase() })}
                          onClick={() => void exportDoc(d, format)}
                        >
                          {format.toUpperCase()}
                        </button>
                      ))}
                      <button type="button" className="small" title={t("exportTxt")} aria-label={t("exportTxt")} onClick={() => void exportDoc(d, "txt")}>
                        TXT
                      </button>
                      <button type="button" className="small danger" onClick={() => void remove(d)}>
                        <IconTrash size={14} /> {t("delete")}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {shell === "mobile" && <p className="tfo-muted mobile-note">Mobile shell · shared core</p>}

        {shareDoc && (
          <div className="tfo-dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setShareDoc(null); }}>
            <form
              className="tfo-dialog tfo-card"
              onSubmit={share}
              role="dialog"
              aria-modal="true"
              aria-labelledby="tfo-share-title"
              ref={shareDialogRef}
              tabIndex={-1}
            >
              <div className="dialog-head">
                <h2 id="tfo-share-title">{t("share")}</h2>
                <button type="button" className="icon subtle" onClick={() => setShareDoc(null)} aria-label={t("close")}>
                  <IconClose size={17} />
                </button>
              </div>
              <label>
                {t("username")}
                <input ref={shareNameRef} value={shareName} onChange={(e) => setShareName(e.target.value)} required />
              </label>
              <label>
                {t("permission")}
                <select value={sharePerm} onChange={(e) => setSharePerm(e.target.value)}>
                  <option value="viewer">{t("roleViewer")}</option>
                  <option value="editor">{t("roleEditor")}</option>
                </select>
              </label>
              {shareMsg && <p role="status">{shareMsg}</p>}
              <div className="tfo-dialog-actions">
                <button type="button" onClick={() => setShareDoc(null)}>
                  {t("close")}
                </button>
                <button type="submit" className="primary">
                  {t("share")}
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Local Host file hub                                                 */
/* ------------------------------------------------------------------ */
interface LocalFile {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  kind: DocKind;
}

function HostHub({
  t,
  csrf,
  shell,
  onOpen,
  onError,
  error
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  csrf: string;
  shell: "desktop" | "mobile";
  onOpen: (s: OpenState) => void;
  onError: (s: string) => void;
  error: string;
}) {
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<DocKind>("writer");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<HubFilter>("all");
  const [query, setQuery] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await jsonFetch<{ files: LocalFile[] }>("/host/files");
      setFiles(res.files);
    } catch (err) {
      onError((err as Error).message);
    }
  }, [onError]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openTicket = async (payload: { docId: string; title: string; ticket: string }) => {
    const client = new ViewApiClient();
    const connect = () => client.connect({ baseUrl: baseUrl(), ticket: payload.ticket, docId: payload.docId });
    onOpen({
      client,
      connect,
      docId: payload.docId,
      title: payload.title,
      save: () => jsonFetch("/host/files/save", { method: "POST", headers: { "x-csrf-token": csrf }, body: JSON.stringify({ docId: payload.docId }) })
    });
  };

  const createDocument = async (docKind: DocKind, docTitle?: string) => {
    setBusy(true);
    onError("");
    try {
      const name = (docTitle ?? title).trim() || defaultDocTitle(docKind, t);
      const res = await jsonFetch<{ docId: string; title: string; ticket: string }>("/host/files/create", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ title: name, kind: docKind })
      });
      setTitle("");
      await refresh();
      await openTicket(res);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    await createDocument(kind);
  };

  const openFile = async (file: LocalFile) => {
    onError("");
    try {
      const res = await jsonFetch<{ docId: string; title: string; ticket: string }>("/host/files/open", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ path: file.path, kind: file.kind })
      });
      await openTicket(res);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const removeFile = async (file: LocalFile) => {
    if (!window.confirm(`Delete "${file.name}"?`)) return;
    try {
      await jsonFetch("/host/files/delete", { method: "POST", headers: { "x-csrf-token": csrf }, body: JSON.stringify({ path: file.path }) });
      await refresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const importFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    onError("");
    try {
      const res = await jsonFetch<{ docId: string; title: string; ticket: string }>(`/host/files/import?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "x-csrf-token": csrf, "content-type": file.type || "application/octet-stream" },
        body: await file.arrayBuffer()
      });
      await refresh();
      await openTicket(res);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const visibleFiles = useMemo(
    () =>
      files.filter((f) => {
        if (filter !== "all" && f.kind !== filter) return false;
        const q = query.trim().toLowerCase();
        return !q || f.name.toLowerCase().includes(q);
      }),
    [files, filter, query]
  );

  return (
    <div className="hub-layout">
      <HubSidebar t={t} filter={filter} onFilter={setFilter} storageLabel={t("storageLocal")} count={files.length} />
      <main className="hub-main" id="tfo-hub-content" tabIndex={-1} aria-label={t("localFiles")}>
        <header className="hub-header">
          <div>
            <h1>{t("localFiles")}</h1>
            <p className="tfo-muted hub-subtitle">
              {t("storageLocal")} · <span className="tfo-badge offline-badge">{t("offline")}</span>
            </p>
          </div>
          <div className="hub-header-actions">
            <div className="hub-search">
              <IconSearch size={16} />
              <input aria-label={t("searchFiles")} placeholder={t("searchFiles")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <input
              ref={fileInputRef}
              type="file"
              style={{ display: "none" }}
              accept=".docx,.xlsx,.pptx,.odt,.ods,.odp,.txt,.md,.csv,.html,.htm"
              onChange={(e) => void importFile(e)}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button type="button" className="small" onClick={() => fileInputRef.current?.click()} disabled={busy}>
              <IconUpload size={16} /> {t("importFile")}
            </button>
            <button type="button" className="icon" onClick={() => void refresh()} aria-label={t("refresh")} title={t("refresh")}>
              <IconRefresh size={17} />
            </button>
          </div>
        </header>
        {error && (
          <p className="tfo-banner tfo-error" role="alert">
            {error}
          </p>
        )}
        <TemplateGallery t={t} onCreate={(k) => void createDocument(k, "")} disabled={busy} />
        <form className="quick-create" onSubmit={create}>
          <span className="quick-create-icon" aria-hidden="true">
            <IconPlus size={17} />
          </span>
          <input aria-label={t("titleLabel")} placeholder={t("newDocument")} value={title} onChange={(e) => setTitle(e.target.value)} />
          <select aria-label={t("kindLabel")} value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
            <option value="writer">{t("writer")}</option>
            <option value="calc">{t("calc")}</option>
            <option value="impress">{t("impress")}</option>
            <option value="pdf">{t("pdf")}</option>
          </select>
          <button type="submit" className="primary" disabled={busy}>
            {t("createNew")}
          </button>
        </form>
        <section aria-label={t("recentDocuments")}>
          <div className="section-head">
            <h2>{t("recentDocuments")}</h2>
            <span className="section-count">{visibleFiles.length}</span>
          </div>
          {visibleFiles.length === 0 ? (
            <div className="hub-empty">
              <span className="hub-empty-icon" aria-hidden="true">
                <IconFolder size={34} />
              </span>
              <p>{files.length === 0 ? t("noDocuments") : t("noCommands")}</p>
            </div>
          ) : (
            <ul className="doc-list">
              {visibleFiles.map((f) => (
                <li key={f.path} className="doc-card tfo-card is-clickable">
                  <button
                    type="button"
                    className="doc-card-open"
                    onClick={() => void openFile(f)}
                    aria-label={`${t("open")} ${f.name}`}
                  />
                  <span className={`doc-card-icon kind-${f.kind}`} aria-hidden="true">
                    <KindIcon kind={f.kind} size={24} />
                  </span>
                  <div className="doc-card-main">
                    <div className="doc-card-title-row">
                      <h3>{f.name}</h3>
                      <DocKindBadge kind={f.kind} t={t} />
                    </div>
                    <p className="doc-card-meta">
                      {Math.round(f.size / 102.4) / 10} KB · {new Date(f.mtimeMs).toLocaleString()}
                    </p>
                    <div className="doc-card-actions">
                      <button type="button" className="primary small" onClick={() => void openFile(f)}>
                        {t("open")}
                      </button>
                      <button type="button" className="small danger" onClick={() => void removeFile(f)}>
                        <IconTrash size={14} /> {t("delete")}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {shell === "mobile" && <p className="tfo-muted mobile-note">Mobile shell · local engine via host gateway</p>}
      </main>
    </div>
  );
}

/* unused icon references kept for future hub features */
void IconDownload;
