/**
 * Account security section: password, two-factor auth, passkeys and sessions.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  b64urlToBuf,
  bufToB64url,
  copyText,
  csrfHeader,
  formatDateTime,
  isPasskeyCancellation,
  jsonFetch,
  passkeyRegistrationSupported,
  type AccountSecurity as AccountSecurityInfo,
  type PasskeyInfo,
  type SessionInfo,
  type Translate
} from "./account.ts";
import { InlineConfirm, LoadingState, RecoveryCodesBox, type Notify } from "./account-ui.tsx";
import { IconCopy, IconKey, IconRefresh, IconShield } from "./icons.tsx";

interface TotpSetupData {
  secret: string;
  otpauthUrl: string;
  expiresInSeconds: number;
  expiresAt: number;
}

interface PasskeyRegistrationOptions {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: string; alg: number }[];
  timeout: number;
  attestation: string;
  authenticatorSelection: { residentKey?: string; userVerification?: string; authenticatorAttachment?: string; requireResidentKey?: boolean };
  excludeCredentials: { type: string; id: string; transports?: string[] }[];
}

type TotpConfirmMethod = "code" | "recoveryCode" | "password";
type TotpRegenerateMethod = "code" | "password";

export function AccountSecurity({
  t,
  locale,
  csrf,
  security,
  notify,
  refreshAccount,
  onReloginRequired
}: {
  t: Translate;
  locale: string;
  csrf: string;
  security: AccountSecurityInfo;
  notify: Notify;
  refreshAccount: () => Promise<void>;
  onReloginRequired: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  const [totpSetup, setTotpSetup] = useState<TotpSetupData | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [enableCode, setEnableCode] = useState("");
  const [enablingTotp, setEnablingTotp] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [regenMethod, setRegenMethod] = useState<TotpRegenerateMethod>("code");
  const [regenValue, setRegenValue] = useState("");
  const [regenBusy, setRegenBusy] = useState(false);
  const [disableMethod, setDisableMethod] = useState<TotpConfirmMethod>("code");
  const [disableValue, setDisableValue] = useState("");
  const [disableBusy, setDisableBusy] = useState(false);

  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(true);
  const [passkeyName, setPasskeyName] = useState("");
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [removingPasskeyId, setRemovingPasskeyId] = useState<string | null>(null);
  const passkeySupported = passkeyRegistrationSupported();

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const loadPasskeys = useCallback(async () => {
    setPasskeysLoading(true);
    try {
      const res = await jsonFetch<{ passkeys: PasskeyInfo[] }>("/api/account/passkeys");
      setPasskeys(res.passkeys);
    } catch (err) {
      notifyRef.current(apiErrorMessage(err, tRef.current), "error");
    } finally {
      setPasskeysLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await jsonFetch<{ sessions: SessionInfo[] }>("/api/auth/sessions");
      setSessions(res.sessions);
    } catch (err) {
      notifyRef.current(apiErrorMessage(err, tRef.current), "error");
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPasskeys();
    void loadSessions();
  }, [loadPasskeys, loadSessions]);

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      notify(t("passwordTooShort"), "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      notify(t("passwordMismatch"), "error");
      return;
    }
    setChangingPassword(true);
    try {
      await jsonFetch("/api/auth/password", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ currentPassword, newPassword })
      });
      onReloginRequired();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setChangingPassword(false);
    }
  };

  const beginTotpSetup = async () => {
    setSetupBusy(true);
    try {
      const res = await jsonFetch<TotpSetupData>("/api/account/totp/setup", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: "{}"
      });
      setTotpSetup(res);
      setEnableCode("");
      setRecoveryCodes(null);
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSetupBusy(false);
    }
  };

  const enableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = enableCode.trim();
    if (!code) {
      notify(t("enterCodeRequired"), "error");
      return;
    }
    setEnablingTotp(true);
    try {
      const res = await jsonFetch<{ enabled: boolean; recoveryCodes: string[] }>("/api/account/totp/enable", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ code })
      });
      setTotpSetup(null);
      setEnableCode("");
      setRecoveryCodes(res.recoveryCodes);
      notify(t("securityTotpEnabledNotice"), "ok");
      await refreshAccount();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setEnablingTotp(false);
    }
  };

  const copyValue = async (value: string, okMessage: string) => {
    const ok = await copyText(value);
    notify(ok ? okMessage : t("copyFailed"), ok ? "ok" : "error");
  };

  const regenerateRecoveryCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = regenValue.trim();
    if (!value) {
      notify(t("enterCodeRequired"), "error");
      return;
    }
    setRegenBusy(true);
    try {
      const body = regenMethod === "code" ? { code: value } : { password: value };
      const res = await jsonFetch<{ recoveryCodes: string[] }>("/api/account/totp/recovery-codes", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify(body)
      });
      setRecoveryCodes(res.recoveryCodes);
      setRegenValue("");
      notify(t("securityRecoveryRegenerated"), "ok");
      await refreshAccount();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setRegenBusy(false);
    }
  };

  const disableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = disableValue.trim();
    if (!value) {
      notify(t("enterCodeRequired"), "error");
      return;
    }
    setDisableBusy(true);
    try {
      await jsonFetch("/api/account/totp/disable", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ [disableMethod]: value })
      });
      setDisableValue("");
      setRecoveryCodes(null);
      setTotpSetup(null);
      notify(t("securityTotpDisabledNotice"), "ok");
      await refreshAccount();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setDisableBusy(false);
    }
  };

  const addPasskey = async () => {
    if (!passkeySupported) {
      notify(t("securityPasskeyUnsupported"), "error");
      return;
    }
    setAddingPasskey(true);
    try {
      const options = await jsonFetch<PasskeyRegistrationOptions>("/api/account/passkeys/options", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: "{}"
      });
      const publicKey: PublicKeyCredentialCreationOptions = {
        challenge: b64urlToBuf(options.challenge),
        rp: { name: options.rp.name, id: options.rp.id },
        user: {
          id: b64urlToBuf(options.user.id),
          name: options.user.name,
          displayName: options.user.displayName
        },
        pubKeyCredParams: options.pubKeyCredParams.map((param) => ({ type: "public-key" as const, alg: param.alg })),
        timeout: options.timeout,
        attestation: options.attestation as AttestationConveyancePreference,
        authenticatorSelection: options.authenticatorSelection as AuthenticatorSelectionCriteria,
        excludeCredentials: options.excludeCredentials.map((cred) => ({
          type: "public-key" as const,
          id: b64urlToBuf(cred.id),
          ...(cred.transports && cred.transports.length > 0
            ? { transports: cred.transports as AuthenticatorTransport[] }
            : {})
        }))
      };
      const credential = await navigator.credentials.create({ publicKey });
      if (!credential) {
        notify(t("authErrorPasskeyFailed"), "error");
        return;
      }
      const pk = credential as PublicKeyCredential;
      const response = pk.response as AuthenticatorAttestationResponse & { getTransports?: () => AuthenticatorTransport[] };
      const transports = typeof response.getTransports === "function" ? response.getTransports() : undefined;
      const payload = {
        challenge: options.challenge,
        name: passkeyName.trim() || undefined,
        credential: {
          id: bufToB64url(pk.rawId),
          response: {
            clientDataJSON: bufToB64url(response.clientDataJSON),
            attestationObject: bufToB64url(response.attestationObject),
            ...(transports && transports.length > 0 ? { transports } : {})
          },
          ...(transports && transports.length > 0 ? { transports } : {})
        }
      };
      const res = await jsonFetch<{ passkey: PasskeyInfo }>("/api/account/passkeys/register", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify(payload)
      });
      setPasskeys((current) => [...current, res.passkey]);
      setPasskeyName("");
      notify(t("securityPasskeyAdded"), "ok");
      await refreshAccount();
    } catch (err) {
      if (isPasskeyCancellation(err)) notify(t("passkeyCancelled"), "info");
      else notify(apiErrorMessage(err, t), "error");
    } finally {
      setAddingPasskey(false);
    }
  };

  const removePasskey = async (passkey: PasskeyInfo): Promise<boolean> => {
    setRemovingPasskeyId(passkey.id);
    try {
      await jsonFetch(`/api/account/passkeys/${encodeURIComponent(passkey.id)}`, {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      setPasskeys((current) => current.filter((item) => item.id !== passkey.id));
      notify(t("securityPasskeyRemoved"), "ok");
      await refreshAccount();
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setRemovingPasskeyId(null);
    }
  };

  const revokeSession = async (session: SessionInfo) => {
    setRevokingSessionId(session.id);
    try {
      await jsonFetch(`/api/auth/sessions/${encodeURIComponent(session.id)}`, {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      setSessions((current) => current.filter((item) => item.id !== session.id));
      notify(t("securitySessionRevoked"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setRevokingSessionId(null);
    }
  };

  return (
    <div className="account-section">
      <section className="account-block" aria-labelledby="account-password-title">
        <h3 id="account-password-title" className="account-heading">
          <IconShield size={15} /> {t("securityPasswordTitle")}
        </h3>
        {security.hasPassword ? (
          <form className="account-form" onSubmit={changePassword}>
            <label>
              {t("currentPassword")}
              <input
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </label>
            <label>
              {t("newPassword")}
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </label>
            <label>
              {t("confirmPassword")}
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </label>
            <div className="account-actions">
              <button
                type="submit"
                className="primary small"
                disabled={changingPassword || !currentPassword || !newPassword || !confirmPassword}
                aria-busy={changingPassword}
              >
                {changingPassword ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                {changingPassword ? t("passwordChanging") : t("changePasswordButton")}
              </button>
            </div>
          </form>
        ) : (
          <p className="account-hint">{t("securityNoPassword")}</p>
        )}
      </section>

      <section className="account-block" aria-labelledby="account-totp-title">
        <div className="account-block-head">
          <h3 id="account-totp-title" className="account-heading">
            <IconShield size={15} /> {t("securityTotpTitle")}
          </h3>
          <span className={`tfo-badge account-badge-${security.totpEnabled ? "ok" : "muted"}`}>
            <span className="tfo-status-dot" data-tone={security.totpEnabled ? "ok" : "muted"} aria-hidden="true" />
            {security.totpEnabled ? t("securityTotpStatusOn") : t("securityTotpStatusOff")}
          </span>
        </div>
        <p className="account-status-text">
          {security.totpEnabled
            ? t("securityTotpRecoveryRemaining", { count: security.recoveryCodesRemaining })
            : t("securityTotpOff")}
        </p>

        {recoveryCodes && (
          <div className="account-recovery-wrap">
            <RecoveryCodesBox codes={recoveryCodes} t={t} notify={notify} title={t("securityRecoveryTitle")} />
            <div className="account-actions">
              <button type="button" className="small" onClick={() => setRecoveryCodes(null)}>
                {t("securityRecoveryDismiss")}
              </button>
            </div>
          </div>
        )}

        {!security.totpEnabled && !totpSetup && (
          <div className="account-actions">
            <button type="button" className="small" onClick={() => void beginTotpSetup()} disabled={setupBusy} aria-busy={setupBusy}>
              {setupBusy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
              {setupBusy ? t("securityTotpSetupLoading") : t("securityTotpSetupButton")}
            </button>
          </div>
        )}

        {!security.totpEnabled && totpSetup && (
          <div className="account-setup">
            <h4 className="account-subtitle">{t("securityTotpSetupTitle")}</h4>
            <p className="account-hint">{t("securityTotpSetupBody")}</p>
            <div className="account-secret-row">
              <span className="account-field-label">{t("securityTotpSecretLabel")}</span>
              <code className="account-secret">{totpSetup.secret}</code>
              <button
                type="button"
                className="small"
                onClick={() => void copyValue(totpSetup.secret, t("copied"))}
                aria-label={t("securityTotpCopySecret")}
              >
                <IconCopy size={14} /> {t("copy")}
              </button>
            </div>
            <div className="account-secret-row">
              <span className="account-field-label">
                {t("securityTotpOtpauthLabel")}
                <small className="account-term">{t("securityTotpOtpauthSmall")}</small>
              </span>
              <code className="account-otpauth">{totpSetup.otpauthUrl}</code>
              <button
                type="button"
                className="small"
                onClick={() => void copyValue(totpSetup.otpauthUrl, t("copied"))}
                aria-label={t("securityTotpCopyLink")}
              >
                <IconCopy size={14} /> {t("copy")}
              </button>
            </div>
            <p className="account-hint">{t("securityTotpManualHint")}</p>
            <p className="account-hint">{t("securityTotpExpires")}</p>
            <form className="account-form account-form-inline" onSubmit={enableTotp}>
              <label>
                {t("totpCodeLabel")}
                <input
                  value={enableCode}
                  onChange={(e) => setEnableCode(e.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder={t("codePlaceholder")}
                />
              </label>
              <div className="account-actions">
                <button type="submit" className="primary small" disabled={enablingTotp || !enableCode.trim()} aria-busy={enablingTotp}>
                  {enablingTotp ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                  {t("securityTotpEnableButton")}
                </button>
                <button type="button" className="small" onClick={() => { setTotpSetup(null); setEnableCode(""); }} disabled={enablingTotp}>
                  {t("securityTotpCancelSetup")}
                </button>
              </div>
            </form>
          </div>
        )}

        {security.totpEnabled && (
          <>
            <div className="account-subblock">
              <h4 className="account-subtitle">{t("securityRecoveryRegenerateTitle")}</h4>
              <p className="account-hint">{t("securityRecoveryRegenerateHint")}</p>
              <form className="account-form account-form-inline" onSubmit={regenerateRecoveryCodes}>
                <label>
                  {t("securityTotpDisableMethod")}
                  <select value={regenMethod} onChange={(e) => setRegenMethod(e.target.value as TotpRegenerateMethod)}>
                    <option value="code">{t("securityTotpMethodCode")}</option>
                    {security.hasPassword && <option value="password">{t("securityTotpMethodPassword")}</option>}
                  </select>
                </label>
                <label>
                  {regenMethod === "code" ? t("totpCodeLabel") : t("password")}
                  <input
                    type={regenMethod === "password" ? "password" : "text"}
                    autoComplete={regenMethod === "password" ? "current-password" : "one-time-code"}
                    inputMode={regenMethod === "code" ? "numeric" : undefined}
                    value={regenValue}
                    onChange={(e) => setRegenValue(e.target.value)}
                  />
                </label>
                <div className="account-actions">
                  <button type="submit" className="small" disabled={regenBusy || !regenValue.trim()} aria-busy={regenBusy}>
                    {regenBusy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {t("securityRecoveryRegenerateButton")}
                  </button>
                </div>
              </form>
            </div>
            <div className="account-subblock">
              <h4 className="account-subtitle">{t("securityTotpDisableTitle")}</h4>
              <p className="account-hint">{t("securityTotpDisableHint")}</p>
              <form className="account-form account-form-inline" onSubmit={disableTotp}>
                <label>
                  {t("securityTotpDisableMethod")}
                  <select
                    value={disableMethod}
                    onChange={(e) => setDisableMethod(e.target.value as TotpConfirmMethod)}
                  >
                    <option value="code">{t("securityTotpMethodCode")}</option>
                    <option value="recoveryCode">{t("securityTotpMethodRecovery")}</option>
                    {security.hasPassword && <option value="password">{t("securityTotpMethodPassword")}</option>}
                  </select>
                </label>
                <label>
                  {disableMethod === "code"
                    ? t("totpCodeLabel")
                    : disableMethod === "recoveryCode"
                      ? t("recoveryCodeLabel")
                      : t("password")}
                  <input
                    type={disableMethod === "password" ? "password" : "text"}
                    autoComplete={disableMethod === "password" ? "current-password" : "one-time-code"}
                    inputMode={disableMethod === "code" ? "numeric" : undefined}
                    value={disableValue}
                    onChange={(e) => setDisableValue(e.target.value)}
                  />
                </label>
                <div className="account-actions">
                  <button type="submit" className="small danger" disabled={disableBusy || !disableValue.trim()} aria-busy={disableBusy}>
                    {disableBusy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {t("securityTotpDisableButton")}
                  </button>
                </div>
              </form>
            </div>
          </>
        )}
      </section>

      <section className="account-block" aria-labelledby="account-passkeys-title">
        <h3 id="account-passkeys-title" className="account-heading">
          <IconKey size={15} /> {t("securityPasskeysTitle")}
        </h3>
        <p className="account-hint">{t("securityPasskeysBody")}</p>
        <small className="account-term">{t("securityPasskeysStandard")}</small>
        {!passkeySupported && <p className="account-warning">{t("securityPasskeyUnsupported")}</p>}
        <div className="account-form account-form-inline">
          <label>
            {t("securityPasskeyNameLabel")}
            <input
              value={passkeyName}
              onChange={(e) => setPasskeyName(e.target.value)}
              placeholder={t("securityPasskeyNamePlaceholder")}
              maxLength={100}
              disabled={!passkeySupported || addingPasskey}
            />
          </label>
          <div className="account-actions">
            <button
              type="button"
              className="primary small"
              onClick={() => void addPasskey()}
              disabled={!passkeySupported || addingPasskey}
              aria-busy={addingPasskey}
            >
              {addingPasskey ? <span className="loading-spinner small" aria-hidden="true" /> : null}
              {addingPasskey ? t("securityPasskeyAdding") : t("securityPasskeyAdd")}
            </button>
          </div>
        </div>
        {passkeysLoading ? (
          <LoadingState t={t} />
        ) : passkeys.length === 0 ? (
          <p className="account-empty">{t("securityPasskeyNone")}</p>
        ) : (
          <ul className="account-list">
            {passkeys.map((passkey) => (
              <li key={passkey.id} className="account-list-row">
                <div className="account-list-main">
                  <strong>{passkey.name}</strong>
                  <span className="account-muted">
                    {t("securityPasskeyCreated", { date: formatDateTime(passkey.createdAt, locale) })} ·{" "}
                    {passkey.lastUsedAt
                      ? t("securityPasskeyLastUsed", { date: formatDateTime(passkey.lastUsedAt, locale) })
                      : t("securityPasskeyNeverUsed")}
                  </span>
                </div>
                <InlineConfirm
                  t={t}
                  triggerLabel={t("securityPasskeyRemove")}
                  prompt={t("securityPasskeyRemoveConfirm")}
                  actionLabel={t("securityPasskeyRemoveAction")}
                  onConfirm={() => removePasskey(passkey)}
                  busy={removingPasskeyId === passkey.id}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="account-block" aria-labelledby="account-sessions-title">
        <div className="account-block-head">
          <div>
            <h3 id="account-sessions-title" className="account-heading">{t("securitySessionsTitle")}</h3>
            <small className="account-term">{t("securitySessionsSubtitle")}</small>
          </div>
          <button
            type="button"
            className="small icon"
            onClick={() => void loadSessions()}
            disabled={sessionsLoading}
            aria-label={t("refresh")}
            title={t("refresh")}
          >
            <IconRefresh size={14} />
          </button>
        </div>
        {sessionsLoading ? (
          <LoadingState t={t} />
        ) : sessions.length === 0 ? (
          <p className="account-empty">{t("securitySessionsEmpty")}</p>
        ) : (
          <ul className="account-list">
            {sessions.map((session) => (
              <li key={session.id} className="account-list-row">
                <div className="account-list-main">
                  <strong>{session.userAgent || t("securitySessionUnknownDevice")}</strong>
                  <span className="account-muted">
                    {t("securitySessionCreated", { date: formatDateTime(session.createdAt, locale) })} ·{" "}
                    {t("securitySessionExpires", { date: formatDateTime(session.expiresAt, locale) })}
                    {session.ip ? ` · ${session.ip}` : ""}
                  </span>
                </div>
                {session.current ? (
                  <span className="tfo-badge account-badge-ok">
                    <span className="tfo-status-dot" data-tone="ok" aria-hidden="true" />
                    {t("securitySessionCurrent")}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="small danger"
                    onClick={() => void revokeSession(session)}
                    disabled={revokingSessionId === session.id}
                  >
                    {revokingSessionId === session.id ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                    {t("securitySessionRevoke")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
