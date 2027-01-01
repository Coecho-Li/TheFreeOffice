/**
 * Personal access token management section.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  copyText,
  csrfHeader,
  formatDateTime,
  jsonFetch,
  type PatRecord,
  type Translate
} from "./account.ts";
import { InlineConfirm, LoadingState, type Notify } from "./account-ui.tsx";
import { IconCopy, IconKey, IconPlus, IconRefresh } from "./icons.tsx";

const DEFAULT_SCOPES = ["webdav", "api"];

export function AccountTokens({
  t,
  locale,
  csrf,
  notify
}: {
  t: Translate;
  locale: string;
  csrf: string;
  notify: Notify;
}) {
  const [tokens, setTokens] = useState<PatRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES);
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await jsonFetch<{ tokens: PatRecord[] }>("/api/auth/tokens");
      setTokens(res.tokens);
    } catch (err) {
      const message = apiErrorMessage(err, tRef.current);
      setLoadError(message);
      notifyRef.current(message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const toggleScope = (scope: string) => {
    setScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]));
  };

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) {
      notify(t("tokensLabelRequired"), "error");
      return;
    }
    if (scopes.length === 0) {
      notify(t("tokensScopesRequired"), "error");
      return;
    }
    setCreating(true);
    try {
      const res = await jsonFetch<{ token: string; record: PatRecord }>("/api/auth/tokens", {
        method: "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify({ label: trimmed, scopes })
      });
      setCreatedToken(res.token);
      setLabel("");
      setScopes(DEFAULT_SCOPES);
      notify(t("tokensCreated"), "ok");
      await loadTokens();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setCreating(false);
    }
  };

  const revokeToken = async (token: PatRecord): Promise<boolean> => {
    setRevokingId(token.id);
    try {
      await jsonFetch(`/api/auth/tokens/${encodeURIComponent(token.id)}`, {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      notify(t("tokensRevokedNotice"), "ok");
      await loadTokens();
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setRevokingId(null);
    }
  };

  const copyToken = async () => {
    if (!createdToken) return;
    const ok = await copyText(createdToken);
    notify(ok ? t("copied") : t("copyFailed"), ok ? "ok" : "error");
  };

  const now = Date.now();

  return (
    <div className="account-section">
      {createdToken && (
        <section className="account-block account-token-once" aria-labelledby="account-token-once-title">
          <h3 id="account-token-once-title" className="account-heading">
            <IconKey size={15} /> {t("tokensShowOnceTitle")}
          </h3>
          <p className="account-warning">{t("tokensShowOnceWarning")}</p>
          <div className="account-token-value">
            <code>{createdToken}</code>
            <button type="button" className="small" onClick={() => void copyToken()}>
              <IconCopy size={14} /> {t("tokensCopyToken")}
            </button>
          </div>
          <div className="account-actions">
            <button type="button" className="small" onClick={() => setCreatedToken(null)}>
              {t("tokensDismiss")}
            </button>
          </div>
        </section>
      )}

      <section className="account-block" aria-labelledby="account-token-create-title">
        <h3 id="account-token-create-title" className="account-heading">
          <IconKey size={15} /> {t("tokensCreateTitle")}
        </h3>
        <p className="account-hint">{t("tokensBody")}</p>
        <form className="account-form" onSubmit={createToken}>
          <label>
            {t("tokensLabel")}
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("tokensLabelPlaceholder")}
              maxLength={100}
            />
          </label>
          <fieldset className="account-fieldset">
            <legend className="account-field-label">{t("tokensScopes")}</legend>
            <div className="account-check-row">
              <label className="account-check">
                <input
                  type="checkbox"
                  checked={scopes.includes("webdav")}
                  onChange={() => toggleScope("webdav")}
                />
                <span>{t("tokensScopeWebdav")}</span>
              </label>
              <label className="account-check">
                <input
                  type="checkbox"
                  checked={scopes.includes("api")}
                  onChange={() => toggleScope("api")}
                />
                <span>{t("tokensScopeApi")}</span>
              </label>
            </div>
            <p className="account-hint">
              {t("tokensScopesHint", {
                webdav: t("tokensScopeWebdav"),
                webdavHint: t("tokensScopeWebdavHint"),
                api: t("tokensScopeApi"),
                apiHint: t("tokensScopeApiHint")
              })}
            </p>
          </fieldset>
          <div className="account-actions">
            <button type="submit" className="primary small" disabled={creating} aria-busy={creating}>
              {creating ? <span className="loading-spinner small" aria-hidden="true" /> : <IconPlus size={14} />}
              {creating ? t("tokensCreating") : t("tokensCreate")}
            </button>
          </div>
        </form>
      </section>

      <section className="account-block" aria-labelledby="account-token-list-title">
        <div className="account-block-head">
          <h3 id="account-token-list-title" className="account-heading">{t("tokensListTitle")}</h3>
          <button
            type="button"
            className="small icon"
            onClick={() => void loadTokens()}
            disabled={loading}
            aria-label={t("refresh")}
            title={t("refresh")}
          >
            <IconRefresh size={14} />
          </button>
        </div>
        {loading ? (
          <LoadingState t={t} />
        ) : loadError ? (
          <div className="account-inline-error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="small" onClick={() => void loadTokens()}>
              {t("retry")}
            </button>
          </div>
        ) : tokens.length === 0 ? (
          <p className="account-empty">{t("tokensEmpty")}</p>
        ) : (
          <ul className="account-list">
            {tokens.map((token) => {
              const revoked = Boolean(token.revokedAt);
              const expired = Boolean(token.expiresAt && token.expiresAt <= now);
              const tone = revoked || expired ? "muted" : "ok";
              const statusLabel = revoked ? t("tokensRevoked") : expired ? t("tokensExpired") : t("tokensActive");
              return (
                <li key={token.id} className="account-list-row">
                  <div className="account-list-main">
                    <div className="account-list-title-row">
                      <strong>{token.label}</strong>
                      <span className={`tfo-badge account-badge-${tone}`}>
                        <span className="tfo-status-dot" data-tone={tone} aria-hidden="true" />
                        {statusLabel}
                      </span>
                      {token.scopes.map((scope) => (
                        <span key={scope} className="tfo-badge">
                          {scope === "webdav"
                            ? t("tokensScopeWebdav")
                            : scope === "api"
                              ? t("tokensScopeApi")
                              : scope}
                        </span>
                      ))}
                    </div>
                    <span className="account-muted">
                      {t("tokensCreatedAt", { date: formatDateTime(token.createdAt, locale) })}
                      {" · "}
                      {token.lastUsedAt
                        ? t("tokensLastUsed", { date: formatDateTime(token.lastUsedAt, locale) })
                        : t("tokensNeverUsed")}
                      {token.expiresAt ? ` · ${t("tokensExpires", { date: formatDateTime(token.expiresAt, locale) })}` : ""}
                    </span>
                  </div>
                  {!revoked && !expired && (
                    <InlineConfirm
                      t={t}
                      triggerLabel={t("tokensRevoke")}
                      prompt={t("tokensRevokeConfirm")}
                      actionLabel={t("tokensRevokeAction")}
                      onConfirm={() => revokeToken(token)}
                      busy={revokingId === token.id}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
