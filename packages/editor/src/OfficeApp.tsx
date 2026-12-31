/**
 * Shared office application shell logic for desktop and mobile UIs.
 * Talks only to the direct server API, host gateway API, or embedded Bearer API.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ViewApiClient, type DocKind } from "@tfo/core";
import { EditorWorkspace } from "./EditorWorkspace.tsx";
import { useT, useTheme } from "./hooks.ts";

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

export interface OfficeAppProps {
  shell: "desktop" | "mobile";
}

export function OfficeApp({ shell }: OfficeAppProps) {
  const { t, locale, setLocale } = useT();
  const { theme, setTheme } = useTheme();
  const [mode, setMode] = useState<Mode>({ kind: "loading" });
  const [openDoc, setOpenDoc] = useState<OpenState | null>(null);
  const [error, setError] = useState("");
  // Embedded ticket comes from the URL fragment and is exchanged once for a memory-only bearer.
  const embedTicketRef = useRef<string | null>(null);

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
        <main className="tfo-hub">
          <p role="status">Loading TheFreeOffice…</p>
        </main>
      </div>
    );
  }
  if (mode.kind === "unsupported") {
    return (
      <div className={shellClass}>
        <main className="tfo-hub">
          <p role="alert" className="tfo-error">
            {t("unsupportedBrowser")}
          </p>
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

  const topbar = (
    <header className="tfo-topbar">
      <div className="tfo-brand">
        <span className="tfo-brand-mark" aria-hidden="true" />
        {t("appName")}
        {mode.kind === "host" && <span className="tfo-badge">{t("offline")}</span>}
      </div>
      <span className="tfo-muted">{mode.user.displayName || mode.user.username}</span>
      <div className="tfo-topbar-spacer" />
      <select className="tfo-theme-select" aria-label={t("theme")} value={theme} onChange={(e) => setTheme(e.target.value as typeof theme)}>
        <option value="system">{t("system")}</option>
        <option value="light">{t("light")}</option>
        <option value="dark">{t("dark")}</option>
      </select>
      <button type="button" onClick={() => setLocale(locale === "zh-CN" ? "en" : "zh-CN")} aria-label="Language">
        {locale === "zh-CN" ? "EN" : "中文"}
      </button>
      {mode.kind !== "embed" && (
        <button type="button" onClick={logout}>
          {t("logout")}
        </button>
      )}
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
          />
        ) : (
          <div className="tfo-editor-loading" role="status">
            {t("reconnecting")}…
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
          onClose={() => setOpenDoc(null)}
          onSave={openDoc.save}
        />
      </div>
    );
  }

  return (
    <div className={shellClass}>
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
  locale: string;
  setLocale: (l: "zh-CN" | "en") => void;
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

  return (
    <main className="tfo-auth tfo-card">
      <div className="tfo-brand">
        <span className="tfo-brand-mark" aria-hidden="true" />
        <div>
          <h1>{t("appName")}</h1>
          <p className="tfo-muted" style={{ margin: 0 }}>
            {t("tagline")}
          </p>
        </div>
        <div style={{ flex: 1 }} />
        <button type="button" onClick={() => setLocale(locale === "zh-CN" ? "en" : "zh-CN")}>
          {locale === "zh-CN" ? "EN" : "中文"}
        </button>
      </div>
      <div className="tfo-auth-tabs" role="group" aria-label="Authentication mode">
        <button type="button" aria-pressed={tab === "login"} onClick={() => setTab("login")}>
          {t("signIn")}
        </button>
        <button type="button" aria-pressed={tab === "register"} onClick={() => setTab("register")}>
          {t("register")}
        </button>
      </div>
      <form onSubmit={submit}>
        <label>
          {t("username")}
          <input autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        {tab === "register" && (
          <label>
            {t("displayName")}
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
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
          />
        </label>
        {(localError || error) && (
          <p className="tfo-error" role="alert">
            {localError || error}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "…" : tab === "login" ? t("signIn") : t("register")}
        </button>
        <a href="/api/auth/oidc/start" className="tfo-muted" style={{ fontSize: "var(--tfo-font-size-sm)" }}>
          OIDC
        </a>
      </form>
    </main>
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
  const [shareDoc, setShareDoc] = useState<string | null>(null);
  const [shareName, setShareName] = useState("");
  const [sharePerm, setSharePerm] = useState("viewer");
  const [shareMsg, setShareMsg] = useState("");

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

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    onError("");
    try {
      const res = await jsonFetch<{ doc: DocSummary }>("/api/docs", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ title: title || "Untitled", kind })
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
      setShareMsg("Shared");
      setShareName("");
      await refresh();
    } catch (err) {
      setShareMsg((err as Error).message);
    }
  };

  return (
    <main className="tfo-hub">
      <div className="tfo-hub-head">
        <h1>{t("files")}</h1>
        <div style={{ flex: 1 }} />
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </div>
      {error && (
        <p className="tfo-error" role="alert">
          {error}
        </p>
      )}
      <form className="tfo-file-row" onSubmit={create}>
        <input aria-label="Title" placeholder={t("newDocument")} value={title} onChange={(e) => setTitle(e.target.value)} />
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
          <option value="writer">{t("writer")}</option>
          <option value="calc">{t("calc")}</option>
          <option value="impress">{t("impress")}</option>
          <option value="pdf">{t("pdf")}</option>
        </select>
        <button type="submit" className="primary" disabled={busy}>
          {t("newDocument")}
        </button>
      </form>
      {docs.length === 0 ? (
        <p className="tfo-muted">{t("selectDocument")}</p>
      ) : (
        <ul className="tfo-doc-grid">
          {docs.map((d) => (
            <li key={d.id}>
              <div className="tfo-doc-card tfo-card">
                <h3>{d.title}</h3>
                <p>
                  {t(d.kind)} · rev {d.rev} · {new Date(d.updatedAt).toLocaleString()}
                </p>
                <div style={{ display: "flex", gap: "var(--tfo-space-2)", flexWrap: "wrap" }}>
                  <button type="button" className="primary" onClick={() => openDoc(d)}>
                    {t("open")}
                  </button>
                  <button type="button" onClick={() => { setShareDoc(d.id); setShareMsg(""); }}>
                    {t("share")}
                  </button>
                  <a href={`/api/docs/${encodeURIComponent(d.id)}/export?format=txt`} onClick={(e) => e.preventDefault()}>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await fetch(`/api/docs/${encodeURIComponent(d.id)}/export?format=txt`, { credentials: "same-origin" });
                        const blob = await res.blob();
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = `${d.title}.txt`;
                        a.click();
                        URL.revokeObjectURL(a.href);
                      }}
                    >
                      Export
                    </button>
                  </a>
                  <button type="button" className="danger" onClick={() => remove(d)}>
                    Delete
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {shareDoc && (
        <form className="tfo-dialog tfo-card" onSubmit={share} aria-label={t("share")}>
          <h2>{t("share")}</h2>
          <label>
            Username
            <input value={shareName} onChange={(e) => setShareName(e.target.value)} required />
          </label>
          <label>
            Permission
            <select value={sharePerm} onChange={(e) => setSharePerm(e.target.value)}>
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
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
      )}
      {shell === "mobile" && <p className="tfo-muted">Mobile shell · shared core</p>}
    </main>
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

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    onError("");
    try {
      const name = title.trim() || "Untitled";
      const res = await jsonFetch<{ docId: string; title: string; ticket: string }>("/host/files/create", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: JSON.stringify({ title: name, kind })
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

  return (
    <main className="tfo-hub">
      <div className="tfo-hub-head">
        <h1>{t("localFiles")}</h1>
        <span className="tfo-badge">{t("offline")}</span>
        <div style={{ flex: 1 }} />
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </div>
      {error && (
        <p className="tfo-error" role="alert">
          {error}
        </p>
      )}
      <form className="tfo-file-row" onSubmit={create}>
        <input aria-label="Title" placeholder={t("newDocument")} value={title} onChange={(e) => setTitle(e.target.value)} />
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
          <option value="writer">{t("writer")}</option>
          <option value="calc">{t("calc")}</option>
          <option value="impress">{t("impress")}</option>
          <option value="pdf">{t("pdf")}</option>
        </select>
        <button type="submit" className="primary" disabled={busy}>
          {t("newDocument")}
        </button>
      </form>
      {files.length === 0 ? (
        <p className="tfo-muted">{t("selectDocument")}</p>
      ) : (
        <ul className="tfo-file-list">
          {files.map((f) => (
            <li key={f.path} className="tfo-file-row">
              <span className="tfo-file-name">{f.name}</span>
              <span className="tfo-muted">
                {t(f.kind)} · {Math.round(f.size / 102.4) / 10} KB
              </span>
              <button type="button" className="primary" onClick={() => openFile(f)}>
                {t("open")}
              </button>
              <button type="button" className="danger" onClick={() => removeFile(f)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {shell === "mobile" && <p className="tfo-muted">Mobile shell · local engine via host gateway</p>}
    </main>
  );
}
