/**
 * Admin section: site settings, user management and audit log.
 * Only mounted for accounts with the admin role.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  copyText,
  csrfHeader,
  formatBytes,
  formatDateTime,
  jsonFetch,
  megabytesToQuotaMb,
  quotasToMegabytes,
  retryAfterSeconds,
  type AdminUser,
  type AuditEvent,
  type MailSettingsResponse,
  type MailStatus,
  type MailStatusResponse,
  type MailTestResult,
  type PublicUser,
  type ServerSettings,
  type SmtpSecurity,
  type SmtpSettings,
  type Translate
} from "./account.ts";
import { InlineConfirm, LoadingState, type Notify } from "./account-ui.tsx";
import { useCountdown } from "./hooks.ts";
import { IconCopy, IconHistory, IconPlus, IconRefresh, IconSearch, IconSettings, IconUsers } from "./icons.tsx";

interface AdminSettingsResponse {
  settings: ServerSettings;
  emailConfigured: boolean;
  runtime: { quotaBytes: number; oidcConfigured: boolean; database: string };
}

interface AdminSectionResponse {
  settings: ServerSettings;
  emailConfigured?: boolean;
}

interface SmtpDraft {
  enabled: boolean;
  host: string;
  port: string;
  security: SmtpSecurity;
  username: string;
  fromName: string;
  fromAddress: string;
  passwordSet: boolean;
}

const SMTP_SECURITY_OPTIONS: { value: SmtpSecurity; key: string }[] = [
  { value: "tls", key: "adminMailSecurityTls" },
  { value: "starttls", key: "adminMailSecurityStarttls" },
  { value: "none", key: "adminMailSecurityNone" }
];

function parseFromString(from: string): { displayName: string; address: string } {
  const trimmed = from.trim();
  const angle = /^(.*?)\s*<([^<>]+)>\s*$/.exec(trimmed);
  if (angle) {
    let name = angle[1]!.trim();
    if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) name = name.slice(1, -1).trim();
    return { displayName: name, address: angle[2]!.trim() };
  }
  return { displayName: "", address: trimmed };
}

function draftFromSettings(smtp: SmtpSettings): SmtpDraft {
  const parsed = parseFromString(smtp.from);
  return {
    enabled: smtp.enabled,
    host: smtp.host,
    port: String(smtp.port),
    security: smtp.security,
    username: smtp.username,
    fromName: parsed.displayName,
    fromAddress: parsed.address,
    passwordSet: smtp.passwordSet
  };
}

type AdminSection = "settings" | "users" | "audit";

const USERNAME_PATTERN = /^[a-zA-Z0-9.-]{3,64}$/;
const USERS_PAGE_SIZE = 50;
const MAIL_TEST_COOLDOWN_SECONDS = 10;

export function AccountAdmin({
  t,
  locale,
  csrf,
  currentUser,
  notify
}: {
  t: Translate;
  locale: string;
  csrf: string;
  currentUser: PublicUser;
  notify: Notify;
}) {
  const [section, setSection] = useState<AdminSection>("settings");
  const tRef = useRef(t);
  tRef.current = t;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  /* ----------------------------- settings ----------------------------- */
  const [settingsDraft, setSettingsDraft] = useState<ServerSettings | null>(null);
  const [settingsMeta, setSettingsMeta] = useState<AdminSettingsResponse | null>(null);
  const [defaultQuotaMb, setDefaultQuotaMb] = useState("");
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  const [mailStatus, setMailStatus] = useState<MailStatus | null>(null);
  const [mailLoading, setMailLoading] = useState(true);
  const [mailError, setMailError] = useState("");
  const [smtpDraft, setSmtpDraft] = useState<SmtpDraft | null>(null);
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpClearPassword, setSmtpClearPassword] = useState(false);
  const [savingMail, setSavingMail] = useState(false);
  const [resettingMail, setResettingMail] = useState(false);
  const [testingMode, setTestingMode] = useState<"connection" | "send" | null>(null);
  const [testTo, setTestTo] = useState("");
  const [mailTestStatus, setMailTestStatus] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(null);
  const [mailTestCooldown, setMailTestCooldown] = useCountdown();

  const fillSmtp = (smtp: SmtpSettings) => {
    setSmtpDraft(draftFromSettings(smtp));
    setSmtpPassword("");
    setSmtpClearPassword(false);
  };

  const fillSettings = (settings: ServerSettings) => {
    setSettingsDraft({
      registration: { ...settings.registration },
      defaultQuotaBytes: settings.defaultQuotaBytes,
      methods: { ...settings.methods },
      smtp: { ...settings.smtp }
    });
    setDefaultQuotaMb(String(quotasToMegabytes(settings.defaultQuotaBytes)));
    if (settings.smtp) fillSmtp(settings.smtp);
  };

  const loadMail = useCallback(async () => {
    setMailLoading(true);
    setMailError("");
    try {
      const res = await jsonFetch<MailStatusResponse>("/api/admin/mail");
      setMailStatus(res.mail);
      setSettingsMeta((prev) => (prev ? { ...prev, emailConfigured: res.mail.configured } : prev));
    } catch (err) {
      setMailError(apiErrorMessage(err, tRef.current));
    } finally {
      setMailLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError("");
    try {
      const res = await jsonFetch<AdminSettingsResponse>("/api/admin/settings");
      setSettingsMeta(res);
      fillSettings(res.settings);
    } catch (err) {
      setSettingsError(apiErrorMessage(err, tRef.current));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsDraft) return;
    const parsed = megabytesToQuotaMb(defaultQuotaMb);
    if (parsed === null || parsed === "invalid") {
      notify(t("adminQuotaInvalid"), "error");
      return;
    }
    setSavingSettings(true);
    try {
      const res = await jsonFetch<AdminSectionResponse>("/api/admin/settings", {
        method: "PATCH",
        headers: csrfHeader(csrf),
        body: JSON.stringify({
          settings: {
            registration: settingsDraft.registration,
            methods: settingsDraft.methods,
            defaultQuotaBytes: Math.round(parsed * 1024 * 1024)
          }
        })
      });
      setSettingsDraft((current) =>
        current
          ? {
              registration: { ...res.settings.registration },
              defaultQuotaBytes: res.settings.defaultQuotaBytes,
              methods: { ...res.settings.methods },
              smtp: { ...res.settings.smtp }
            }
          : current
      );
      setDefaultQuotaMb(String(quotasToMegabytes(res.settings.defaultQuotaBytes)));
      if (res.emailConfigured !== undefined) {
        setSettingsMeta((prev) => (prev ? { ...prev, emailConfigured: res.emailConfigured ?? prev.emailConfigured } : prev));
      }
      notify(t("adminSettingsSaved"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSavingSettings(false);
    }
  };

  const saveMail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smtpDraft) return;
    const port = Number(smtpDraft.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      notify(t("adminMailPortInvalid"), "error");
      return;
    }
    if (!smtpDraft.fromAddress.trim()) {
      notify(t("adminMailFromRequired"), "error");
      return;
    }
    if (smtpDraft.enabled && !smtpDraft.host.trim()) {
      notify(t("adminMailHostRequired"), "error");
      return;
    }
    setSavingMail(true);
    try {
      const payload: Record<string, unknown> = {
        enabled: smtpDraft.enabled,
        port,
        security: smtpDraft.security,
        username: smtpDraft.username,
        from: { displayName: smtpDraft.fromName.trim(), address: smtpDraft.fromAddress.trim() }
      };
      if (smtpDraft.host.trim()) payload.host = smtpDraft.host.trim();
      if (smtpClearPassword) payload.clearPassword = true;
      else if (smtpPassword) payload.password = smtpPassword;
      const res = await jsonFetch<MailSettingsResponse>("/api/admin/mail", {
        method: "PATCH",
        headers: csrfHeader(csrf),
        body: JSON.stringify(payload)
      });
      setMailStatus(res.mail);
      fillSmtp(res.settings.smtp);
      setSettingsMeta((prev) => (prev ? { ...prev, emailConfigured: res.mail.configured } : prev));
      setMailTestStatus(null);
      notify(t("adminMailSaved"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSavingMail(false);
    }
  };

  const resetMail = async (): Promise<boolean> => {
    setResettingMail(true);
    try {
      const res = await jsonFetch<MailSettingsResponse>("/api/admin/mail", {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      setMailStatus(res.mail);
      fillSmtp(res.settings.smtp);
      setSettingsMeta((prev) => (prev ? { ...prev, emailConfigured: res.mail.configured } : prev));
      setMailTestStatus(null);
      notify(t("adminMailResetDone"), "ok");
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setResettingMail(false);
    }
  };

  const testMail = async (mode: "connection" | "send") => {
    if (!smtpDraft || testingMode || mailTestCooldown > 0) return;
    if (mode === "send" && !testTo.trim() && !currentUser.email) {
      setMailTestStatus({ tone: "error", text: t("adminMailTestToRequired") });
      return;
    }
    let config: Record<string, unknown> | undefined;
    if (smtpDraft.host.trim()) {
      const port = Number(smtpDraft.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        setMailTestStatus({ tone: "error", text: t("adminMailPortInvalid") });
        return;
      }
      if (!smtpDraft.fromAddress.trim()) {
        setMailTestStatus({ tone: "error", text: t("adminMailFromRequired") });
        return;
      }
      config = {
        enabled: smtpDraft.enabled,
        host: smtpDraft.host.trim(),
        port,
        security: smtpDraft.security,
        username: smtpDraft.username,
        from: { displayName: smtpDraft.fromName.trim(), address: smtpDraft.fromAddress.trim() }
      };
      if (smtpClearPassword) config.clearPassword = true;
      else if (smtpPassword) config.password = smtpPassword;
    }
    setTestingMode(mode);
    setMailTestStatus({
      tone: "info",
      text: t(mode === "connection" ? "adminMailTestingConnection" : "adminMailTestingSend")
    });
    try {
      const body: Record<string, unknown> = { mode };
      if (mode === "send" && testTo.trim()) body.to = testTo.trim();
      if (config) body.config = config;
      const res = await jsonFetch<MailTestResult>("/api/admin/mail/test", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify(body)
      });
      let detail: string;
      if (res.mode === "connection") {
        if (res.source === "outbox") detail = t("adminMailTestOutboxOk");
        else {
          const key = res.authenticated ? "adminMailTestConnectionOkAuth" : "adminMailTestConnectionOk";
          detail = t(key, { host: res.host ?? "", port: res.port ?? "" });
        }
      } else {
        const recipient = res.to ?? testTo.trim() ?? currentUser.email ?? "";
        detail = t(res.source === "outbox" ? "adminMailTestSendOutboxOk" : "adminMailTestSendOk", { to: recipient });
      }
      setMailTestStatus({
        tone: "ok",
        text: `${detail} ${t("adminMailTestLatency", { ms: res.latencyMs })}`
      });
      setMailTestCooldown(MAIL_TEST_COOLDOWN_SECONDS);
    } catch (err) {
      setMailTestStatus({ tone: "error", text: apiErrorMessage(err, t) });
      const wait = retryAfterSeconds(err, 60);
      if (wait > 0) setMailTestCooldown(wait);
    } finally {
      setTestingMode(null);
    }
  };

  /* ------------------------------ users ------------------------------- */
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersOffset, setUsersOffset] = useState(0);
  const [usersLimit, setUsersLimit] = useState(USERS_PAGE_SIZE);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState<"admin" | "user">("user");
  const [editDisabled, setEditDisabled] = useState(false);
  const [editQuotaMb, setEditQuotaMb] = useState("");
  const [savingUser, setSavingUser] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [resetResult, setResetResult] = useState<{ userId: string; username: string; password: string } | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  const [createUsername, setCreateUsername] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createDisplayName, setCreateDisplayName] = useState("");
  const [createEmail, setCreateEmail] = useState("");
  const [createRole, setCreateRole] = useState<"admin" | "user">("user");
  const [createQuotaMb, setCreateQuotaMb] = useState("");
  const [createDisabled, setCreateDisabled] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);

  const loadUsers = useCallback(async (offset: number, query: string) => {
    setUsersLoading(true);
    setUsersError("");
    try {
      const params = new URLSearchParams({ offset: String(Math.max(0, offset)), limit: String(USERS_PAGE_SIZE) });
      if (query.trim()) params.set("q", query.trim());
      const res = await jsonFetch<{ users: AdminUser[]; total: number; offset: number; limit: number }>(
        `/api/admin/users?${params.toString()}`
      );
      setUsers(res.users);
      setUsersTotal(res.total);
      setUsersOffset(res.offset);
      setUsersLimit(res.limit);
    } catch (err) {
      setUsersError(apiErrorMessage(err, tRef.current));
    } finally {
      setUsersLoading(false);
    }
  }, []);

  const chooseUser = (u: AdminUser) => {
    setSelectedUser(u);
    setEditDisplayName(u.displayName);
    setEditEmail(u.email ?? "");
    setEditRole(u.role === "admin" ? "admin" : "user");
    setEditDisabled(Boolean(u.disabled));
    setEditQuotaMb(u.quotaBytesOverride === null || u.quotaBytesOverride === undefined ? "" : String(quotasToMegabytes(u.quotaBytesOverride)));
    setResetResult(null);
  };

  const saveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    const displayName = editDisplayName.trim();
    if (!displayName) {
      notify(t("displayNameRequired"), "error");
      return;
    }
    const parsed = megabytesToQuotaMb(editQuotaMb);
    if (parsed === "invalid") {
      notify(t("adminQuotaInvalid"), "error");
      return;
    }
    setSavingUser(true);
    try {
      const res = await jsonFetch<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(selectedUser.id)}`, {
        method: "PATCH",
        headers: csrfHeader(csrf),
        body: JSON.stringify({
          displayName,
          email: editEmail.trim() ? editEmail.trim() : null,
          role: editRole,
          disabled: editDisabled,
          quotaBytes: parsed === null ? null : Math.round(parsed * 1024 * 1024)
        })
      });
      const updated = res.user;
      setUsers((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setSelectedUser(updated);
      setEditDisplayName(updated.displayName);
      setEditEmail(updated.email ?? "");
      setEditRole(updated.role === "admin" ? "admin" : "user");
      setEditDisabled(Boolean(updated.disabled));
      setEditQuotaMb(updated.quotaBytesOverride === null ? "" : String(quotasToMegabytes(updated.quotaBytesOverride)));
      notify(t("adminUserSaved"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSavingUser(false);
    }
  };

  const resetPassword = async () => {
    if (!selectedUser) return;
    setResettingPassword(true);
    try {
      const res = await jsonFetch<{ ok: boolean; password?: string }>(
        `/api/admin/users/${encodeURIComponent(selectedUser.id)}/reset-password`,
        { method: "POST", headers: csrfHeader(csrf), body: "{}" }
      );
      if (res.password) {
        setResetResult({ userId: selectedUser.id, username: selectedUser.username, password: res.password });
      }
      notify(t("adminUserResetDone"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setResettingPassword(false);
    }
  };

  const copyPassword = async () => {
    if (!resetResult) return;
    const ok = await copyText(resetResult.password);
    notify(ok ? t("copied") : t("copyFailed"), ok ? "ok" : "error");
  };

  const deleteUser = async (): Promise<boolean> => {
    if (!selectedUser) return false;
    setDeletingUser(true);
    try {
      await jsonFetch(`/api/admin/users/${encodeURIComponent(selectedUser.id)}`, {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      notify(t("adminUserDeleted"), "ok");
      setSelectedUser(null);
      setResetResult(null);
      const nextOffset = users.length <= 1 && usersOffset > 0 ? Math.max(0, usersOffset - usersLimit) : usersOffset;
      await loadUsers(nextOffset, appliedQuery);
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setDeletingUser(false);
    }
  };

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const username = createUsername.trim();
    if (!USERNAME_PATTERN.test(username)) {
      notify(t("authErrorInvalidUsername"), "error");
      return;
    }
    if (createPassword.length < 8) {
      notify(t("passwordTooShort"), "error");
      return;
    }
    const parsed = megabytesToQuotaMb(createQuotaMb);
    if (parsed === "invalid") {
      notify(t("adminQuotaInvalid"), "error");
      return;
    }
    setCreatingUser(true);
    try {
      await jsonFetch<{ user: AdminUser }>("/api/admin/users", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({
          username,
          password: createPassword,
          ...(createDisplayName.trim() ? { displayName: createDisplayName.trim() } : {}),
          ...(createEmail.trim() ? { email: createEmail.trim() } : {}),
          role: createRole,
          disabled: createDisabled,
          ...(parsed === null ? {} : { quotaBytes: Math.round(parsed * 1024 * 1024) })
        })
      });
      notify(t("adminUserCreated", { username }), "ok");
      setCreateUsername("");
      setCreatePassword("");
      setCreateDisplayName("");
      setCreateEmail("");
      setCreateRole("user");
      setCreateQuotaMb("");
      setCreateDisabled(false);
      setAppliedQuery("");
      setUserQuery("");
      await loadUsers(0, "");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setCreatingUser(false);
    }
  };

  /* ------------------------------ audit ------------------------------- */
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState("");
  const [auditAction, setAuditAction] = useState("");
  const [auditActor, setAuditActor] = useState("");
  const [auditOutcome, setAuditOutcome] = useState("");

  const loadAudit = useCallback(async (action: string, actor: string, outcome: string) => {
    setAuditLoading(true);
    setAuditError("");
    try {
      const params = new URLSearchParams({ limit: "200" });
      if (action.trim()) params.set("action", action.trim());
      if (actor.trim()) params.set("actor", actor.trim());
      if (outcome) params.set("outcome", outcome);
      const res = await jsonFetch<{ events: AuditEvent[] }>(`/api/admin/audit?${params.toString()}`);
      setEvents([...res.events].reverse());
    } catch (err) {
      setAuditError(apiErrorMessage(err, tRef.current));
    } finally {
      setAuditLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    void loadMail();
    void loadUsers(0, "");
    void loadAudit("", "", "");
  }, [loadAudit, loadMail, loadSettings, loadUsers]);

  const hasEmail = mailStatus?.configured ?? settingsMeta?.emailConfigured ?? false;
  const oidcConfigured = settingsMeta?.runtime.oidcConfigured ?? false;
  const mailSourceKey =
    mailStatus?.source === "settings"
      ? "adminMailSourceSettings"
      : mailStatus?.source === "env"
        ? "adminMailSourceEnv"
        : mailStatus?.source === "outbox"
          ? "adminMailSourceOutbox"
          : "adminMailSourceNone";
  const mailSecurityLabel = mailStatus?.security
    ? t(
        mailStatus.security === "tls"
          ? "adminMailSecurityTls"
          : mailStatus.security === "starttls"
            ? "adminMailSecurityStarttls"
            : "adminMailSecurityNone"
      )
    : t("adminMailNotApplicable");
  const mailHostLabel = mailStatus?.host
    ? `${mailStatus.host}${mailStatus.port ? `:${mailStatus.port}` : ""}`
    : t("adminMailNotApplicable");
  const mailFallbackStatus = (available: boolean) => (available ? t("adminMailAvailable") : t("adminMailUnavailable"));

  const from = usersTotal === 0 ? 0 : usersOffset + 1;
  const to = Math.min(usersOffset + users.length, usersTotal);

  return (
    <div className="account-section">
      <div className="account-subtabs" role="group" aria-label={t("adminTabsLabel")}>
        <button
          type="button"
          className="account-subtab"
          aria-pressed={section === "settings"}
          onClick={() => setSection("settings")}
        >
          <IconSettings size={14} /> {t("adminSettingsTab")}
        </button>
        <button
          type="button"
          className="account-subtab"
          aria-pressed={section === "users"}
          onClick={() => setSection("users")}
        >
          <IconUsers size={14} /> {t("adminUsersTab")}
        </button>
        <button
          type="button"
          className="account-subtab"
          aria-pressed={section === "audit"}
          onClick={() => setSection("audit")}
        >
          <IconHistory size={14} /> {t("adminAuditTab")}
        </button>
      </div>

      {section === "settings" && (
        <>
        <section className="account-block" aria-labelledby="account-admin-settings-title">
          <div className="account-block-head">
            <h3 id="account-admin-settings-title" className="account-heading">{t("adminSettingsTitle")}</h3>
            <button
              type="button"
              className="small icon"
              onClick={() => {
                void loadSettings();
                void loadMail();
              }}
              disabled={settingsLoading || mailLoading}
              aria-label={t("refresh")}
              title={t("refresh")}
            >
              <IconRefresh size={14} />
            </button>
          </div>
          {settingsLoading ? (
            <LoadingState t={t} />
          ) : settingsError ? (
            <div className="account-inline-error" role="alert">
              <span>{settingsError}</span>
              <button type="button" className="small" onClick={() => void loadSettings()}>
                {t("retry")}
              </button>
            </div>
          ) : settingsDraft ? (
            <form className="account-form" onSubmit={saveSettings}>
              {!hasEmail && <p className="account-warning">{t("adminEmailNotConfiguredNote")}</p>}
              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminRegistrationTitle")}</h4>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.registration.enabled}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        registration: { ...settingsDraft.registration, enabled: e.target.checked }
                      })
                    }
                  />
                  <span>{t("adminRegistrationEnabled")}</span>
                </label>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.registration.requireEmailVerification}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        registration: { ...settingsDraft.registration, requireEmailVerification: e.target.checked }
                      })
                    }
                  />
                  <span>{t("adminRequireEmailVerification")}</span>
                </label>
              </div>
              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminMethodsTitle")}</h4>
                {!oidcConfigured && <p className="account-warning">{t("adminOidcNotConfiguredNote")}</p>}
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.methods.password}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, methods: { ...settingsDraft.methods, password: e.target.checked } })
                    }
                  />
                  <span>{t("adminMethodPassword")}</span>
                </label>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.methods.emailCode}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, methods: { ...settingsDraft.methods, emailCode: e.target.checked } })
                    }
                  />
                  <span>{t("adminMethodEmailCode")}</span>
                </label>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.methods.passkey}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, methods: { ...settingsDraft.methods, passkey: e.target.checked } })
                    }
                  />
                  <span>{t("adminMethodPasskey")}</span>
                </label>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.methods.totp}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, methods: { ...settingsDraft.methods, totp: e.target.checked } })
                    }
                  />
                  <span>{t("adminMethodTotp")}</span>
                </label>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={settingsDraft.methods.oidc}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, methods: { ...settingsDraft.methods, oidc: e.target.checked } })
                    }
                  />
                  <span>{t("adminMethodOidc")}</span>
                </label>
              </div>
              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminDefaultQuotaTitle")}</h4>
                <label>
                  {t("adminDefaultQuotaMb")}
                  <input
                    value={defaultQuotaMb}
                    onChange={(e) => setDefaultQuotaMb(e.target.value)}
                    inputMode="decimal"
                    min="0"
                  />
                </label>
                <p className="account-hint">
                  {t("adminDefaultQuotaHint")} {t("adminDefaultQuotaCurrent", { quota: formatBytes(settingsDraft.defaultQuotaBytes, locale) })}
                </p>
              </div>
              {settingsMeta && (
                <div className="account-subblock">
                  <h4 className="account-subtitle">{t("adminRuntimeTitle")}</h4>
                  <ul className="account-kv-list">
                    <li>{t("adminRuntimeDefaultQuota", { quota: formatBytes(settingsMeta.runtime.quotaBytes, locale) })}</li>
                    <li>{t("adminRuntimeEmail", { status: hasEmail ? t("adminConfigured") : t("adminNotConfigured") })}</li>
                    <li>{t("adminRuntimeOidc", { status: oidcConfigured ? t("adminConfigured") : t("adminNotConfigured") })}</li>
                    <li>{t("adminRuntimeDatabase", { database: settingsMeta.runtime.database })}</li>
                  </ul>
                </div>
              )}
              <div className="account-actions">
                <button type="submit" className="primary small" disabled={savingSettings} aria-busy={savingSettings}>
                  {savingSettings ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                  {savingSettings ? t("working") : t("adminSaveSettings")}
                </button>
              </div>
            </form>
          ) : null}
        </section>

        <section className="account-block" aria-labelledby="account-admin-mail-title">
          <div className="account-block-head">
            <h3 id="account-admin-mail-title" className="account-heading">{t("adminMailTitle")}</h3>
            {mailStatus && (
              <span className={`tfo-badge ${hasEmail ? "account-badge-ok" : "account-badge-muted"}`}>
                {hasEmail ? t("adminConfigured") : t("adminNotConfigured")}
              </span>
            )}
          </div>
          {mailLoading && !mailStatus ? (
            <LoadingState t={t} label={t("adminMailLoading")} />
          ) : mailError && !mailStatus ? (
            <div className="account-inline-error" role="alert">
              <span>{mailError}</span>
              <button type="button" className="small" onClick={() => void loadMail()}>
                {t("retry")}
              </button>
            </div>
          ) : smtpDraft && mailStatus ? (
            <>
              {mailError && (
                <div className="account-inline-error" role="alert">
                  <span>{mailError}</span>
                  <button type="button" className="small" onClick={() => void loadMail()}>
                    {t("retry")}
                  </button>
                </div>
              )}
              <ul className="account-kv-list">
                <li>{t("adminMailStatusSource", { source: t(mailSourceKey) })}</li>
                <li>{t("adminMailStatusServer", { server: mailHostLabel })}</li>
                <li>{t("adminMailStatusSecurity", { security: mailSecurityLabel })}</li>
                <li>{t("adminMailStatusUsername", { username: mailStatus.username || t("adminMailNotApplicable") })}</li>
                <li>{t("adminMailStatusFrom", { from: mailStatus.from.raw })}</li>
                <li>
                  {t("adminMailStatusPassword", {
                    status: mailStatus.passwordSet ? t("adminMailPasswordSaved") : t("adminMailPasswordNotSet")
                  })}
                </li>
                <li>
                  {t("adminMailStatusFallback", {
                    env: mailFallbackStatus(mailStatus.fallback.envConfigured),
                    outbox: mailFallbackStatus(mailStatus.fallback.outboxConfigured)
                  })}
                </li>
                <li>
                  {t("adminMailCapabilityRegistration", {
                    status: mailStatus.capabilities.registrationEmailVerification
                      ? t("adminMailAvailable")
                      : t("adminMailUnavailable")
                  })}
                </li>
                <li>
                  {t("adminMailCapabilityEmailCode", {
                    status: mailStatus.capabilities.emailCodeLogin ? t("adminMailAvailable") : t("adminMailUnavailable")
                  })}
                </li>
                <li>
                  {t("adminMailCapabilityEmailChange", {
                    status: mailStatus.capabilities.emailChangeVerification
                      ? t("adminMailAvailable")
                      : t("adminMailUnavailable")
                  })}
                </li>
              </ul>
              {mailStatus.source !== "settings" && mailStatus.fallback.available && (
                <p className="account-hint">{t("adminMailUsingFallbackNote")}</p>
              )}
              {mailStatus.source === "settings" && (
                <p className="account-hint">{t("adminMailSettingsOverrideNote")}</p>
              )}
              <form className="account-form" onSubmit={saveMail}>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={smtpDraft.enabled}
                    onChange={(e) => setSmtpDraft({ ...smtpDraft, enabled: e.target.checked })}
                  />
                  <span>{t("adminMailEnabled")}</span>
                </label>
                <div className="account-form-grid">
                  <label>
                    {t("adminMailHost")}
                    <input
                      value={smtpDraft.host}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, host: e.target.value })}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("adminMailHostPlaceholder")}
                    />
                  </label>
                  <label>
                    {t("adminMailPort")}
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      inputMode="numeric"
                      value={smtpDraft.port}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, port: e.target.value })}
                    />
                  </label>
                  <label>
                    {t("adminMailSecurity")}
                    <select
                      value={smtpDraft.security}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, security: e.target.value as SmtpSecurity })}
                    >
                      {SMTP_SECURITY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {t(option.key)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("adminMailUsername")}
                    <input
                      value={smtpDraft.username}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, username: e.target.value })}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label>
                    {t("adminMailFromName")}
                    <input
                      value={smtpDraft.fromName}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, fromName: e.target.value })}
                      autoComplete="off"
                      placeholder={t("adminMailFromNamePlaceholder")}
                    />
                  </label>
                  <label>
                    {t("adminMailFromAddress")}
                    <input
                      type="email"
                      value={smtpDraft.fromAddress}
                      onChange={(e) => setSmtpDraft({ ...smtpDraft, fromAddress: e.target.value })}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("adminMailFromAddressPlaceholder")}
                    />
                  </label>
                </div>
                <div className="account-subblock">
                  <h4 className="account-subtitle">{t("adminMailPasswordTitle")}</h4>
                  <label>
                    {t("adminMailPassword")}
                    <input
                      type="password"
                      value={smtpPassword}
                      onChange={(e) => {
                        const value = e.target.value;
                        setSmtpPassword(value);
                        if (value) setSmtpClearPassword(false);
                      }}
                      autoComplete="new-password"
                      placeholder={
                        smtpDraft.passwordSet
                          ? t("adminMailPasswordSavedPlaceholder")
                          : t("adminMailPasswordEmptyPlaceholder")
                      }
                    />
                  </label>
                  <p className="account-hint">{t("adminMailPasswordHint")}</p>
                  {smtpDraft.passwordSet && (
                    <>
                      <label className="account-check">
                        <input
                          type="checkbox"
                          checked={smtpClearPassword}
                          onChange={(e) => {
                            setSmtpClearPassword(e.target.checked);
                            if (e.target.checked) setSmtpPassword("");
                          }}
                        />
                        <span>{t("adminMailClearPassword")}</span>
                      </label>
                      <p className="account-hint">{t("adminMailClearPasswordHint")}</p>
                    </>
                  )}
                </div>
                <div className="account-actions">
                  <button type="submit" className="primary small" disabled={savingMail} aria-busy={savingMail}>
                    {savingMail ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {savingMail ? t("working") : t("adminMailSave")}
                  </button>
                  <InlineConfirm
                    t={t}
                    triggerLabel={t("adminMailReset")}
                    prompt={t("adminMailResetConfirm")}
                    actionLabel={t("adminMailResetAction")}
                    onConfirm={resetMail}
                    busy={resettingMail}
                    disabled={savingMail || Boolean(testingMode)}
                    triggerClassName="small"
                  />
                </div>
              </form>
              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminMailTestTitle")}</h4>
                <p className="account-hint">{t("adminMailTestDraftHint")}</p>
                <label>
                  {t("adminMailTestTo")}
                  <input
                    type="email"
                    value={testTo}
                    onChange={(e) => setTestTo(e.target.value)}
                    autoComplete="off"
                    placeholder={currentUser.email ?? t("adminMailTestToPlaceholder")}
                  />
                </label>
                <p className="account-hint">
                  {currentUser.email
                    ? t("adminMailTestToDefaultHint", { email: currentUser.email })
                    : t("adminMailTestToRequiredHint")}
                </p>
                <div className="account-actions">
                  <button
                    type="button"
                    className="small"
                    onClick={() => void testMail("connection")}
                    disabled={Boolean(testingMode) || savingMail || resettingMail || mailTestCooldown > 0}
                    aria-busy={testingMode === "connection"}
                  >
                    {testingMode === "connection" ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {testingMode === "connection" ? t("working") : t("adminMailTestConnection")}
                  </button>
                  <button
                    type="button"
                    className="small"
                    onClick={() => void testMail("send")}
                    disabled={Boolean(testingMode) || savingMail || resettingMail || mailTestCooldown > 0}
                    aria-busy={testingMode === "send"}
                  >
                    {testingMode === "send" ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {testingMode === "send" ? t("working") : t("adminMailTestSend")}
                  </button>
                </div>
                {mailTestCooldown > 0 && (
                  <p className="account-hint" role="status">
                    {t("adminMailTestCooldown", { seconds: mailTestCooldown })}
                  </p>
                )}
                <div aria-live="polite">
                  {mailTestStatus && (
                    <p
                      className={`account-notice is-${mailTestStatus.tone}`}
                      role={mailTestStatus.tone === "error" ? "alert" : "status"}
                    >
                      {mailTestStatus.text}
                    </p>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </section>
        </>
      )}

      {section === "users" && (
        <div className="account-admin-users">
          <section className="account-block" aria-labelledby="account-admin-users-title">
            <div className="account-block-head">
              <h3 id="account-admin-users-title" className="account-heading">{t("adminUsersTitle")}</h3>
              <button
                type="button"
                className="small icon"
                onClick={() => void loadUsers(usersOffset, appliedQuery)}
                disabled={usersLoading}
                aria-label={t("refresh")}
                title={t("refresh")}
              >
                <IconRefresh size={14} />
              </button>
            </div>
            <form
              className="account-form account-form-inline"
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedQuery(userQuery);
                void loadUsers(0, userQuery);
              }}
            >
              <label className="account-grow">
                {t("adminSearchUsersLabel")}
                <input
                  type="search"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder={t("adminSearchUsersPlaceholder")}
                />
              </label>
              <div className="account-actions">
                <button type="submit" className="primary small" disabled={usersLoading}>
                  <IconSearch size={14} /> {t("adminSearchButton")}
                </button>
              </div>
            </form>
            {usersLoading ? (
              <LoadingState t={t} />
            ) : usersError ? (
              <div className="account-inline-error" role="alert">
                <span>{usersError}</span>
                <button type="button" className="small" onClick={() => void loadUsers(usersOffset, appliedQuery)}>
                  {t("retry")}
                </button>
              </div>
            ) : users.length === 0 ? (
              <p className="account-empty">{t("adminUsersEmpty")}</p>
            ) : (
              <>
                <p className="account-hint">{t("adminUsersCount", { from, to, total: usersTotal })}</p>
                <ul className="account-list account-user-list">
                  {users.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        className="account-user-row"
                        aria-pressed={selectedUser?.id === u.id}
                        onClick={() => chooseUser(u)}
                      >
                        <span className="account-user-main">
                          <span className="account-list-title-row">
                            <strong>{u.displayName || u.username}</strong>
                            <span className="account-muted">@{u.username}</span>
                            <span className="tfo-badge">{u.role === "admin" ? t("roleAdmin") : t("roleUser")}</span>
                            {u.disabled && (
                              <span className="tfo-badge account-badge-danger">
                                <span className="tfo-status-dot" data-tone="danger" aria-hidden="true" />
                                {t("adminUserDisabledBadge")}
                              </span>
                            )}
                          </span>
                          <span className="account-muted">
                            {t("adminUserQuota", {
                              used: formatBytes(u.usedBytes, locale),
                              quota: formatBytes(u.effectiveQuotaBytes, locale)
                            })}
                            {" · "}
                            {u.quotaBytesOverride !== null ? t("adminUserQuotaOverridden") : t("adminUserQuotaDefault")}
                            {" · "}
                            {t("adminUserDocs", { count: u.docCount })}
                            {" · "}
                            {t("adminUserPasskeys", { count: u.passkeyCount })}
                            {u.email ? ` · ${u.email}` : ""}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="account-pager">
                  <button
                    type="button"
                    className="small"
                    disabled={usersOffset <= 0 || usersLoading}
                    onClick={() => void loadUsers(Math.max(0, usersOffset - usersLimit), appliedQuery)}
                  >
                    {t("adminPrevPage")}
                  </button>
                  <button
                    type="button"
                    className="small"
                    disabled={usersOffset + usersLimit >= usersTotal || usersLoading}
                    onClick={() => void loadUsers(usersOffset + usersLimit, appliedQuery)}
                  >
                    {t("adminNextPage")}
                  </button>
                </div>
              </>
            )}
          </section>

          {selectedUser && (
            <section className="account-block" aria-labelledby="account-admin-edit-title">
              <div className="account-block-head">
                <h3 id="account-admin-edit-title" className="account-heading">
                  {t("adminUserEdit")} · @{selectedUser.username}
                </h3>
                <button type="button" className="small" onClick={() => { setSelectedUser(null); setResetResult(null); }}>
                  {t("close")}
                </button>
              </div>
              <form className="account-form" onSubmit={saveUser}>
                <div className="account-form-grid">
                  <label>
                    {t("displayName")}
                    <input
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value)}
                      maxLength={100}
                      required
                    />
                  </label>
                  <label>
                    {t("email")}
                    <input
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                      placeholder={t("emailPlaceholder")}
                    />
                  </label>
                  <label>
                    {t("roleLabel")}
                    <select value={editRole} onChange={(e) => setEditRole(e.target.value as "admin" | "user")}>
                      <option value="user">{t("roleUser")}</option>
                      <option value="admin">{t("roleAdmin")}</option>
                    </select>
                  </label>
                  <label>
                    {t("adminUserQuotaOverride")}
                    <input
                      value={editQuotaMb}
                      onChange={(e) => setEditQuotaMb(e.target.value)}
                      inputMode="decimal"
                      min="0"
                      placeholder={t("adminUserQuotaDefault")}
                    />
                  </label>
                </div>
                <p className="account-hint">{t("adminUserQuotaOverrideHint")}</p>
                <label className="account-check">
                  <input
                    type="checkbox"
                    checked={editDisabled}
                    onChange={(e) => setEditDisabled(e.target.checked)}
                  />
                  <span>{t("adminUserDisabledField")}</span>
                </label>
                <div className="account-actions">
                  <button type="submit" className="primary small" disabled={savingUser} aria-busy={savingUser}>
                    {savingUser ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {savingUser ? t("working") : t("adminUserSave")}
                  </button>
                </div>
              </form>

              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminUserResetTitle")}</h4>
                <p className="account-hint">{t("adminUserResetHint")}</p>
                <div className="account-actions">
                  <button type="button" className="small" onClick={() => void resetPassword()} disabled={resettingPassword} aria-busy={resettingPassword}>
                    {resettingPassword ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {resettingPassword ? t("working") : t("adminUserResetButton")}
                  </button>
                </div>
                {resetResult && resetResult.userId === selectedUser.id && (
                  <div className="account-token-once">
                    <p className="account-warning">
                      {t("adminUserResetPasswordShown", { username: resetResult.username })} — {t("adminUserResetPasswordOnce")}
                    </p>
                    <div className="account-token-value">
                      <code>{resetResult.password}</code>
                      <button type="button" className="small" onClick={() => void copyPassword()}>
                        <IconCopy size={14} /> {t("copy")}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="account-subblock">
                <h4 className="account-subtitle">{t("adminUserDeleteTitle")}</h4>
                <p className="account-hint">{t("adminUserDeleteHint")}</p>
                {selectedUser.id === currentUser.id ? (
                  <p className="account-hint">{t("adminUserDeleteSelf")}</p>
                ) : (
                  <div className="account-actions">
                    <InlineConfirm
                      key={selectedUser.id}
                      t={t}
                      triggerLabel={t("adminUserDeleteButton")}
                      prompt={t("adminUserDeleteConfirm", { username: selectedUser.username })}
                      actionLabel={t("adminUserDeleteAction")}
                      onConfirm={deleteUser}
                      busy={deletingUser}
                    />
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="account-block" aria-labelledby="account-admin-create-title">
            <h3 id="account-admin-create-title" className="account-heading">
              <IconPlus size={15} /> {t("adminUserCreateTitle")}
            </h3>
            <form className="account-form" onSubmit={createUser}>
              <div className="account-form-grid">
                <label>
                  {t("username")}
                  <input
                    value={createUsername}
                    onChange={(e) => setCreateUsername(e.target.value)}
                    autoComplete="off"
                    required
                  />
                </label>
                <label>
                  {t("adminUserCreatePassword")}
                  <input
                    type="password"
                    value={createPassword}
                    onChange={(e) => setCreatePassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    required
                  />
                </label>
                <label>
                  {t("displayName")}
                  <input
                    value={createDisplayName}
                    onChange={(e) => setCreateDisplayName(e.target.value)}
                    autoComplete="off"
                    maxLength={100}
                  />
                </label>
                <label>
                  {t("email")}
                  <input
                    type="email"
                    value={createEmail}
                    onChange={(e) => setCreateEmail(e.target.value)}
                    placeholder={t("emailPlaceholder")}
                    autoComplete="off"
                  />
                </label>
                <label>
                  {t("roleLabel")}
                  <select value={createRole} onChange={(e) => setCreateRole(e.target.value as "admin" | "user")}>
                    <option value="user">{t("roleUser")}</option>
                    <option value="admin">{t("roleAdmin")}</option>
                  </select>
                </label>
                <label>
                  {t("adminUserQuotaOverride")}
                  <input
                    value={createQuotaMb}
                    onChange={(e) => setCreateQuotaMb(e.target.value)}
                    inputMode="decimal"
                    min="0"
                    placeholder={t("adminUserQuotaDefault")}
                  />
                </label>
              </div>
              <p className="account-hint">{t("adminCreatePasswordHint")}</p>
              <label className="account-check">
                <input
                  type="checkbox"
                  checked={createDisabled}
                  onChange={(e) => setCreateDisabled(e.target.checked)}
                />
                <span>{t("adminUserDisabledField")}</span>
              </label>
              <div className="account-actions">
                <button type="submit" className="primary small" disabled={creatingUser} aria-busy={creatingUser}>
                  {creatingUser ? <span className="loading-spinner small" aria-hidden="true" /> : <IconPlus size={14} />}
                  {creatingUser ? t("working") : t("adminUserCreateButton")}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {section === "audit" && (
        <section className="account-block" aria-labelledby="account-admin-audit-title">
          <div className="account-block-head">
            <h3 id="account-admin-audit-title" className="account-heading">{t("adminAuditTitle")}</h3>
            <button
              type="button"
              className="small icon"
              onClick={() => void loadAudit(auditAction, auditActor, auditOutcome)}
              disabled={auditLoading}
              aria-label={t("refresh")}
              title={t("refresh")}
            >
              <IconRefresh size={14} />
            </button>
          </div>
          <form
            className="account-form account-form-inline"
            onSubmit={(e) => {
              e.preventDefault();
              void loadAudit(auditAction, auditActor, auditOutcome);
            }}
          >
            <label>
              {t("adminAuditActionFilter")}
              <input value={auditAction} onChange={(e) => setAuditAction(e.target.value)} />
            </label>
            <label>
              {t("adminAuditActorFilter")}
              <input value={auditActor} onChange={(e) => setAuditActor(e.target.value)} />
            </label>
            <label>
              {t("adminAuditOutcomeFilter")}
              <select value={auditOutcome} onChange={(e) => setAuditOutcome(e.target.value)}>
                <option value="">{t("adminAuditOutcomeAll")}</option>
                <option value="allow">{t("adminAuditOutcomeAllow")}</option>
                <option value="deny">{t("adminAuditOutcomeDeny")}</option>
                <option value="info">{t("adminAuditOutcomeInfo")}</option>
              </select>
            </label>
            <div className="account-actions">
              <button type="submit" className="primary small" disabled={auditLoading}>
                {t("adminAuditApply")}
              </button>
            </div>
          </form>
          {auditLoading ? (
            <LoadingState t={t} />
          ) : auditError ? (
            <div className="account-inline-error" role="alert">
              <span>{auditError}</span>
              <button type="button" className="small" onClick={() => void loadAudit(auditAction, auditActor, auditOutcome)}>
                {t("retry")}
              </button>
            </div>
          ) : events.length === 0 ? (
            <p className="account-empty">{t("adminAuditEmpty")}</p>
          ) : (
            <>
              <p className="account-hint">{t("adminAuditShowCount", { count: events.length })}</p>
              <ul className="account-list">
                {events.map((event, index) => {
                  const tone = event.outcome === "allow" ? "ok" : event.outcome === "deny" ? "danger" : "info";
                  const outcomeLabel =
                    event.outcome === "allow"
                      ? t("adminAuditOutcomeAllow")
                      : event.outcome === "deny"
                        ? t("adminAuditOutcomeDeny")
                        : t("adminAuditOutcomeInfo");
                  const details: string[] = [];
                  if (event.actor) details.push(`${t("adminAuditEventActor")}: ${event.actor}`);
                  if (event.target) details.push(`${t("adminAuditEventTarget")}: ${event.target}`);
                  if (event.reason) details.push(`${t("adminAuditEventReason")}: ${event.reason}`);
                  if (event.ip) details.push(`${t("adminAuditEventIp")}: ${event.ip}`);
                  if (event.correlation_id) details.push(`${t("adminAuditEventCorrelation")}: ${event.correlation_id}`);
                  if (event.metadata && Object.keys(event.metadata).length > 0) {
                    details.push(
                      `${t("adminAuditEventMetadata")}: ${Object.entries(event.metadata)
                        .map(([key, value]) => `${key}=${String(value)}`)
                        .join(", ")}`
                    );
                  }
                  return (
                    <li key={`${event.ts}-${index}`} className="account-list-row account-audit-row">
                      <div className="account-list-main">
                        <div className="account-list-title-row">
                          <code>{event.action}</code>
                          <span className={`tfo-badge account-badge-${tone}`}>
                            <span className="tfo-status-dot" data-tone={tone} aria-hidden="true" />
                            {outcomeLabel}
                          </span>
                          <time className="account-muted">{formatDateTime(event.ts, locale)}</time>
                        </div>
                        {details.length > 0 && <span className="account-muted">{details.join(" · ")}</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
