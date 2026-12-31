/**
 * WebDAV sync conflict dialog (0019/0022): four explicit choices, default
 * defer/ask never silently overwrites user data.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { ConflictChoice } from "@tfo/core";

export interface ConflictDialogProps {
  fileName: string;
  t: (key: string, values?: Record<string, string | number>) => string;
  onChoose: (choice: ConflictChoice) => void;
}

export function ConflictDialog({ fileName, t, onChoose }: ConflictDialogProps) {
  return (
    <div className="tfo-dialog-backdrop" role="presentation">
      <div className="tfo-dialog tfo-card" role="alertdialog" aria-modal="true" aria-labelledby="tfo-conflict-title" aria-describedby="tfo-conflict-body">
        <h2 id="tfo-conflict-title">{t("syncConflictTitle")}</h2>
        <p id="tfo-conflict-body">{t("syncConflictBody", { name: fileName })}</p>
        <div className="tfo-conflict-actions">
          <button type="button" onClick={() => onChoose("use-local")}>
            {t("useLocal")}
          </button>
          <button type="button" onClick={() => onChoose("use-remote")}>
            {t("useRemote")}
          </button>
          <button type="button" onClick={() => onChoose("keep-both")}>
            {t("keepBoth")}
          </button>
          <button type="button" className="primary" autoFocus onClick={() => onChoose("defer")}>
            {t("defer")}
          </button>
        </div>
      </div>
    </div>
  );
}
