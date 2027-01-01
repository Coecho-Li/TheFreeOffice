/**
 * Shared office application shell logic for desktop and mobile UIs.
 * Talks only to the direct server API, host gateway API, or embedded Bearer API.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LOCALE_OPTIONS, officeFormatsForKind, ViewApiClient, type DocKind, type Locale } from "@tfo/core";
import { EditorWorkspace } from "./EditorWorkspace.tsx";
import {
  apiErrorMessage,
  b64urlToBuf,
  bufToB64url,
  formatDateTime,
  isPasskeyCancellation,
  jsonFetch,
  passkeyLoginSupported,
  retryAfterSeconds,
  type AuthConfig,
  type PublicUser,
  type Translate
} from "./account.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { useFocusTrap } from "./focus.ts";
import { useCountdown, useT, useTheme } from "./hooks.ts";
import { useDetectedShell, type ShellPreference } from "./shell.ts";
import { UserAvatar } from "./UserAvatar.tsx";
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
  IconMore,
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

interface MenuAction {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

function MenuButton({
  label,
  buttonClassName,
  buttonTitle,
  buttonAriaLabel,
  buttonContent,
  actions,
  anchorClassName
}: {
  label: string;
  buttonClassName: string;
  buttonTitle?: string;
  buttonAriaLabel?: string;
  buttonContent: ReactNode;
  actions: MenuAction[];
  anchorClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (anchorRef.current && event.target instanceof Node && anchorRef.current.contains(event.target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, closeAndFocusTrigger]);

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [open]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    if (items.length === 0) return;
    event.preventDefault();
    const active = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? (active + 1 + items.length) % items.length
            : (active - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={anchorRef} className={`tfo-menu-anchor${anchorClassName ? ` ${anchorClassName}` : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className={buttonClassName}
        title={buttonTitle}
        aria-label={buttonAriaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {buttonContent}
      </button>
      {open && (
        <div
          ref={menuRef}
          className="tfo-menu-popover"
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={handleMenuKeyDown}
        >
          {actions.map((action) => (
            <Fragment key={action.id}>
              {action.separatorBefore && <div className="tfo-menu-divider" role="separator" />}
              <button
                type="button"
                role="menuitem"
                className={`tfo-menu-item${action.danger ? " danger-text" : ""}`}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus({ preventScroll: true });
                  action.onSelect();
                }}
              >
                {action.icon && (
                  <span className="tfo-menu-icon" aria-hidden="true">
                    {action.icon}
                  </span>
                )}
                <span className="tfo-menu-label">{action.label}</span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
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
  const [authNotice, setAuthNotice] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  // Embedded ticket comes from the URL fragment and is exchanged once for a memory-only bearer.
  const embedTicketRef = useRef<string | null>(null);
  const csrfRef = useRef("");
  csrfRef.current = mode.kind === "server" || mode.kind === "host" ? mode.csrf : "";
  const tRef = useRef(t);
  tRef.current = t;

  // Keep the shell sized to the visual viewport (mobile soft keyboard / dynamic toolbars).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const root = document.documentElement;
    const vv = window.visualViewport;
    const update = () => {
      const height = vv ? vv.height : window.innerHeight;
      const top = vv ? vv.offsetTop : 0;
      // Floor avoids rounding a fractional visual viewport up past the root height,
      // which would briefly show a viewport scrollbar and narrow every top bar.
      const nextVvh = `${Math.max(0, Math.floor(height))}px`;
      const nextInset = `${Math.round(Math.max(0, window.innerHeight - height - top))}px`;
      if (root.style.getPropertyValue("--tfo-vvh") !== nextVvh) root.style.setProperty("--tfo-vvh", nextVvh);
      if (root.style.getPropertyValue("--tfo-keyboard-inset") !== nextInset) {
        root.style.setProperty("--tfo-keyboard-inset", nextInset);
      }
    };
    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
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
    vv?.addEventListener("resize", scheduleUpdate);
    vv?.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("orientationchange", scheduleUpdate);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      vv?.removeEventListener("resize", scheduleUpdate);
      vv?.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("orientationchange", scheduleUpdate);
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
        setError(apiErrorMessage(err, tRef.current));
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
        const ticketProvider = async () => {
          const fresh = await jsonFetch<{ ticket: string }>("/api/embed/ws-ticket", {
            method: "POST",
            headers: { authorization: `Bearer ${mode.bearer}`, "content-type": "application/json" },
            body: "{}"
          });
          return { ticket: fresh.ticket, docId: mode.docId };
        };
        const client = new ViewApiClient();
        const connect = () => client.connect({ baseUrl: baseUrl(), ticket: ticketRes.ticket, docId: mode.docId, ticketProvider });
        setOpenDoc({ client, connect, docId: docRes.meta.id, title: docRes.meta.title });
      } catch (err) {
        setError(apiErrorMessage(err, tRef.current));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  const logout = async () => {
    setOpenDoc(null);
    setAccountOpen(false);
    try {
      if (mode.kind === "server") await jsonFetch("/api/auth/logout", { method: "POST", headers: { "x-csrf-token": mode.csrf } });
      if (mode.kind === "host") await jsonFetch("/host/logout", { method: "POST", headers: { "x-csrf-token": mode.csrf } });
    } catch {
      /* ignore */
    }
    setAuthNotice("");
    setMode({ kind: "auth" });
  };

  const reloginRequired = () => {
    setAccountOpen(false);
    setOpenDoc(null);
    setAuthNotice(t("authPasswordChangedRelogin"));
    setMode({ kind: "auth" });
  };

  const updateServerUser = (next: PublicUser) => {
    setMode((current) => (current.kind === "server" ? { ...current, user: next } : current));
  };

  const updateServerCsrf = (next: string) => {
    setMode((current) => (current.kind === "server" ? { ...current, csrf: next } : current));
  };

  const shellClass = `tfo-shell tfo-shell-${shell}`;

  if (mode.kind === "loading") {
    return (
      <div className={shellClass}>
        <main className="tfo-hub-loading">
          <span className="loading-spinner" aria-hidden="true" />
          <p role="status">{t("loadingApp")}</p>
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
            <small className="unsupported-details">{t("unsupportedBrowserDetails")}</small>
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
          notice={authNotice}
          onAuthed={(user, csrf) => {
            setAuthNotice("");
            setMode({ kind: "server", user, csrf });
          }}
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
        mode.kind === "server" ? (
          <button
            type="button"
            className="user-chip user-chip-button"
            title={mode.user.displayName || mode.user.username}
            aria-haspopup="dialog"
            aria-expanded={accountOpen}
            onClick={() => setAccountOpen(true)}
          >
            <UserAvatar user={mode.user} alt="" />
            <span className="user-name">{mode.user.displayName || mode.user.username}</span>
            {mode.user.role === "admin" && <span className="role-chip">{t("roleAdmin")}</span>}
          </button>
        ) : (
          <MenuButton
            label={t("accountMenu")}
            anchorClassName="topbar-account-menu"
            buttonClassName="user-chip user-chip-button"
            buttonTitle={mode.user.displayName || mode.user.username}
            buttonAriaLabel={`${mode.user.displayName || mode.user.username} · ${t("accountMenu")}`}
            buttonContent={
              <>
                <UserAvatar user={mode.user} alt="" />
                <span className="user-name">{mode.user.displayName || mode.user.username}</span>
                {mode.user.role === "admin" && <span className="role-chip">{t("roleAdmin")}</span>}
              </>
            }
            actions={[
              {
                id: "logout",
                label: t("logout"),
                icon: <IconUser size={15} />,
                onSelect: () => {
                  void logout();
                }
              }
            ]}
          />
        )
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
          csrfToken={mode.csrf}
          serverToolsAvailable={mode.kind === "server"}
          onOpenAccountSettings={mode.kind === "server" ? () => setAccountOpen(true) : undefined}
          onClose={() => setOpenDoc(null)}
          onSave={openDoc.save}
        />
        {mode.kind === "server" && accountOpen && (
          <AccountPanel
            user={mode.user}
            t={t}
            locale={locale}
            csrf={mode.csrf}
            onClose={() => setAccountOpen(false)}
            onLogout={() => void logout()}
            onUserChange={updateServerUser}
            onCsrfToken={updateServerCsrf}
            onReloginRequired={reloginRequired}
          />
        )}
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
          getCsrf={() => csrfRef.current}
          onOpen={(state) => setOpenDoc(state)}
          onError={setError}
          error={error}
        />
      ) : (
        <ServerHub
          t={t}
          csrf={mode.csrf}
          getCsrf={() => csrfRef.current}
          onOpen={(state) => setOpenDoc(state)}
          onError={setError}
          error={error}
        />
      )}
      {mode.kind === "server" && accountOpen && (
        <AccountPanel
          user={mode.user}
          t={t}
          locale={locale}
          csrf={mode.csrf}
          onClose={() => setAccountOpen(false)}
          onLogout={() => void logout()}
          onUserChange={updateServerUser}
          onCsrfToken={updateServerCsrf}
          onReloginRequired={reloginRequired}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Authentication panel (server mode only)                             */
/* ------------------------------------------------------------------ */
type AuthTab = "login" | "register";
type LoginMethod = "password" | "email" | "passkey";
type TotpVerifyMethod = "code" | "recoveryCode";

interface AuthSuccessResponse {
  user: PublicUser;
  csrfToken: string;
}

interface TotpChallengeResponse {
  totpRequired?: boolean;
  requiresTotp?: boolean;
  challengeId: string;
  expiresAt?: number;
}

type AuthStepResponse = AuthSuccessResponse | TotpChallengeResponse;

interface RegisterResponse {
  user?: PublicUser;
  csrfToken?: string;
  pending?: boolean;
  verificationRequired?: boolean;
  email?: string;
  expiresAt?: number;
}

interface PasskeyLoginOptions {
  challenge: string;
  rpId: string;
  timeout?: number;
  userVerification?: string;
  allowCredentials: { type: string; id: string; transports?: string[] }[];
}

function isTotpChallenge(res: AuthStepResponse): res is TotpChallengeResponse {
  return Boolean((res as TotpChallengeResponse).totpRequired || (res as TotpChallengeResponse).requiresTotp);
}

function AuthPanel({
  t,
  locale,
  setLocale,
  error,
  notice,
  onAuthed
}: {
  t: Translate;
  locale: Locale;
  setLocale: (l: Locale) => void;
  error: string;
  notice?: string;
  onAuthed: (user: PublicUser, csrf: string) => void;
}) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [tab, setTab] = useState<AuthTab>("login");
  const [method, setMethod] = useState<LoginMethod>("password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [passkeyIdentifier, setPasskeyIdentifier] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [pendingExpiresAt, setPendingExpiresAt] = useState<number | undefined>(undefined);
  const [verifyCode, setVerifyCode] = useState("");
  const [totpChallenge, setTotpChallenge] = useState<{ challengeId: string; expiresAt?: number } | null>(null);
  const [totpMethod, setTotpMethod] = useState<TotpVerifyMethod>("code");
  const [totpInput, setTotpInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const [localNotice, setLocalNotice] = useState("");
  const [retryCooldown, setRetryCooldown] = useCountdown();
  const [resendCooldown, setResendCooldown] = useCountdown();
  const tRef = useRef(t);
  tRef.current = t;

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    setConfigError("");
    try {
      const res = await jsonFetch<AuthConfig>("/api/auth/config");
      setConfig(res);
    } catch (err) {
      setConfigError(apiErrorMessage(err, tRef.current));
    } finally {
      setConfigLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!config) return;
    if (!config.registration.enabled && tab === "register") {
      setTab("login");
    }
    const hasPassword = config.methods.password;
    const hasEmail = config.methods.emailCode;
    const hasPasskey = config.methods.passkey;
    setMethod((current) => {
      if (current === "password" && hasPassword) return current;
      if (current === "email" && hasEmail) return current;
      if (current === "passkey" && hasPasskey) return current;
      if (hasPassword) return "password";
      if (hasEmail) return "email";
      if (hasPasskey) return "passkey";
      return current;
    });
  }, [config, tab]);

  const reportError = (err: unknown) => {
    const seconds = retryAfterSeconds(err);
    if (seconds > 0) setRetryCooldown(seconds);
    setLocalError(apiErrorMessage(err, t));
  };

  const handleAuthResponse = (res: AuthStepResponse) => {
    if (isTotpChallenge(res)) {
      setTotpChallenge({ challengeId: res.challengeId, expiresAt: res.expiresAt });
      setTotpInput("");
      setTotpMethod("code");
      setLocalError("");
      setLocalNotice("");
      return;
    }
    if (res.user) onAuthed(res.user, res.csrfToken ?? "");
  };

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || retryCooldown > 0) return;
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      const res = await jsonFetch<AuthStepResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password })
      });
      handleAuthResponse(res);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || retryCooldown > 0) return;
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      const body = {
        username: username.trim(),
        password,
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {})
      };
      const res = await jsonFetch<RegisterResponse>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (res.pending || res.verificationRequired) {
        const target = res.email ?? email.trim();
        setPendingEmail(target);
        setPendingExpiresAt(res.expiresAt);
        setVerifyCode("");
        setLocalNotice("");
        setResendCooldown(30);
        setTab("login");
      } else if (res.user) {
        onAuthed(res.user, res.csrfToken ?? "");
      }
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitRegisterVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || retryCooldown > 0) return;
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      const res = await jsonFetch<AuthSuccessResponse>("/api/auth/register/verify", {
        method: "POST",
        body: JSON.stringify({ email: pendingEmail, code: verifyCode.trim() })
      });
      onAuthed(res.user, res.csrfToken);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const resendRegisterCode = async () => {
    if (busy || resendCooldown > 0 || retryCooldown > 0) return;
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      await jsonFetch("/api/auth/register/resend", {
        method: "POST",
        body: JSON.stringify({ email: pendingEmail })
      });
      setLocalNotice(t("authRegisterCodeResent"));
      setResendCooldown(30);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const requestEmailCode = async () => {
    if (busy || retryCooldown > 0) return;
    const target = email.trim();
    if (!target) {
      setLocalError(t("authErrorEmailInvalid"));
      return;
    }
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      await jsonFetch("/api/auth/email-code/request", {
        method: "POST",
        body: JSON.stringify({ email: target })
      });
      setEmailCodeSent(true);
      setEmailCode("");
      setLocalNotice(t("authEmailCodeSent", { email: target }));
      setResendCooldown(30);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || retryCooldown > 0) return;
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      const res = await jsonFetch<AuthStepResponse>("/api/auth/email-code/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), code: emailCode.trim() })
      });
      handleAuthResponse(res);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpChallenge || busy || retryCooldown > 0) return;
    const value = totpInput.trim();
    if (!value) {
      setLocalError(t("enterCodeRequired"));
      return;
    }
    setBusy(true);
    setLocalError("");
    setLocalNotice("");
    try {
      const payload =
        totpMethod === "code"
          ? { challengeId: totpChallenge.challengeId, code: value }
          : { challengeId: totpChallenge.challengeId, recoveryCode: value };
      const res = await jsonFetch<AuthSuccessResponse>("/api/auth/login/totp", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      onAuthed(res.user, res.csrfToken);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const loginWithPasskey = async () => {
    if (busy || retryCooldown > 0) return;
    setLocalError("");
    setLocalNotice("");
    if (!passkeyLoginSupported()) {
      setLocalError(t("authPasskeyUnsupported"));
      return;
    }
    setBusy(true);
    try {
      const identifier = passkeyIdentifier.trim();
      const body = identifier
        ? identifier.includes("@")
          ? { email: identifier }
          : { username: identifier }
        : {};
      const options = await jsonFetch<PasskeyLoginOptions>("/api/auth/passkey/options", {
        method: "POST",
        body: JSON.stringify(body)
      });
      const publicKey: PublicKeyCredentialRequestOptions = {
        challenge: b64urlToBuf(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        userVerification: (options.userVerification ?? "preferred") as UserVerificationRequirement,
        allowCredentials: options.allowCredentials.map((cred) => ({
          type: "public-key" as const,
          id: b64urlToBuf(cred.id),
          ...(cred.transports && cred.transports.length > 0
            ? { transports: cred.transports as AuthenticatorTransport[] }
            : {})
        }))
      };
      const credential = await navigator.credentials.get({ publicKey });
      if (!credential) {
        setLocalError(t("authErrorPasskeyFailed"));
        return;
      }
      const pk = credential as PublicKeyCredential;
      const response = pk.response as AuthenticatorAssertionResponse;
      const res = await jsonFetch<AuthStepResponse>("/api/auth/passkey/login", {
        method: "POST",
        body: JSON.stringify({
          challenge: options.challenge,
          credentialId: bufToB64url(pk.rawId),
          response: {
            clientDataJSON: bufToB64url(response.clientDataJSON),
            authenticatorData: bufToB64url(response.authenticatorData),
            signature: bufToB64url(response.signature),
            ...(response.userHandle ? { userHandle: bufToB64url(response.userHandle) } : {})
          }
        })
      });
      handleAuthResponse(res);
    } catch (err) {
      if (isPasskeyCancellation(err)) setLocalError(t("passkeyCancelled"));
      else reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const resetToLogin = () => {
    setPendingEmail("");
    setPendingExpiresAt(undefined);
    setVerifyCode("");
    setTotpChallenge(null);
    setTotpInput("");
    setTotpMethod("code");
    setEmailCode("");
    setEmailCodeSent(false);
    setLocalError("");
    setLocalNotice("");
    setRetryCooldown(0);
    setResendCooldown(0);
    setTab("login");
  };

  const features: { label: string; hint?: string }[] = [
    { label: t("featureFree"), hint: "LGPL-3.0-or-later" },
    { label: t("featureOffline") },
    { label: t("featureCollab") },
    { label: t("featureAi") }
  ];
  const showEmailLogin = Boolean(config?.methods.emailCode);
  const emailConfigured = Boolean(config?.emailConfigured);
  const registrationNeedsEmail = Boolean(config?.registration.requireEmailVerification);
  const registrationBlockedByEmail = registrationNeedsEmail && !emailConfigured;
  const methodsAvailable: LoginMethod[] = [];
  if (config?.methods.password) methodsAvailable.push("password");
  if (showEmailLogin) methodsAvailable.push("email");
  if (config?.methods.passkey) methodsAvailable.push("passkey");
  const activeMethod: LoginMethod | null = methodsAvailable.includes(method) ? method : methodsAvailable[0] ?? null;
  const passkeySupported = passkeyLoginSupported();

  const feedback = localError || error ? (
    <p className="tfo-error auth-error" role="alert" aria-live="assertive">
      {localError || error}
      {retryCooldown > 0 && localError ? ` ${t("authRetryIn", { seconds: retryCooldown })}` : ""}
    </p>
  ) : retryCooldown > 0 ? (
    <p className="auth-hint" role="status" aria-live="polite">
      {t("authRetryIn", { seconds: retryCooldown })}
    </p>
  ) : null;
  const noticeEl = (localNotice || notice) && (
    <p className="auth-notice" role="status" aria-live="polite">
      {localNotice || notice}
    </p>
  );

  const methodLabel = (m: LoginMethod) =>
    m === "password" ? t("authMethodPassword") : m === "email" ? t("authMethodEmail") : t("authMethodPasskey");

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
              <li key={f.label}>
                <span className="auth-check" aria-hidden="true">
                  <IconCheck size={14} />
                </span>
                {f.label}
                {f.hint && <small className="auth-feature-hint">{f.hint}</small>}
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
                <h2 id="tfo-auth-title">
                  {totpChallenge
                    ? t("authTotpTitle")
                    : pendingEmail
                      ? t("authVerifyEmailTitle")
                      : tab === "login"
                        ? t("welcomeBack")
                        : t("createAccount")}
                </h2>
                <p className="tfo-muted">
                  {totpChallenge
                    ? t("authTotpSubtitle")
                    : pendingEmail
                      ? t("authVerifyEmailSubtitle")
                      : tab === "login"
                        ? t("signInSubtitle")
                        : t("registerSubtitle")}
                </p>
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

            {configLoading ? (
              <div className="auth-loading" role="status">
                <span className="loading-spinner small" aria-hidden="true" />
                <span>{t("loading")}</span>
              </div>
            ) : configError && !config ? (
              <div className="auth-form">
                <p className="tfo-error auth-error" role="alert">
                  {configError}
                </p>
                <button type="button" className="primary auth-submit" onClick={() => void loadConfig()}>
                  <IconRefresh size={14} /> {t("retry")}
                </button>
              </div>
            ) : config ? (
              totpChallenge ? (
                <form className="auth-form" onSubmit={submitTotp} aria-labelledby="tfo-auth-title">
                  {totpChallenge.expiresAt && (
                    <p className="auth-hint">{t("authCodeExpiresAt", { time: formatDateTime(totpChallenge.expiresAt, locale) })}</p>
                  )}
                  <div className="auth-methods" role="group" aria-label={t("authTotpMethodLabel")}>
                    <button
                      type="button"
                      aria-pressed={totpMethod === "code"}
                      onClick={() => {
                        setTotpMethod("code");
                        setTotpInput("");
                        setLocalError("");
                        setRetryCooldown(0);
                      }}
                    >
                      {t("authTotpMethodCode")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={totpMethod === "recoveryCode"}
                      onClick={() => {
                        setTotpMethod("recoveryCode");
                        setTotpInput("");
                        setLocalError("");
                        setRetryCooldown(0);
                      }}
                    >
                      {t("authTotpMethodRecovery")}
                    </button>
                  </div>
                  <label>
                    {totpMethod === "code" ? t("totpCodeLabel") : t("recoveryCodeLabel")}
                    <input
                      value={totpInput}
                      onChange={(e) => setTotpInput(e.target.value)}
                      inputMode={totpMethod === "code" ? "numeric" : undefined}
                      autoComplete="one-time-code"
                      placeholder={totpMethod === "code" ? t("codePlaceholder") : t("recoveryCodePlaceholder")}
                      required
                    />
                  </label>
                  {noticeEl}
                  {feedback}
                  <button type="submit" className="primary auth-submit" disabled={busy || retryCooldown > 0} aria-busy={busy}>
                    {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {busy ? t("working") : t("authVerify")}
                  </button>
                  <button type="button" className="auth-link-button" onClick={resetToLogin} disabled={busy}>
                    {t("authBackToSignIn")}
                  </button>
                </form>
              ) : pendingEmail ? (
                <form className="auth-form" onSubmit={submitRegisterVerify} aria-labelledby="tfo-auth-title">
                  <p className="auth-hint">{t("authVerifyEmailBody", { email: pendingEmail })}</p>
                  {pendingExpiresAt && (
                    <p className="auth-hint">{t("authCodeExpiresAt", { time: formatDateTime(pendingExpiresAt, locale) })}</p>
                  )}
                  <label>
                    {t("verificationCode")}
                    <input
                      value={verifyCode}
                      onChange={(e) => setVerifyCode(e.target.value)}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder={t("codePlaceholder")}
                      required
                    />
                  </label>
                  {noticeEl}
                  {feedback}
                  <button type="submit" className="primary auth-submit" disabled={busy || retryCooldown > 0} aria-busy={busy}>
                    {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {busy ? t("working") : t("verifyEmail")}
                  </button>
                  <div className="auth-secondary-actions">
                    <button
                      type="button"
                      className="small"
                      onClick={() => void resendRegisterCode()}
                      disabled={busy || resendCooldown > 0 || retryCooldown > 0}
                    >
                      {resendCooldown > 0 ? t("resendIn", { seconds: resendCooldown }) : t("resendCode")}
                    </button>
                    <button type="button" className="small" onClick={resetToLogin} disabled={busy}>
                      {t("authBackToSignIn")}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="tfo-auth-tabs" role="group" aria-label={t("authMode")}>
                    <button
                      type="button"
                      aria-pressed={tab === "login"}
                      onClick={() => {
                        setTab("login");
                        setLocalError("");
                        setLocalNotice("");
                        setRetryCooldown(0);
                      }}
                    >
                      {t("signIn")}
                    </button>
                    {config.registration.enabled && (
                      <button
                        type="button"
                        aria-pressed={tab === "register"}
                        onClick={() => {
                          setTab("register");
                          setLocalError("");
                          setLocalNotice("");
                          setRetryCooldown(0);
                          setResendCooldown(0);
                        }}
                      >
                        {t("register")}
                      </button>
                    )}
                  </div>

                  {tab === "register" && config.registration.enabled ? (
                    <form onSubmit={submitRegister} className="auth-form" aria-labelledby="tfo-auth-title">
                      {!config.emailConfigured && config.registration.requireEmailVerification && (
                        <p className="auth-hint auth-warning">{t("authErrorEmailNotConfigured")}</p>
                      )}
                      <label>
                        {t("username")}
                        <input
                          autoComplete="username"
                          required
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder={t("username")}
                        />
                      </label>
                      <label>
                        {t("displayName")}
                        <input
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder={t("displayName")}
                          autoComplete="name"
                        />
                      </label>
                      {(registrationNeedsEmail || config.emailConfigured) && (
                        <label>
                          {registrationNeedsEmail ? t("email") : t("emailOptional")}
                          <input
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder={t("emailPlaceholder")}
                            autoComplete="email"
                            required={registrationNeedsEmail}
                          />
                        </label>
                      )}
                      <label>
                        {t("password")}
                        <input
                          type="password"
                          autoComplete="new-password"
                          required
                          minLength={8}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={t("password")}
                        />
                      </label>
                      {registrationNeedsEmail && config.emailConfigured && (
                        <p className="auth-hint">{t("authRegisterEmailHint")}</p>
                      )}
                      {!registrationNeedsEmail && <p className="auth-hint">{t("firstUserAdminHint")}</p>}
                      {noticeEl}
                      {feedback}
                      <button
                        type="submit"
                        className="primary auth-submit"
                        disabled={busy || retryCooldown > 0 || registrationBlockedByEmail}
                        aria-busy={busy}
                      >
                        {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                        {busy ? t("working") : t("createAccount")}
                      </button>
                      {config.methods.oidc && (
                        <a href="/api/auth/oidc/start" className="auth-oidc-link">
                          <IconGlobe size={14} /> {t("authContinueOidc")}
                        </a>
                      )}
                    </form>
                  ) : (
                    <>
                      {methodsAvailable.length > 1 && (
                        <div className="auth-methods" role="group" aria-label={t("authMethodLabel")}>
                          {methodsAvailable.map((m) => (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={activeMethod === m}
                              onClick={() => {
                                setMethod(m);
                                setLocalError("");
                                setLocalNotice("");
                                setRetryCooldown(0);
                              }}
                            >
                              {methodLabel(m)}
                            </button>
                          ))}
                        </div>
                      )}
                      {methodsAvailable.length === 0 ? (
                        config.methods.oidc ? null : <p className="auth-hint">{t("authNoMethods")}</p>
                      ) : activeMethod === "password" ? (
                        <form onSubmit={submitPassword} className="auth-form" aria-labelledby="tfo-auth-title">
                          <label>
                            {t("username")}
                            <input
                              autoComplete="username"
                              required
                              value={username}
                              onChange={(e) => setUsername(e.target.value)}
                              placeholder={t("username")}
                            />
                          </label>
                          <label>
                            {t("password")}
                            <input
                              type="password"
                              autoComplete="current-password"
                              required
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder={t("password")}
                            />
                          </label>
                          {noticeEl}
                          {feedback}
                          <button type="submit" className="primary auth-submit" disabled={busy || retryCooldown > 0} aria-busy={busy}>
                            {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                            {busy ? t("working") : t("signIn")}
                          </button>
                        </form>
                      ) : activeMethod === "email" ? (
                        !emailConfigured ? (
                          <>
                            <p className="auth-hint auth-warning">{t("authErrorEmailNotConfigured")}</p>
                            {feedback}
                          </>
                        ) : !emailCodeSent ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void requestEmailCode();
                            }}
                            className="auth-form"
                            aria-labelledby="tfo-auth-title"
                          >
                            <label>
                              {t("email")}
                              <input
                                type="email"
                                autoComplete="email"
                                required
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder={t("emailPlaceholder")}
                              />
                            </label>
                            {noticeEl}
                            {feedback}
                            <button type="submit" className="primary auth-submit" disabled={busy || retryCooldown > 0} aria-busy={busy}>
                              {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                              {busy ? t("working") : t("authSendEmailCode")}
                            </button>
                          </form>
                        ) : (
                          <form onSubmit={submitEmailCode} className="auth-form" aria-labelledby="tfo-auth-title">
                            <label>
                              {t("verificationCode")}
                              <input
                                value={emailCode}
                                onChange={(e) => setEmailCode(e.target.value)}
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                placeholder={t("codePlaceholder")}
                                required
                              />
                            </label>
                            {noticeEl}
                            {feedback}
                            <button type="submit" className="primary auth-submit" disabled={busy || retryCooldown > 0} aria-busy={busy}>
                              {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                              {busy ? t("working") : t("signIn")}
                            </button>
                            <div className="auth-secondary-actions">
                              <button
                                type="button"
                                className="small"
                                onClick={() => void requestEmailCode()}
                                disabled={busy || resendCooldown > 0 || retryCooldown > 0}
                              >
                                {resendCooldown > 0 ? t("resendIn", { seconds: resendCooldown }) : t("resendCode")}
                              </button>
                              <button
                                type="button"
                                className="small"
                                onClick={() => {
                                  setEmailCodeSent(false);
                                  setEmailCode("");
                                  setLocalError("");
                                  setLocalNotice("");
                                  setRetryCooldown(0);
                                  setResendCooldown(0);
                                }}
                                disabled={busy}
                              >
                                {t("authChangeEmail")}
                              </button>
                            </div>
                          </form>
                        )
                      ) : activeMethod === "passkey" ? (
                        <div className="auth-form">
                          {!passkeySupported && <p className="auth-hint auth-warning">{t("authPasskeyUnsupported")}</p>}
                          <label>
                            {t("authPasskeyIdentifierLabel")}
                            <input
                              value={passkeyIdentifier}
                              onChange={(e) => setPasskeyIdentifier(e.target.value)}
                              placeholder={t("authPasskeyIdentifierPlaceholder")}
                              autoComplete="username"
                            />
                          </label>
                          <p className="auth-hint">{t("authPasskeyLoginHint")}</p>
                          {noticeEl}
                          {feedback}
                          <button
                            type="button"
                            className="primary auth-submit"
                            onClick={() => void loginWithPasskey()}
                            disabled={busy || retryCooldown > 0 || !passkeySupported}
                            aria-busy={busy}
                          >
                            {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                            {busy ? t("working") : t("authPasskeyButton")}
                          </button>
                        </div>
                      ) : null}
                      {config.methods.oidc && (
                        <a href="/api/auth/oidc/start" className="auth-oidc-link">
                          <IconGlobe size={14} /> {t("authContinueOidc")}
                        </a>
                      )}
                    </>
                  )}
                </>
              )
            ) : null}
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
            <span>{t("fileCount", { count })}</span>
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
  getCsrf,
  onOpen,
  onError,
  error
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  csrf: string;
  getCsrf: () => string;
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
      onError(apiErrorMessage(err, t));
    }
  }, [onError, t]);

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
      onError(apiErrorMessage(err, t));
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
      const ticketProvider = async () => {
        const fresh = await jsonFetch<{ ticket: string }>(`/api/docs/${encodeURIComponent(doc.id)}/view-ticket`, {
          method: "POST",
          headers: { "x-csrf-token": getCsrf() },
          body: "{}"
        });
        return { ticket: fresh.ticket, docId: doc.id };
      };
      const client = new ViewApiClient();
      const connect = () => client.connect({ baseUrl: baseUrl(), ticket: ticket.ticket, docId: doc.id, ticketProvider });
      onOpen({ client, connect, docId: doc.id, title: doc.title });
    } catch (err) {
      onError(apiErrorMessage(err, t));
    }
  };

  const remove = async (doc: DocSummary) => {
    if (!window.confirm(t("deleteDocumentConfirm", { title: doc.title }))) return;
    try {
      await jsonFetch(`/api/docs/${encodeURIComponent(doc.id)}`, { method: "DELETE", headers: { "x-csrf-token": csrf } });
      await refresh();
    } catch (err) {
      onError(apiErrorMessage(err, t));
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
      onError(apiErrorMessage(err, t));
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
      onError(apiErrorMessage(err, t));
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
      setShareMsg(t("shareDone"));
      setShareName("");
      await refresh();
    } catch (err) {
      setShareMsg(apiErrorMessage(err, t));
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
            <p className="tfo-muted hub-subtitle">{t("hubSubtitle", { storage: t("storageServer"), count: docs.length })}</p>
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
            {(query.trim() || filter !== "all") && <span className="section-count">{visibleDocs.length}</span>}
          </div>
          {visibleDocs.length === 0 ? (
            <div className="hub-empty">
              <span className="hub-empty-icon" aria-hidden="true">
                <IconFolder size={34} />
              </span>
              <p>{docs.length === 0 && !query.trim() ? t("noDocuments") : t("noSearchResults")}</p>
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
                      {t("lastModified", { time: new Date(d.updatedAt).toLocaleString() })}
                    </p>
                    <div className="doc-card-actions">
                      <button type="button" className="primary small" onClick={() => void openDoc(d)}>
                        {t("open")}
                      </button>
                      <button type="button" className="small" onClick={() => { setShareDoc(d.id); setShareMsg(""); }}>
                        {t("share")}
                      </button>
                      <MenuButton
                        label={`${t("moreActions")} ${d.title}`}
                        anchorClassName="doc-card-menu"
                        buttonClassName="small doc-card-menu-trigger"
                        buttonTitle={t("moreActions")}
                        buttonAriaLabel={`${t("moreActions")} ${d.title}`}
                        buttonContent={
                          <>
                            <IconMore size={15} />
                            <span>{t("more")}</span>
                          </>
                        }
                        actions={[
                          ...officeFormatsForKind(d.kind).map((format) => ({
                            id: format,
                            label: t("exportOfficeFormat", { format: format.toUpperCase() }),
                            icon: <IconDownload size={15} />,
                            onSelect: () => {
                              void exportDoc(d, format);
                            }
                          })),
                          {
                            id: "txt",
                            label: t("exportTxt"),
                            icon: <IconDownload size={15} />,
                            onSelect: () => {
                              void exportDoc(d, "txt");
                            }
                          },
                          {
                            id: "delete",
                            label: t("delete"),
                            icon: <IconTrash size={15} />,
                            danger: true,
                            separatorBefore: true,
                            onSelect: () => {
                              void remove(d);
                            }
                          }
                        ]}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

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
  getCsrf,
  onOpen,
  onError,
  error
}: {
  t: (k: string, v?: Record<string, string | number>) => string;
  csrf: string;
  getCsrf: () => string;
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
      onError(apiErrorMessage(err, t));
    }
  }, [onError, t]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openTicket = async (payload: { docId: string; title: string; ticket: string }) => {
    const ticketProvider = async () => {
      const fresh = await jsonFetch<{ ticket: string; docId?: string }>("/host/files/ticket", {
        method: "POST",
        headers: { "x-csrf-token": getCsrf() },
        body: JSON.stringify({ docId: payload.docId })
      });
      return { ticket: fresh.ticket, docId: fresh.docId ?? payload.docId };
    };
    const client = new ViewApiClient();
    const connect = () => client.connect({ baseUrl: baseUrl(), ticket: payload.ticket, docId: payload.docId, ticketProvider });
    onOpen({
      client,
      connect,
      docId: payload.docId,
      title: payload.title,
      save: () => jsonFetch("/host/files/save", { method: "POST", headers: { "x-csrf-token": getCsrf() }, body: JSON.stringify({ docId: payload.docId }) })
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
      onError(apiErrorMessage(err, t));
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
      onError(apiErrorMessage(err, t));
    }
  };

  const removeFile = async (file: LocalFile) => {
    if (!window.confirm(t("deleteFileConfirm", { name: file.name }))) return;
    try {
      await jsonFetch("/host/files/delete", { method: "POST", headers: { "x-csrf-token": csrf }, body: JSON.stringify({ path: file.path }) });
      await refresh();
    } catch (err) {
      onError(apiErrorMessage(err, t));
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
      onError(apiErrorMessage(err, t));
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
              {t("hubSubtitle", { storage: t("storageLocal"), count: files.length })} ·{" "}
              <span className="tfo-badge offline-badge">{t("offline")}</span>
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
            {(query.trim() || filter !== "all") && <span className="section-count">{visibleFiles.length}</span>}
          </div>
          {visibleFiles.length === 0 ? (
            <div className="hub-empty">
              <span className="hub-empty-icon" aria-hidden="true">
                <IconFolder size={34} />
              </span>
              <p>{files.length === 0 && !query.trim() ? t("noDocuments") : t("noSearchResults")}</p>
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
                      <MenuButton
                        label={`${t("moreActions")} ${f.name}`}
                        anchorClassName="doc-card-menu"
                        buttonClassName="small doc-card-menu-trigger"
                        buttonTitle={t("moreActions")}
                        buttonAriaLabel={`${t("moreActions")} ${f.name}`}
                        buttonContent={
                          <>
                            <IconMore size={15} />
                            <span>{t("more")}</span>
                          </>
                        }
                        actions={[
                          {
                            id: "delete",
                            label: t("delete"),
                            icon: <IconTrash size={15} />,
                            danger: true,
                            onSelect: () => {
                              void removeFile(f);
                            }
                          }
                        ]}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

/* unused icon references kept for future hub features */
