/**
 * Per-user AI provider profiles stored in account settings. API keys are
 * write-only from the browser's perspective (encrypted on the server, shown
 * only as saved/not saved) and requests are proxied by the server.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorMessage,
  csrfHeader,
  formatDateTime,
  jsonFetch,
  type AiProviderInput,
  type AiProviderKind,
  type AiProviderProfile,
  type AiProvidersResponse,
  type AiProviderTestResult,
  type Translate
} from "./account.ts";
import { InlineConfirm, LoadingState, type Notify } from "./account-ui.tsx";
import { IconKey, IconPlus, IconRefresh } from "./icons.tsx";

interface FormState {
  name: string;
  provider: AiProviderKind;
  endpoint: string;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
}

const EMPTY_FORM: FormState = {
  name: "",
  provider: "openai-compatible",
  endpoint: "",
  model: "",
  apiKey: "",
  clearApiKey: false
};

function formFromProfile(profile: AiProviderProfile): FormState {
  return {
    name: profile.name,
    provider: profile.provider,
    endpoint: profile.endpoint,
    model: profile.model,
    apiKey: "",
    clearApiKey: false
  };
}

function notifyProvidersChanged(): void {
  try {
    window.dispatchEvent(new Event("tfo-ai-providers-changed"));
  } catch {
    /* ignore */
  }
}

export function AccountAi({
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
  const [providers, setProviders] = useState<AiProviderProfile[]>([]);
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null);
  const [maxProviders, setMaxProviders] = useState(20);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AiProviderProfile | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await jsonFetch<AiProvidersResponse>("/api/account/ai/providers");
      setProviders(res.providers);
      setDefaultProfileId(res.defaultProfileId);
      setMaxProviders(res.maxProviders);
    } catch (err) {
      const message = apiErrorMessage(err, tRef.current);
      setLoadError(message);
      notifyRef.current(message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const resetForm = () => {
    setFormOpen(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  const startAdd = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const startEdit = (profile: AiProviderProfile) => {
    setEditing(profile);
    setForm(formFromProfile(profile));
    setFormOpen(true);
  };

  const updateForm = (patch: Partial<FormState>) => {
    setForm((current) => ({ ...current, ...patch }));
  };

  const saveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    const endpoint = form.endpoint.trim();
    const model = form.model.trim();
    const apiKey = form.apiKey.trim();
    if (!name) {
      notify(t("authErrorAiProviderNameInvalid"), "error");
      return;
    }
    if (!endpoint) {
      notify(t("authErrorAiProviderEndpointInvalid"), "error");
      return;
    }
    if (!model) {
      notify(t("authErrorAiProviderModelInvalid"), "error");
      return;
    }
    if (form.provider === "openai-compatible" && !apiKey && !(editing && editing.apiKeySet && !form.clearApiKey)) {
      notify(t("authErrorAiProviderKeyRequired"), "error");
      return;
    }
    if (!editing && providers.length >= maxProviders) {
      notify(t("accountAiLimitReached", { max: maxProviders }), "error");
      return;
    }
    const payload: AiProviderInput = { name, provider: form.provider, endpoint, model };
    if (apiKey) payload.apiKey = apiKey;
    if (editing && form.clearApiKey) payload.clearApiKey = true;
    setSaving(true);
    try {
      const url = editing ? `/api/account/ai/providers/${encodeURIComponent(editing.id)}` : "/api/account/ai/providers";
      await jsonFetch<{ provider: AiProviderProfile }>(url, {
        method: editing ? "PATCH" : "POST",
        headers: csrfHeader(csrf),
        body: JSON.stringify(payload)
      });
      notify(t(editing ? "accountAiSaved" : "accountAiCreated"), "ok");
      resetForm();
      await loadProviders();
      notifyProvidersChanged();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setSaving(false);
    }
  };

  const setDefault = async (profile: AiProviderProfile) => {
    setBusyId(profile.id);
    try {
      await jsonFetch<{ ok: boolean; provider: AiProviderProfile }>(
        `/api/account/ai/providers/${encodeURIComponent(profile.id)}/default`,
        { method: "POST", headers: csrfHeader(csrf), body: "{}" }
      );
      notify(t("accountAiDefaultSet"), "ok");
      await loadProviders();
      notifyProvidersChanged();
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setBusyId(null);
    }
  };

  const testProvider = async (profile: AiProviderProfile) => {
    setTestingId(profile.id);
    try {
      const res = await jsonFetch<AiProviderTestResult>(
        `/api/account/ai/providers/${encodeURIComponent(profile.id)}/test`,
        { method: "POST", headers: csrfHeader(csrf), body: "{}" }
      );
      notify(t("accountAiTestOk", { ms: res.latencyMs }), "ok");
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
    } finally {
      setTestingId(null);
    }
  };

  const deleteProvider = async (profile: AiProviderProfile): Promise<boolean> => {
    setBusyId(profile.id);
    try {
      await jsonFetch(`/api/account/ai/providers/${encodeURIComponent(profile.id)}`, {
        method: "DELETE",
        headers: csrfHeader(csrf)
      });
      notify(t("accountAiDeleted"), "ok");
      if (editing?.id === profile.id) resetForm();
      await loadProviders();
      notifyProvidersChanged();
      return true;
    } catch (err) {
      notify(apiErrorMessage(err, t), "error");
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const providerLabel = (kind: AiProviderKind) =>
    kind === "ollama" ? t("aiProviderOllama") : t("aiProviderOpenAiCompatible");

  return (
    <div className="account-section">
      <section className="account-block" aria-labelledby="account-ai-title">
        <div className="account-block-head">
          <h3 id="account-ai-title" className="account-heading">
            <IconKey size={15} /> {t("accountAiTitle")}
          </h3>
          <button
            type="button"
            className="small icon"
            onClick={() => void loadProviders()}
            disabled={loading}
            aria-label={t("refresh")}
            title={t("refresh")}
          >
            <IconRefresh size={14} />
          </button>
        </div>
        <p className="account-hint">{t("accountAiBody")}</p>
        <p className="account-warning" role="note">{t("accountAiPrivacyNote")}</p>
      </section>

      {formOpen && (
        <section className="account-block" aria-labelledby="account-ai-form-title">
          <h3 id="account-ai-form-title" className="account-heading">
            {editing ? t("accountAiEditTitle") : t("accountAiAddTitle")}
          </h3>
          <form className="account-form" onSubmit={(e) => void saveProvider(e)}>
            <div className="account-form-grid">
              <label>
                {t("accountAiName")}
                <input
                  value={form.name}
                  onChange={(e) => updateForm({ name: e.target.value })}
                  placeholder={t("accountAiNamePlaceholder")}
                  maxLength={80}
                  required
                />
              </label>
              <label>
                {t("accountAiKind")}
                <select
                  value={form.provider}
                  onChange={(e) => updateForm({ provider: e.target.value === "ollama" ? "ollama" : "openai-compatible" })}
                >
                  <option value="openai-compatible">{t("aiProviderOpenAiCompatible")}</option>
                  <option value="ollama">{t("aiProviderOllama")}</option>
                </select>
              </label>
            </div>
            <label>
              {t("accountAiEndpoint")}
              <input
                type="url"
                value={form.endpoint}
                onChange={(e) => updateForm({ endpoint: e.target.value })}
                placeholder={t("accountAiEndpointPlaceholder")}
                maxLength={2048}
                required
              />
            </label>
            <div className="account-form-grid">
              <label>
                {t("accountAiModel")}
                <input
                  value={form.model}
                  onChange={(e) => updateForm({ model: e.target.value })}
                  placeholder={t("accountAiModelPlaceholder")}
                  maxLength={200}
                  required
                />
              </label>
              <label>
                {t("accountAiKey")}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={form.apiKey}
                  disabled={form.clearApiKey}
                  onChange={(e) => updateForm({ apiKey: e.target.value, clearApiKey: false })}
                  placeholder={editing?.apiKeySet ? t("accountAiKeyKeep") : t("accountAiKeyPlaceholder")}
                  maxLength={4096}
                />
              </label>
            </div>
            {form.provider === "ollama" && <p className="account-hint">{t("accountAiKeyOllamaNote")}</p>}
            {editing && editing.apiKeySet && (
              <label className="account-check">
                <input
                  type="checkbox"
                  checked={form.clearApiKey}
                  onChange={(e) => updateForm({ clearApiKey: e.target.checked, apiKey: "" })}
                />
                <span>{t("accountAiClearKey")}</span>
              </label>
            )}
            <div className="account-actions">
              <button type="submit" className="primary small" disabled={saving} aria-busy={saving}>
                {saving ? <span className="loading-spinner small" aria-hidden="true" /> : <IconPlus size={14} />}
                {saving ? t("saving") : editing ? t("accountAiSave") : t("accountAiAdd")}
              </button>
              <button type="button" className="small" onClick={resetForm} disabled={saving}>
                {t("cancel")}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="account-block" aria-labelledby="account-ai-list-title">
        <div className="account-block-head">
          <h3 id="account-ai-list-title" className="account-heading">{t("accountAiListTitle")}</h3>
          {!formOpen && (
            <button
              type="button"
              className="small"
              onClick={startAdd}
              disabled={loading || providers.length >= maxProviders}
              title={providers.length >= maxProviders ? t("accountAiLimitReached", { max: maxProviders }) : undefined}
            >
              <IconPlus size={14} /> {t("accountAiAdd")}
            </button>
          )}
        </div>
        {loading ? (
          <LoadingState t={t} />
        ) : loadError ? (
          <div className="account-inline-error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="small" onClick={() => void loadProviders()}>
              {t("retry")}
            </button>
          </div>
        ) : providers.length === 0 ? (
          <p className="account-empty">{t("accountAiEmpty")}</p>
        ) : (
          <ul className="account-list">
            {providers.map((profile) => {
              const isDefault = profile.id === defaultProfileId || profile.isDefault;
              const busy = busyId === profile.id;
              const testing = testingId === profile.id;
              return (
                <li key={profile.id} className="account-list-row">
                  <div className="account-list-main">
                    <div className="account-list-title-row">
                      <strong>{profile.name}</strong>
                      {isDefault && (
                        <span className="tfo-badge account-badge-info">{t("accountAiDefaultBadge")}</span>
                      )}
                      <span className="tfo-badge">{providerLabel(profile.provider)}</span>
                      <span className={`tfo-badge ${profile.apiKeySet ? "account-badge-ok" : "account-badge-muted"}`}>
                        {profile.apiKeySet ? t("accountAiKeySet") : t("accountAiKeyNotSet")}
                      </span>
                    </div>
                    <span className="account-muted">
                      <code>{profile.endpoint}</code> · {profile.model}
                    </span>
                    <span className="account-muted">
                      {t("accountAiUpdatedAt", { date: formatDateTime(profile.updatedAt, locale) })}
                    </span>
                  </div>
                  <div className="account-actions">
                    {!isDefault && (
                      <button type="button" className="small" onClick={() => void setDefault(profile)} disabled={busy}>
                        {t("accountAiSetDefault")}
                      </button>
                    )}
                    <button type="button" className="small" onClick={() => void testProvider(profile)} disabled={testing || busy}>
                      {testing && <span className="loading-spinner small" aria-hidden="true" />}
                      {testing ? t("accountAiTesting") : t("accountAiTest")}
                    </button>
                    <button type="button" className="small" onClick={() => startEdit(profile)} disabled={saving}>
                      {t("accountAiEdit")}
                    </button>
                    <InlineConfirm
                      t={t}
                      triggerLabel={t("delete")}
                      prompt={t("accountAiDeleteConfirm")}
                      actionLabel={t("accountAiDeleteAction")}
                      onConfirm={() => deleteProvider(profile)}
                      busy={busy}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
