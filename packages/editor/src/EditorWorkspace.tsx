/**
 * Shared document workspace used by both desktop and mobile shells.
 * Full office chrome: title bar, ribbon tabs/groups, navigation pane,
 * rich document surface, right tool rail, smart AI sidebar, find bar,
 * command palette and status bar.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  applyCommand,
  newId,
  plainText,
  type AiAttribution,
  type AiDocumentCommand,
  type DocData,
  type DocKind,
  type Permission,
  type Slide,
  type ViewApiClient,
  type WriterBlock
} from "@tfo/core";
import { A11yMirror } from "./A11yMirror.tsx";
import { AiSidebar } from "./AiSidebar.tsx";
import { DocumentSurface, colName, paginateWriter } from "./DocumentSurface.tsx";
import { useViewConnection } from "./hooks.ts";
import {
  IconA11y,
  IconAlignCenter,
  IconAlignJustify,
  IconAlignLeft,
  IconAlignRight,
  IconBold,
  IconCalc,
  IconCheck,
  IconChevronLeft,
  IconClose,
  IconCopy,
  IconCut,
  IconDownload,
  IconEye,
  IconFile,
  IconFit,
  IconImpress,
  IconInfo,
  IconItalic,
  IconLayout,
  IconList,
  IconLogo,
  IconMenu,
  IconMinus,
  IconMore,
  IconPaste,
  IconPdf,
  IconPlus,
  IconPrint,
  IconRedo,
  IconSave,
  IconSearch,
  IconSlideAdd,
  IconSparkles,
  IconStrike,
  IconTrash,
  IconUnderline,
  IconUndo,
  IconWriter
} from "./icons.tsx";

export interface EditorWorkspaceProps {
  client: ViewApiClient;
  connect: () => Promise<void>;
  mode: "desktop" | "mobile";
  t: (key: string, values?: Record<string, string | number>) => string;
  locale: string;
  onSave?: () => Promise<unknown>;
  onClose?: () => void;
  title?: string;
  username?: string;
}

type RibbonTab = "file" | "home" | "insert" | "layout" | "review" | "view";

const TABS_BY_KIND: Record<DocKind, RibbonTab[]> = {
  writer: ["file", "home", "insert", "layout", "review", "view"],
  calc: ["file", "home", "insert", "review", "view"],
  impress: ["file", "home", "insert", "review", "view"],
  pdf: ["file", "home", "review", "view"]
};

const TAB_LABEL: Record<RibbonTab, string> = {
  file: "fileTab",
  home: "home",
  insert: "insert",
  layout: "layout",
  review: "review",
  view: "viewTab"
};

const FONT_FAMILIES = ["Inter", "Noto Sans", "Noto Serif", "Liberation Serif", "Carlito", "Caladea"];
const FONT_SIZES = [11, 12, 14, 16, 18, 19, 20, 24, 28, 30, 32, 36, 40];

function kindIcon(kind: DocKind, size = 18) {
  if (kind === "calc") return <IconCalc size={size} />;
  if (kind === "impress") return <IconImpress size={size} />;
  if (kind === "pdf") return <IconPdf size={size} />;
  return <IconWriter size={size} />;
}

function defaultSelection(doc: DocData): string {
  if (doc.kind === "writer") return doc.writer?.blocks[0]?.id ?? "";
  if (doc.kind === "calc") return "0,0";
  if (doc.kind === "impress") return doc.impress?.slides[0]?.id ?? "";
  return doc.pdf?.pages[0]?.id ?? "";
}

function hasSelection(doc: DocData, id: string): boolean {
  if (!id) return false;
  if (doc.kind === "writer") return Boolean(doc.writer?.blocks.some((b) => b.id === id));
  if (doc.kind === "calc") return /^\d+,\d+$/.test(id);
  if (doc.kind === "impress") return Boolean(doc.impress?.slides.some((s) => s.id === id));
  return Boolean(doc.pdf?.pages.some((p) => p.id === id));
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

function countWords(text: string, locale: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (locale.startsWith("zh")) return trimmed.replace(/\s+/g, "").length;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function docPlainText(doc: DocData | null): string {
  if (!doc) return "";
  return plainText(doc);
}

function ribbonButton({
  icon,
  label,
  onClick,
  active,
  disabled,
  title
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      className={`ribbon-btn${active ? " is-active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      aria-label={label}
      aria-pressed={active}
    >
      <span className="ribbon-btn-icon">{icon}</span>
      <span className="ribbon-btn-label">{label}</span>
    </button>
  );
}

function ribbonTool({
  icon,
  label,
  onClick,
  active,
  disabled
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`ribbon-tool${active ? " is-active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
    >
      {icon}
    </button>
  );
}

function RibbonGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ribbon-group">
      <div className="ribbon-group-body">{children}</div>
      <div className="ribbon-group-label">{label}</div>
    </div>
  );
}

export function EditorWorkspace({ client, connect, mode, t, locale, onSave, onClose, title, username }: EditorWorkspaceProps) {
  const [doc, setDoc] = useState<DocData | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<RibbonTab>("home");
  const [navOpen, setNavOpen] = useState(mode === "desktop");
  const [a11yVisible, setA11yVisible] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [titleDraft, setTitleDraft] = useState(title ?? "");
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const pendingSync = useRef<Set<string>>(new Set());
  const surfaceRef = useRef<HTMLElement | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }, []);

  useEffect(() => {
    return () => window.clearTimeout(toastTimer.current);
  }, []);

  const { state, permission, rev } = useViewConnection(client, connect, (d) => {
    setDoc(d);
    setSelectedId((prev) => (hasSelection(d, prev) ? prev : defaultSelection(d)));
    setTitleDraft((prev) => prev || d.title);
  });

  useEffect(() => {
    if (doc) setTitleDraft(doc.title);
  }, [doc?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const offAck = client.on("ack", (ack) => {
      if (pendingSync.current.has(ack.txn_id)) {
        pendingSync.current.delete(ack.txn_id);
        client
          .sync()
          .then((snap) => setDoc(snap.data))
          .catch(() => undefined);
      } else if (ack.status === "rejected") {
        showToast(ack.error?.message ?? t("saveStatusError"));
        client
          .sync()
          .then((snap) => setDoc(snap.data))
          .catch(() => undefined);
      }
    });
    return () => offAck();
  }, [client, showToast, t]);

  const connState = state as "disconnected" | "connecting" | "connected" | "readonly" | "reconnecting";
  const stateTone = connState === "connected" ? "ok" : connState === "readonly" ? "warning" : connState === "reconnecting" || connState === "connecting" ? "info" : "danger";
  const stateLabel =
    connState === "connected"
      ? t("connected")
      : connState === "readonly"
        ? t("readonly")
        : connState === "reconnecting" || connState === "connecting"
          ? t("reconnecting")
          : t("disconnected");
  const readonly = permission === "viewer";

  /* ---------------------------- local commands ---------------------------- */

  const send = useCallback(
    (kind: string, payload: Record<string, unknown>) => {
      if (!doc || readonly) return;
      try {
        setDoc((prev) => (prev ? applyCommand(prev, kind, payload).doc : prev));
      } catch (err) {
        console.error("command failed locally", err);
        return;
      }
      try {
        client.sendCommand(kind, payload);
      } catch (err) {
        console.error("command send failed", err);
      }
    },
    [client, doc, readonly]
  );

  const replaceText = useCallback(
    (targetId: string, next: string) => {
      if (!doc || readonly) return;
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
      let working = doc;
      try {
        if (removed > 0) working = applyCommand(working, "text.delete", { targetId, offset: start, length: removed }).doc;
        if (inserted) working = applyCommand(working, "text.insert", { targetId, offset: start, text: inserted }).doc;
      } catch (err) {
        console.error("text edit failed", err);
        return;
      }
      setDoc(working);
      try {
        if (removed > 0) client.sendCommand("text.delete", { targetId, offset: start, length: removed });
        if (inserted) client.sendCommand("text.insert", { targetId, offset: start, text: inserted });
      } catch (err) {
        console.error("text edit send failed", err);
      }
    },
    [client, doc, readonly]
  );

  const updateBlock = useCallback(
    (targetId: string, patch: Record<string, unknown>) => send("format.block", { targetId, ...patch }),
    [send]
  );

  const addBlockAfter = useCallback(
    (afterId: string, type: "paragraph" | "heading" | "list" = "paragraph", text = "") => {
      if (!doc || doc.kind !== "writer" || readonly) return;
      const id = newId("b");
      send("writer.addBlock", { id, afterId, blockType: type, text, ...(type === "heading" ? { level: 1 } : {}) });
      setSelectedId(id);
      requestAnimationFrame(() => {
        surfaceRef.current?.querySelector<HTMLTextAreaElement>(`[data-block-id="${id}"] textarea`)?.focus();
      });
    },
    [doc, readonly, send]
  );

  const deleteBlock = useCallback(
    (targetId: string) => {
      if (!doc || doc.kind !== "writer" || readonly) return;
      const blocks = doc.writer?.blocks ?? [];
      const index = blocks.findIndex((b) => b.id === targetId);
      if (index < 0 || blocks.length <= 1) return;
      const neighbor = blocks[index + 1] ?? blocks[index - 1];
      send("writer.deleteBlock", { targetId });
      if (neighbor) setSelectedId(neighbor.id);
    },
    [doc, readonly, send]
  );

  const setCell = useCallback(
    (row: number, col: number, value: string, select = true) => {
      if (doc?.kind === "calc" && select) setSelectedId(`${row},${col}`);
      send("calc.set", { row, col, value });
    },
    [doc?.kind, send]
  );

  const updateSlide = useCallback(
    (slideId: string, patch: { title?: string; body?: string; notes?: string }) => send("slide.update", { slideId, ...patch }),
    [send]
  );

  const addSlide = useCallback(
    (titleText?: string, bodyText?: string) => {
      if (!doc || doc.kind !== "impress" || readonly) return;
      const id = newId("s");
      const afterId = selectedId || doc.impress?.slides.at(-1)?.id;
      send("impress.addSlide", { id, afterId, title: titleText ?? t("newSlideTitle"), body: bodyText ?? "" });
      setSelectedId(id);
    },
    [doc, readonly, selectedId, send, t]
  );

  const deleteSlide = useCallback(
    (slideId: string) => {
      if (!doc || doc.kind !== "impress" || readonly) return;
      const slides = doc.impress?.slides ?? [];
      if (slides.length <= 1) return;
      const index = slides.findIndex((s) => s.id === slideId);
      if (index < 0) return;
      const neighbor = slides[index + 1] ?? slides[index - 1];
      send("impress.deleteSlide", { slideId });
      if (neighbor) setSelectedId(neighbor.id);
    },
    [doc, readonly, send]
  );

  const doSave = useCallback(async () => {
    setSaveState("saving");
    try {
      if (onSave) await onSave();
      else await client.save();
      setSaveState("saved");
      showToast(t("saved"));
    } catch {
      setSaveState("error");
      showToast(t("saveStatusError"));
    }
  }, [client, onSave, showToast, t]);

  const doUndo = useCallback(() => {
    if (!doc || readonly) return;
    try {
      const id = client.sendCommand("undo", {});
      pendingSync.current.add(id);
    } catch (err) {
      console.error("undo failed", err);
    }
  }, [client, doc, readonly]);

  const doRedo = useCallback(() => {
    if (!doc || readonly) return;
    try {
      const id = client.sendCommand("redo", {});
      pendingSync.current.add(id);
    } catch (err) {
      console.error("redo failed", err);
    }
  }, [client, doc, readonly]);

  const commitTitle = () => {
    if (!doc || readonly) return;
    const next = titleDraft.trim();
    if (!next) {
      setTitleDraft(doc.title);
      return;
    }
    if (next !== doc.title) send("doc.setTitle", { title: next });
  };

  const selectedText = useMemo(() => {
    if (!doc) return "";
    if (doc.kind === "writer") return doc.writer?.blocks.find((b) => b.id === selectedId)?.text ?? "";
    if (doc.kind === "pdf") return doc.pdf?.pages.find((p) => p.id === selectedId)?.text ?? "";
    if (doc.kind === "calc") {
      const [r, c] = selectedId.split(",").map(Number);
      return doc.calc?.sheet.cells[`${r},${c}`] ?? "";
    }
    if (doc.kind === "impress") {
      const s = doc.impress?.slides.find((x) => x.id === selectedId) ?? doc.impress?.slides[0];
      return s ? `${s.title}\n${s.body}` : "";
    }
    return "";
  }, [doc, selectedId]);

  const writerBlock: WriterBlock | undefined =
    doc?.kind === "writer" ? doc.writer?.blocks.find((b) => b.id === selectedId) ?? doc.writer?.blocks[0] : undefined;
  const selectedSlide: Slide | undefined =
    doc?.kind === "impress" ? doc.impress?.slides.find((s) => s.id === selectedId) ?? doc.impress?.slides[0] : undefined;
  const writerPages = useMemo(() => (doc?.kind === "writer" ? paginateWriter(doc) : []), [doc]);

  const totalWords = useMemo(() => countWords(docPlainText(doc), locale), [doc, locale]);
  const totalChars = useMemo(() => docPlainText(doc).length, [doc]);

  /* --------------------------- clipboard actions -------------------------- */

  const copySelection = async () => {
    const text = selectedText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast(t("copied"));
    } catch {
      showToast(t("copyFailed"));
    }
  };

  const cutSelection = async () => {
    if (readonly || !doc) return;
    await copySelection();
    if (doc.kind === "writer" || doc.kind === "pdf") replaceText(selectedId, "");
    else if (doc.kind === "calc") {
      const [r, c] = selectedId.split(",").map(Number);
      setCell(r ?? 0, c ?? 0, "", false);
    }
  };

  const pasteSelection = async () => {
    if (readonly || !doc) return;
    try {
      const text = await navigator.clipboard.readText();
      if (doc.kind === "writer" || doc.kind === "pdf") replaceText(selectedId, blockText(doc, selectedId) + text);
      else if (doc.kind === "calc") {
        const [r, c] = selectedId.split(",").map(Number);
        setCell(r ?? 0, c ?? 0, text, false);
      } else if (doc.kind === "impress" && selectedSlide) {
        updateSlide(selectedSlide.id, { body: selectedSlide.body + text });
      }
      showToast(t("pasted"));
    } catch {
      showToast(t("copyFailed"));
    }
  };

  const exportTxt = () => {
    if (!doc) return;
    const blob = new Blob([plainText(doc)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(doc.title || "document").replace(/[\\/:*?"<>|]/g, "_")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setFileMenuOpen(false);
    showToast(t("exportDone"));
  };

  /* ------------------------------- find ----------------------------------- */

  const findMatches = useMemo(() => {
    if (!doc || !findQuery.trim()) return [] as string[];
    const q = findQuery.trim().toLowerCase();
    if (doc.kind === "writer") return (doc.writer?.blocks ?? []).filter((b) => b.text.toLowerCase().includes(q)).map((b) => b.id);
    if (doc.kind === "pdf") return (doc.pdf?.pages ?? []).filter((p) => p.text.toLowerCase().includes(q)).map((p) => p.id);
    if (doc.kind === "impress") return (doc.impress?.slides ?? []).filter((s) => `${s.title}\n${s.body}`.toLowerCase().includes(q)).map((s) => s.id);
    const cells = doc.calc?.sheet.cells ?? {};
    return Object.entries(cells)
      .filter(([, v]) => v.toLowerCase().includes(q))
      .map(([k]) => k);
  }, [doc, findQuery]);

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  const jumpToFind = (dir: 1 | -1) => {
    if (findMatches.length === 0) return;
    const next = (findIndex + dir + findMatches.length) % findMatches.length;
    setFindIndex(next);
    const id = findMatches[next]!;
    setSelectedId(id);
    requestAnimationFrame(() => {
      const selector =
        doc?.kind === "writer"
          ? `[data-block-id="${id}"]`
          : doc?.kind === "calc"
            ? `[data-cell="${id}"]`
            : doc?.kind === "impress"
              ? `[data-slide-id="${id}"]`
              : `[data-page-id="${id}"]`;
      const el = surfaceRef.current?.querySelector<HTMLElement>(selector);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      if (doc?.kind === "calc") el?.focus();
    });
  };

  const openFind = () => {
    setFindOpen(true);
    setFileMenuOpen(false);
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(".find-input")?.focus();
    });
  };

  /* --------------------------- zoom & view -------------------------------- */

  const setZoomClamped = (next: number) => setZoom(Math.max(0.5, Math.min(2, Math.round(next * 10) / 10)));
  const zoomIn = () => setZoomClamped(zoom + 0.1);
  const zoomOut = () => setZoomClamped(zoom - 0.1);
  const fitWidth = () => {
    const available = window.innerWidth - (navOpen ? 248 : 0) - (aiOpen ? 340 : 0) - (a11yVisible ? 280 : 0) - 140;
    setZoomClamped(available / 840);
  };

  /* ---------------------- AI direct document edits ------------------------ */

  const executeAiCommands = useCallback(
    async (commands: AiDocumentCommand[], attribution: AiAttribution): Promise<{ applied: number; errors: string[] }> => {
      if (!doc) return { applied: 0, errors: [t("loadingDocument")] };
      if (readonly) return { applied: 0, errors: [t("aiReadOnly")] };
      let working = doc;
      let applied = 0;
      const errors: string[] = [];
      const options = attribution === "ai" ? { attribution: "ai" as const } : undefined;
      for (const raw of commands) {
        const kind = raw.kind;
        const payload: Record<string, unknown> = { ...raw.payload };
        if (kind === "writer.addBlock" && (typeof payload.id !== "string" || !payload.id)) payload.id = newId("b");
        if (kind === "impress.addSlide" && (typeof payload.id !== "string" || !payload.id)) payload.id = newId("s");
        if (kind === "writer.insertBlock") {
          const block: Record<string, unknown> =
            payload.block && typeof payload.block === "object" && !Array.isArray(payload.block) ? { ...(payload.block as Record<string, unknown>) } : {};
          if (typeof block.id !== "string" || !block.id) block.id = newId("b");
          payload.block = block;
        }
        if (kind === "impress.insertSlide") {
          const slide: Record<string, unknown> =
            payload.slide && typeof payload.slide === "object" && !Array.isArray(payload.slide) ? { ...(payload.slide as Record<string, unknown>) } : {};
          if (typeof slide.id !== "string" || !slide.id) slide.id = newId("s");
          payload.slide = slide;
        }
        try {
          if (kind === "undo" || kind === "redo") {
            // Undo/redo are authoritative per-user server stacks; wait for the
            // document sync so later commands in the same AI batch see the result.
            client.sendCommand(kind, payload, options);
            const snap = await client.sync();
            working = snap.data;
            applied += 1;
            continue;
          }
          const result = applyCommand(working, kind, payload);
          client.sendCommand(kind, payload, options);
          working = result.doc;
          applied += 1;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
          break;
        }
      }
      if (applied > 0) {
        setDoc(working);
        setSelectedId((prev) => (hasSelection(working, prev) ? prev : defaultSelection(working)));
      }
      return { applied, errors };
    },
    [client, doc, readonly, t]
  );

  /* ------------------------- command palette ------------------------------ */

  const commands = useMemo(() => {
    if (!doc) return [] as { id: string; label: string; icon: ReactNode; run: () => void; shortcut?: string }[];
    const list: { id: string; label: string; icon: ReactNode; run: () => void; shortcut?: string }[] = [
      { id: "save", label: t("save"), icon: <IconSave size={16} />, run: () => void doSave(), shortcut: "Ctrl+S" },
      { id: "undo", label: t("undo"), icon: <IconUndo size={16} />, run: doUndo, shortcut: "Ctrl+Z" },
      { id: "redo", label: t("redo"), icon: <IconRedo size={16} />, run: doRedo, shortcut: "Ctrl+Y" },
      { id: "find", label: t("searchDoc"), icon: <IconSearch size={16} />, run: openFind, shortcut: "Ctrl+F" },
      { id: "ai", label: aiOpen ? t("closeSidebar") : t("openAi"), icon: <IconSparkles size={16} />, run: () => setAiOpen((v) => !v) },
      { id: "nav", label: t("toggleNavigation"), icon: <IconLayout size={16} />, run: () => setNavOpen((v) => !v) },
      { id: "a11y", label: t("toggleA11y"), icon: <IconA11y size={16} />, run: () => setA11yVisible((v) => !v) },
      { id: "zoomin", label: t("zoomIn"), icon: <IconPlus size={16} />, run: zoomIn },
      { id: "zoomout", label: t("zoomOut"), icon: <IconMinus size={16} />, run: zoomOut },
      { id: "zoomfit", label: t("fitWidth"), icon: <IconFit size={16} />, run: fitWidth },
      { id: "export", label: t("exportTxt"), icon: <IconDownload size={16} />, run: exportTxt },
      { id: "print", label: t("print"), icon: <IconPrint size={16} />, run: () => window.print() }
    ];
    if (doc.kind === "writer") {
      list.push({ id: "add-para", label: t("addParagraph"), icon: <IconFile size={16} />, run: () => addBlockAfter(writerBlock?.id ?? selectedId, "paragraph") });
      list.push({ id: "add-heading", label: t("addHeading"), icon: <IconBold size={16} />, run: () => addBlockAfter(writerBlock?.id ?? selectedId, "heading") });
    }
    if (doc.kind === "impress") {
      list.push({ id: "add-slide", label: t("addSlide"), icon: <IconSlideAdd size={16} />, run: () => addSlide() });
      list.push({ id: "del-slide", label: t("deleteSlide"), icon: <IconTrash size={16} />, run: () => deleteSlide(selectedSlide?.id ?? selectedId) });
    }
    if (onClose) list.push({ id: "close", label: t("closeDocument"), icon: <IconClose size={16} />, run: onClose });
    return list;
  }, [aiOpen, doc, doRedo, doSave, doUndo, onClose, selectedId, selectedSlide, t, writerBlock]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredCommands = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || c.id.includes(q));
  }, [commands, paletteQuery]);

  const runCommand = (cmd: { run: () => void }) => {
    setPaletteOpen(false);
    setPaletteQuery("");
    cmd.run();
  };

  /* -------------------------- keyboard shortcuts -------------------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        setPaletteQuery("");
        setPaletteIndex(0);
        return;
      }
      if (mod && key === "s") {
        e.preventDefault();
        void doSave();
        return;
      }
      if (mod && key === "f") {
        e.preventDefault();
        openFind();
        return;
      }
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (mod && key === "y") {
        e.preventDefault();
        doRedo();
        return;
      }
      if (mod && doc?.kind === "writer" && writerBlock && ["b", "i", "u"].includes(key)) {
        e.preventDefault();
        if (key === "b") updateBlock(writerBlock.id, { bold: !writerBlock.bold });
        else if (key === "i") updateBlock(writerBlock.id, { italic: !writerBlock.italic });
        else updateBlock(writerBlock.id, { underline: !writerBlock.underline });
        return;
      }
      if (e.key === "Escape") {
        setFileMenuOpen(false);
        setPaletteOpen(false);
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ------------------------------ render ---------------------------------- */

  if (!doc) {
    return (
      <div className="tfo-editor-loading" role="status">
        <span className="loading-spinner" aria-hidden="true" />
        {t("loadingDocument")}
      </div>
    );
  }

  const tabs = TABS_BY_KIND[doc.kind];
  const headerSelected = doc.kind === "writer" ? writerBlock : undefined;
  const selectedAlign = headerSelected?.align ?? "left";
  const defaultFontSize = headerSelected?.type === "heading" ? ((headerSelected.level ?? 1) === 1 ? 30 : (headerSelected.level ?? 1) === 2 ? 24 : 19) : 16;

  const selectBlock = (id: string) => {
    setSelectedId(id);
    requestAnimationFrame(() => {
      surfaceRef.current?.querySelector<HTMLElement>(`[data-block-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  };

  const toggleWriterStyle = (key: "bold" | "italic" | "underline" | "strike") => {
    if (!headerSelected) return;
    updateBlock(headerSelected.id, { [key]: !headerSelected[key] });
  };

  const setBlockStyle = (value: string) => {
    if (!headerSelected) return;
    if (value.startsWith("heading")) updateBlock(headerSelected.id, { blockType: "heading", level: Number(value.slice(7)) || 1 });
    else updateBlock(headerSelected.id, { blockType: value });
  };

  const clearCell = () => {
    if (doc.kind !== "calc") return;
    const [r, c] = selectedId.split(",").map(Number);
    setCell(r ?? 0, c ?? 0, "", false);
  };

  const renderHomeRibbon = () => {
    if (doc.kind === "writer") {
      return (
        <>
          <RibbonGroup label={t("clipboard")}>
            {ribbonButton({ icon: <IconPaste />, label: t("paste"), onClick: () => void pasteSelection(), disabled: readonly })}
            {ribbonButton({ icon: <IconCut />, label: t("cut"), onClick: () => void cutSelection(), disabled: readonly })}
            {ribbonButton({ icon: <IconCopy />, label: t("copy"), onClick: () => void copySelection() })}
            {ribbonButton({ icon: <IconUndo />, label: t("undo"), onClick: doUndo, disabled: readonly })}
            {ribbonButton({ icon: <IconRedo />, label: t("redo"), onClick: doRedo, disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("fontGroup")}>
            <div className="ribbon-stack">
              <div className="ribbon-row">
                <select
                  className="ribbon-select ribbon-select-font"
                  aria-label={t("fontFamily")}
                  disabled={readonly || !headerSelected}
                  value={headerSelected?.fontFamily ?? "Inter"}
                  onChange={(e) => headerSelected && updateBlock(headerSelected.id, { fontFamily: e.target.value })}
                >
                  {FONT_FAMILIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select
                  className="ribbon-select ribbon-select-size"
                  aria-label={t("fontSize")}
                  disabled={readonly || !headerSelected}
                  value={String(headerSelected?.fontSize ?? defaultFontSize)}
                  onChange={(e) => headerSelected && updateBlock(headerSelected.id, { fontSize: Number(e.target.value) })}
                >
                  {Array.from(new Set([...FONT_SIZES, defaultFontSize])).sort((a, b) => a - b).map((s) => (
                    <option key={s} value={String(s)}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ribbon-row">
                {ribbonTool({ icon: <IconBold size={17} />, label: t("bold"), onClick: () => toggleWriterStyle("bold"), active: Boolean(headerSelected?.bold), disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconItalic size={17} />, label: t("italic"), onClick: () => toggleWriterStyle("italic"), active: Boolean(headerSelected?.italic), disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconUnderline size={17} />, label: t("underline"), onClick: () => toggleWriterStyle("underline"), active: Boolean(headerSelected?.underline), disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconStrike size={17} />, label: t("strikethrough"), onClick: () => toggleWriterStyle("strike"), active: Boolean(headerSelected?.strike), disabled: readonly || !headerSelected })}
              </div>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("paragraphGroup")}>
            <div className="ribbon-stack">
              <div className="ribbon-row">
                {ribbonTool({ icon: <IconAlignLeft size={17} />, label: t("alignLeft"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "left" }), active: selectedAlign === "left", disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconAlignCenter size={17} />, label: t("alignCenter"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "center" }), active: selectedAlign === "center", disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconAlignRight size={17} />, label: t("alignRight"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "right" }), active: selectedAlign === "right", disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconAlignJustify size={17} />, label: t("alignJustify"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "justify" }), active: selectedAlign === "justify", disabled: readonly || !headerSelected })}
              </div>
              <div className="ribbon-row">
                {ribbonTool({
                  icon: <IconList size={17} />,
                  label: t("bulletList"),
                  onClick: () => headerSelected && updateBlock(headerSelected.id, { blockType: headerSelected.type === "list" ? "paragraph" : "list" }),
                  active: headerSelected?.type === "list",
                  disabled: readonly || !headerSelected
                })}
                <span className="ribbon-row-hint">{t("selectedBlock")}</span>
              </div>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("stylesGroup")}>
            <div className="ribbon-stack">
              <select
                className="ribbon-select ribbon-select-style"
                aria-label={t("blockStyle")}
                disabled={readonly || !headerSelected}
                value={headerSelected ? (headerSelected.type === "heading" ? `heading${headerSelected.level ?? 1}` : headerSelected.type) : "paragraph"}
                onChange={(e) => setBlockStyle(e.target.value)}
              >
                <option value="paragraph">{t("normalText")}</option>
                <option value="heading1">{t("heading1")}</option>
                <option value="heading2">{t("heading2")}</option>
                <option value="heading3">{t("heading3")}</option>
                <option value="list">{t("bulletList")}</option>
              </select>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("insertGroup")}>
            {ribbonButton({ icon: <IconPlus />, label: t("addParagraph"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "paragraph"), disabled: readonly })}
            {ribbonButton({ icon: <IconBold />, label: t("addHeading"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "heading"), disabled: readonly })}
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
          </RibbonGroup>
          <RibbonGroup label={t("editingGroup")}>
            {ribbonButton({ icon: <IconSearch />, label: t("searchDoc"), onClick: openFind })}
            {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
          </RibbonGroup>
        </>
      );
    }
    if (doc.kind === "calc") {
      return (
        <>
          <RibbonGroup label={t("clipboard")}>
            {ribbonButton({ icon: <IconPaste />, label: t("paste"), onClick: () => void pasteSelection(), disabled: readonly })}
            {ribbonButton({ icon: <IconCopy />, label: t("copy"), onClick: () => void copySelection() })}
            {ribbonButton({ icon: <IconUndo />, label: t("undo"), onClick: doUndo, disabled: readonly })}
            {ribbonButton({ icon: <IconRedo />, label: t("redo"), onClick: doRedo, disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("cellsGroup")}>
            {ribbonButton({ icon: <IconTrash />, label: t("clearCell"), onClick: clearCell, disabled: readonly })}
            {ribbonButton({ icon: <IconCopy />, label: t("copyCell"), onClick: () => void copySelection() })}
            {ribbonButton({ icon: <IconPaste />, label: t("pasteCell"), onClick: () => void pasteSelection(), disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("editingGroup")}>
            {ribbonButton({ icon: <IconSearch />, label: t("searchDoc"), onClick: openFind })}
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
            {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
          </RibbonGroup>
        </>
      );
    }
    if (doc.kind === "impress") {
      return (
        <>
          <RibbonGroup label={t("clipboard")}>
            {ribbonButton({ icon: <IconCopy />, label: t("copy"), onClick: () => void copySelection() })}
            {ribbonButton({ icon: <IconPaste />, label: t("paste"), onClick: () => void pasteSelection(), disabled: readonly })}
            {ribbonButton({ icon: <IconUndo />, label: t("undo"), onClick: doUndo, disabled: readonly })}
            {ribbonButton({ icon: <IconRedo />, label: t("redo"), onClick: doRedo, disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("slideGroup")}>
            {ribbonButton({ icon: <IconSlideAdd />, label: t("addSlide"), onClick: () => addSlide(), disabled: readonly })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteSlide"), onClick: () => deleteSlide(selectedSlide?.id ?? selectedId), disabled: readonly || (doc.impress?.slides.length ?? 0) <= 1 })}
          </RibbonGroup>
          <RibbonGroup label={t("editingGroup")}>
            {ribbonButton({ icon: <IconSearch />, label: t("searchDoc"), onClick: openFind })}
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
            {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
          </RibbonGroup>
        </>
      );
    }
    return (
      <>
        <RibbonGroup label={t("clipboard")}>
          {ribbonButton({ icon: <IconCopy />, label: t("copy"), onClick: () => void copySelection() })}
          {ribbonButton({ icon: <IconCut />, label: t("cut"), onClick: () => void cutSelection(), disabled: readonly })}
          {ribbonButton({ icon: <IconPaste />, label: t("paste"), onClick: () => void pasteSelection(), disabled: readonly })}
          {ribbonButton({ icon: <IconUndo />, label: t("undo"), onClick: doUndo, disabled: readonly })}
          {ribbonButton({ icon: <IconRedo />, label: t("redo"), onClick: doRedo, disabled: readonly })}
        </RibbonGroup>
        <RibbonGroup label={t("editingGroup")}>
          {ribbonButton({ icon: <IconSearch />, label: t("searchDoc"), onClick: openFind })}
          {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
          {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
        </RibbonGroup>
      </>
    );
  };

  const renderViewRibbon = () => (
    <>
      <RibbonGroup label={t("viewGroup")}>
        {ribbonButton({ icon: <IconLayout />, label: t("navigation"), onClick: () => setNavOpen((v) => !v), active: navOpen })}
        {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen((v) => !v), active: aiOpen })}
        {ribbonButton({ icon: <IconA11y />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
      </RibbonGroup>
      {doc.kind !== "calc" && (
        <RibbonGroup label="Zoom">
          {ribbonButton({ icon: <IconMinus />, label: t("zoomOut"), onClick: zoomOut })}
          {ribbonButton({ icon: <IconFit />, label: t("fitWidth"), onClick: fitWidth })}
          {ribbonButton({ icon: <IconPlus />, label: t("zoomIn"), onClick: zoomIn })}
        </RibbonGroup>
      )}
    </>
  );

  const renderReviewRibbon = () => (
    <>
      <RibbonGroup label={t("suggestionsTitle")}>
        <div className="ribbon-stats">
          <div>
            <strong>{totalWords}</strong>
            <span>{t("wordsLabel")}</span>
          </div>
          <div>
            <strong>{totalChars}</strong>
            <span>{t("charsLabel")}</span>
          </div>
        </div>
      </RibbonGroup>
      <RibbonGroup label={t("aiAssistant")}>
        {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
        {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
      </RibbonGroup>
      <RibbonGroup label={t("editingGroup")}>
        {ribbonButton({ icon: <IconSearch />, label: t("searchDoc"), onClick: openFind })}
      </RibbonGroup>
    </>
  );

  const renderInsertRibbon = () => {
    if (doc.kind === "writer") {
      return (
        <>
          <RibbonGroup label={t("insertGroup")}>
            {ribbonButton({ icon: <IconPlus />, label: t("addParagraph"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "paragraph"), disabled: readonly })}
            {ribbonButton({ icon: <IconBold />, label: t("heading1"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "heading"), disabled: readonly })}
            {ribbonButton({ icon: <IconList />, label: t("bulletList"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "list"), disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("aiAssistant")}>
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
          </RibbonGroup>
        </>
      );
    }
    if (doc.kind === "impress") {
      return (
        <>
          <RibbonGroup label={t("slideGroup")}>
            {ribbonButton({ icon: <IconSlideAdd />, label: t("addSlide"), onClick: () => addSlide(), disabled: readonly })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteSlide"), onClick: () => deleteSlide(selectedSlide?.id ?? selectedId), disabled: readonly || (doc.impress?.slides.length ?? 0) <= 1 })}
          </RibbonGroup>
        </>
      );
    }
    return (
      <RibbonGroup label={t("insertGroup")}>
        {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
      </RibbonGroup>
    );
  };

  const renderLayoutRibbon = () => (
    <>
      <RibbonGroup label={t("viewGroup")}>
        {ribbonButton({ icon: <IconMinus />, label: t("zoomOut"), onClick: zoomOut })}
        {ribbonButton({ icon: <IconFit />, label: t("fitWidth"), onClick: fitWidth })}
        {ribbonButton({ icon: <IconPlus />, label: t("zoomIn"), onClick: zoomIn })}
      </RibbonGroup>
      <RibbonGroup label={t("navigation")}>
        {ribbonButton({ icon: <IconLayout />, label: t("navigation"), onClick: () => setNavOpen((v) => !v), active: navOpen })}
        {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
      </RibbonGroup>
      <RibbonGroup label={t("documentInfo")}>
        <div className="ribbon-stats">
          <div>
            <strong>{writerPages.length}</strong>
            <span>{t("pagesNav")}</span>
          </div>
          <div>
            <strong>{totalWords}</strong>
            <span>{t("wordsLabel")}</span>
          </div>
        </div>
      </RibbonGroup>
    </>
  );

  const renderRibbon = () => {
    if (activeTab === "home") return renderHomeRibbon();
    if (activeTab === "view") return renderViewRibbon();
    if (activeTab === "review") return renderReviewRibbon();
    if (activeTab === "insert") return renderInsertRibbon();
    if (activeTab === "layout") return renderLayoutRibbon();
    return renderHomeRibbon();
  };

  /* --------------------------- navigation panel --------------------------- */

  const renderNavigation = () => {
    if (doc.kind === "writer") {
      const blocks = doc.writer?.blocks ?? [];
      return (
        <>
          <div className="nav-head">
            <h2>{t("outline")}</h2>
            <button type="button" className="icon subtle" onClick={() => setNavOpen(false)} aria-label={t("closeSidebar")}>
              <IconClose size={16} />
            </button>
          </div>
          <ol className="outline-list">
            {blocks.map((b, i) => (
              <li key={b.id} style={{ paddingLeft: b.type === "heading" ? 0 : 12 }}>
                <button
                  type="button"
                  className={`outline-item${selectedId === b.id ? " is-active" : ""}${b.type === "heading" ? " is-heading" : ""}`}
                  onClick={() => selectBlock(b.id)}
                >
                  <span className="outline-tag">{b.type === "heading" ? `H${b.level ?? 1}` : b.type === "list" ? "•" : `${i + 1}`}</span>
                  <span className="outline-text">{b.text || t("startTypingPlaceholder")}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="nav-footer-card">
            <div>
              <strong>{totalWords}</strong>
              <span>{t("wordsLabel")}</span>
            </div>
            <div>
              <strong>{writerPages.length}</strong>
              <span>{t("pagesNav")}</span>
            </div>
          </div>
        </>
      );
    }
    if (doc.kind === "calc") {
      const sheet = doc.calc!.sheet;
      const filled = Object.keys(sheet.cells).length;
      return (
        <>
          <div className="nav-head">
            <h2>{t("sheetsNav")}</h2>
            <button type="button" className="icon subtle" onClick={() => setNavOpen(false)} aria-label={t("closeSidebar")}>
              <IconClose size={16} />
            </button>
          </div>
          <div className="sheet-nav-list">
            <div className="sheet-nav-item is-active">
              <IconCalc size={16} />
              <span>{sheet.name}</span>
            </div>
          </div>
          <div className="nav-footer-card">
            <div>
              <strong>{filled}</strong>
              <span>{t("filledCells")}</span>
            </div>
            <div>
              <strong>
                {sheet.rows}×{sheet.cols}
              </strong>
              <span>Grid</span>
            </div>
          </div>
          <p className="nav-note">{t("selectedCell")}: {colName(Number(selectedId.split(",")[1] ?? 0))}{Number(selectedId.split(",")[0] ?? 0) + 1}</p>
        </>
      );
    }
    if (doc.kind === "impress") {
      const slides = doc.impress?.slides ?? [];
      return (
        <>
          <div className="nav-head">
            <h2>{t("slidesNav")}</h2>
            <button type="button" className="icon subtle" onClick={() => setNavOpen(false)} aria-label={t("closeSidebar")}>
              <IconClose size={16} />
            </button>
          </div>
          <div className="slide-thumbs">
            {slides.map((s, i) => (
              <button
                key={s.id}
                type="button"
                data-slide-id={s.id}
                className={`slide-thumb${selectedId === s.id ? " is-active" : ""}`}
                onClick={() => setSelectedId(s.id)}
                aria-label={`${t("slideOf", { page: i + 1, total: slides.length })}: ${s.title}`}
              >
                <span className="slide-thumb-num">{i + 1}</span>
                <span className="slide-thumb-card">
                  <span className="slide-thumb-title">{s.title || t("slideTitle")}</span>
                  <span className="slide-thumb-body">{s.body}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="slide-thumb-actions">
            <button type="button" className="primary small" onClick={() => addSlide()} disabled={readonly}>
              <IconPlus size={14} /> {t("addSlide")}
            </button>
            <button
              type="button"
              className="small"
              onClick={() => deleteSlide(selectedSlide?.id ?? selectedId)}
              disabled={readonly || slides.length <= 1}
              aria-label={t("deleteSlide")}
            >
              <IconTrash size={14} />
            </button>
          </div>
        </>
      );
    }
    const pages = doc.pdf?.pages ?? [];
    return (
      <>
        <div className="nav-head">
          <h2>{t("pagesNav")}</h2>
          <button type="button" className="icon subtle" onClick={() => setNavOpen(false)} aria-label={t("closeSidebar")}>
            <IconClose size={16} />
          </button>
        </div>
        <div className="page-thumbs">
          {pages.map((p, i) => (
            <button
              key={p.id}
              type="button"
              data-page-id={p.id}
              className={`page-thumb${selectedId === p.id ? " is-active" : ""}`}
              onClick={() => setSelectedId(p.id)}
            >
              <span className="page-thumb-num">{i + 1}</span>
              <span className="page-thumb-sheet">
                <span>{p.text.slice(0, 120) || t("page")}</span>
              </span>
            </button>
          ))}
        </div>
      </>
    );
  };

  /* ------------------------------ status bar ------------------------------- */

  const statusPageInfo = (() => {
    if (doc.kind === "writer") {
      const idx = writerPages.findIndex((page) => page.some((b) => b.id === selectedId));
      const page = idx >= 0 ? idx + 1 : 1;
      return `${t("pageOf", { page, total: writerPages.length })} · ${totalWords} ${t("words")}`;
    }
    if (doc.kind === "calc") {
      const [r, c] = selectedId.split(",").map(Number);
      return `${colName(c ?? 0)}${(r ?? 0) + 1} · ${totalWords} ${t("words")}`;
    }
    if (doc.kind === "impress") {
      const slides = doc.impress?.slides ?? [];
      const idx = slides.findIndex((s) => s.id === selectedId);
      return `${t("slideOf", { page: (idx >= 0 ? idx + 1 : 1), total: slides.length })} · ${totalWords} ${t("words")}`;
    }
    const pages = doc.pdf?.pages ?? [];
    const idx = pages.findIndex((p) => p.id === selectedId);
    return `${t("pageOf", { page: (idx >= 0 ? idx + 1 : 1), total: pages.length })} · ${totalWords} ${t("words")}`;
  })();

  return (
    <div className={`tfo-editor tfo-editor-${mode}`} data-testid="editor-workspace">
      <header className="office-titlebar">
        {onClose && (
          <button type="button" className="icon subtle back-btn" aria-label={t("goHome")} title={t("goHome")} onClick={onClose}>
            <IconChevronLeft size={18} />
          </button>
        )}
        <span className={`doc-kind-icon doc-kind-${doc.kind}`} aria-hidden="true">
          {kindIcon(doc.kind, 18)}
        </span>
        <div className="office-doc-title">
          <input
            className="doc-title-input"
            aria-label={t("untitled")}
            value={titleDraft}
            readOnly={readonly}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setTitleDraft(doc.title);
            }}
          />
          <div className="doc-subline">
            <span className="tfo-status-dot" data-tone={stateTone} aria-hidden="true" />
            <span>{stateLabel}</span>
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span>rev {rev}</span>
          </div>
        </div>
        <div className="office-title-actions">
          <button type="button" className="apply-palette-btn" onClick={() => { setPaletteOpen(true); setPaletteQuery(""); }} title={t("commandPalette")}>
            <IconSearch size={15} />
            <span>{t("searchCommands")}</span>
            <kbd>⌘K</kbd>
          </button>
          <button type="button" className="icon subtle title-icon" onClick={openFind} aria-label={t("searchDoc")} title={`${t("searchDoc")} (Ctrl+F)`}>
            <IconSearch size={17} />
          </button>
          <button type="button" className="icon subtle title-icon" onClick={doUndo} disabled={readonly} aria-label={t("undo")} title={`${t("undo")} (Ctrl+Z)`}>
            <IconUndo size={17} />
          </button>
          <button type="button" className="icon subtle title-icon" onClick={doRedo} disabled={readonly} aria-label={t("redo")} title={`${t("redo")} (Ctrl+Y)`}>
            <IconRedo size={17} />
          </button>
          <button type="button" className="save-btn primary" onClick={() => void doSave()} disabled={readonly || saveState === "saving"}>
            {saveState === "saved" ? <IconCheck size={15} /> : <IconSave size={15} />}
            <span>{saveState === "saving" ? t("saving") : saveState === "saved" ? t("saved") : t("saveNow")}</span>
          </button>
          <button
            type="button"
            className={`icon subtle title-icon ai-rail-btn${aiOpen ? " is-active" : ""}`}
            onClick={() => setAiOpen((v) => !v)}
            aria-label={t("aiAssistant")}
            aria-pressed={aiOpen}
            title={t("aiAssistant")}
          >
            <IconSparkles size={17} />
          </button>
        </div>
      </header>

      <div className="office-ribbon-wrap">
        <nav className="office-tabs" role="tablist" aria-label={t("menu")}>
          {tabs.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={tab === "file" ? fileMenuOpen : activeTab === tab && !fileMenuOpen}
              className={`office-tab${tab === "file" ? " file-tab" : ""}${(tab === "file" ? fileMenuOpen : activeTab === tab && !fileMenuOpen) ? " is-active" : ""}`}
              onClick={() => {
                if (tab === "file") {
                  setFileMenuOpen((v) => !v);
                } else {
                  setActiveTab(tab);
                  setFileMenuOpen(false);
                }
              }}
            >
              {t(TAB_LABEL[tab])}
            </button>
          ))}
          <div className="office-tabs-spacer" />
          <button type="button" className="tabs-hint" onClick={() => setPaletteOpen(true)} aria-label={t("commandPalette")}>
            <IconSparkles size={14} />
            <span>{t("commandPalette")}</span>
          </button>
        </nav>
        <div className="office-ribbon" role="toolbar" aria-label={t("menu")}>
          {renderRibbon()}
        </div>
        {fileMenuOpen && (
          <>
            <div className="menu-scrim" onClick={() => setFileMenuOpen(false)} aria-hidden="true" />
            <div className="file-menu" role="menu" aria-label={t("fileMenu")}>
              <button type="button" role="menuitem" onClick={() => { setFileMenuOpen(false); void doSave(); }} disabled={readonly}>
                <IconSave size={17} />
                <span>{t("save")}</span>
                <kbd>Ctrl+S</kbd>
              </button>
              <button type="button" role="menuitem" onClick={exportTxt}>
                <IconDownload size={17} />
                <span>{t("exportTxt")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setFileMenuOpen(false); window.print(); }}>
                <IconPrint size={17} />
                <span>{t("print")}</span>
              </button>
              <div className="file-menu-divider" role="separator" />
              <div className="file-menu-info">
                <div>
                  <span>{t("writer").split(" ")[0] && kindLabel(doc.kind, t)}</span>
                  <strong>{doc.title}</strong>
                </div>
                <div>
                  <span>{t("documentInfo")}</span>
                  <strong>
                    {totalWords} {t("words")} · rev {rev}
                  </strong>
                </div>
              </div>
              {onClose && (
                <>
                  <div className="file-menu-divider" role="separator" />
                  <button type="button" role="menuitem" className="danger-text" onClick={() => { setFileMenuOpen(false); onClose(); }}>
                    <IconClose size={17} />
                    <span>{t("closeDocument")}</span>
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {readonly && (
        <div className="readonly-banner" role="status">
          <IconEye size={15} /> {t("readOnlyMode")}
        </div>
      )}

      <div className="office-body">
        {navOpen && (
          <aside className="office-nav" aria-label={t("navigation")}>
            {renderNavigation()}
          </aside>
        )}
        <main className="office-surface" ref={surfaceRef} aria-label={t("editor")}>
          {findOpen && (
            <div className="find-bar" role="search">
              <IconSearch size={15} />
              <input
                className="find-input"
                aria-label={t("searchDoc")}
                placeholder={t("findPlaceholder")}
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    jumpToFind(e.shiftKey ? -1 : 1);
                  } else if (e.key === "Escape") {
                    setFindOpen(false);
                  }
                }}
              />
              <span className="find-count" aria-live="polite">
                {findQuery ? `${findMatches.length === 0 ? 0 : findIndex + 1}/${findMatches.length}` : ""}
              </span>
              <button type="button" className="icon subtle" onClick={() => jumpToFind(-1)} disabled={!findMatches.length} aria-label={t("findPrev")}>
                <IconChevronLeft size={15} />
              </button>
              <button type="button" className="icon subtle rotate-180" onClick={() => jumpToFind(1)} disabled={!findMatches.length} aria-label={t("findNext")}>
                <IconChevronLeft size={15} />
              </button>
              <button type="button" className="icon subtle" onClick={() => setFindOpen(false)} aria-label={t("closeFind")}>
                <IconClose size={15} />
              </button>
            </div>
          )}
          <div className={`surface-scroll surface-${doc.kind}`}>
            <DocumentSurface
              doc={doc}
              permission={permission as Permission}
              locale={locale}
              selectedId={selectedId}
              zoom={zoom}
              t={t}
              onSelect={setSelectedId}
              replaceText={replaceText}
              updateBlock={updateBlock}
              addBlockAfter={addBlockAfter}
              deleteBlock={deleteBlock}
              setCell={setCell}
              updateSlide={updateSlide}
            />
            <A11yMirror doc={doc} selectedId={selectedId} onSelect={setSelectedId} t={t} />
          </div>
        </main>

        {a11yVisible && (
          <aside className="a11y-panel" aria-label={t("semanticMirror")}>
            <div className="nav-head">
              <h2>{t("semanticMirror")}</h2>
              <button type="button" className="icon subtle" onClick={() => setA11yVisible(false)} aria-label={t("closeSidebar")}>
                <IconClose size={16} />
              </button>
            </div>
            <p className="a11y-note">{t("a11yCanvas")}</p>
            <div className="a11y-card">
              <span>{t("selectedBlock")}</span>
              <p data-testid="a11y-panel-text">{selectedText || t("noSelection")}</p>
            </div>
            <div className="a11y-card">
              <span>{t("documentInfo")}</span>
              <p>
                {kindLabel(doc.kind, t)} · {totalWords} {t("words")} · rev {rev}
              </p>
            </div>
          </aside>
        )}

        <AiSidebar
          t={t}
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          selectedText={selectedText}
          doc={doc}
          locale={locale}
          username={username}
          readOnly={readonly}
          onExecuteCommands={executeAiCommands}
        />

        <aside className="editor-rail" role="toolbar" aria-label={t("viewGroup")} aria-orientation="vertical">
          <button
            type="button"
            className={`rail-btn${aiOpen ? " is-active" : ""}`}
            onClick={() => setAiOpen((v) => !v)}
            aria-pressed={aiOpen}
            title={t("aiAssistant")}
          >
            <IconSparkles size={19} />
            <span>AI</span>
          </button>
          <button
            type="button"
            className={`rail-btn${a11yVisible ? " is-active" : ""}`}
            onClick={() => setA11yVisible((v) => !v)}
            aria-pressed={a11yVisible}
            title={t("toggleA11y")}
          >
            <IconA11y size={19} />
            <span>A11y</span>
          </button>
          <button
            type="button"
            className={`rail-btn${navOpen ? " is-active" : ""}`}
            onClick={() => setNavOpen((v) => !v)}
            aria-pressed={navOpen}
            title={t("navigation")}
          >
            <IconLayout size={19} />
            <span>{t("viewTab")}</span>
          </button>
          <div className="rail-spacer" />
          <button
            type="button"
            className={`rail-btn${findOpen ? " is-active" : ""}`}
            onClick={openFind}
            title={t("searchDoc")}
          >
            <IconSearch size={19} />
            <span>{t("searchDoc")}</span>
          </button>
          <button
            type="button"
            className="rail-btn"
            onClick={() => { setFileMenuOpen(true); setActiveTab("home"); }}
            title={t("documentInfo")}
          >
            <IconInfo size={19} />
            <span>{t("documentInfo")}</span>
          </button>
        </aside>
      </div>

      <footer className="statusbar">
        <div className="statusbar-left">
          <span className="status-chip">{statusPageInfo}</span>
          <span className="status-sep" aria-hidden="true" />
          <span className="status-muted">{t("languageLabel")}</span>
          {readonly && <span className="status-badge">{t("readOnlyBadge")}</span>}
        </div>
        <div className="statusbar-center">
          <span className="tfo-status-dot" data-tone={stateTone} aria-hidden="true" />
          <span>{stateLabel}</span>
          <span className="status-sep" aria-hidden="true" />
          <span>{saveState === "saving" ? t("saving") : saveState === "error" ? t("saveStatusError") : t("autosaved")}</span>
        </div>
        <div className="statusbar-right">
          <span className="status-muted">
            {totalChars} {t("charsLabel")}
          </span>
          {doc.kind !== "calc" && (
            <>
              <span className="status-sep" aria-hidden="true" />
              <div className="zoom-controls" role="group" aria-label="Zoom">
                <button type="button" className="icon subtle" onClick={zoomOut} aria-label={t("zoomOut")} title={t("zoomOut")}>
                  <IconMinus size={14} />
                </button>
                <span className="zoom-value" data-testid="zoom-value">
                  {Math.round(zoom * 100)}%
                </span>
                <button type="button" className="icon subtle" onClick={zoomIn} aria-label={t("zoomIn")} title={t("zoomIn")}>
                  <IconPlus size={14} />
                </button>
                <button type="button" className="icon subtle" onClick={fitWidth} aria-label={t("fitWidth")} title={t("fitWidth")}>
                  <IconFit size={15} />
                </button>
              </div>
            </>
          )}
        </div>
      </footer>

      {paletteOpen && (
        <div className="palette-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setPaletteOpen(false); }}>
          <div className="palette-card tfo-card" role="dialog" aria-modal="true" aria-label={t("commandPalette")}>
            <div className="palette-input-row">
              <IconSearch size={18} />
              <input
                autoFocus
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value);
                  setPaletteIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.min(filteredCommands.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && filteredCommands[paletteIndex]) {
                    e.preventDefault();
                    runCommand(filteredCommands[paletteIndex]!);
                  } else if (e.key === "Escape") {
                    setPaletteOpen(false);
                  }
                }}
                placeholder={t("searchCommands")}
                aria-label={t("searchCommands")}
              />
              <kbd>Esc</kbd>
            </div>
            <div className="palette-list" role="listbox" aria-label={t("commandPalette")}>
              {filteredCommands.length === 0 && <p className="palette-empty">{t("noCommands")}</p>}
              {filteredCommands.map((cmd, i) => (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={i === paletteIndex}
                  className={`palette-item${i === paletteIndex ? " is-active" : ""}`}
                  onMouseEnter={() => setPaletteIndex(i)}
                  onClick={() => runCommand(cmd)}
                >
                  <span className="palette-item-icon">{cmd.icon}</span>
                  <span className="palette-item-label">{cmd.label}</span>
                  {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <IconCheck size={16} /> {toast}
        </div>
      )}
    </div>
  );
}

function kindLabel(kind: DocKind, t: (k: string) => string): string {
  if (kind === "calc") return t("calc");
  if (kind === "impress") return t("impress");
  if (kind === "pdf") return t("pdf");
  return t("writer");
}

/* keep icon exports tree-shakeable for future ribbon extensions */
void IconMore;
void IconMenu;
void IconLogo;
