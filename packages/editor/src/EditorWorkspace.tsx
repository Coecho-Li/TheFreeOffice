/**
 * Shared document workspace used by both desktop and mobile shells.
 * Visual canvas + semantic mirror + structured accessible editing surface.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useMemo, useState } from "react";
import {
  applyCommand,
  type DocData,
  type Permission,
  type ViewApiClient
} from "@tfo/core";
import { EditorCanvas } from "./EditorCanvas.tsx";
import { A11yMirror, InputProxy } from "./A11yMirror.tsx";
import { AiSidebar } from "./AiSidebar.tsx";
import { useViewConnection } from "./hooks.ts";

export interface EditorWorkspaceProps {
  client: ViewApiClient;
  connect: () => Promise<void>;
  mode: "desktop" | "mobile";
  t: (key: string, values?: Record<string, string | number>) => string;
  locale: string;
  onSave?: () => Promise<unknown>;
  onClose?: () => void;
  title?: string;
}

function blockText(doc: DocData, id: string): string {
  if (doc.kind === "writer") return doc.writer?.blocks.find((b) => b.id === id)?.text ?? "";
  if (doc.kind === "pdf") return doc.pdf?.pages.find((p) => p.id === id)?.text ?? "";
  if (doc.kind === "calc") {
    const [r, c] = id.split(",").map(Number);
    return doc.calc?.sheet.cells[`${r},${c}`] ?? "";
  }
  return "";
}

export function EditorWorkspace({ client, connect, mode, t, locale, onSave, onClose, title }: EditorWorkspaceProps) {
  const [doc, setDoc] = useState<DocData | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [a11yVisible, setA11yVisible] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const { state, permission, rev } = useViewConnection(client, connect, (d) => {
    setDoc(d);
    setSelectedId((prev) => prev || (d.writer?.blocks[0]?.id ?? d.pdf?.pages[0]?.id ?? "0,0"));
  });

  const connState = state as "disconnected" | "connecting" | "connected" | "readonly" | "reconnecting";
  const stateTone = connState === "connected" ? "ok" : connState === "readonly" ? "warning" : connState === "reconnecting" || connState === "connecting" ? "info" : "danger";
  const stateLabel =
    connState === "connected" ? t("connected") : connState === "readonly" ? t("readonly") : connState === "reconnecting" || connState === "connecting" ? t("reconnecting") : t("disconnected");
  const readonly = permission === "viewer";

  const send = (kind: string, payload: Record<string, unknown>) => {
    if (!doc || readonly) return;
    try {
      // Optimistic local application; server ack/sync is authoritative.
      const local = applyCommand(doc, kind, payload);
      setDoc(local.doc);
      client.sendCommand(kind, payload);
    } catch (err) {
      console.error("command failed locally", err);
    }
  };

  const replaceText = (targetId: string, next: string) => {
    if (!doc) return;
    const prev = blockText(doc, targetId);
    if (prev === next) return;
    let start = 0;
    while (start < prev.length && start < next.length && prev[start] === next[start]) start++;
    let prevEnd = prev.length;
    let nextEnd = next.length;
    while (prevEnd > start && nextEnd > start && prev[prevEnd - 1] === next[nextEnd - 1]) {
      prevEnd--;
      nextEnd--;
    }
    const removed = prevEnd - start;
    const inserted = next.slice(start, nextEnd);
    // Apply both in one optimistic step; server receives two ordered commands.
    let working = doc;
    if (removed > 0) {
      working = applyCommand(working, "text.delete", { targetId, offset: start, length: removed }).doc;
      client.sendCommand("text.delete", { targetId, offset: start, length: removed });
    }
    if (inserted) {
      working = applyCommand(working, "text.insert", { targetId, offset: start, text: inserted }).doc;
      client.sendCommand("text.insert", { targetId, offset: start, text: inserted });
    }
    setDoc(working);
  };

  const selectedText = useMemo(() => {
    if (!doc) return "";
    if (doc.kind === "writer") return doc.writer?.blocks.find((b) => b.id === selectedId)?.text ?? "";
    if (doc.kind === "pdf") return doc.pdf?.pages.find((p) => p.id === selectedId)?.text ?? "";
    return "";
  }, [doc, selectedId]);

  const doSave = async () => {
    setSaveState("saving");
    try {
      if (onSave) await onSave();
      else await client.save();
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  };

  if (!doc) {
    return (
      <div className="tfo-editor-loading" role="status">
        {t("reconnecting")}…
      </div>
    );
  }

  return (
    <div className={`tfo-editor tfo-editor-${mode}`} data-testid="editor-workspace">
      <header className="tfo-editor-head">
        {onClose && (
          <button type="button" className="icon" aria-label={t("menu")} onClick={onClose}>
            ←
          </button>
        )}
        <h1 className="tfo-doc-title">{doc.title || title}</h1>
        <span className="tfo-badge">
          <span className="tfo-status-dot" data-tone={stateTone} aria-hidden="true" />
          {stateLabel}
        </span>
        {readonly && <span className="tfo-badge">{t("readOnlyBadge")}</span>}
        <span className="tfo-muted tfo-rev">rev {rev}</span>
        <div className="tfo-head-actions">
          <button type="button" disabled={readonly} onClick={() => send("undo", {})} title={t("undo")}>
            {t("undo")}
          </button>
          <button type="button" disabled={readonly} onClick={() => send("redo", {})} title={t("redo")}>
            {t("redo")}
          </button>
          <button type="button" disabled={readonly || saveState === "saving"} onClick={doSave}>
            {saveState === "saving" ? t("saving") : saveState === "saved" ? t("saved") : t("save")}
          </button>
          <button type="button" aria-pressed={a11yVisible} onClick={() => setA11yVisible((v) => !v)}>
            A11y
          </button>
          <button type="button" aria-pressed={aiOpen} onClick={() => setAiOpen((v) => !v)}>
            {t("aiAssistant")}
          </button>
        </div>
      </header>

      <div className="tfo-editor-body">
        <main className="tfo-editor-main">
          <div className="tfo-canvas-wrap">
            <EditorCanvas doc={doc} selectedId={selectedId} permission={permission as Permission} locale={locale} zoom={mode === "mobile" ? 0.52 : 1} width={mode === "mobile" ? 720 : 900} />
            <A11yMirror doc={doc} selectedId={selectedId} onSelect={setSelectedId} t={t} />
            <InputProxy
              selectedId={selectedId}
              permission={permission as Permission}
              t={t}
              onText={(text) => {
                if (doc.kind === "writer" || doc.kind === "pdf") replaceText(selectedId, blockText(doc, selectedId) + text);
              }}
              onBackspace={() => {
                if (doc.kind === "writer" || doc.kind === "pdf") {
                  const cur = blockText(doc, selectedId);
                  if (cur.length > 0) replaceText(selectedId, cur.slice(0, -1));
                }
              }}
            />
          </div>
          {a11yVisible && (
            <section className="tfo-a11y-panel" aria-label="Semantic mirror">
              <h2>Semantic mirror</h2>
              <p className="tfo-muted" data-testid="a11y-panel-text">
                {selectedText || doc.title}
              </p>
            </section>
          )}
          <StructuredEditor doc={doc} selectedId={selectedId} onSelect={setSelectedId} readonly={readonly} t={t} send={send} replaceText={replaceText} />
        </main>
        <AiSidebar
          t={t}
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          selectedText={selectedText}
          onApply={(text) => {
            if (doc.kind === "writer" || doc.kind === "pdf") replaceText(selectedId, text);
          }}
        />
      </div>
    </div>
  );
}

interface StructuredProps {
  doc: DocData;
  selectedId: string;
  onSelect: (id: string) => void;
  readonly: boolean;
  t: (key: string, values?: Record<string, string | number>) => string;
  send: (kind: string, payload: Record<string, unknown>) => void;
  replaceText: (targetId: string, next: string) => void;
}

function StructuredEditor({ doc, selectedId, onSelect, readonly, t, send, replaceText }: StructuredProps) {
  if (doc.kind === "writer") {
    return (
      <section className="tfo-structured" aria-label={t("editor")}>
        {(doc.writer?.blocks ?? []).map((b) => (
          <div key={b.id} className={`tfo-block ${selectedId === b.id ? "selected" : ""}`} onClick={() => onSelect(b.id)}>
            <div className="tfo-block-controls">
              <select
                aria-label="Block type"
                disabled={readonly}
                value={b.type}
                onChange={(e) => send("format.block", { targetId: b.id, blockType: e.target.value, level: 1 })}
              >
                <option value="paragraph">{t("paragraphBlock")}</option>
                <option value="heading">{t("boldBlock")}</option>
                <option value="list">List</option>
              </select>
            </div>
            <textarea
              aria-label={`Block ${b.type}`}
              rows={b.type === "heading" ? 1 : 2}
              readOnly={readonly}
              value={b.text}
              onFocus={() => onSelect(b.id)}
              onChange={(e) => replaceText(b.id, e.target.value)}
            />
          </div>
        ))}
      </section>
    );
  }
  if (doc.kind === "calc") {
    const sheet = doc.calc!.sheet;
    const rows = Math.min(sheet.rows, 12);
    const cols = Math.min(sheet.cols, 6);
    return (
      <section className="tfo-structured" aria-label={t("calc")}>
        <table className="tfo-sheet" role="grid" aria-label={sheet.name}>
          <tbody>
            {Array.from({ length: rows }, (_, r) => (
              <tr key={r}>
                {Array.from({ length: cols }, (_, c) => {
                  const key = `${r},${c}`;
                  return (
                    <td key={c}>
                      <input
                        aria-label={`${String.fromCharCode(65 + c)}${r + 1}`}
                        readOnly={readonly}
                        value={sheet.cells[key] ?? ""}
                        onFocus={() => onSelect(key)}
                        onChange={(e) => {
                          setSelectedIdSafe(onSelect, key);
                          send("calc.set", { row: r, col: c, value: e.target.value });
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }
  if (doc.kind === "impress") {
    return (
      <section className="tfo-structured" aria-label={t("impress")}>
        {(doc.impress?.slides ?? []).map((s, i) => (
          <fieldset key={s.id} className="tfo-slide-edit">
            <legend>Slide {i + 1}</legend>
            <label>
              Title
              <input readOnly={readonly} value={s.title} onChange={(e) => send("slide.update", { slideId: s.id, title: e.target.value })} />
            </label>
            <label>
              Body
              <textarea readOnly={readonly} rows={3} value={s.body} onChange={(e) => send("slide.update", { slideId: s.id, body: e.target.value })} />
            </label>
            <label>
              Notes
              <textarea readOnly={readonly} rows={2} value={s.notes ?? ""} onChange={(e) => send("slide.update", { slideId: s.id, notes: e.target.value })} />
            </label>
          </fieldset>
        ))}
      </section>
    );
  }
  return (
    <section className="tfo-structured" aria-label={t("pdf")}>
      {(doc.pdf?.pages ?? []).map((p, i) => (
        <label key={p.id} className="tfo-pdf-page">
          Page {i + 1}
          <textarea aria-label={`Page ${i + 1}`} rows={6} readOnly={readonly} value={p.text} onFocus={() => onSelect(p.id)} onChange={(e) => replaceText(p.id, e.target.value)} />
        </label>
      ))}
    </section>
  );
}

function setSelectedIdSafe(fn: (id: string) => void, id: string) {
  fn(id);
}
