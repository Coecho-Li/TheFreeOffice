/**
 * Shared small UI pieces for the account/settings panel.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useState } from "react";
import { copyText, downloadTextFile, type Translate } from "./account.ts";
import { IconCopy, IconDownload } from "./icons.tsx";

export type NotifyTone = "ok" | "error" | "info";
export type Notify = (text: string, tone?: NotifyTone) => void;

export function LoadingState({ t, label }: { t: Translate; label?: string }) {
  return (
    <div className="account-loading" role="status">
      <span className="loading-spinner small" aria-hidden="true" />
      <span>{label ?? t("loading")}</span>
    </div>
  );
}

export function RecoveryCodesBox({
  codes,
  t,
  notify,
  title
}: {
  codes: string[];
  t: Translate;
  notify: Notify;
  title?: string;
}) {
  const copyAll = async () => {
    const ok = await copyText(codes.join("\n"));
    notify(ok ? t("copied") : t("copyFailed"), ok ? "ok" : "error");
  };
  const download = () => {
    if (codes.length === 0) return;
    downloadTextFile("thefreeoffice-recovery-codes.txt", `${codes.join("\n")}\n`);
    notify(t("securityRecoveryDownloaded"), "ok");
  };
  return (
    <div className="account-recovery">
      {title && <h4 className="account-subtitle">{title}</h4>}
      <p className="account-warning" role="status">
        {t("securityRecoverySaveWarning")}
      </p>
      <ul className="account-code-grid" aria-label={t("securityRecoveryTitle")}>
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="account-actions">
        <button type="button" className="small" onClick={() => void copyAll()}>
          <IconCopy size={14} /> {t("securityRecoveryCopy")}
        </button>
        <button type="button" className="small" onClick={download}>
          <IconDownload size={14} /> {t("securityRecoveryDownload")}
        </button>
      </div>
    </div>
  );
}

export function InlineConfirm({
  t,
  triggerLabel,
  prompt,
  actionLabel,
  onConfirm,
  busy,
  disabled,
  triggerClassName = "small danger",
  actionClassName = "small danger"
}: {
  t: Translate;
  triggerLabel: string;
  prompt: string;
  actionLabel: string;
  onConfirm: () => Promise<boolean>;
  busy?: boolean;
  disabled?: boolean;
  triggerClassName?: string;
  actionClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className={triggerClassName} onClick={() => setOpen(true)} disabled={disabled || busy}>
        {triggerLabel}
      </button>
    );
  }
  return (
    <span className="account-confirm" role="group" aria-label={prompt}>
      <span className="account-confirm-text">{prompt}</span>
      <span className="account-confirm-actions">
        <button type="button" className="small" onClick={() => setOpen(false)} disabled={busy}>
          {t("cancel")}
        </button>
        <button
          type="button"
          className={actionClassName}
          disabled={busy}
          onClick={async () => {
            const ok = await onConfirm();
            if (ok) setOpen(false);
          }}
        >
          {busy ? <span className="loading-spinner small" aria-hidden="true" /> : null}
          {actionLabel}
        </button>
      </span>
    </span>
  );
}
