/**
 * Post-login account overlay: profile, security, usage, tokens and admin.
 * Single modal surface with focus trap, Escape-to-close and live feedback.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  formatBytes,
  jsonFetch,
  quotaPercent,
  type AccountPayload,
  type AccountUsage,
  type AuthConfig,
  type PublicUser,
  type Translate
} from "./account.ts";
import { LoadingState, type Notify, type NotifyTone } from "./account-ui.tsx";
import { AccountAdmin } from "./AccountAdmin.tsx";
import { AccountAi } from "./AccountAi.tsx";
import { AccountProfile } from "./AccountProfile.tsx";
import { AccountSecurity } from "./AccountSecurity.tsx";
import { AccountTokens } from "./AccountTokens.tsx";
import { useFocusTrap } from "./focus.ts";
import {
  IconClose,
  IconKey,
  IconRefresh,
  IconShield,
  IconSparkles,
  IconUsage,
  IconUser,
  IconUsers
} from "./icons.tsx";

type AccountTab = "profile" | "security" | "ai" | "usage" | "tokens" | "admin";

interface NoticeState {
  id: number;
  tone: NotifyTone;
  text: string;
}

function AccountUsageSection({
  t,
  locale,
  usage,
  onRefresh
}: {
  t: Translate;
  locale: string;
  usage: AccountUsage;
  onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const percent = quotaPercent(usage.usedBytes, usage.quotaBytes);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <div className="account-section">
      <section className="account-block" aria-labelledby="account-usage-title">
        <div className="account-block-head">
          <h3 id="account-usage-title" className="account-heading">
            <IconUsage size={15} /> {t("usageTitle")}
          </h3>
          <button
            type="button"
            className="small icon"
            onClick={() => void refresh()}
            disabled={refreshing}
            aria-label={t("refresh")}
            title={t("refresh")}
          >
            <IconRefresh size={14} />
          </button>
        </div>
        <div className="account-usage-summary">
          <div className="account-usage-head">
            <span>{t("usageProgressLabel")}</span>
            <span>{percent}%</span>
          </div>
          <div
            className="account-progress"
            role="progressbar"
            aria-label={t("usageProgressLabel")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span
              className={`account-progress-bar${percent >= 100 ? " is-danger" : percent >= 90 ? " is-warning" : ""}`}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="account-usage-text">
            {t("usageUsedOf", {
              used: formatBytes(usage.usedBytes, locale),
              quota: formatBytes(usage.quotaBytes, locale)
            })}
          </p>
          <p className="account-muted">{t("usageRemaining", { remaining: formatBytes(usage.remainingBytes, locale) })}</p>
        </div>
        <div className="account-subblock">
          <h4 className="account-subtitle">{t("usageBreakdownTitle")}</h4>
          <dl className="account-usage-breakdown">
            <div>
              <dt>{t("usageDocs")}</dt>
              <dd>{formatBytes(usage.docsBytes, locale)}</dd>
            </div>
            <div>
              <dt>{t("usageWebdav")}</dt>
              <dd>{formatBytes(usage.webdavBytes, locale)}</dd>
            </div>
            <div>
              <dt>{t("usageDocCountLabel")}</dt>
              <dd>{t("usageDocCount", { count: usage.docCount })}</dd>
            </div>
          </dl>
        </div>
        {usage.quotaBytes <= 0 && <p className="account-warning">{t("usageQuotaZero")}</p>}
        {usage.usedBytes > usage.quotaBytes && (
          <p className="account-warning" role="status">{t("usageOverQuota")}</p>
        )}
      </section>
    </div>
  );
}

export function AccountPanel({
  user: propUser,
  t,
  locale,
  csrf,
  onClose,
  onLogout,
  onUserChange,
  onCsrfToken,
  onReloginRequired
}: {
  user: PublicUser;
  t: Translate;
  locale: string;
  csrf: string;
  onClose: () => void;
  onLogout: () => void;
  onUserChange: (user: PublicUser) => void;
  onCsrfToken?: (csrf: string) => void;
  onReloginRequired: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [user, setUser] = useState<PublicUser>(propUser);
  const [activeTab, setActiveTab] = useState<AccountTab>("profile");
  const [account, setAccount] = useState<AccountPayload | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [accountError, setAccountError] = useState("");
  const [emailConfigured, setEmailConfigured] = useState(true);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  const notify = useCallback<Notify>((text, tone = "ok") => {
    setNotice({ id: Date.now(), tone, text });
  }, []);

  const tRef = useRef(t);
  tRef.current = t;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const onUserChangeRef = useRef(onUserChange);
  onUserChangeRef.current = onUserChange;
  const onCsrfTokenRef = useRef(onCsrfToken);
  onCsrfTokenRef.current = onCsrfToken;

  useFocusTrap(true, panelRef, { initialFocus: panelRef, onEscape: onClose });

  useEffect(() => {
    if (propUser.id !== user.id) setUser(propUser);
  }, [propUser, user.id]);

  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current && current.id === notice.id ? null : current));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const loadAccount = useCallback(async () => {
    setAccountLoading(true);
    setAccountError("");
    try {
      const [payload, config] = await Promise.all([
        jsonFetch<AccountPayload>("/api/account"),
        jsonFetch<AuthConfig>("/api/auth/config").catch(() => null)
      ]);
      setAccount(payload);
      setUser(payload.user);
      onUserChangeRef.current(payload.user);
      if (payload.csrfToken) onCsrfTokenRef.current?.(payload.csrfToken);
      if (config) setEmailConfigured(config.emailConfigured);
    } catch (err) {
      setAccountError(apiErrorMessage(err, tRef.current));
    } finally {
      setAccountLoading(false);
    }
  }, []);

  const refreshAccount = useCallback(async () => {
    try {
      const payload = await jsonFetch<AccountPayload>("/api/account");
      setAccount(payload);
      setUser(payload.user);
      onUserChangeRef.current(payload.user);
      if (payload.csrfToken) onCsrfTokenRef.current?.(payload.csrfToken);
    } catch (err) {
      notifyRef.current(apiErrorMessage(err, tRef.current), "error");
    }
  }, []);

  const refreshUsage = useCallback(async () => {
    try {
      const res = await jsonFetch<{ usage: AccountUsage }>("/api/account/usage");
      setAccount((current) => (current ? { ...current, usage: res.usage } : current));
    } catch (err) {
      notifyRef.current(apiErrorMessage(err, tRef.current), "error");
    }
  }, []);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  const handleUserChange = (next: PublicUser) => {
    setUser(next);
    onUserChange(next);
  };

  const tabs: { id: AccountTab; label: string; icon: React.ReactNode }[] = [
    { id: "profile", label: t("accountProfile"), icon: <IconUser size={15} /> },
    { id: "security", label: t("accountSecurity"), icon: <IconShield size={15} /> },
    { id: "ai", label: t("accountAi"), icon: <IconSparkles size={15} /> },
    { id: "usage", label: t("accountUsage"), icon: <IconUsage size={15} /> },
    { id: "tokens", label: t("accountTokens"), icon: <IconKey size={15} /> }
  ];
  if (user.role === "admin") {
    tabs.push({ id: "admin", label: t("accountAdmin"), icon: <IconUsers size={15} /> });
  }

  useEffect(() => {
    if (activeTab === "admin" && user.role !== "admin") setActiveTab("profile");
  }, [activeTab, user.role]);

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    else return;
    e.preventDefault();
    const tab = tabs[next];
    if (!tab) return;
    setActiveTab(tab.id);
    tabRefs.current[tab.id]?.focus();
  };

  const closeAndLogout = () => {
    onClose();
    onLogout();
  };

  return (
    <div
      className="account-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="account-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tfo-account-title"
        tabIndex={-1}
      >
        <div className="account-panel-head">
          <div className="account-panel-title-wrap">
            <h2 id="tfo-account-title" className="account-title">{t("accountTitle")}</h2>
            <p className="account-panel-user">
              {user.displayName || user.username}
              <span className="account-muted"> · @{user.username}</span>
            </p>
          </div>
          <button type="button" className="small icon account-close" onClick={onClose} aria-label={t("close")} title={t("close")}>
            <IconClose size={17} />
          </button>
        </div>

        <div className="account-body">
          <div className="account-tabs">
            <div className="account-tablist" role="tablist" aria-orientation="vertical" aria-label={t("accountTabsLabel")}>
              {tabs.map((tab, index) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`account-tab-${tab.id}`}
                  className="account-tab"
                  aria-selected={activeTab === tab.id}
                  aria-controls={`account-panel-${tab.id}`}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => onTabKeyDown(e, index)}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <span className="account-tabs-spacer" aria-hidden="true" />
            <button type="button" className="account-tab account-signout" onClick={closeAndLogout}>
              <IconUser size={15} />
              <span>{t("logout")}</span>
            </button>
          </div>

          <div
            className="account-content"
            role="tabpanel"
            id={`account-panel-${activeTab}`}
            aria-labelledby={`account-tab-${activeTab}`}
          >
            {notice && (
              <div
                key={notice.id}
                className={`account-notice is-${notice.tone}`}
                role={notice.tone === "error" ? "alert" : "status"}
                aria-live={notice.tone === "error" ? "assertive" : "polite"}
              >
                {notice.text}
              </div>
            )}

            {accountLoading && !account ? (
              <LoadingState t={t} />
            ) : accountError && !account ? (
              <div className="account-inline-error" role="alert">
                <span>{accountError}</span>
                <button type="button" className="small" onClick={() => void loadAccount()}>
                  {t("retry")}
                </button>
              </div>
            ) : (
              <>
                {activeTab === "profile" && (
                  <AccountProfile
                    user={user}
                    t={t}
                    csrf={csrf}
                    emailConfigured={emailConfigured}
                    notify={notify}
                    onUserChange={handleUserChange}
                  />
                )}
                {activeTab === "security" && account && (
                  <AccountSecurity
                    t={t}
                    locale={locale}
                    csrf={csrf}
                    security={account.security}
                    notify={notify}
                    refreshAccount={refreshAccount}
                    onReloginRequired={onReloginRequired}
                  />
                )}
                {activeTab === "ai" && (
                  <AccountAi t={t} locale={locale} csrf={csrf} notify={notify} />
                )}
                {activeTab === "usage" && account && (
                  <AccountUsageSection
                    t={t}
                    locale={locale}
                    usage={account.usage}
                    onRefresh={refreshUsage}
                  />
                )}
                {activeTab === "tokens" && (
                  <AccountTokens t={t} locale={locale} csrf={csrf} notify={notify} />
                )}
                {activeTab === "admin" && user.role === "admin" && (
                  <AccountAdmin t={t} locale={locale} csrf={csrf} currentUser={user} notify={notify} />
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
