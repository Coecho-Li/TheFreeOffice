/**
 * Account profile section: display name, email verification and avatar.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  csrfHeader,
  jsonFetch,
  type PublicUser,
  type Translate
} from "./account.ts";
import { InlineConfirm, type Notify } from "./account-ui.tsx";
import { useCountdown } from "./hooks.ts";
import { IconImage } from "./icons.tsx";
import { UserAvatar } from "./UserAvatar.tsx";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

export function AccountProfile({
  user,
  t,
  csrf,
  emailConfigured,
  notify,
  onUserChange
}: {
  user: PublicUser;
  t: Translate;
  csrf: string;
  emailConfigured: boolean;
  notify: Notify;
  onUserChange: (user: PublicUser) => void;
}) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingName, setSavingName] = useState(false);
  const [emailInput, setEmailInput] = useState(user.email ?? "");
  const [savingEmail, setSavingEmail] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendCooldown, setResendCooldown] = useCountdown();
  const [removingEmail, setRemovingEmail] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDisplayName(user.displayName);
  }, [user.displayName]);

  useEffect(() => {
    setEmailInput(user.email ?? "");
  }, [user.email]);

  const saveDisplayName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      notify(t("displayNameRequired"), "error");
      return;
    }
    if (trimmed === user.displayName) return;
    setSavingName(true);
    try {
      const res = await jsonFetch<{ user: PublicUser }>("/api/account", {
        method: "PATCH",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ displayName: trimmed })
      });
      onUserChange(res.user);
      setDisplayName(res.user.displayName);
      notify(t("profileSaved"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSavingName(false);
    }
  };

  const saveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = emailInput.trim();
    if (!email) {
      notify(t("authErrorEmailInvalid"), "error");
      return;
    }
    setSavingEmail(true);
    try {
      const res = await jsonFetch<{ ok: boolean; user: PublicUser; emailVerificationSent: boolean }>("/api/account/email", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ email })
      });
      onUserChange(res.user);
      setEmailInput(res.user.email ?? email);
      setVerifyCode("");
      setResendCooldown(30);
      notify(t("profileEmailChanged", { email: res.user.email ?? email }), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSavingEmail(false);
    }
  };

  const removeEmail = async (): Promise<boolean> => {
    setRemovingEmail(true);
    try {
      const res = await jsonFetch<{ user: PublicUser }>("/api/account", {
        method: "PATCH",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ email: null })
      });
      onUserChange(res.user);
      setEmailInput("");
      setVerifyCode("");
      notify(t("profileEmailRemoved"), "ok");
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setRemovingEmail(false);
    }
  };

  const verifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = verifyCode.trim();
    if (!code) {
      notify(t("enterCodeRequired"), "error");
      return;
    }
    setVerifyingEmail(true);
    try {
      const res = await jsonFetch<{ user: PublicUser; emailVerified: boolean }>("/api/account/email/verify", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ code })
      });
      onUserChange(res.user);
      setVerifyCode("");
      notify(t("profileEmailVerifiedDone"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setVerifyingEmail(false);
    }
  };

  const resendEmail = async () => {
    setResendingEmail(true);
    try {
      await jsonFetch("/api/account/email/verify/resend", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: "{}"
      });
      setResendCooldown(30);
      notify(t("profileEmailResent"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setResendingEmail(false);
    }
  };

  const onAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!AVATAR_TYPES.has(file.type)) {
      notify(t("profileAvatarBadType"), "error");
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      notify(t("profileAvatarTooLarge"), "error");
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)) {
        notify(t("profileAvatarBadType"), "error");
        return;
      }
      setAvatarPreview(dataUrl);
    } catch {
      notify(t("authErrorGeneric"), "error");
    }
  };

  const uploadAvatar = async () => {
    if (!avatarPreview) return;
    setAvatarBusy(true);
    try {
      const res = await jsonFetch<{ user: PublicUser; avatarUrl: string | null }>("/api/account/avatar", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ dataUrl: avatarPreview })
      });
      onUserChange({ ...res.user, avatarUrl: res.avatarUrl ?? res.user.avatarUrl ?? null });
      setAvatarPreview(null);
      notify(t("profileAvatarUpdated"), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async (): Promise<boolean> => {
    setAvatarBusy(true);
    try {
      const res = await jsonFetch<{ user: PublicUser; avatarUrl: null }>("/api/account/avatar", {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      onUserChange({ ...res.user, avatarUrl: null });
      setAvatarPreview(null);
      notify(t("profileAvatarRemoved"), "ok");
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setAvatarBusy(false);
    }
  };

  const hasEmail = Boolean(user.email);
  const emailVerified = Boolean(user.emailVerified);
  const previewing = Boolean(avatarPreview);

  return (
    <div className="account-section">
      <div className="account-identity">
        <UserAvatar
          user={user}
          src={avatarPreview ?? undefined}
          size="large"
          alt={previewing ? t("profileAvatarPreviewAlt") : t("profileAvatarCurrentAlt")}
        />
        <div className="account-identity-text">
          <strong>{user.displayName || user.username}</strong>
          <span className="account-muted">@{user.username}</span>
        </div>
        <span className="role-chip">{user.role === "admin" ? t("roleAdmin") : t("roleUser")}</span>
      </div>

      <section className="account-block" aria-labelledby="account-profile-name-title">
        <h3 id="account-profile-name-title" className="account-heading">{t("accountProfile")}</h3>
        <form className="account-form" onSubmit={saveDisplayName}>
          <label>
            {t("displayName")}
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={100}
              autoComplete="name"
              required
            />
          </label>
          <p className="account-hint">{t("profileDisplayNameHint")}</p>
          <div className="account-actions">
            <button
              type="submit"
              className="primary small"
              disabled={savingName || !displayName.trim() || displayName.trim() === user.displayName}
              aria-busy={savingName}
            >
              {savingName ? <span className="loading-spinner small" aria-hidden="true" /> : null}
              {savingName ? t("working") : t("saveChanges")}
            </button>
          </div>
        </form>
      </section>

      <section className="account-block" aria-labelledby="account-profile-avatar-title">
        <h3 id="account-profile-avatar-title" className="account-heading">{t("profileAvatarTitle")}</h3>
        <p className="account-hint">{t("profileAvatarHint")}</p>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="tfo-visually-hidden"
          onChange={(e) => void onAvatarFile(e)}
          tabIndex={-1}
          aria-hidden="true"
        />
        <div className="account-actions">
          <button type="button" className="small" onClick={() => fileInputRef.current?.click()} disabled={avatarBusy}>
            <IconImage size={14} /> {t("profileAvatarChoose")}
          </button>
          {previewing && (
            <>
              <button type="button" className="primary small" onClick={() => void uploadAvatar()} disabled={avatarBusy} aria-busy={avatarBusy}>
                {avatarBusy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                {avatarBusy ? t("profileAvatarUploading") : t("profileAvatarSave")}
              </button>
              <button type="button" className="small" onClick={() => setAvatarPreview(null)} disabled={avatarBusy}>
                {t("cancel")}
              </button>
            </>
          )}
          {!previewing && user.avatarUrl && (
            <InlineConfirm
              t={t}
              triggerLabel={t("profileAvatarRemove")}
              prompt={t("profileAvatarRemoveConfirm")}
              actionLabel={t("profileAvatarRemove")}
              onConfirm={removeAvatar}
              busy={avatarBusy}
            />
          )}
        </div>
      </section>

      <section className="account-block" aria-labelledby="account-profile-email-title">
        <h3 id="account-profile-email-title" className="account-heading">{t("profileEmailTitle")}</h3>
        <div className="account-email-status">
          {hasEmail ? (
            <>
              <span className="account-email-value">{user.email}</span>
              <span className={`tfo-badge account-badge-${emailVerified ? "ok" : "warning"}`}>
                <span className="tfo-status-dot" data-tone={emailVerified ? "ok" : "warning"} aria-hidden="true" />
                {emailVerified ? t("profileEmailVerified") : t("profileEmailUnverified")}
              </span>
            </>
          ) : (
            <span className="account-muted">{t("profileEmailNone")}</span>
          )}
        </div>
        {!emailConfigured && <p className="account-hint account-warning">{t("profileEmailConfiguredOff")}</p>}
        <form className="account-form account-form-inline" onSubmit={saveEmail}>
          <label>
            {t("email")}
            <input
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder={t("emailPlaceholder")}
              autoComplete="email"
              disabled={!emailConfigured}
            />
          </label>
          <div className="account-actions">
            <button
              type="submit"
              className="small"
              disabled={savingEmail || !emailConfigured || !emailInput.trim()}
              aria-busy={savingEmail}
            >
              {savingEmail ? <span className="loading-spinner small" aria-hidden="true" /> : null}
              {hasEmail ? t("profileUpdateEmail") : t("profileAddEmail")}
            </button>
            {hasEmail && (
              <InlineConfirm
                t={t}
                triggerLabel={t("profileRemoveEmail")}
                prompt={t("profileRemoveEmailConfirm")}
                actionLabel={t("profileRemoveEmail")}
                onConfirm={removeEmail}
                busy={removingEmail}
                triggerClassName="small"
              />
            )}
          </div>
        </form>
        {hasEmail && !emailVerified && (
          <div className="account-verify-box">
            <form className="account-form account-form-inline" onSubmit={verifyEmail}>
              <label>
                {t("verificationCode")}
                <input
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder={t("codePlaceholder")}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
              </label>
              <div className="account-actions">
                <button type="submit" className="primary small" disabled={verifyingEmail || !verifyCode.trim()} aria-busy={verifyingEmail}>
                  {verifyingEmail ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                  {t("verifyEmail")}
                </button>
                <button
                  type="button"
                  className="small"
                  onClick={() => void resendEmail()}
                  disabled={resendingEmail || !emailConfigured || resendCooldown > 0}
                >
                  {resendingEmail ? <span className="loading-spinner small" aria-hidden="true" /> : null}
                  {resendCooldown > 0 ? t("resendIn", { seconds: resendCooldown }) : t("resendCode")}
                </button>
              </div>
            </form>
          </div>
        )}
        <p className="account-hint">{t("profileEmailHint")}</p>
      </section>
    </div>
  );
}
