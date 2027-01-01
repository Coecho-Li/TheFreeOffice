/**
 * Shared document workspace used by both desktop and mobile shells.
 * Full office chrome: title bar, ribbon tabs/groups, navigation pane,
 * rich document surface, right tool rail, smart AI sidebar, find bar,
 * command palette and status bar.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  applyCommand,
  autoSumFormula,
  COLUMN_COUNT_MAX,
  COLUMN_COUNT_MIN,
  COLUMN_GAP_MAX_MM,
  COLUMN_GAP_MIN_MM,
  exportDocument,
  exportOfficeFile,
  findDocument,
  FIRST_SECTION_ID,
  FOOTER_DISTANCE_MAX_MM,
  FOOTER_DISTANCE_MIN_MM,
  GUTTER_MAX_MM,
  GUTTER_MIN_MM,
  HEADER_DISTANCE_MAX_MM,
  HEADER_DISTANCE_MIN_MM,
  HEADER_FOOTER_FIELD_NAMES,
  HEADER_FOOTER_MAX_SLOT_TEXT,
  HEADER_FOOTER_VARIANTS,
  newId,
  officeFormatsForKind,
  PAGE_MARGIN_MAX_MM,
  PAGE_MARGIN_MIN_MM,
  PAGE_NUMBER_FORMATS,
  PAGE_NUMBER_START_MAX,
  PAGE_NUMBER_START_MIN,
  PAGE_SIZE_MAX_MM,
  PAGE_SIZE_MIN_MM,
  PAPER_PRESETS,
  plainText,
  resolvePageSetup,
  WRITER_SECTION_START_TYPES,
  type AiAttribution,
  type AiDocumentCommand,
  type CalcCellStyle,
  type DocData,
  type DocKind,
  type ExportFormat,
  type FindMatch,
  type FindResult,
  type GutterPosition,
  type HeaderFooterFieldName,
  type HeaderFooterParagraph,
  type HeaderFooterRun,
  type HeaderFooterSlot,
  type HeaderFooterVariant,
  type OfficeFormat,
  type PageNumberFormat,
  type PaperPreset,
  type Permission,
  type ResolvedPageSetup,
  type Slide,
  type SlideShape,
  type ViewApiClient,
  type WriterBlock,
  type WriterSection,
  type WriterSectionStartType
} from "@tfo/core";
import { A11yMirror } from "./A11yMirror.tsx";
import { actionErrorMessage } from "./account.ts";
import { AiSidebar } from "./AiSidebar.tsx";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.tsx";
import { DocumentSurface, colName, paginateWriter, shapeImageSrc, slideShapeStyle } from "./DocumentSurface.tsx";
import { prefersReducedMotion, useFocusTrap } from "./focus.ts";
import { useViewConnection } from "./hooks.ts";
import {
  IconA11y,
  IconAlignCenter,
  IconAlignJustify,
  IconAlignLeft,
  IconAlignRight,
  IconBold,
  IconCalc,
  IconCase,
  IconCheck,
  IconChevronLeft,
  IconClose,
  IconCopy,
  IconCut,
  IconDownload,
  IconEdit,
  IconEye,
  IconFile,
  IconFit,
  IconImpress,
  IconIndent,
  IconInfo,
  IconItalic,
  IconLayout,
  IconList,
  IconLogo,
  IconMenu,
  IconMinus,
  IconMore,
  IconNumberedList,
  IconOutdent,
  IconPaste,
  IconPdf,
  IconPlus,
  IconPrint,
  IconRedo,
  IconRefresh,
  IconRegex,
  IconSave,
  IconSearch,
  IconSelectAll,
  IconSlideAdd,
  IconSparkles,
  IconStrike,
  IconSubscript,
  IconSuperscript,
  IconTable,
  IconTrash,
  IconUnderline,
  IconUndo,
  IconWholeWord,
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
  /** CSRF token for same-origin server web-tool proxy requests. */
  csrfToken?: string;
  /** True only when server account AI/web-tool proxy routes are available (server mode). */
  serverToolsAvailable?: boolean;
  /** Opens the account overlay (used from the AI sidebar to manage providers). */
  onOpenAccountSettings?: () => void;
}

function isConnectionLossError(err: unknown): boolean {
  const code = (err as { code?: string } | null | undefined)?.code;
  return code === "E_DISCONNECTED" || code === "E_CONNECT_TIMEOUT" || code === "E_REQUEST_TIMEOUT" || code === "E_TIMEOUT";
}

function findRegexErrorMessage(err: unknown, t: (key: string) => string): string {
  const raw = err as { message?: unknown } | null | undefined;
  const message = err instanceof Error ? err.message : typeof raw?.message === "string" ? raw.message : String(err ?? "");
  if (message.includes("exceeds")) return t("findRegexTooLong");
  if (message.includes("backreferences")) return t("findRegexBackreference");
  if (message.includes("Nested quantifiers")) return t("findRegexNestedQuantifier");
  if (message.includes("Quantified alternation")) return t("findRegexAlternation");
  return t("findRegexInvalid");
}

type RibbonTab = "file" | "home" | "insert" | "layout" | "review" | "view";

const TABS_BY_KIND: Record<DocKind, RibbonTab[]> = {
  writer: ["file", "home", "insert", "layout", "review", "view"],
  calc: ["file", "home", "insert", "review", "view"],
  impress: ["file", "home", "insert", "review", "view"],
  pdf: ["file", "home", "insert", "review", "view"]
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

const PAPER_PRESET_LABEL_KEYS: Record<PaperPreset, string> = {
  a3: "paperA3",
  a4: "paperA4",
  a5: "paperA5",
  b5: "paperB5",
  "16k": "paper16k",
  "32k": "paper32k",
  letter: "paperLetter",
  custom: "paperCustom"
};

const PAGE_NUMBER_FORMAT_LABEL_KEYS: Record<PageNumberFormat, string> = {
  decimal: "formatDecimal",
  decimalZero: "formatDecimalZero",
  upperRoman: "formatUpperRoman",
  lowerRoman: "formatLowerRoman",
  upperLetter: "formatUpperLetter",
  lowerLetter: "formatLowerLetter",
  chineseCounting: "formatChineseCounting",
  chineseLegal: "formatChineseLegal"
};

const SECTION_START_LABEL_KEYS: Record<WriterSectionStartType, string> = {
  continuous: "sectionStartContinuous",
  nextPage: "sectionStartNextPage",
  nextColumn: "sectionStartNextColumn",
  evenPage: "sectionStartEvenPage",
  oddPage: "sectionStartOddPage"
};

const SLOT_LABEL_KEYS: Record<HeaderFooterVariant, string> = {
  default: "slotDefault",
  first: "slotFirst",
  even: "slotEven"
};

function formatNumberValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return String(Math.round(value * 1000) / 1000);
}

const COMPACT_RIBBON_QUERY = "(max-width: 760px)";
const COMPACT_RIBBON_MAX_WIDTH = 760;

/** Match the responsive breakpoint used by editor.css to switch the layout ribbon to its compact menu. */
function useCompactRibbon(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === "undefined") return false;
    if (typeof window.matchMedia === "function") return window.matchMedia(COMPACT_RIBBON_QUERY).matches;
    return window.innerWidth <= COMPACT_RIBBON_MAX_WIDTH;
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (typeof window.matchMedia !== "function") {
      const update = () => setCompact(window.innerWidth <= COMPACT_RIBBON_MAX_WIDTH);
      update();
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const mql = window.matchMedia(COMPACT_RIBBON_QUERY);
    const update = () => setCompact(mql.matches);
    update();
    const legacy = mql as MediaQueryList & {
      addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
      removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
    };
    if (typeof legacy.addEventListener === "function") {
      legacy.addEventListener("change", update);
      return () => legacy.removeEventListener("change", update);
    }
    legacy.addListener?.(update);
    return () => legacy.removeListener?.(update);
  }, []);
  return compact;
}

function RibbonNumber({
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  allowEmpty = false,
  placeholder,
  onCommit
}: {
  label: string;
  value: number | null;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  allowEmpty?: boolean;
  placeholder?: string;
  onCommit: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState(() => formatNumberValue(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(formatNumberValue(value));
  }, [value]);
  return (
    <label className="ribbon-field">
      <span>{label}</span>
      <input
        className="ribbon-number"
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          if (raw.trim() === "") {
            if (allowEmpty) onCommit(null);
            return;
          }
          const next = Number(raw);
          if (Number.isFinite(next)) onCommit(next);
        }}
        onBlur={() => {
          focused.current = false;
          setDraft(formatNumberValue(value));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}

function headerFooterSlotText(slot: HeaderFooterSlot): string {
  return slot.paragraphs
    .map((paragraph) => paragraph.runs.map((run) => (run.field !== undefined ? `{${run.field}}` : run.text ?? "")).join(""))
    .join("\n");
}

function cloneHeaderFooterParagraph(paragraph: HeaderFooterParagraph): HeaderFooterParagraph {
  const out: HeaderFooterParagraph = {
    runs: paragraph.runs.map((run): HeaderFooterRun => (run.field !== undefined ? { field: run.field } : { text: run.text ?? "" }))
  };
  if (paragraph.align !== undefined) out.align = paragraph.align;
  return out;
}

/**
 * Convert editable slot text back to structured paragraphs. Unchanged
 * paragraphs keep their exact existing runs/alignment; edited lines tokenize
 * known field markers into field runs (never legacy-only plain text) while
 * preserving paragraph alignment.
 */
function buildHeaderFooterSlot(text: string, previous: HeaderFooterSlot): HeaderFooterSlot {
  if (!text) return { enabled: false, paragraphs: [] };
  const lines = text.split("\n");
  const previousLines = previous.paragraphs.map((paragraph) =>
    paragraph.runs.map((run) => (run.field !== undefined ? `{${run.field}}` : run.text ?? "")).join("")
  );
  const paragraphs: HeaderFooterParagraph[] = lines.map((line, index) => {
    const oldParagraph = previous.paragraphs[index];
    if (oldParagraph && previousLines[index] === line) return cloneHeaderFooterParagraph(oldParagraph);
    const runs: HeaderFooterRun[] = [];
    const fieldPattern = /\{(PAGE|NUMPAGES|DATE|TIME)\}/g;
    let cursor = 0;
    let match: RegExpExecArray | null = fieldPattern.exec(line);
    while (match !== null) {
      if (match.index > cursor) runs.push({ text: line.slice(cursor, match.index) });
      runs.push({ field: match[1] as HeaderFooterFieldName });
      cursor = match.index + match[0].length;
      match = fieldPattern.exec(line);
    }
    if (cursor < line.length) runs.push({ text: line.slice(cursor) });
    const paragraph: HeaderFooterParagraph = { runs };
    if (oldParagraph?.align !== undefined) paragraph.align = oldParagraph.align;
    return paragraph;
  });
  return { enabled: true, paragraphs };
}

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

const LONG_PRESS_DELAY_MS = 550;
const LONG_PRESS_MOVE_TOLERANCE = 8;

type ContextEditableElement = HTMLInputElement | HTMLTextAreaElement;

interface DocumentContextMenuState {
  x: number;
  y: number;
  previousFocus: HTMLElement | null;
  editable: ContextEditableElement | null;
  contentEditable: HTMLElement | null;
  selectionStart: number;
  selectionEnd: number;
  selectedText: string;
  range: Range | null;
  writerBlockId: string | null;
}

function isTextInputElement(element: Element): element is ContextEditableElement {
  if (element instanceof HTMLTextAreaElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  const type = (element.type || "text").toLowerCase();
  return ["text", "search", "email", "url", "tel", "password", "number"].includes(type);
}

function closestTextInput(element: Element | null): ContextEditableElement | null {
  if (!element) return null;
  const candidate = element.closest("textarea, input");
  if (!candidate || !isTextInputElement(candidate)) return null;
  return candidate;
}

function closestContentEditable(element: Element | null): HTMLElement | null {
  let node: Element | null = element;
  while (node) {
    if (node instanceof HTMLElement) {
      const attr = node.getAttribute("contenteditable");
      if (node.isContentEditable || (attr !== null && attr.toLowerCase() !== "false")) return node;
    }
    node = node.parentElement;
  }
  return null;
}

async function writeClipboardText(text: string): Promise<boolean> {
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy copy path below.
    }
  }
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  let helper: HTMLTextAreaElement | null = null;
  let previous: HTMLElement | null = null;
  try {
    helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.setAttribute("aria-hidden", "true");
    helper.style.position = "fixed";
    helper.style.top = "0";
    helper.style.left = "-9999px";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    helper.focus({ preventScroll: true });
    helper.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    helper?.remove();
    previous?.focus({ preventScroll: true });
  }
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

function RibbonColor({
  label,
  value,
  onChange,
  disabled,
  clearable,
  onClear
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  clearable?: boolean;
  onClear?: () => void;
}) {
  return (
    <span className="ribbon-color-wrap">
      <label className="ribbon-color" title={label} aria-label={label}>
        <span className="ribbon-color-swatch" style={{ background: value }} aria-hidden="true" />
        <input type="color" value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      </label>
      {clearable && onClear && (
        <button type="button" className="ribbon-color-clear" onClick={onClear} disabled={disabled} aria-label={`${label}`} title={label}>
          <IconClose size={12} />
        </button>
      )}
    </span>
  );
}

export function EditorWorkspace({ client, connect, mode, t, locale, onSave, onClose, title, username, csrfToken, serverToolsAvailable, onOpenAccountSettings }: EditorWorkspaceProps) {
  const [doc, setDoc] = useState<DocData | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<RibbonTab>("home");
  const [navOpen, setNavOpen] = useState(mode === "desktop");
  const [a11yVisible, setA11yVisible] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [titleDraft, setTitleDraft] = useState(title ?? "");
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<DocumentContextMenuState | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findIndex, setFindIndex] = useState(0);
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findWholeWord, setFindWholeWord] = useState(false);
  const [findRegex, setFindRegex] = useState(false);
  const [findResult, setFindResult] = useState<FindResult | null>(null);
  const [findError, setFindError] = useState("");
  const [findPending, setFindPending] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [presentIndex, setPresentIndex] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [selectedSectionId, setSelectedSectionId] = useState<string>(FIRST_SECTION_ID);
  const [newSectionStartType, setNewSectionStartType] = useState<WriterSectionStartType>("nextPage");
  const [commandFeedback, setCommandFeedback] = useState<{ tone: "error" | "status"; message: string } | null>(null);
  const [manualReconnecting, setManualReconnecting] = useState(false);
  const manualReconnectRef = useRef(false);
  const isCompactRibbon = useCompactRibbon();
  const [pageSettingsOpen, setPageSettingsOpen] = useState(false);
  const pageSettingsToggleRef = useRef<HTMLButtonElement | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const commandFeedbackTimer = useRef<number | undefined>(undefined);
  const pendingSync = useRef<Set<string>>(new Set());
  const surfaceRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const zoomAnchorRef = useRef<{ fx: number; fy: number; clientX: number; clientY: number } | null>(null);
  const openContextMenuRef = useRef<(x: number, y: number, target: EventTarget | null) => void>(() => {});
  const longPressCancelRef = useRef<() => void>(() => {});
  const suppressClickRef = useRef(false);
  const suppressContextMenuRef = useRef(false);
  const lastPointerTypeRef = useRef("mouse");
  const findReturnRef = useRef<HTMLElement | null>(null);
  const findSeqRef = useRef(0);
  const findActiveRef = useRef<FindMatch | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const paletteInputRef = useRef<HTMLInputElement | null>(null);
  const fileMenuRef = useRef<HTMLDivElement | null>(null);
  const shortcutsRef = useRef<HTMLDivElement | null>(null);
  const presentationRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }, []);

  const showCommandFeedback = useCallback((tone: "error" | "status", message: string) => {
    setCommandFeedback({ tone, message });
    window.clearTimeout(commandFeedbackTimer.current);
    commandFeedbackTimer.current = window.setTimeout(() => setCommandFeedback(null), tone === "error" ? 6000 : 2400);
  }, []);

  const reconnectNow = useCallback(async () => {
    if (manualReconnectRef.current) return;
    manualReconnectRef.current = true;
    setManualReconnecting(true);
    try {
      await client.manualReconnect();
    } catch (err) {
      console.error("manual reconnect failed", err);
    } finally {
      manualReconnectRef.current = false;
      setManualReconnecting(false);
    }
  }, [client]);

  useEffect(() => {
    return () => {
      window.clearTimeout(toastTimer.current);
      window.clearTimeout(commandFeedbackTimer.current);
    };
  }, []);

  useEffect(() => {
    if (selectedSectionId === FIRST_SECTION_ID) return;
    const sections = doc?.writer?.sections ?? [];
    if (!sections.some((section) => section.id === selectedSectionId)) setSelectedSectionId(FIRST_SECTION_ID);
  }, [doc, selectedSectionId]);

  useEffect(() => {
    if (selectedShapeId === null) return;
    if (!doc || doc.kind !== "impress") {
      setSelectedShapeId(null);
      return;
    }
    const slide = doc.impress?.slides.find((s) => s.id === selectedId) ?? doc.impress?.slides[0];
    if (!slide || !Array.isArray(slide.shapes) || !slide.shapes.some((shape) => shape.id === selectedShapeId)) {
      setSelectedShapeId(null);
    }
  }, [doc, selectedId, selectedShapeId]);

  useEffect(() => {
    if (!isCompactRibbon || activeTab !== "layout" || doc?.kind !== "writer") setPageSettingsOpen(false);
  }, [isCompactRibbon, activeTab, doc?.kind]);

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
        showToast(ack.error ? actionErrorMessage(ack.error, t) : t("saveStatusError"));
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
        : connState === "reconnecting"
          ? t("reconnecting")
          : connState === "connecting"
            ? t("connecting")
            : t("disconnected");
  const saveStatusLabel =
    saveState === "saving"
      ? t("saveStatusSaving")
      : saveState === "error"
        ? t("saveStatusError")
        : saveState === "saved"
          ? t("saveStatusSaved")
          : t("autosaved");
  const permissionReadonly = permission === "viewer";
  const connectionDown = connState === "disconnected" || connState === "connecting" || connState === "reconnecting";
  const readonly = permissionReadonly || connectionDown;
  const reconnectBusy = manualReconnecting || connState === "connecting" || connState === "reconnecting";
  const reconnectLabel = reconnectBusy
    ? connState === "reconnecting" && !manualReconnecting
      ? t("reconnecting")
      : t("connecting")
    : t("reconnect");
  const connectionBannerText = connState === "disconnected" ? t("connectionDisconnected") : t("connectionLost");
  const aiConnectionMessage = useCallback(() => t("aiConnectionDisconnected"), [t]);
  const findReplaceVersion = client.capabilities?.find_replace;
  const semanticFind =
    (connState === "connected" || connState === "readonly") && typeof findReplaceVersion === "number" && findReplaceVersion >= 1;
  const writerSections: WriterSection[] = doc?.kind === "writer" ? doc.writer?.sections ?? [] : [];
  const selectedSection = writerSections.find((section) => section.id === selectedSectionId);
  const writerPage: ResolvedPageSetup = resolvePageSetup(
    selectedSection ? selectedSection.page : doc?.kind === "writer" ? doc.writer?.page : undefined
  );

  /* ---------------------------- local commands ---------------------------- */

  const send = useCallback(
    (kind: string, payload: Record<string, unknown>) => {
      if (!doc || readonly) return;
      try {
        applyCommand(doc, kind, payload);
      } catch (err) {
        console.error("command failed locally", err);
        return;
      }
      try {
        client.sendCommand(kind, payload);
      } catch (err) {
        console.error("command send failed", err);
        showCommandFeedback(
          "error",
          isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) })
        );
        return;
      }
      setDoc((prev) => {
        if (!prev) return prev;
        try {
          return applyCommand(prev, kind, payload).doc;
        } catch {
          return prev;
        }
      });
    },
    [client, doc, readonly, showCommandFeedback, t]
  );

  const runCommand = useCallback(
    (kind: string, payload: Record<string, unknown>, successKey?: string): boolean => {
      if (!doc || readonly) return false;
      try {
        const result = applyCommand(doc, kind, payload);
        try {
          client.sendCommand(kind, payload);
        } catch (err) {
          showCommandFeedback("error", isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) }));
          return false;
        }
        setDoc(result.doc);
        if (successKey) showCommandFeedback("status", t(successKey));
        return true;
      } catch (err) {
        showCommandFeedback("error", isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) }));
        return false;
      }
    },
    [client, doc, readonly, showCommandFeedback, t]
  );

  const applyWriterPagePatch = useCallback(
    (patch: Record<string, unknown>, successKey = "pageSetupApplied"): boolean => {
      if (doc?.kind !== "writer" || readonly) return false;
      return runCommand("writer.setPageSetup", { ...patch, sectionId: selectedSectionId }, successKey);
    },
    [doc?.kind, readonly, runCommand, selectedSectionId]
  );

  const setHeaderFooterSlot = useCallback(
    (kind: "header" | "footer", variant: HeaderFooterVariant, text: string) => {
      if (doc?.kind !== "writer" || readonly) return;
      const set = kind === "header" ? writerPage.headers : writerPage.footers;
      const slot = buildHeaderFooterSlot(text, set[variant]);
      runCommand("writer.setHeaderFooter", { sectionId: selectedSectionId, kind, variant, slot }, "headerFooterApplied");
    },
    [doc?.kind, readonly, runCommand, selectedSectionId, writerPage]
  );

  const insertHeaderFooterField = useCallback(
    (kind: "header" | "footer", variant: HeaderFooterVariant, field: HeaderFooterFieldName) => {
      if (doc?.kind !== "writer" || readonly) return;
      const set = kind === "header" ? writerPage.headers : writerPage.footers;
      setHeaderFooterSlot(kind, variant, `${headerFooterSlotText(set[variant])}{${field}}`);
    },
    [doc?.kind, readonly, setHeaderFooterSlot, writerPage]
  );

  const updateWriterColumns = useCallback(
    (patch: { count?: number; gapMm?: number; separator?: boolean }) => {
      if (doc?.kind !== "writer" || readonly) return;
      const columns: Record<string, unknown> = {
        count: writerPage.columns.count,
        equalWidth: writerPage.columns.equalWidth,
        gapMm: writerPage.columns.gapMm,
        separator: writerPage.columns.separator,
        ...patch
      };
      if (writerPage.columns.relativeWidths) columns.relativeWidths = [...writerPage.columns.relativeWidths];
      if (patch.count !== undefined) {
        columns.equalWidth = true;
        delete columns.relativeWidths;
      }
      applyWriterPagePatch({ columns });
    },
    [applyWriterPagePatch, doc?.kind, readonly, writerPage.columns]
  );

  const updateSectionStartType = useCallback(
    (startType: WriterSectionStartType) => {
      if (doc?.kind !== "writer" || readonly || selectedSectionId === FIRST_SECTION_ID) return;
      runCommand("writer.updateSection", { sectionId: selectedSectionId, startType }, "sectionUpdated");
    },
    [doc?.kind, readonly, runCommand, selectedSectionId]
  );

  const insertWriterBreak = useCallback(
    (kind: "pageBreak" | "sectionBreak") => {
      if (!doc || doc.kind !== "writer" || readonly) return;
      const blocks = doc.writer?.blocks ?? [];
      const selectedIndex = blocks.findIndex((block) => block.id === selectedId);
      const index = selectedIndex >= 0 ? selectedIndex + 1 : blocks.length;
      const id = newId("b");
      if (kind === "pageBreak") {
        if (runCommand("writer.insertPageBreak", { id, index }, "pageBreakInserted")) setSelectedId(id);
        return;
      }
      const sectionId = newId("sec");
      if (runCommand("writer.addSectionBreak", { id, sectionId, index, startType: newSectionStartType }, "sectionBreakInserted")) {
        setSelectedId(id);
        setSelectedSectionId(sectionId);
      }
    },
    [doc, newSectionStartType, readonly, runCommand, selectedId]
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
        showCommandFeedback(
          "error",
          isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) })
        );
      }
    },
    [client, doc, readonly, showCommandFeedback, t]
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
      if (index < 0) return;
      const target = blocks[index]!;
      const neighbor = blocks[index + 1] ?? blocks[index - 1];
      if (target.type === "sectionBreak") {
        if (!runCommand("writer.deleteSectionBreak", { targetId }, "sectionBreakDeleted")) return;
        if (selectedSectionId === target.sectionId) setSelectedSectionId(FIRST_SECTION_ID);
      } else if (!runCommand("writer.deleteBlock", { targetId })) {
        return;
      }
      if (neighbor) setSelectedId(neighbor.id);
    },
    [doc, readonly, runCommand, selectedSectionId]
  );

  const setCell = useCallback(
    (row: number, col: number, value: string, select = true) => {
      if (doc?.kind === "calc" && select) setSelectedId(`${row},${col}`);
      send("calc.set", { row, col, value });
    },
    [doc?.kind, send]
  );

  const writerBlock: WriterBlock | undefined =
    doc?.kind === "writer" ? doc.writer?.blocks.find((b) => b.id === selectedId) ?? doc.writer?.blocks[0] : undefined;
  const selectedSlide: Slide | undefined =
    doc?.kind === "impress" ? doc.impress?.slides.find((s) => s.id === selectedId) ?? doc.impress?.slides[0] : undefined;
  const selectedShape: SlideShape | undefined =
    doc?.kind === "impress" && selectedSlide && selectedShapeId
      ? selectedSlide.shapes?.find((shape) => shape.id === selectedShapeId)
      : undefined;

  const updateSlide = useCallback(
    (slideId: string, patch: { title?: string; body?: string; notes?: string; layout?: string | null; background?: string | null }) =>
      send("slide.update", { slideId, ...patch }),
    [send]
  );

  const updateShape = useCallback(
    (slideId: string, shapeId: string, patch: Record<string, unknown>) =>
      send("impress.updateShape", { slideId, shapeId, patch }),
    [send]
  );

  const addShape = useCallback(
    (slideId: string, patch?: Record<string, unknown>) => {
      if (!doc || doc.kind !== "impress" || readonly) return;
      const slide = doc.impress?.slides.find((s) => s.id === slideId) ?? selectedSlide;
      if (!slide) return;
      const existing = new Set((slide.shapes ?? []).map((shape) => shape.id));
      let id = newId("sh");
      while (existing.has(id)) id = newId("sh");
      const shape: Record<string, unknown> = {
        kind: "text-box",
        x: 0.2,
        y: 0.24,
        width: 0.42,
        height: 0.16,
        geometry: "rect",
        text: "",
        ...(patch ?? {}),
        id
      };
      send("impress.addShape", { slideId: slide.id, shape });
      setSelectedId(slide.id);
      setSelectedShapeId(id);
    },
    [doc, readonly, selectedSlide, send]
  );

  const deleteShape = useCallback(
    (slideId: string, shapeId: string) => {
      if (!doc || doc.kind !== "impress" || readonly) return;
      send("impress.deleteShape", { slideId, shapeId });
      setSelectedShapeId((prev) => (prev === shapeId ? null : prev));
    },
    [doc, readonly, send]
  );

  const addTextBox = useCallback(
    (slideId?: string) => {
      const target = slideId ?? selectedSlide?.id;
      if (!target) return;
      addShape(target, { kind: "text-box", text: "" });
    },
    [addShape, selectedSlide]
  );

  const setTableCell = useCallback(
    (targetId: string, row: number, col: number, value: string) => send("table.setCell", { targetId, row, col, value }),
    [send]
  );

  const moveBlock = useCallback(
    (direction: "up" | "down") => {
      if (!writerBlock || readonly) return;
      send("writer.moveBlock", { targetId: writerBlock.id, direction });
    },
    [readonly, send, writerBlock]
  );

  const duplicateBlock = useCallback(() => {
    if (!doc || doc.kind !== "writer" || !writerBlock || readonly) return;
    const blocks = doc.writer?.blocks ?? [];
    const index = blocks.findIndex((b) => b.id === writerBlock.id);
    const id = newId("b");
    const clone: Record<string, unknown> = { ...writerBlock, id };
    send("writer.insertBlock", { index: Math.max(0, index) + 1, block: clone });
    setSelectedId(id);
  }, [doc, readonly, send, writerBlock]);

  const insertTable = useCallback(() => {
    if (!doc || doc.kind !== "writer" || readonly) return;
    const id = newId("b");
    const afterId = writerBlock?.id ?? selectedId;
    const rows = [
      ["", "", ""],
      ["", "", ""],
      ["", "", ""]
    ];
    send("writer.insertTable", { id, afterId, rows, headerRow: true });
    setSelectedId(id);
  }, [doc, readonly, selectedId, send, writerBlock]);

  const tableOp = useCallback(
    (kind: "table.addRow" | "table.deleteRow" | "table.addColumn" | "table.deleteColumn") => {
      if (!writerBlock || writerBlock.type !== "table" || readonly) return;
      const rows = writerBlock.rows ?? [];
      const width = rows[0]?.length ?? 0;
      if (kind === "table.addRow") send(kind, { targetId: writerBlock.id, index: rows.length });
      else if (kind === "table.deleteRow") {
        if (rows.length <= 1) return;
        send(kind, { targetId: writerBlock.id, row: rows.length - 1 });
      } else if (kind === "table.addColumn") send(kind, { targetId: writerBlock.id, index: width });
      else {
        if (width <= 1) return;
        send(kind, { targetId: writerBlock.id, col: width - 1 });
      }
    },
    [readonly, send, writerBlock]
  );

  const formatCalc = useCallback(
    (patch: Record<string, unknown>) => {
      if (!doc || doc.kind !== "calc" || readonly) return;
      const [r, c] = selectedId.split(",").map(Number);
      send("calc.format", { row: r ?? 0, col: c ?? 0, ...patch });
    },
    [doc, readonly, selectedId, send]
  );

  const calcStructureOp = useCallback(
    (kind: "calc.insertRows" | "calc.deleteRows" | "calc.insertCols" | "calc.deleteCols") => {
      if (!doc || doc.kind !== "calc" || readonly) return;
      const [r, c] = selectedId.split(",").map(Number);
      if (kind.endsWith("Rows")) send(kind, { index: r ?? 0, count: 1 });
      else send(kind, { index: c ?? 0, count: 1 });
    },
    [doc, readonly, selectedId, send]
  );

  const doAutoSum = useCallback(() => {
    if (!doc || doc.kind !== "calc" || readonly) return;
    const [r, c] = selectedId.split(",").map(Number);
    const formula = autoSumFormula(doc.calc!.sheet, r ?? 0, c ?? 0);
    setCell(r ?? 0, c ?? 0, formula, false);
  }, [doc, readonly, selectedId, setCell]);

  const duplicateSlide = useCallback(() => {
    if (!doc || doc.kind !== "impress" || !selectedSlide || readonly) return;
    const id = newId("s");
    send("impress.duplicateSlide", { slideId: selectedSlide.id, id });
    setSelectedId(id);
  }, [doc, readonly, selectedSlide, send]);

  const moveSlide = useCallback(
    (direction: "up" | "down") => {
      if (!doc || doc.kind !== "impress" || !selectedSlide || readonly) return;
      send("impress.moveSlide", { slideId: selectedSlide.id, direction });
    },
    [doc, readonly, selectedSlide, send]
  );

  const addPdfPage = useCallback(() => {
    if (!doc || doc.kind !== "pdf" || readonly) return;
    const pages = doc.pdf?.pages ?? [];
    const id = newId("p");
    const afterId = pages.some((p) => p.id === selectedId) ? selectedId : pages.at(-1)?.id;
    send("pdf.addPage", { id, afterId, text: "" });
    setSelectedId(id);
  }, [doc, readonly, selectedId, send]);

  const deletePdfPage = useCallback(
    (pageId: string) => {
      if (!doc || doc.kind !== "pdf" || readonly) return;
      const pages = doc.pdf?.pages ?? [];
      if (pages.length <= 1) return;
      const index = pages.findIndex((p) => p.id === pageId);
      if (index < 0) return;
      const neighbor = pages[index + 1] ?? pages[index - 1];
      send("pdf.deletePage", { pageId });
      if (neighbor) setSelectedId(neighbor.id);
    },
    [doc, readonly, send]
  );

  const movePdfPage = useCallback(
    (direction: "up" | "down") => {
      if (!doc || doc.kind !== "pdf" || readonly) return;
      const pages = doc.pdf?.pages ?? [];
      if (!pages.some((p) => p.id === selectedId)) return;
      send("pdf.movePage", { pageId: selectedId, direction });
    },
    [doc, readonly, selectedId, send]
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
      showCommandFeedback(
        "error",
        isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) })
      );
    }
  }, [client, doc, readonly, showCommandFeedback, t]);

  const doRedo = useCallback(() => {
    if (!doc || readonly) return;
    try {
      const id = client.sendCommand("redo", {});
      pendingSync.current.add(id);
    } catch (err) {
      console.error("redo failed", err);
      showCommandFeedback(
        "error",
        isConnectionLossError(err) ? t("connectionLost") : t("commandFailed", { message: actionErrorMessage(err, t) })
      );
    }
  }, [client, doc, readonly, showCommandFeedback, t]);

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
      const shape = selectedShapeId ? s?.shapes?.find((item) => item.id === selectedShapeId) : undefined;
      if (shape) return shape.text ?? "";
      return s ? `${s.title}\n${s.body}` : "";
    }
    return "";
  }, [doc, selectedId, selectedShapeId]);

  const writerPages = useMemo(() => (doc?.kind === "writer" ? paginateWriter(doc) : []), [doc]);

  const totalWords = useMemo(() => countWords(docPlainText(doc), locale), [doc, locale]);
  const totalChars = useMemo(() => docPlainText(doc).length, [doc]);

  /* --------------------------- clipboard actions -------------------------- */

  const applyBlockPaste = (text: string): boolean => {
    if (!doc || readonly) return false;
    if (doc.kind === "writer" || doc.kind === "pdf") {
      if (!selectedId) return false;
      replaceText(selectedId, blockText(doc, selectedId) + text);
      return true;
    }
    if (doc.kind === "calc") {
      const [r, c] = selectedId.split(",").map(Number);
      setCell(r ?? 0, c ?? 0, text, false);
      return true;
    }
    if (doc.kind === "impress" && selectedSlide) {
      if (selectedShape && (selectedShape.kind === "text-box" || selectedShape.kind === "shape" || selectedShape.placeholder)) {
        updateShape(selectedSlide.id, selectedShape.id, { text: (selectedShape.text ?? "") + text });
        return true;
      }
      updateSlide(selectedSlide.id, { body: selectedSlide.body + text });
      return true;
    }
    return false;
  };

  const copySelection = async () => {
    const text = selectedText;
    if (!text) return;
    const copied = await writeClipboardText(text);
    showToast(t(copied ? "copied" : "copyFailed"));
  };

  const cutSelection = async () => {
    if (readonly || !doc) return;
    const text = selectedText;
    if (!text) return;
    const copied = await writeClipboardText(text);
    if (!copied) {
      showToast(t("copyFailed"));
      return;
    }
    if (doc.kind === "writer" || doc.kind === "pdf") replaceText(selectedId, "");
    else if (doc.kind === "calc") {
      const [r, c] = selectedId.split(",").map(Number);
      setCell(r ?? 0, c ?? 0, "", false);
    } else if (doc.kind === "impress" && selectedSlide && selectedShape) {
      updateShape(selectedSlide.id, selectedShape.id, { text: "" });
    }
    showToast(t("copied"));
  };

  const pasteSelection = async () => {
    if (readonly || !doc) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!applyBlockPaste(text)) {
        showToast(t("pasteFailed"));
        return;
      }
      showToast(t("pasted"));
    } catch {
      showToast(t("pasteFailed"));
    }
  };

  /* ------------------------- document context menu ------------------------ */

  const applyContextValue = (menu: DocumentContextMenuState, nextValue: string): boolean => {
    if (!doc || readonly) return false;
    const el = menu.editable;
    if (!el) return false;
    if (el.classList.contains("doc-table-cell")) {
      const blockId = el.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      const row = Number(el.dataset.tableRow);
      const col = Number(el.dataset.tableCol);
      if (blockId && Number.isInteger(row) && Number.isInteger(col)) {
        setTableCell(blockId, row, col, nextValue);
        return true;
      }
      return false;
    }
    if (el.classList.contains("calc-formula-input")) {
      const [rawRow, rawCol] = selectedId.split(",");
      const row = Number(rawRow);
      const col = Number(rawCol);
      if (Number.isInteger(row) && Number.isInteger(col)) {
        setCell(row, col, nextValue, false);
        return true;
      }
      return false;
    }
    const cellEl = el.closest<HTMLInputElement>("[data-cell]");
    if (doc.kind === "calc" && cellEl?.dataset.cell) {
      const [rawRow, rawCol] = cellEl.dataset.cell.split(",");
      const row = Number(rawRow);
      const col = Number(rawCol);
      if (Number.isInteger(row) && Number.isInteger(col)) {
        setCell(row, col, nextValue, false);
        return true;
      }
      return false;
    }
    if (doc.kind === "writer") {
      const blockId = el.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      if (blockId) {
        replaceText(blockId, nextValue);
        return true;
      }
      return false;
    }
    if (doc.kind === "pdf") {
      const pageId = el.closest<HTMLElement>("[data-page-id]")?.dataset.pageId;
      if (pageId) {
        replaceText(pageId, nextValue);
        return true;
      }
      return false;
    }
    if (doc.kind === "impress") {
      const classList = el.classList;
      if (classList.contains("slide-title-input") || classList.contains("slide-body-input")) {
        const slideId = el.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId ?? selectedSlide?.id;
        if (!slideId) return false;
        if (classList.contains("slide-title-input")) updateSlide(slideId, { title: nextValue });
        else updateSlide(slideId, { body: nextValue });
        return true;
      }
      if (classList.contains("slide-shape-input")) {
        const slideId = el.closest<HTMLElement>("[data-slide-id]")?.dataset.slideId ?? selectedSlide?.id;
        const shapeId = el.closest<HTMLElement>("[data-shape-id]")?.dataset.shapeId;
        if (!slideId || !shapeId) return false;
        updateShape(slideId, shapeId, { text: nextValue });
        return true;
      }
      if (classList.contains("slide-notes-input")) {
        if (!selectedSlide) return false;
        updateSlide(selectedSlide.id, { notes: nextValue });
        return true;
      }
      return false;
    }
    return false;
  };

  const replaceContextSelection = (menu: DocumentContextMenuState, replacement: string): boolean => {
    const el = menu.editable;
    if (!el) return false;
    const start = Math.max(0, Math.min(menu.selectionStart, el.value.length));
    const end = Math.max(start, Math.min(menu.selectionEnd, el.value.length));
    const nextValue = el.value.slice(0, start) + replacement + el.value.slice(end);
    if (!applyContextValue(menu, nextValue)) return false;
    const caret = start + replacement.length;
    window.requestAnimationFrame(() => {
      if (!el.isConnected) return;
      try {
        el.focus({ preventScroll: true });
        el.setSelectionRange(caret, caret);
      } catch {
        // Some input types do not support text selection.
      }
    });
    return true;
  };

  const restoreContextRange = (menu: DocumentContextMenuState): Selection | null => {
    const host = menu.contentEditable;
    if (!host || !host.isConnected) return null;
    host.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return null;
    const range = menu.range;
    if (range && range.startContainer.isConnected) {
      try {
        selection.removeAllRanges();
        selection.addRange(range);
        return selection;
      } catch {
        // Fall back to a collapsed range at the end of the editable host.
      }
    }
    const fallback = document.createRange();
    fallback.selectNodeContents(host);
    fallback.collapse(false);
    selection.removeAllRanges();
    selection.addRange(fallback);
    return selection;
  };

  const replaceContentEditableSelection = (menu: DocumentContextMenuState, replacement: string): boolean => {
    const host = menu.contentEditable;
    if (!host) return false;
    const selection = restoreContextRange(menu);
    if (!selection) return false;
    try {
      if (typeof document.execCommand === "function") {
        if (replacement === "" && document.execCommand("delete")) return true;
        if (replacement !== "" && document.execCommand("insertText", false, replacement)) return true;
      }
    } catch {
      // Fall through to manual DOM range editing.
    }
    if (selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    if (replacement) {
      const node = document.createTextNode(replacement);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    host.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };

  const handleContextCopy = async () => {
    const menu = contextMenu;
    if (!menu || !menu.selectedText) return;
    const copied = await writeClipboardText(menu.selectedText);
    showToast(t(copied ? "copied" : "copyFailed"));
  };

  const handleContextCut = async () => {
    const menu = contextMenu;
    if (!menu || readonly || !menu.selectedText) return;
    const copied = await writeClipboardText(menu.selectedText);
    if (!copied) {
      showToast(t("copyFailed"));
      return;
    }
    if (menu.editable) replaceContextSelection(menu, "");
    else if (menu.contentEditable) replaceContentEditableSelection(menu, "");
    showToast(t("copied"));
  };

  const handleContextPaste = async () => {
    const menu = contextMenu;
    if (!menu || readonly) return;
    try {
      const text = await navigator.clipboard.readText();
      if (menu.editable) {
        if (!replaceContextSelection(menu, text)) {
          showToast(t("pasteFailed"));
          return;
        }
      } else if (menu.contentEditable) {
        if (!replaceContentEditableSelection(menu, text)) {
          showToast(t("pasteFailed"));
          return;
        }
      } else if (!applyBlockPaste(text)) {
        showToast(t("pasteFailed"));
        return;
      }
      showToast(t("pasted"));
    } catch {
      showToast(t("pasteFailed"));
    }
  };

  const handleContextSelectAll = () => {
    const menu = contextMenu;
    if (!menu) return;
    if (menu.editable) {
      menu.editable.focus({ preventScroll: true });
      menu.editable.select();
      return;
    }
    if (menu.contentEditable) {
      const host = menu.contentEditable;
      host.focus({ preventScroll: true });
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(host);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    const surface = scrollRef.current;
    if (!surface) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(surface);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const handleContextFormat = (style: "bold" | "italic" | "underline") => {
    const menu = contextMenu;
    if (!menu || readonly || !doc || doc.kind !== "writer") return;
    const block = menu.writerBlockId ? doc.writer?.blocks.find((b) => b.id === menu.writerBlockId) : undefined;
    if (!block) return;
    if (block.type === "table" || block.type === "pageBreak" || block.type === "sectionBreak") return;
    updateBlock(block.id, { [style]: !block[style] });
  };

  const closeContextMenu = (options?: { restoreFocus?: boolean }) => {
    const current = contextMenu;
    setContextMenu(null);
    suppressContextMenuRef.current = false;
    longPressCancelRef.current();
    if (!options?.restoreFocus) return;
    const target = current?.previousFocus && current.previousFocus.isConnected ? current.previousFocus : surfaceRef.current;
    target?.focus({ preventScroll: true });
  };

  const openContextMenu = (x: number, y: number, eventTarget: EventTarget | null) => {
    if (!doc) return;
    const surface = scrollRef.current;
    const targetEl = eventTarget instanceof Element ? eventTarget : null;
    const active = document.activeElement;
    const activeEl = active instanceof Element && surface?.contains(active) ? active : null;
    const editable = closestTextInput(targetEl) ?? closestTextInput(activeEl);
    const contentEditable = editable ? null : closestContentEditable(targetEl) ?? closestContentEditable(activeEl);
    let selectedText = "";
    let selectionStart = 0;
    let selectionEnd = 0;
    let range: Range | null = null;
    if (editable) {
      const start = editable.selectionStart ?? 0;
      const end = editable.selectionEnd ?? start;
      selectionStart = Math.min(start, end);
      selectionEnd = Math.max(start, end);
      selectedText = editable.value.slice(selectionStart, selectionEnd);
    } else {
      const selection = window.getSelection();
      selectedText = selection?.toString() ?? "";
      if (selection && selection.rangeCount > 0) {
        const current = selection.getRangeAt(0);
        if (!current.collapsed) range = current.cloneRange();
      }
    }
    const blockHost = targetEl?.closest<HTMLElement>("[data-block-id]") ?? activeEl?.closest<HTMLElement>("[data-block-id]") ?? null;
    const blockCandidate = blockHost?.dataset.blockId;
    if (doc.kind === "impress") {
      const shapeHost = targetEl?.closest<HTMLElement>("[data-shape-id]") ?? activeEl?.closest<HTMLElement>("[data-shape-id]");
      const shapeCandidate = shapeHost?.dataset.shapeId;
      if (shapeCandidate) {
        if (selectedSlide) setSelectedId(selectedSlide.id);
        setSelectedShapeId(shapeCandidate);
      }
    }
    let writerBlockId: string | null = null;
    if (doc.kind === "writer") {
      const blocks = doc.writer?.blocks ?? [];
      if (blockCandidate && blocks.some((block) => block.id === blockCandidate)) writerBlockId = blockCandidate;
      else if (writerBlock && blocks.some((block) => block.id === writerBlock.id)) writerBlockId = writerBlock.id;
      else if (selectedId && blocks.some((block) => block.id === selectedId)) writerBlockId = selectedId;
    }
    const previousActive = document.activeElement;
    const previousFocus =
      previousActive instanceof HTMLElement && previousActive !== document.body && previousActive !== document.documentElement ? previousActive : null;
    setFileMenuOpen(false);
    setPaletteOpen(false);
    setShortcutsOpen(false);
    setContextMenu({
      x,
      y,
      previousFocus,
      editable,
      contentEditable,
      selectionStart,
      selectionEnd,
      selectedText,
      range,
      writerBlockId
    });
  };
  openContextMenuRef.current = openContextMenu;

  const exportAs = (format: ExportFormat) => {
    if (!doc) return;
    const exported = exportDocument(doc, format, locale);
    const blob = new Blob([exported.content], { type: exported.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exported.filename;
    a.click();
    URL.revokeObjectURL(url);
    setFileMenuOpen(false);
    showToast(t("exportDone"));
  };

  const exportTxt = () => exportAs("txt");

  const exportOffice = (format: OfficeFormat) => {
    if (!doc) return;
    try {
      const file = exportOfficeFile(doc, format);
      const bytes = new Uint8Array(file.bytes);
      const blob = new Blob([bytes.buffer], { type: file.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
      setFileMenuOpen(false);
      showToast(t("exportDone"));
    } catch {
      showToast(t("exportFailed"));
    }
  };

  /* ------------------------------- find ----------------------------------- */

  useEffect(() => {
    setFindError("");
  }, [findQuery, findCaseSensitive, findWholeWord, findRegex]);

  useEffect(() => {
    if (!findOpen || !findQuery) {
      findSeqRef.current += 1;
      setFindResult(null);
      setFindError("");
      setFindPending(false);
      return;
    }
    const seq = ++findSeqRef.current;
    const translate = tRef.current;
    const payload: Record<string, unknown> = {
      query: findQuery,
      caseSensitive: findCaseSensitive,
      wholeWord: findWholeWord,
      useRegex: findRegex,
      limit: 1000,
      matchIndex: findIndex
    };
    if (semanticFind) {
      setFindPending(true);
      client
        .requestCommand("doc.find", payload)
        .then((ack) => {
          if (seq !== findSeqRef.current) return;
          const result = ack.result;
          if (!result || result.kind !== "find") {
            setFindResult(null);
            setFindError(translate("findCapabilityUnavailable"));
            setFindPending(false);
            return;
          }
          setFindResult({ ...result, rev: ack.rev ?? result.rev });
          setFindError("");
          setFindPending(false);
          if (result.match_count > 0 && result.active_index !== findIndex) setFindIndex(result.active_index);
        })
        .catch((err: unknown) => {
          if (seq !== findSeqRef.current) return;
          const e = err as { code?: string; message?: string };
          setFindResult(null);
          setFindPending(false);
          if (e?.code === "E_INVALID_PATTERN") setFindError(findRegexErrorMessage(err, translate));
          else if (isConnectionLossError(err)) setFindError(translate("connectionLost"));
          else setFindError(translate("commandFailed", { message: actionErrorMessage(err, translate) }));
        });
      return;
    }
    if (!doc) return;
    try {
      const result = findDocument(doc, payload);
      if (seq !== findSeqRef.current) return;
      setFindResult({ ...result, rev });
      setFindError("");
      setFindPending(false);
    } catch (err) {
      if (seq !== findSeqRef.current) return;
      const e = err as { code?: string; message?: string };
      setFindResult(null);
      setFindPending(false);
      if (e?.code === "E_INVALID_PATTERN") setFindError(findRegexErrorMessage(err, translate));
      else setFindError(translate("commandFailed", { message: actionErrorMessage(err, translate) }));
    }
  }, [findOpen, findQuery, findCaseSensitive, findWholeWord, findRegex, findIndex, doc, rev, semanticFind, client]);

  const findMatches = findResult?.matches ?? [];
  const findMatchTotal = findResult?.match_count ?? 0;
  const findActiveIndex = findResult && findMatchTotal > 0 ? findResult.active_index : -1;
  const activeFindMatch = findActiveIndex >= 0 ? (findMatches[findActiveIndex] ?? null) : null;
  findActiveRef.current = activeFindMatch;
  const activeFindKey = activeFindMatch
    ? `${activeFindMatch.targetId}:${activeFindMatch.field ?? "text"}:${activeFindMatch.shapeId ?? ""}:${activeFindMatch.row ?? ""}:${activeFindMatch.col ?? ""}:${activeFindMatch.offset}:${activeFindMatch.length}`
    : "";

  useEffect(() => {
    const match = findActiveRef.current;
    if (!match || !doc) return;
    setSelectedId(match.targetId);
    if (match.field === "shape" && match.shapeId) setSelectedShapeId(match.shapeId);
    const frame = requestAnimationFrame(() => {
      const el = surfaceRef.current?.querySelector<HTMLElement>(".is-find-active");
      el?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeFindKey, doc?.kind]);

  const jumpToFind = (dir: 1 | -1) => {
    const total = findResult?.truncated ? findMatches.length : findMatchTotal;
    if (total === 0) return;
    const current = findActiveIndex >= 0 ? findActiveIndex : findIndex;
    const next = (((current % total) + dir) % total + total) % total;
    setFindIndex(next);
  };

  const openFind = () => {
    if (!findOpen && document.activeElement instanceof HTMLElement) findReturnRef.current = document.activeElement;
    setFindOpen(true);
    setFileMenuOpen(false);
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(".find-input")?.focus();
    });
  };

  const closeFind = () => {
    setFindOpen(false);
    setReplaceOpen(false);
    setFindError("");
    const target = findReturnRef.current;
    findReturnRef.current = null;
    if (target && target.isConnected) requestAnimationFrame(() => target.focus());
  };

  const doReplace = async (all: boolean) => {
    if (!doc || readonly || !findQuery) return;
    const translate = tRef.current;
    const activeIndex = findActiveIndex >= 0 ? findActiveIndex : findIndex;
    const payload: Record<string, unknown> = {
      query: findQuery,
      replacement: replaceQuery,
      caseSensitive: findCaseSensitive,
      wholeWord: findWholeWord,
      useRegex: findRegex,
      all,
      ...(all ? {} : { matchIndex: activeIndex })
    };
    if (semanticFind) {
      try {
        const ack = await client.requestCommand("doc.replace", payload);
        const result = ack.result;
        if (!result || result.kind !== "replace") {
          showCommandFeedback("error", translate("commandFailed", { message: translate("findCapabilityUnavailable") }));
          return;
        }
        if (result.replaced > 0) {
          try {
            setDoc((prev) => (prev ? applyCommand(prev, "doc.replace", payload).doc : prev));
          } catch {
            client
              .sync()
              .then((snap) => setDoc(snap.data))
              .catch(() => undefined);
          }
        }
        setFindError("");
        if (all) setFindIndex(0);
        showToast(translate("replaceDone", { count: result.replaced }));
        return;
      } catch (err) {
        const e = err as { code?: string; message?: string };
        const message = isConnectionLossError(err)
          ? translate("connectionLost")
          : e?.code === "E_INVALID_PATTERN"
            ? findRegexErrorMessage(err, translate)
            : translate("commandFailed", { message: actionErrorMessage(err, translate) });
        setFindError(message);
        showCommandFeedback("error", message);
        return;
      }
    }
    // Offline / capability-unavailable fallback: apply the same reference semantics locally and mirror each
    // field edit as primitive commands when a legacy connection is still available.
    let applied: ReturnType<typeof applyCommand>;
    try {
      applied = applyCommand(doc, "doc.replace", payload);
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const message = e?.code === "E_INVALID_PATTERN" ? findRegexErrorMessage(err, translate) : translate("commandFailed", { message: actionErrorMessage(err, translate) });
      setFindError(message);
      showCommandFeedback("error", message);
      return;
    }
    const replaceResult = applied.result?.kind === "replace" ? applied.result : null;
    if (!replaceResult) return;
    const nextDoc = applied.doc;
    let working = doc;
    const queued: { kind: string; payload: Record<string, unknown> }[] = [];
    const enqueue = (kind: string, cmdPayload: Record<string, unknown>) => {
      working = applyCommand(working, kind, cmdPayload).doc;
      queued.push({ kind, payload: cmdPayload });
    };
    const emitText = (id: string, nextText: string) => {
      const prev = blockText(working, id);
      if (prev === nextText) return;
      let start = 0;
      while (start < prev.length && start < nextText.length && prev[start] === nextText[start]) start++;
      let prevEnd = prev.length;
      let nextEnd = nextText.length;
      while (prevEnd > start && nextEnd > start && prev[prevEnd - 1] === nextText[nextEnd - 1]) {
        prevEnd--;
        nextEnd--;
      }
      const removed = prevEnd - start;
      const inserted = nextText.slice(start, nextEnd);
      if (removed > 0) enqueue("text.delete", { targetId: id, offset: start, length: removed });
      if (inserted) enqueue("text.insert", { targetId: id, offset: start, text: inserted });
    };
    if (doc.kind === "writer" && nextDoc.kind === "writer") {
      const nextBlocks = new Map((nextDoc.writer?.blocks ?? []).map((block) => [block.id, block]));
      for (const block of doc.writer?.blocks ?? []) {
        const nextBlock = nextBlocks.get(block.id);
        if (!nextBlock) continue;
        if (block.type === "table" || nextBlock.type === "table") {
          const oldRows = block.rows ?? [];
          const nextRows = nextBlock.rows ?? [];
          for (let r = 0; r < oldRows.length; r++) {
            const oldRow = oldRows[r];
            const nextRow = nextRows[r];
            if (!oldRow || !nextRow) continue;
            for (let c = 0; c < oldRow.length; c++) {
              if ((oldRow[c] ?? "") !== (nextRow[c] ?? "")) enqueue("table.setCell", { targetId: block.id, row: r, col: c, value: nextRow[c] ?? "" });
            }
          }
        } else if (block.text !== nextBlock.text) {
          emitText(block.id, nextBlock.text);
        }
      }
    } else if (doc.kind === "pdf" && nextDoc.kind === "pdf") {
      const nextPages = new Map((nextDoc.pdf?.pages ?? []).map((page) => [page.id, page]));
      for (const page of doc.pdf?.pages ?? []) {
        const nextPage = nextPages.get(page.id);
        if (nextPage && page.text !== nextPage.text) emitText(page.id, nextPage.text);
      }
    } else if (doc.kind === "calc" && nextDoc.kind === "calc") {
      const oldCells = doc.calc?.sheet.cells ?? {};
      const nextCells = nextDoc.calc?.sheet.cells ?? {};
      const keys = new Set([...Object.keys(oldCells), ...Object.keys(nextCells)]);
      for (const key of keys) {
        const oldValue = oldCells[key] ?? "";
        const nextValue = nextCells[key] ?? "";
        if (oldValue === nextValue) continue;
        const [r, c] = key.split(",").map(Number);
        if (r === undefined || c === undefined || !Number.isFinite(r) || !Number.isFinite(c)) continue;
        enqueue("calc.set", { row: r, col: c, value: nextValue });
      }
    } else if (doc.kind === "impress" && nextDoc.kind === "impress") {
      const nextSlides = new Map((nextDoc.impress?.slides ?? []).map((slide) => [slide.id, slide]));
      for (const slide of doc.impress?.slides ?? []) {
        const nextSlide = nextSlides.get(slide.id);
        if (!nextSlide) continue;
        if (Array.isArray(slide.shapes) && Array.isArray(nextSlide.shapes)) {
          const nextShapes = new Map(nextSlide.shapes.map((shape) => [shape.id, shape]));
          for (const shape of slide.shapes) {
            const nextShape = nextShapes.get(shape.id);
            if (!nextShape) continue;
            if ((shape.text ?? "") !== (nextShape.text ?? "")) {
              enqueue("impress.updateShape", { slideId: slide.id, shapeId: shape.id, patch: { text: nextShape.text ?? "" } });
            }
          }
          if ((slide.notes ?? "") !== (nextSlide.notes ?? "")) {
            enqueue("slide.update", { slideId: slide.id, notes: nextSlide.notes ?? "" });
          }
        } else if (slide.title !== nextSlide.title || slide.body !== nextSlide.body || (slide.notes ?? "") !== (nextSlide.notes ?? "")) {
          enqueue("slide.update", { slideId: slide.id, title: nextSlide.title, body: nextSlide.body, notes: nextSlide.notes ?? "" });
        }
      }
    }
    if (replaceResult.replaced > 0) {
      setDoc(working);
      for (const cmd of queued) {
        try {
          client.sendCommand(cmd.kind, cmd.payload);
        } catch (err) {
          console.error("replace command send failed", err);
          if (isConnectionLossError(err)) showCommandFeedback("error", translate("connectionLost"));
        }
      }
    }
    if (all) setFindIndex(0);
    setFindError("");
    showToast(translate("replaceDone", { count: replaceResult.replaced }));
  };

  /* --------------------------- zoom & view -------------------------------- */

  useLayoutEffect(() => {
    const surface = scrollRef.current;
    if (!surface || doc?.kind !== "pdf") return;
    const updateInlineWidth = () => {
      const styles = window.getComputedStyle(surface);
      const paddingLeft = Number.parseFloat(styles.paddingLeft) || 0;
      const paddingRight = Number.parseFloat(styles.paddingRight) || 0;
      const available = Math.max(0, surface.clientWidth - paddingLeft - paddingRight);
      if (available <= 0) return;
      const next = `${available}px`;
      if (surface.style.getPropertyValue("--tfo-surface-inline") !== next) {
        surface.style.setProperty("--tfo-surface-inline", next);
      }
    };
    updateInlineWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateInlineWidth);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [doc?.kind]);

  const setZoomClamped = useCallback((next: number, anchor?: { x: number; y: number }) => {
    const clamped = Math.max(0.5, Math.min(2, Math.round(next * 10) / 10));
    if (Math.abs(clamped - zoomRef.current) < 0.001) return;
    const surface = scrollRef.current;
    const pages = surface?.querySelector<HTMLElement>(".doc-pages");
    if (surface && pages) {
      const surfaceRect = surface.getBoundingClientRect();
      const pagesRect = pages.getBoundingClientRect();
      const clientX = anchor ? anchor.x : surfaceRect.left + surfaceRect.width / 2;
      const clientY = anchor ? anchor.y : surfaceRect.top + surfaceRect.height / 2;
      zoomAnchorRef.current =
        pagesRect.width > 0 && pagesRect.height > 0
          ? {
              fx: (clientX - pagesRect.left) / pagesRect.width,
              fy: (clientY - pagesRect.top) / pagesRect.height,
              clientX,
              clientY
            }
          : null;
    } else {
      zoomAnchorRef.current = null;
    }
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);
  const zoomIn = () => setZoomClamped(zoomRef.current + 0.1);
  const zoomOut = () => setZoomClamped(zoomRef.current - 0.1);
  const fitWidth = () => {
    const available = window.innerWidth - (navOpen ? 248 : 0) - (aiOpen ? 340 : 0) - (a11yVisible ? 280 : 0) - 140;
    setZoomClamped(available / 840);
  };

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    zoomAnchorRef.current = null;
    if (!anchor) return;
    const surface = scrollRef.current;
    const pages = surface?.querySelector<HTMLElement>(".doc-pages");
    if (!surface || !pages) return;
    const rect = pages.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const desiredLeft = anchor.clientX - anchor.fx * rect.width;
    const desiredTop = anchor.clientY - anchor.fy * rect.height;
    const left = surface.scrollLeft + (rect.left - desiredLeft);
    const top = surface.scrollTop + (rect.top - desiredTop);
    const previousBehavior = surface.style.scrollBehavior;
    surface.style.scrollBehavior = "auto";
    surface.scrollLeft = left;
    surface.scrollTop = top;
    surface.style.scrollBehavior = previousBehavior;
  }, [zoom]);

  /* --------------- touch pinch zoom & long-press tracking ----------------- */

  useEffect(() => {
    const surface = scrollRef.current;
    if (!surface) return;
    interface PinchPointer {
      x: number;
      y: number;
    }
    interface ActivePinch {
      ids: [number, number];
      startDistance: number;
      startZoom: number;
    }
    const pointers = new Map<number, PinchPointer>();
    let pinch: ActivePinch | null = null;
    let longPressTimer: number | undefined;
    let longPress: { pointerId: number; startX: number; startY: number; target: EventTarget | null } | null = null;

    const clearLongPress = () => {
      if (longPressTimer !== undefined) {
        window.clearTimeout(longPressTimer);
        longPressTimer = undefined;
      }
      longPress = null;
    };
    longPressCancelRef.current = clearLongPress;

    const endPinch = () => {
      pinch = null;
      surface.classList.remove("is-pinching");
    };

    const beginPinch = (): boolean => {
      if (pointers.size < 2) {
        endPinch();
        return false;
      }
      const entries = Array.from(pointers.entries());
      const first = entries[0];
      const second = entries[1];
      if (!first || !second) {
        endPinch();
        return false;
      }
      const distance = Math.hypot(first[1].x - second[1].x, first[1].y - second[1].y);
      if (distance < 1) {
        endPinch();
        return false;
      }
      pinch = { ids: [first[0], second[0]], startDistance: distance, startZoom: zoomRef.current };
      surface.classList.add("is-pinching");
      return true;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        lastPointerTypeRef.current = event.pointerType || "mouse";
        if (pointers.size === 0) {
          suppressClickRef.current = false;
          suppressContextMenuRef.current = false;
        }
        return;
      }
      if (pointers.size === 0) {
        suppressClickRef.current = false;
        suppressContextMenuRef.current = false;
        lastPointerTypeRef.current = "touch";
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        clearLongPress();
        longPress = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, target: event.target };
        longPressTimer = window.setTimeout(() => {
          longPressTimer = undefined;
          const pending = longPress;
          longPress = null;
          if (!pending) return;
          if (pointers.size !== 1 || pinch) return;
          if (!pointers.has(pending.pointerId)) return;
          suppressClickRef.current = true;
          suppressContextMenuRef.current = true;
          openContextMenuRef.current(pending.startX, pending.startY, pending.target);
        }, LONG_PRESS_DELAY_MS);
      } else {
        clearLongPress();
        suppressClickRef.current = true;
        suppressContextMenuRef.current = true;
        for (const pointerId of pointers.keys()) {
          try {
            surface.setPointerCapture(pointerId);
          } catch {
            // Pointer capture may be unavailable in synthetic or older environments.
          }
        }
        beginPinch();
        if (event.cancelable) event.preventDefault();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      const point = pointers.get(event.pointerId);
      if (!point) return;
      point.x = event.clientX;
      point.y = event.clientY;
      if (longPress && longPress.pointerId === event.pointerId) {
        const dx = event.clientX - longPress.startX;
        const dy = event.clientY - longPress.startY;
        if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_TOLERANCE) clearLongPress();
      }
      if (!pinch) return;
      if (!pointers.has(pinch.ids[0]) || !pointers.has(pinch.ids[1])) {
        if (!beginPinch()) return;
      }
      const activePinch = pinch;
      if (!activePinch) return;
      const first = pointers.get(activePinch.ids[0]);
      const second = pointers.get(activePinch.ids[1]);
      if (!first || !second) return;
      if (event.cancelable) event.preventDefault();
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (distance <= 0) return;
      setZoomClamped(activePinch.startZoom * (distance / activePinch.startDistance), {
        x: (first.x + second.x) / 2,
        y: (first.y + second.y) / 2
      });
    };

    const onPointerEnd = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      if (longPress && longPress.pointerId === event.pointerId) clearLongPress();
      if (!pointers.delete(event.pointerId)) return;
      if (pointers.size < 2) {
        endPinch();
      } else if (pinch) {
        beginPinch();
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (pointers.size >= 2 && event.cancelable) event.preventDefault();
    };

    const onScroll = () => {
      clearLongPress();
    };

    surface.addEventListener("pointerdown", onPointerDown, { passive: false });
    surface.addEventListener("pointermove", onPointerMove, { passive: false });
    surface.addEventListener("pointerup", onPointerEnd);
    surface.addEventListener("pointercancel", onPointerEnd);
    surface.addEventListener("lostpointercapture", onPointerEnd);
    surface.addEventListener("touchmove", onTouchMove, { passive: false });
    surface.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearLongPress();
      endPinch();
      for (const pointerId of pointers.keys()) {
        try {
          if (typeof surface.hasPointerCapture === "function" && surface.hasPointerCapture(pointerId)) {
            surface.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore environments without pointer capture support.
        }
      }
      pointers.clear();
      longPressCancelRef.current = () => {};
      surface.removeEventListener("pointerdown", onPointerDown);
      surface.removeEventListener("pointermove", onPointerMove);
      surface.removeEventListener("pointerup", onPointerEnd);
      surface.removeEventListener("pointercancel", onPointerEnd);
      surface.removeEventListener("lostpointercapture", onPointerEnd);
      surface.removeEventListener("touchmove", onTouchMove);
      surface.removeEventListener("scroll", onScroll);
    };
  }, [doc?.kind, setZoomClamped]);

  /* ---------------------- AI direct document edits ------------------------ */

  const executeAiCommands = useCallback(
    async (commands: AiDocumentCommand[], attribution: AiAttribution): Promise<{ applied: number; errors: string[] }> => {
      if (!doc) return { applied: 0, errors: [t("loadingDocument")] };
      if (permissionReadonly) return { applied: 0, errors: [t("aiReadOnly")] };
      try {
        await client.waitConnected(15000);
      } catch (err) {
        if ((err as { code?: string } | null | undefined)?.code === "E_FORBIDDEN") return { applied: 0, errors: [t("aiReadOnly")] };
        return { applied: 0, errors: [aiConnectionMessage()] };
      }
      if (client.permission === "viewer") return { applied: 0, errors: [t("aiReadOnly")] };
      let working: DocData;
      try {
        // Always start from the authoritative server snapshot after waiting for reconnection.
        const snap = await client.sync();
        working = snap.data;
      } catch {
        return { applied: 0, errors: [aiConnectionMessage()] };
      }
      let applied = 0;
      const errors: string[] = [];
      const options = attribution === "ai" ? { attribution: "ai" as const } : undefined;
      const formatError = (err: unknown): string => {
        const e = err as { code?: string; message?: string } | null | undefined;
        if (isConnectionLossError(err)) return aiConnectionMessage();
        if (e?.code === "E_FORBIDDEN") return t("aiReadOnly");
        return actionErrorMessage(err, t);
      };
      for (const raw of commands) {
        const kind = raw.kind;
        const payload: Record<string, unknown> = { ...raw.payload };
        if ((kind === "writer.addBlock" || kind === "writer.insertTable") && (typeof payload.id !== "string" || !payload.id)) payload.id = newId("b");
        if ((kind === "impress.addSlide" || kind === "impress.duplicateSlide") && (typeof payload.id !== "string" || !payload.id)) payload.id = newId("s");
        if (kind === "impress.addShape") {
          if (payload.shape && typeof payload.shape === "object" && !Array.isArray(payload.shape)) {
            const shape: Record<string, unknown> = { ...(payload.shape as Record<string, unknown>) };
            if (typeof shape.id !== "string" || !shape.id) shape.id = newId("sh");
            payload.shape = shape;
          } else if (typeof payload.id !== "string" || !payload.id) {
            payload.id = newId("sh");
          }
        }
        if (kind === "pdf.addPage" && (typeof payload.id !== "string" || !payload.id)) payload.id = newId("p");
        if (kind === "pdf.insertPage") {
          const page: Record<string, unknown> =
            payload.page && typeof payload.page === "object" && !Array.isArray(payload.page) ? { ...(payload.page as Record<string, unknown>) } : {};
          if (typeof page.id !== "string" || !page.id) page.id = newId("p");
          payload.page = page;
        }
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
            await client.requestCommand(kind, payload, options);
            const snap = await client.sync();
            working = snap.data;
            applied += 1;
            continue;
          }
          const result = applyCommand(working, kind, payload);
          await client.requestCommand(kind, payload, options);
          working = result.doc;
          applied += 1;
        } catch (err) {
          errors.push(formatError(err));
          break;
        }
      }
      if (applied > 0) {
        setDoc(working);
        setSelectedId((prev) => (hasSelection(working, prev) ? prev : defaultSelection(working)));
      }
      return { applied, errors };
    },
    [aiConnectionMessage, client, doc, permissionReadonly, t]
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
      { id: "print", label: t("print"), icon: <IconPrint size={16} />, run: () => window.print() },
      { id: "shortcuts", label: t("shortcutsHelp"), icon: <IconInfo size={16} />, run: () => setShortcutsOpen(true), shortcut: "?" }
    ];
    list.push({ id: "export-md", label: t("exportMarkdown"), icon: <IconDownload size={16} />, run: () => exportAs("md") });
    list.push({ id: "export-html", label: t("exportHtml"), icon: <IconDownload size={16} />, run: () => exportAs("html") });
    list.push({ id: "export-csv", label: t("exportCsv"), icon: <IconDownload size={16} />, run: () => exportAs("csv") });
    for (const format of officeFormatsForKind(doc.kind)) {
      list.push({
        id: `export-${format}`,
        label: t("exportOfficeFormat", { format: format.toUpperCase() }),
        icon: <IconDownload size={16} />,
        run: () => exportOffice(format)
      });
    }
    if (doc.kind === "writer") {
      list.push({ id: "add-para", label: t("addParagraph"), icon: <IconFile size={16} />, run: () => addBlockAfter(writerBlock?.id ?? selectedId, "paragraph") });
      list.push({ id: "add-heading", label: t("addHeading"), icon: <IconBold size={16} />, run: () => addBlockAfter(writerBlock?.id ?? selectedId, "heading") });
      list.push({ id: "add-table", label: t("insertTable"), icon: <IconTable size={16} />, run: insertTable });
      list.push({ id: "move-up", label: t("moveUp"), icon: <IconRedo size={16} />, run: () => moveBlock("up") });
      list.push({ id: "move-down", label: t("moveDown"), icon: <IconUndo size={16} />, run: () => moveBlock("down") });
      list.push({ id: "duplicate-block", label: t("duplicate"), icon: <IconCopy size={16} />, run: duplicateBlock });
    }
    if (doc.kind === "calc") {
      list.push({ id: "autosum", label: t("autoSum"), icon: <IconCalc size={16} />, run: doAutoSum });
      list.push({ id: "insert-rows", label: t("insertRows"), icon: <IconPlus size={16} />, run: () => calcStructureOp("calc.insertRows") });
      list.push({ id: "delete-rows", label: t("deleteRows"), icon: <IconTrash size={16} />, run: () => calcStructureOp("calc.deleteRows") });
      list.push({ id: "insert-cols", label: t("insertCols"), icon: <IconPlus size={16} />, run: () => calcStructureOp("calc.insertCols") });
      list.push({ id: "delete-cols", label: t("deleteCols"), icon: <IconTrash size={16} />, run: () => calcStructureOp("calc.deleteCols") });
    }
    if (doc.kind === "impress") {
      list.push({ id: "add-slide", label: t("addSlide"), icon: <IconSlideAdd size={16} />, run: () => addSlide() });
      list.push({ id: "add-text-box", label: t("addTextBox"), icon: <IconPlus size={16} />, run: () => addTextBox(selectedSlide?.id ?? selectedId) });
      list.push({
        id: "delete-shape",
        label: t("deleteShape"),
        icon: <IconTrash size={16} />,
        run: () => {
          if (selectedSlide && selectedShape) deleteShape(selectedSlide.id, selectedShape.id);
        }
      });
      list.push({ id: "dup-slide", label: t("duplicateSlide"), icon: <IconCopy size={16} />, run: duplicateSlide });
      list.push({ id: "del-slide", label: t("deleteSlide"), icon: <IconTrash size={16} />, run: () => deleteSlide(selectedSlide?.id ?? selectedId) });
      list.push({ id: "move-slide-up", label: t("moveSlideUp"), icon: <IconUndo size={16} />, run: () => moveSlide("up") });
      list.push({ id: "move-slide-down", label: t("moveSlideDown"), icon: <IconRedo size={16} />, run: () => moveSlide("down") });
      list.push({
        id: "present",
        label: presenting ? t("exitPresent") : t("present"),
        icon: <IconImpress size={16} />,
        run: () => {
          const slides = doc.impress?.slides ?? [];
          const idx = slides.findIndex((sl) => sl.id === selectedId);
          setPresentIndex(idx >= 0 ? idx : 0);
          setPresenting((v) => !v);
        }
      });
    }
    if (doc.kind === "pdf") {
      list.push({ id: "add-page", label: t("addPage"), icon: <IconPlus size={16} />, run: addPdfPage });
      list.push({ id: "del-page", label: t("deletePage"), icon: <IconTrash size={16} />, run: () => deletePdfPage(selectedId) });
      list.push({ id: "move-page-up", label: t("movePageUp"), icon: <IconUndo size={16} />, run: () => movePdfPage("up") });
      list.push({ id: "move-page-down", label: t("movePageDown"), icon: <IconRedo size={16} />, run: () => movePdfPage("down") });
    }
    if (onClose) list.push({ id: "close", label: t("closeDocument"), icon: <IconClose size={16} />, run: onClose });
    return list;
  }, [aiOpen, doc, doRedo, doSave, doUndo, onClose, presenting, selectedId, selectedSlide, t, writerBlock]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredCommands = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || c.id.includes(q));
  }, [commands, paletteQuery]);

  const runPaletteCommand = (cmd: { run: () => void }) => {
    setPaletteOpen(false);
    setPaletteQuery("");
    cmd.run();
  };

  useEffect(() => {
    if (!paletteOpen) return;
    const active = filteredCommands[paletteIndex];
    if (!active) return;
    document.getElementById(`tfo-palette-opt-${active.id}`)?.scrollIntoView({ block: "nearest" });
  }, [filteredCommands, paletteIndex, paletteOpen]);

  useFocusTrap(paletteOpen, paletteRef, {
    initialFocus: paletteInputRef,
    onEscape: () => setPaletteOpen(false)
  });
  useFocusTrap(fileMenuOpen, fileMenuRef, {
    onEscape: () => setFileMenuOpen(false)
  });
  useFocusTrap(shortcutsOpen, shortcutsRef, {
    onEscape: () => setShortcutsOpen(false)
  });
  useFocusTrap(presenting && doc?.kind === "impress", presentationRef, {
    onEscape: () => setPresenting(false)
  });

  /* -------------------------- keyboard shortcuts -------------------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (presenting) {
        const total = doc?.impress?.slides.length ?? 0;
        if (e.key === "Escape") {
          e.preventDefault();
          setPresenting(false);
        } else if (e.key === " ") {
          const target = e.target as HTMLElement | null;
          if (target?.closest("button, a, input, select, textarea") || target?.isContentEditable) return;
          e.preventDefault();
          setPresentIndex((i) => (total > 0 ? Math.min(total - 1, i + 1) : 0));
        } else if (e.key === "ArrowRight" || e.key === "PageDown") {
          e.preventDefault();
          setPresentIndex((i) => (total > 0 ? Math.min(total - 1, i + 1) : 0));
        } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          setPresentIndex((i) => Math.max(0, i - 1));
        }
        return;
      }
      if (mod && key === "p") {
        e.preventDefault();
        window.print();
        return;
      }
      if (mod && key === "k") {
        e.preventDefault();
        setFileMenuOpen(false);
        setShortcutsOpen(false);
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
        if (contextMenu) {
          e.preventDefault();
          closeContextMenu({ restoreFocus: true });
          return;
        }
        setSelectedShapeId(null);
        setFileMenuOpen(false);
        setPaletteOpen(false);
        setShortcutsOpen(false);
        setNavOpen(false);
        setA11yVisible(false);
        if (findOpen) closeFind();
        else {
          setFindOpen(false);
          setReplaceOpen(false);
        }
        return;
      }
      if (e.key === "?" && !mod && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
        e.preventDefault();
        setFileMenuOpen(false);
        setPaletteOpen(false);
        setShortcutsOpen(true);
        return;
      }
      if (
        doc?.kind === "impress" &&
        selectedShapeId &&
        !readonly &&
        (e.key === "Delete" || e.key === "Backspace")
      ) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
        const slideId = selectedSlide?.id ?? selectedId;
        if (!slideId) return;
        e.preventDefault();
        deleteShape(slideId, selectedShapeId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ------------------------------ render ---------------------------------- */

  if (!doc) {
    const showReconnect = connState === "disconnected" || manualReconnecting;
    return (
      <div className={`tfo-editor-loading${showReconnect ? " is-disconnected" : ""}`} role={showReconnect && !manualReconnecting ? "alert" : "status"}>
        {!(showReconnect || connState === "reconnecting") && <span className="loading-spinner" aria-hidden="true" />}
        <p>
          {showReconnect
            ? manualReconnecting
              ? t("connectionLost")
              : t("connectionDisconnected")
            : connState === "reconnecting"
              ? t("connectionLost")
              : t("loadingDocument")}
        </p>
        {(showReconnect || connState === "reconnecting") && (
          <button
            type="button"
            className="connection-reconnect-btn"
            onClick={() => void reconnectNow()}
            disabled={reconnectBusy}
            aria-label={reconnectLabel}
            aria-busy={reconnectBusy}
            title={reconnectLabel}
          >
            <IconRefresh size={16} />
            <span>{reconnectLabel}</span>
          </button>
        )}
      </div>
    );
  }

  const tabs = TABS_BY_KIND[doc.kind];
  const headerSelected = doc.kind === "writer" ? writerBlock : undefined;
  const writerBlocks = doc.writer?.blocks ?? [];
  const selectedSectionBreak = selectedSection
    ? writerBlocks.find((block) => block.type === "sectionBreak" && block.sectionId === selectedSection.id)
    : undefined;
  const tableBlock = headerSelected?.type === "table" ? headerSelected : undefined;
  const selectedAlign = headerSelected?.align ?? "left";
  const defaultFontSize = headerSelected?.type === "heading" ? ((headerSelected.level ?? 1) === 1 ? 30 : (headerSelected.level ?? 1) === 2 ? 24 : 19) : 16;
  const calcSheet = doc.calc?.sheet;
  const calcParts = selectedId.split(",").map(Number);
  const calcSelRow = Number.isFinite(calcParts[0]) ? calcParts[0]! : 0;
  const calcSelCol = Number.isFinite(calcParts[1]) ? calcParts[1]! : 0;
  const calcSelStyle: CalcCellStyle = calcSheet?.styles?.[`${calcSelRow},${calcSelCol}`] ?? {};
  const pdfPages = doc.pdf?.pages ?? [];
  const selectedPdfPage = pdfPages.find((p) => p.id === selectedId) ?? pdfPages[0];
  const enterPresentation = () => {
    const slides = doc.impress?.slides ?? [];
    const idx = slides.findIndex((sl) => sl.id === selectedId);
    setPresentIndex(idx >= 0 ? idx : 0);
    setPresenting(true);
  };

  const selectBlock = (id: string) => {
    setSelectedId(id);
    requestAnimationFrame(() => {
      surfaceRef.current?.querySelector<HTMLElement>(`[data-block-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
  };

  const toggleWriterStyle = (key: "bold" | "italic" | "underline" | "strike" | "superscript" | "subscript") => {
    if (!headerSelected) return;
    updateBlock(headerSelected.id, { [key]: !headerSelected[key] });
  };

  const setBlockStyle = (value: string) => {
    if (!headerSelected) return;
    if (value.startsWith("heading")) updateBlock(headerSelected.id, { blockType: "heading", level: Number(value.slice(7)) || 1 });
    else if (value === "numbered-list") updateBlock(headerSelected.id, { blockType: "list", listStyle: "number" });
    else if (value === "bullet-list") updateBlock(headerSelected.id, { blockType: "list", listStyle: "bullet" });
    else updateBlock(headerSelected.id, { blockType: value });
  };

  const clearFormatting = () => {
    if (!headerSelected || tableBlock) return;
    updateBlock(headerSelected.id, {
      bold: null,
      italic: null,
      underline: null,
      strike: null,
      superscript: null,
      subscript: null,
      align: null,
      fontSize: null,
      fontFamily: null,
      color: null,
      highlight: null,
      indent: null,
      lineSpacing: null,
      spaceBefore: null,
      spaceAfter: null
    });
  };

  const clearCell = () => {
    if (doc.kind !== "calc") return;
    const [r, c] = selectedId.split(",").map(Number);
    setCell(r ?? 0, c ?? 0, "", false);
  };

  const renderHomeRibbon = () => {
    if (doc.kind === "writer") {
      const canFormat = Boolean(headerSelected && headerSelected.type !== "table" && headerSelected.type !== "pageBreak" && headerSelected.type !== "sectionBreak");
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
                  disabled={readonly || !canFormat}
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
                  disabled={readonly || !canFormat}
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
                {ribbonTool({ icon: <IconBold size={17} />, label: t("bold"), onClick: () => toggleWriterStyle("bold"), active: Boolean(headerSelected?.bold), disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconItalic size={17} />, label: t("italic"), onClick: () => toggleWriterStyle("italic"), active: Boolean(headerSelected?.italic), disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconUnderline size={17} />, label: t("underline"), onClick: () => toggleWriterStyle("underline"), active: Boolean(headerSelected?.underline), disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconStrike size={17} />, label: t("strikethrough"), onClick: () => toggleWriterStyle("strike"), active: Boolean(headerSelected?.strike), disabled: readonly || !canFormat })}
                {ribbonTool({
                  icon: <IconSuperscript size={17} />,
                  label: t("superscript"),
                  onClick: () => toggleWriterStyle("superscript"),
                  active: Boolean(headerSelected?.superscript),
                  disabled: readonly || !canFormat
                })}
                {ribbonTool({
                  icon: <IconSubscript size={17} />,
                  label: t("subscript"),
                  onClick: () => toggleWriterStyle("subscript"),
                  active: Boolean(headerSelected?.subscript),
                  disabled: readonly || !canFormat
                })}
                <RibbonColor
                  label={t("textColor")}
                  value={headerSelected?.color ?? "#111827"}
                  disabled={readonly || !canFormat}
                  onChange={(value) => headerSelected && updateBlock(headerSelected.id, { color: value })}
                />
                <RibbonColor
                  label={t("highlight")}
                  value={headerSelected?.highlight ?? "#fff59d"}
                  disabled={readonly || !canFormat}
                  clearable
                  onClear={() => headerSelected && updateBlock(headerSelected.id, { highlight: null })}
                  onChange={(value) => headerSelected && updateBlock(headerSelected.id, { highlight: value })}
                />
                {ribbonTool({ icon: <IconRefresh size={16} />, label: t("clearFormatting"), onClick: clearFormatting, disabled: readonly || !canFormat })}
              </div>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("paragraphGroup")}>
            <div className="ribbon-stack">
              <div className="ribbon-row">
                {ribbonTool({ icon: <IconAlignLeft size={17} />, label: t("alignLeft"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "left" }), active: selectedAlign === "left", disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconAlignCenter size={17} />, label: t("alignCenter"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "center" }), active: selectedAlign === "center", disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconAlignRight size={17} />, label: t("alignRight"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "right" }), active: selectedAlign === "right", disabled: readonly || !canFormat })}
                {ribbonTool({ icon: <IconAlignJustify size={17} />, label: t("alignJustify"), onClick: () => headerSelected && updateBlock(headerSelected.id, { align: "justify" }), active: selectedAlign === "justify", disabled: readonly || !canFormat })}
              </div>
              <div className="ribbon-row">
                {ribbonTool({
                  icon: <IconList size={17} />,
                  label: t("bulletList"),
                  onClick: () => headerSelected && updateBlock(headerSelected.id, { blockType: headerSelected.type === "list" && headerSelected.listStyle !== "number" ? "paragraph" : "list", listStyle: "bullet" }),
                  active: headerSelected?.type === "list" && headerSelected.listStyle !== "number",
                  disabled: readonly || !canFormat
                })}
                {ribbonTool({
                  icon: <IconNumberedList size={17} />,
                  label: t("numberedList"),
                  onClick: () => headerSelected && updateBlock(headerSelected.id, { blockType: headerSelected.type === "list" && headerSelected.listStyle === "number" ? "paragraph" : "list", listStyle: "number" }),
                  active: headerSelected?.type === "list" && headerSelected.listStyle === "number",
                  disabled: readonly || !canFormat
                })}
                {ribbonTool({
                  icon: <IconOutdent size={17} />,
                  label: t("indentDecrease"),
                  onClick: () => headerSelected && updateBlock(headerSelected.id, { indent: Math.max(0, (headerSelected.indent ?? 0) - 1) }),
                  disabled: readonly || !canFormat || (headerSelected?.indent ?? 0) <= 0
                })}
                {ribbonTool({
                  icon: <IconIndent size={17} />,
                  label: t("indentIncrease"),
                  onClick: () => headerSelected && updateBlock(headerSelected.id, { indent: Math.min(8, (headerSelected.indent ?? 0) + 1) }),
                  disabled: readonly || !canFormat || (headerSelected?.indent ?? 0) >= 8
                })}
                <select
                  className="ribbon-select ribbon-select-compact"
                  aria-label={t("lineSpacing")}
                  title={t("lineSpacing")}
                  disabled={readonly || !canFormat}
                  value={String(headerSelected?.lineSpacing ?? 1)}
                  onChange={(e) => headerSelected && updateBlock(headerSelected.id, { lineSpacing: Number(e.target.value) })}
                >
                  {[1, 1.15, 1.5, 2].map((v) => (
                    <option key={v} value={String(v)}>
                      {t("lineSpacing")} {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ribbon-row">
                {ribbonTool({ icon: <IconUndo size={16} />, label: t("moveUp"), onClick: () => moveBlock("up"), disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconRedo size={16} />, label: t("moveDown"), onClick: () => moveBlock("down"), disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconCopy size={16} />, label: t("duplicate"), onClick: duplicateBlock, disabled: readonly || !headerSelected })}
                {ribbonTool({ icon: <IconTrash size={16} />, label: t("deleteBlock"), onClick: () => headerSelected && deleteBlock(headerSelected.id), disabled: readonly || !headerSelected || (doc.writer?.blocks.length ?? 0) <= 1 })}
                <span className="ribbon-row-hint">{t("selectedBlock")}</span>
              </div>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("stylesGroup")}>
            <div className="ribbon-stack">
              <select
                className="ribbon-select ribbon-select-style"
                aria-label={t("blockStyle")}
                disabled={readonly || !headerSelected || Boolean(tableBlock)}
                value={
                  headerSelected
                    ? headerSelected.type === "heading"
                      ? `heading${headerSelected.level ?? 1}`
                      : headerSelected.type === "list"
                        ? headerSelected.listStyle === "number"
                          ? "numbered-list"
                          : "bullet-list"
                        : "paragraph"
                    : "paragraph"
                }
                onChange={(e) => setBlockStyle(e.target.value)}
              >
                <option value="paragraph">{t("normalText")}</option>
                <option value="heading1">{t("heading1")}</option>
                <option value="heading2">{t("heading2")}</option>
                <option value="heading3">{t("heading3")}</option>
                <option value="bullet-list">{t("bulletList")}</option>
                <option value="numbered-list">{t("numberedList")}</option>
              </select>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("insertGroup")}>
            {ribbonButton({ icon: <IconPlus />, label: t("addParagraph"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "paragraph"), disabled: readonly })}
            {ribbonButton({ icon: <IconBold />, label: t("addHeading"), onClick: () => addBlockAfter(writerBlock?.id ?? selectedId, "heading"), disabled: readonly })}
            {ribbonButton({ icon: <IconTable />, label: t("insertTable"), onClick: insertTable, disabled: readonly })}
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
          </RibbonGroup>
          {tableBlock && (
            <RibbonGroup label={t("insertTable")}>
              {ribbonButton({ icon: <IconPlus />, label: t("addTableRow"), onClick: () => tableOp("table.addRow"), disabled: readonly })}
              {ribbonButton({ icon: <IconTrash />, label: t("deleteTableRow"), onClick: () => tableOp("table.deleteRow"), disabled: readonly || (tableBlock.rows?.length ?? 0) <= 1 })}
              {ribbonButton({ icon: <IconPlus />, label: t("addTableColumn"), onClick: () => tableOp("table.addColumn"), disabled: readonly })}
              {ribbonButton({ icon: <IconTrash />, label: t("deleteTableColumn"), onClick: () => tableOp("table.deleteColumn"), disabled: readonly || (tableBlock.rows?.[0]?.length ?? 0) <= 1 })}
            </RibbonGroup>
          )}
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
          <RibbonGroup label={t("fontGroup")}>
            <div className="ribbon-stack">
              <div className="ribbon-row">
                {ribbonTool({ icon: <IconBold size={17} />, label: t("bold"), onClick: () => formatCalc({ bold: !calcSelStyle.bold }), active: Boolean(calcSelStyle.bold), disabled: readonly })}
                {ribbonTool({ icon: <IconItalic size={17} />, label: t("italic"), onClick: () => formatCalc({ italic: !calcSelStyle.italic }), active: Boolean(calcSelStyle.italic), disabled: readonly })}
                {ribbonTool({ icon: <IconUnderline size={17} />, label: t("underline"), onClick: () => formatCalc({ underline: !calcSelStyle.underline }), active: Boolean(calcSelStyle.underline), disabled: readonly })}
                {ribbonTool({ icon: <IconAlignLeft size={17} />, label: t("alignLeft"), onClick: () => formatCalc({ align: "left" }), active: calcSelStyle.align === "left", disabled: readonly })}
                {ribbonTool({ icon: <IconAlignCenter size={17} />, label: t("alignCenter"), onClick: () => formatCalc({ align: "center" }), active: calcSelStyle.align === "center", disabled: readonly })}
                {ribbonTool({ icon: <IconAlignRight size={17} />, label: t("alignRight"), onClick: () => formatCalc({ align: "right" }), active: calcSelStyle.align === "right", disabled: readonly })}
              </div>
              <div className="ribbon-row">
                <select
                  className="ribbon-select ribbon-select-compact"
                  aria-label={t("numberFormat")}
                  title={t("numberFormat")}
                  disabled={readonly}
                  value={calcSelStyle.numberFormat ?? "general"}
                  onChange={(e) => formatCalc({ numberFormat: e.target.value === "general" ? null : e.target.value })}
                >
                  <option value="general">{t("formatGeneral")}</option>
                  <option value="number">{t("formatNumber")}</option>
                  <option value="currency">{t("formatCurrency")}</option>
                  <option value="percent">{t("formatPercent")}</option>
                  <option value="date">{t("formatDate")}</option>
                  <option value="text">{t("formatText")}</option>
                </select>
                <select
                  className="ribbon-select ribbon-select-size"
                  aria-label={t("fontSize")}
                  title={t("fontSize")}
                  disabled={readonly}
                  value={String(calcSelStyle.fontSize ?? 12)}
                  onChange={(e) => formatCalc({ fontSize: Number(e.target.value) })}
                >
                  {Array.from(new Set([10, 11, 12, 14, 16, 18, 24, calcSelStyle.fontSize ?? 12])).sort((a, b) => a - b).map((s) => (
                    <option key={s} value={String(s)}>
                      {s}
                    </option>
                  ))}
                </select>
                <RibbonColor label={t("textColor")} value={calcSelStyle.color ?? "#111827"} disabled={readonly} onChange={(value) => formatCalc({ color: value })} />
                <RibbonColor label={t("fillColor")} value={calcSelStyle.background ?? "#ffffff"} disabled={readonly} clearable onClear={() => formatCalc({ background: null })} onChange={(value) => formatCalc({ background: value })} />
              </div>
            </div>
          </RibbonGroup>
          <RibbonGroup label={t("cellsGroup")}>
            {ribbonButton({ icon: <IconTrash />, label: t("clearCell"), onClick: clearCell, disabled: readonly })}
            {ribbonButton({ icon: <IconCalc />, label: t("autoSum"), onClick: doAutoSum, disabled: readonly })}
            {ribbonButton({ icon: <IconPlus />, label: t("insertRows"), onClick: () => calcStructureOp("calc.insertRows"), disabled: readonly })}
            {ribbonButton({ icon: <IconMinus />, label: t("deleteRows"), onClick: () => calcStructureOp("calc.deleteRows"), disabled: readonly })}
            {ribbonButton({ icon: <IconPlus />, label: t("insertCols"), onClick: () => calcStructureOp("calc.insertCols"), disabled: readonly })}
            {ribbonButton({ icon: <IconMinus />, label: t("deleteCols"), onClick: () => calcStructureOp("calc.deleteCols"), disabled: readonly })}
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
      const slide = selectedSlide;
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
            {ribbonButton({ icon: <IconPlus />, label: t("addTextBox"), onClick: () => addTextBox(slide?.id ?? selectedId), disabled: readonly || !slide })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteShape"), onClick: () => slide && selectedShape && deleteShape(slide.id, selectedShape.id), disabled: readonly || !selectedShape })}
            {ribbonButton({ icon: <IconCopy />, label: t("duplicateSlide"), onClick: duplicateSlide, disabled: readonly || !slide })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteSlide"), onClick: () => deleteSlide(slide?.id ?? selectedId), disabled: readonly || (doc.impress?.slides.length ?? 0) <= 1 })}
            {ribbonButton({ icon: <IconUndo />, label: t("moveSlideUp"), onClick: () => moveSlide("up"), disabled: readonly || !slide })}
            {ribbonButton({ icon: <IconRedo />, label: t("moveSlideDown"), onClick: () => moveSlide("down"), disabled: readonly || !slide })}
            {ribbonButton({ icon: <IconImpress />, label: t("present"), onClick: enterPresentation, active: presenting })}
          </RibbonGroup>
          <RibbonGroup label={t("layout")}>
            <div className="ribbon-stack">
              <div className="ribbon-row">
                <select
                  className="ribbon-select ribbon-select-style"
                  aria-label={t("slideLayout")}
                  title={t("slideLayout")}
                  disabled={readonly || !slide}
                  value={slide?.layout ?? "title-content"}
                  onChange={(e) => slide && updateSlide(slide.id, { layout: e.target.value })}
                >
                  <option value="title">{t("layoutTitle")}</option>
                  <option value="title-content">{t("layoutTitleContent")}</option>
                  <option value="section">{t("layoutSection")}</option>
                  <option value="blank">{t("layoutBlank")}</option>
                </select>
              </div>
              <div className="ribbon-row">
                <RibbonColor
                  label={t("slideBackground")}
                  value={slide?.background ?? "#ffffff"}
                  disabled={readonly || !slide}
                  clearable
                  onClear={() => slide && updateSlide(slide.id, { background: null })}
                  onChange={(value) => slide && updateSlide(slide.id, { background: value })}
                />
                <span className="ribbon-row-hint">{t("slideCount", { count: doc.impress?.slides.length ?? 0 })}</span>
              </div>
            </div>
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
        <RibbonGroup label={t("pagesNav")}>
          {ribbonButton({ icon: <IconPlus />, label: t("addPage"), onClick: addPdfPage, disabled: readonly })}
          {ribbonButton({ icon: <IconTrash />, label: t("deletePage"), onClick: () => deletePdfPage(selectedPdfPage?.id ?? selectedId), disabled: readonly || pdfPages.length <= 1 })}
          {ribbonButton({ icon: <IconUndo />, label: t("movePageUp"), onClick: () => movePdfPage("up"), disabled: readonly })}
          {ribbonButton({ icon: <IconRedo />, label: t("movePageDown"), onClick: () => movePdfPage("down"), disabled: readonly })}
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
            {ribbonButton({ icon: <IconTable />, label: t("insertTable"), onClick: insertTable, disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("sectionBreakBlock")}>
            <label className="ribbon-field">
              <span>{t("sectionBreakType")}</span>
              <select
                className="ribbon-select ribbon-select-compact"
                aria-label={t("sectionBreakType")}
                disabled={readonly}
                value={newSectionStartType}
                onChange={(e) => setNewSectionStartType(e.target.value as WriterSectionStartType)}
              >
                {WRITER_SECTION_START_TYPES.map((startType) => (
                  <option key={startType} value={startType}>
                    {t(SECTION_START_LABEL_KEYS[startType])}
                  </option>
                ))}
              </select>
            </label>
            {ribbonButton({ icon: <IconFile size={17} />, label: t("insertPageBreak"), onClick: () => insertWriterBreak("pageBreak"), disabled: readonly })}
            {ribbonButton({ icon: <IconLayout size={17} />, label: t("insertSectionBreak"), onClick: () => insertWriterBreak("sectionBreak"), disabled: readonly })}
          </RibbonGroup>
          <RibbonGroup label={t("aiAssistant")}>
            {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
          </RibbonGroup>
        </>
      );
    }
    if (doc.kind === "calc") {
      return (
        <>
          <RibbonGroup label={t("cellsGroup")}>
            {ribbonButton({ icon: <IconCalc />, label: t("autoSum"), onClick: doAutoSum, disabled: readonly })}
            {ribbonButton({ icon: <IconPlus />, label: t("insertRows"), onClick: () => calcStructureOp("calc.insertRows"), disabled: readonly })}
            {ribbonButton({ icon: <IconMinus />, label: t("deleteRows"), onClick: () => calcStructureOp("calc.deleteRows"), disabled: readonly })}
            {ribbonButton({ icon: <IconPlus />, label: t("insertCols"), onClick: () => calcStructureOp("calc.insertCols"), disabled: readonly })}
            {ribbonButton({ icon: <IconMinus />, label: t("deleteCols"), onClick: () => calcStructureOp("calc.deleteCols"), disabled: readonly })}
          </RibbonGroup>
        </>
      );
    }
    if (doc.kind === "impress") {
      return (
        <>
          <RibbonGroup label={t("slideGroup")}>
            {ribbonButton({ icon: <IconSlideAdd />, label: t("addSlide"), onClick: () => addSlide(), disabled: readonly })}
            {ribbonButton({ icon: <IconPlus />, label: t("addTextBox"), onClick: () => addTextBox(selectedSlide?.id ?? selectedId), disabled: readonly || !selectedSlide })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteShape"), onClick: () => selectedSlide && selectedShape && deleteShape(selectedSlide.id, selectedShape.id), disabled: readonly || !selectedShape })}
            {ribbonButton({ icon: <IconCopy />, label: t("duplicateSlide"), onClick: duplicateSlide, disabled: readonly || !selectedSlide })}
            {ribbonButton({ icon: <IconTrash />, label: t("deleteSlide"), onClick: () => deleteSlide(selectedSlide?.id ?? selectedId), disabled: readonly || (doc.impress?.slides.length ?? 0) <= 1 })}
            {ribbonButton({ icon: <IconImpress />, label: t("present"), onClick: enterPresentation, active: presenting })}
          </RibbonGroup>
        </>
      );
    }
    return (
      <>
        <RibbonGroup label={t("pagesNav")}>
          {ribbonButton({ icon: <IconPlus />, label: t("addPage"), onClick: addPdfPage, disabled: readonly })}
          {ribbonButton({ icon: <IconTrash />, label: t("deletePage"), onClick: () => deletePdfPage(selectedPdfPage?.id ?? selectedId), disabled: readonly || pdfPages.length <= 1 })}
          {ribbonButton({ icon: <IconUndo />, label: t("movePageUp"), onClick: () => movePdfPage("up"), disabled: readonly })}
          {ribbonButton({ icon: <IconRedo />, label: t("movePageDown"), onClick: () => movePdfPage("down"), disabled: readonly })}
        </RibbonGroup>
        <RibbonGroup label={t("aiAssistant")}>
          {ribbonButton({ icon: <IconSparkles />, label: t("aiAssistant"), onClick: () => setAiOpen(true), active: aiOpen })}
        </RibbonGroup>
      </>
    );
  };

  const renderHeaderFooterControls = (kind: "header" | "footer") => {
    const set = kind === "header" ? writerPage.headers : writerPage.footers;
    const kindLabel = kind === "header" ? t("headerText") : t("footerText");
    return (
      <div className="ribbon-hf-grid">
        {HEADER_FOOTER_VARIANTS.map((variant) => {
          const variantLabel = t(SLOT_LABEL_KEYS[variant]);
          return (
            <div className="ribbon-hf-row" key={variant}>
              <label className="ribbon-field ribbon-hf-field">
                <span>{variantLabel}</span>
                <textarea
                  className="ribbon-text ribbon-hf-input"
                  rows={1}
                  value={headerFooterSlotText(set[variant])}
                  maxLength={HEADER_FOOTER_MAX_SLOT_TEXT}
                  disabled={readonly}
                  aria-label={`${kindLabel} ${variantLabel}`}
                  onChange={(e) => setHeaderFooterSlot(kind, variant, e.target.value)}
                />
              </label>
              <div className="ribbon-hf-fields">
                {HEADER_FOOTER_FIELD_NAMES.map((field) => {
                  const fieldLabel = `${t("insertField", { field })} ${variantLabel} ${kindLabel}`;
                  return (
                    <button
                      key={field}
                      type="button"
                      className="ribbon-chip-btn"
                      disabled={readonly}
                      aria-label={fieldLabel}
                      title={fieldLabel}
                      onClick={() => insertHeaderFooterField(kind, variant, field)}
                    >
                      {field}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderLayoutRibbon = () => {
    const renderSectionSelect = () => (
      <label className="ribbon-field">
        <span>{t("sectionLabel")}</span>
        <select
          className="ribbon-select ribbon-select-compact"
          aria-label={t("sectionLabel")}
          value={selectedSectionId}
          onChange={(e) => setSelectedSectionId(e.target.value)}
        >
          <option value={FIRST_SECTION_ID}>{t("sectionNumber", { number: 1 })}</option>
          {writerSections.map((section, index) => (
            <option key={section.id} value={section.id}>
              {t("sectionNumber", { number: index + 2 })}
            </option>
          ))}
        </select>
      </label>
    );

    const renderSectionSettings = () => {
      if (!selectedSection) return null;
      return (
        <>
          <label className="ribbon-field">
            <span>{t("sectionStartType")}</span>
            <select
              className="ribbon-select ribbon-select-compact"
              aria-label={t("sectionStartType")}
              disabled={readonly}
              value={selectedSection.startType}
              onChange={(e) => updateSectionStartType(e.target.value as WriterSectionStartType)}
            >
              {WRITER_SECTION_START_TYPES.map((startType) => (
                <option key={startType} value={startType}>
                  {t(SECTION_START_LABEL_KEYS[startType])}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="ribbon-chip-btn"
            disabled={readonly || !selectedSectionBreak}
            onClick={() => selectedSectionBreak && deleteBlock(selectedSectionBreak.id)}
          >
            {t("sectionDeleteBreak")}
          </button>
        </>
      );
    };

    const renderPageSize = () => (
      <label className="ribbon-field">
        <span>{t("pageSize")}</span>
        <select
          className="ribbon-select ribbon-select-compact"
          aria-label={t("pageSize")}
          disabled={readonly}
          value={writerPage.size}
          onChange={(e) => {
            const next = e.target.value as PaperPreset;
            if (next === "custom") {
              applyWriterPagePatch({ size: "custom", widthMm: writerPage.widthMm, heightMm: writerPage.heightMm });
            } else {
              applyWriterPagePatch({ size: next });
            }
          }}
        >
          {PAPER_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {t(PAPER_PRESET_LABEL_KEYS[preset])}
            </option>
          ))}
        </select>
      </label>
    );

    const renderOrientation = () => (
      <label className="ribbon-field">
        <span>{t("orientation")}</span>
        <select
          className="ribbon-select ribbon-select-compact"
          aria-label={t("orientation")}
          disabled={readonly}
          value={writerPage.orientation}
          onChange={(e) => applyWriterPagePatch({ orientation: e.target.value === "landscape" ? "landscape" : "portrait" })}
        >
          <option value="portrait">{t("portrait")}</option>
          <option value="landscape">{t("landscape")}</option>
        </select>
      </label>
    );

    const renderPageDimensions = () => (
      <>
        <RibbonNumber
          label={t("pageWidth")}
          value={writerPage.widthMm}
          min={PAGE_SIZE_MIN_MM}
          max={PAGE_SIZE_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ size: "custom", widthMm: value, heightMm: writerPage.heightMm });
          }}
        />
        <RibbonNumber
          label={t("pageHeight")}
          value={writerPage.heightMm}
          min={PAGE_SIZE_MIN_MM}
          max={PAGE_SIZE_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ size: "custom", widthMm: writerPage.widthMm, heightMm: value });
          }}
        />
      </>
    );

    const renderMargins = () => (
      <>
        <RibbonNumber
          label={t("marginTop")}
          value={writerPage.margins.top}
          min={PAGE_MARGIN_MIN_MM}
          max={PAGE_MARGIN_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ margins: { ...writerPage.margins, top: value } });
          }}
        />
        <RibbonNumber
          label={t("marginRight")}
          value={writerPage.margins.right}
          min={PAGE_MARGIN_MIN_MM}
          max={PAGE_MARGIN_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ margins: { ...writerPage.margins, right: value } });
          }}
        />
        <RibbonNumber
          label={t("marginBottom")}
          value={writerPage.margins.bottom}
          min={PAGE_MARGIN_MIN_MM}
          max={PAGE_MARGIN_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ margins: { ...writerPage.margins, bottom: value } });
          }}
        />
        <RibbonNumber
          label={t("marginLeft")}
          value={writerPage.margins.left}
          min={PAGE_MARGIN_MIN_MM}
          max={PAGE_MARGIN_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ margins: { ...writerPage.margins, left: value } });
          }}
        />
      </>
    );

    const renderGutterHeaderFooter = () => (
      <>
        <RibbonNumber
          label={t("gutter")}
          value={writerPage.gutter}
          min={GUTTER_MIN_MM}
          max={GUTTER_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ gutter: value });
          }}
        />
        <label className="ribbon-field">
          <span>{t("gutterPosition")}</span>
          <select
            className="ribbon-select ribbon-select-compact"
            aria-label={t("gutterPosition")}
            disabled={readonly}
            value={writerPage.gutterPosition}
            onChange={(e) => {
              const next: GutterPosition = e.target.value === "right" ? "right" : e.target.value === "top" ? "top" : "left";
              applyWriterPagePatch({ gutterPosition: next });
            }}
          >
            <option value="left">{t("gutterLeft")}</option>
            <option value="right">{t("gutterRight")}</option>
            <option value="top">{t("gutterTop")}</option>
          </select>
        </label>
        <RibbonNumber
          label={t("headerDistance")}
          value={writerPage.headerDistance}
          min={HEADER_DISTANCE_MIN_MM}
          max={HEADER_DISTANCE_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ headerDistance: value });
          }}
        />
        <RibbonNumber
          label={t("footerDistance")}
          value={writerPage.footerDistance}
          min={FOOTER_DISTANCE_MIN_MM}
          max={FOOTER_DISTANCE_MAX_MM}
          step={0.1}
          disabled={readonly}
          onCommit={(value) => {
            if (value !== null) applyWriterPagePatch({ footerDistance: value });
          }}
        />
      </>
    );

    const renderPageOptions = () => (
      <>
        <label className="ribbon-check">
          <input
            type="checkbox"
            checked={writerPage.differentFirstPage}
            disabled={readonly}
            onChange={(e) => applyWriterPagePatch({ differentFirstPage: e.target.checked })}
          />
          <span>{t("differentFirstPage")}</span>
        </label>
        <label className="ribbon-check">
          <input
            type="checkbox"
            checked={writerPage.oddEven}
            disabled={readonly}
            onChange={(e) => applyWriterPagePatch({ oddEven: e.target.checked })}
          />
          <span>{t("oddEvenPages")}</span>
        </label>
      </>
    );

    const renderColumns = () => (
      <>
        <div className="ribbon-row">
          <RibbonNumber
            label={t("columnCount")}
            value={writerPage.columns.count}
            min={COLUMN_COUNT_MIN}
            max={COLUMN_COUNT_MAX}
            step={1}
            disabled={readonly}
            onCommit={(value) => {
              if (value !== null) updateWriterColumns({ count: value });
            }}
          />
          <RibbonNumber
            label={t("columnGap")}
            value={writerPage.columns.gapMm}
            min={COLUMN_GAP_MIN_MM}
            max={COLUMN_GAP_MAX_MM}
            step={0.1}
            disabled={readonly}
            onCommit={(value) => {
              if (value !== null) updateWriterColumns({ gapMm: value });
            }}
          />
        </div>
        <div className="ribbon-row">
          <label className="ribbon-check">
            <input
              type="checkbox"
              checked={writerPage.columns.separator}
              disabled={readonly}
              onChange={(e) => updateWriterColumns({ separator: e.target.checked })}
            />
            <span>{t("columnSeparator")}</span>
          </label>
        </div>
      </>
    );

    const renderPageNumbering = () => (
      <>
        <label className="ribbon-field">
          <span>{t("pageNumberFormat")}</span>
          <select
            className="ribbon-select ribbon-select-compact"
            aria-label={t("pageNumberFormat")}
            disabled={readonly}
            value={writerPage.pageNumbering.format}
            onChange={(e) => applyWriterPagePatch({ pageNumbering: { format: e.target.value as PageNumberFormat } })}
          >
            {PAGE_NUMBER_FORMATS.map((format) => (
              <option key={format} value={format}>
                {t(PAGE_NUMBER_FORMAT_LABEL_KEYS[format])}
              </option>
            ))}
          </select>
        </label>
        <RibbonNumber
          label={t("pageNumberStart")}
          value={writerPage.pageNumbering.start ?? null}
          min={PAGE_NUMBER_START_MIN}
          max={PAGE_NUMBER_START_MAX}
          step={1}
          disabled={readonly}
          allowEmpty
          placeholder={t("pageNumberStartAuto")}
          onCommit={(value) => applyWriterPagePatch({ pageNumbering: { start: value } })}
        />
      </>
    );

    const renderViewControls = () => (
      <>
        {ribbonButton({ icon: <IconMinus />, label: t("zoomOut"), onClick: zoomOut })}
        {ribbonButton({ icon: <IconFit />, label: t("fitWidth"), onClick: fitWidth })}
        {ribbonButton({ icon: <IconPlus />, label: t("zoomIn"), onClick: zoomIn })}
      </>
    );

    const renderNavigationControls = () => (
      <>
        {ribbonButton({ icon: <IconLayout />, label: t("navigation"), onClick: () => setNavOpen((v) => !v), active: navOpen })}
        {ribbonButton({ icon: <IconEye />, label: t("toggleA11y"), onClick: () => setA11yVisible((v) => !v), active: a11yVisible })}
      </>
    );

    const renderDocumentStats = () => (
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
    );

    if (!isCompactRibbon || doc.kind !== "writer") {
      return (
        <>
          {doc.kind === "writer" && (
            <>
              <RibbonGroup label={t("pageSetup")}>
                <div className="ribbon-stack ribbon-stack-wide ribbon-page-setup">
                  <div className="ribbon-row">
                    {renderSectionSelect()}
                    {renderSectionSettings()}
                  </div>
                  <div className="ribbon-row">
                    {renderPageSize()}
                    {renderOrientation()}
                    {renderPageDimensions()}
                  </div>
                  <div className="ribbon-row">{renderMargins()}</div>
                  <div className="ribbon-row">{renderGutterHeaderFooter()}</div>
                  <div className="ribbon-row">{renderPageOptions()}</div>
                </div>
              </RibbonGroup>
              <RibbonGroup label={t("columnsGroup")}>
                <div className="ribbon-stack">{renderColumns()}</div>
              </RibbonGroup>
              <RibbonGroup label={t("pageNumbering")}>
                <div className="ribbon-stack">{renderPageNumbering()}</div>
              </RibbonGroup>
              <RibbonGroup label={t("headerText")}>{renderHeaderFooterControls("header")}</RibbonGroup>
              <RibbonGroup label={t("footerText")}>{renderHeaderFooterControls("footer")}</RibbonGroup>
            </>
          )}
          <RibbonGroup label={t("viewGroup")}>{renderViewControls()}</RibbonGroup>
          <RibbonGroup label={t("navigation")}>{renderNavigationControls()}</RibbonGroup>
          <RibbonGroup label={t("documentInfo")}>{renderDocumentStats()}</RibbonGroup>
        </>
      );
    }

    return (
      <div
        className="ribbon-mobile-layout"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !pageSettingsOpen) return;
          e.preventDefault();
          e.stopPropagation();
          setPageSettingsOpen(false);
          pageSettingsToggleRef.current?.focus();
        }}
      >
        <div className="ribbon-mobile-primary">
          {renderSectionSelect()}
          {renderPageSize()}
          {renderOrientation()}
          <button
            ref={pageSettingsToggleRef}
            type="button"
            className="ribbon-mobile-toggle"
            aria-expanded={pageSettingsOpen}
            aria-controls="tfo-mobile-page-settings"
            onClick={() => setPageSettingsOpen((open) => !open)}
          >
            <IconMore size={16} />
            <span>{pageSettingsOpen ? t("hidePageSettings") : t("morePageSettings")}</span>
          </button>
        </div>
        <div
          id="tfo-mobile-page-settings"
          className="ribbon-mobile-panel"
          role="region"
          aria-label={t("morePageSettings")}
          hidden={!pageSettingsOpen}
        >
          {selectedSection && (
            <section className="ribbon-mobile-section" aria-label={t("sectionLabel")}>
              <h3 className="ribbon-mobile-section-title">{t("sectionLabel")}</h3>
              <div className="ribbon-mobile-fields">{renderSectionSettings()}</div>
            </section>
          )}
          <section className="ribbon-mobile-section" aria-label={t("pageSetup")}>
            <h3 className="ribbon-mobile-section-title">{t("pageSetup")}</h3>
            <div className="ribbon-mobile-fields">
              {renderPageDimensions()}
              {renderMargins()}
              {renderGutterHeaderFooter()}
              {renderPageOptions()}
            </div>
          </section>
          <section className="ribbon-mobile-section" aria-label={t("columnsGroup")}>
            <h3 className="ribbon-mobile-section-title">{t("columnsGroup")}</h3>
            <div className="ribbon-mobile-fields">{renderColumns()}</div>
          </section>
          <section className="ribbon-mobile-section" aria-label={t("pageNumbering")}>
            <h3 className="ribbon-mobile-section-title">{t("pageNumbering")}</h3>
            <div className="ribbon-mobile-fields">{renderPageNumbering()}</div>
          </section>
          <section className="ribbon-mobile-section" aria-label={t("headerText")}>
            <h3 className="ribbon-mobile-section-title">{t("headerText")}</h3>
            {renderHeaderFooterControls("header")}
          </section>
          <section className="ribbon-mobile-section" aria-label={t("footerText")}>
            <h3 className="ribbon-mobile-section-title">{t("footerText")}</h3>
            {renderHeaderFooterControls("footer")}
          </section>
          <section className="ribbon-mobile-section" aria-label={t("viewGroup")}>
            <h3 className="ribbon-mobile-section-title">{t("viewGroup")}</h3>
            <div className="ribbon-mobile-actions">{renderViewControls()}</div>
          </section>
          <section className="ribbon-mobile-section" aria-label={t("navigation")}>
            <h3 className="ribbon-mobile-section-title">{t("navigation")}</h3>
            <div className="ribbon-mobile-actions">{renderNavigationControls()}</div>
          </section>
          <section className="ribbon-mobile-section" aria-label={t("documentInfo")}>
            <h3 className="ribbon-mobile-section-title">{t("documentInfo")}</h3>
            {renderDocumentStats()}
          </section>
        </div>
      </div>
    );
  };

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
                  <span className="outline-tag">
                    {b.type === "heading" ? (
                      `H${b.level ?? 1}`
                    ) : b.type === "list" ? (
                      <IconList size={12} />
                    ) : b.type === "pageBreak" ? (
                      <IconFile size={12} />
                    ) : b.type === "sectionBreak" ? (
                      <IconLayout size={12} />
                    ) : (
                      `${i + 1}`
                    )}
                  </span>
                  <span className="outline-text">
                    {b.type === "pageBreak"
                      ? t("pageBreakBlock")
                      : b.type === "sectionBreak"
                        ? t("sectionBreakBlock")
                        : b.text || t("startTypingPlaceholder")}
                  </span>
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
              <span>{t("sheetGridLabel")}</span>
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
              onClick={() => addTextBox(selectedSlide?.id ?? selectedId)}
              disabled={readonly || !selectedSlide}
              aria-label={t("addTextBox")}
              title={t("addTextBox")}
            >
              <IconEdit size={14} />
            </button>
            <button
              type="button"
              className="small"
              onClick={() => selectedSlide && selectedShape && deleteShape(selectedSlide.id, selectedShape.id)}
              disabled={readonly || !selectedShape}
              aria-label={t("deleteShape")}
              title={t("deleteShape")}
            >
              <IconTrash size={14} />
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
        <div className="slide-thumb-actions">
          <button type="button" className="primary small" onClick={addPdfPage} disabled={readonly}>
            <IconPlus size={14} /> {t("addPage")}
          </button>
          <button
            type="button"
            className="small"
            onClick={() => deletePdfPage(selectedPdfPage?.id ?? selectedId)}
            disabled={readonly || pages.length <= 1}
            aria-label={t("deletePage")}
          >
            <IconTrash size={14} />
          </button>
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

  /* --------------------------- context menu ------------------------------- */

  const contextWriterBlock =
    contextMenu?.writerBlockId && doc.kind === "writer"
      ? doc.writer?.blocks.find((block) => block.id === contextMenu.writerBlockId)
      : undefined;
  const canFormatContextBlock = Boolean(
    contextWriterBlock &&
      contextWriterBlock.type !== "table" &&
      contextWriterBlock.type !== "pageBreak" &&
      contextWriterBlock.type !== "sectionBreak"
  );
  const contextMenuItems: ContextMenuItem[] = [];
  if (contextMenu) {
    contextMenuItems.push(
      {
        id: "cut",
        label: t("cut"),
        icon: <IconCut size={16} />,
        shortcut: "Ctrl+X",
        disabled: readonly || !contextMenu.selectedText || (!contextMenu.editable && !contextMenu.contentEditable),
        onSelect: () => {
          void handleContextCut();
        }
      },
      {
        id: "copy",
        label: t("copy"),
        icon: <IconCopy size={16} />,
        shortcut: "Ctrl+C",
        disabled: !contextMenu.selectedText,
        onSelect: () => {
          void handleContextCopy();
        }
      },
      {
        id: "paste",
        label: t("paste"),
        icon: <IconPaste size={16} />,
        shortcut: "Ctrl+V",
        disabled: readonly,
        onSelect: () => {
          void handleContextPaste();
        }
      },
      {
        id: "select-all",
        label: t("selectAll"),
        icon: <IconSelectAll size={16} />,
        shortcut: "Ctrl+A",
        onSelect: handleContextSelectAll
      },
      {
        id: "undo",
        label: t("undo"),
        icon: <IconUndo size={16} />,
        shortcut: "Ctrl+Z",
        separatorBefore: true,
        disabled: readonly,
        onSelect: doUndo
      },
      {
        id: "redo",
        label: t("redo"),
        icon: <IconRedo size={16} />,
        shortcut: "Ctrl+Y",
        disabled: readonly,
        onSelect: doRedo
      }
    );
    if (doc.kind === "writer") {
      contextMenuItems.push(
        {
          id: "bold",
          label: t("bold"),
          icon: <IconBold size={16} />,
          shortcut: "Ctrl+B",
          separatorBefore: true,
          disabled: readonly || !canFormatContextBlock,
          onSelect: () => handleContextFormat("bold")
        },
        {
          id: "italic",
          label: t("italic"),
          icon: <IconItalic size={16} />,
          shortcut: "Ctrl+I",
          disabled: readonly || !canFormatContextBlock,
          onSelect: () => handleContextFormat("italic")
        },
        {
          id: "underline",
          label: t("underline"),
          icon: <IconUnderline size={16} />,
          shortcut: "Ctrl+U",
          disabled: readonly || !canFormatContextBlock,
          onSelect: () => handleContextFormat("underline")
        }
      );
    }
    if (doc.kind === "impress") {
      contextMenuItems.push(
        {
          id: "add-text-box",
          label: t("addTextBox"),
          icon: <IconPlus size={16} />,
          separatorBefore: true,
          disabled: readonly || !selectedSlide,
          onSelect: () => addTextBox(selectedSlide?.id ?? selectedId)
        },
        {
          id: "delete-shape",
          label: t("deleteShape"),
          icon: <IconTrash size={16} />,
          disabled: readonly || !selectedShape,
          onSelect: () => {
            if (selectedSlide && selectedShape) deleteShape(selectedSlide.id, selectedShape.id);
          }
        }
      );
    }
    contextMenuItems.push({
      id: "close-menu",
      label: t("closeMenu"),
      icon: <IconClose size={16} />,
      shortcut: "Esc",
      separatorBefore: true,
      onSelect: () => {}
    });
  }

  const findStatusText = findError
    ? ""
    : findQuery
      ? findMatchTotal === 0
        ? t("noFindResults")
        : `${t("findResults", { current: findActiveIndex + 1, total: findMatchTotal })}${
            findResult?.truncated ? ` · ${t("findMatchesTruncated", { shown: findMatches.length, total: findMatchTotal })}` : ""
          }`
      : "";
  const findCountText = findQuery
    ? findMatchTotal === 0
      ? "0"
      : `${findActiveIndex + 1}/${findMatchTotal}${findResult?.truncated ? "+" : ""}`
    : "";
  const caseUnavailable = findResult ? !findResult.capabilities.caseSensitive : false;
  const wholeWordUnavailable = findResult ? !findResult.capabilities.wholeWord : false;
  const regexUnavailable = findResult ? !findResult.capabilities.regex : false;

  return (
    <div className={`tfo-editor tfo-editor-${mode}`} data-testid="editor-workspace">
      <a className="tfo-skip-link" href="#tfo-main-content">
        {t("skipToContent")}
      </a>
      <div className="tfo-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {stateLabel}
      </div>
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
            aria-label={t("titleLabel")}
            value={titleDraft}
            readOnly={readonly}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setTitleDraft(doc.title);
            }}
          />
        </div>
        <div className="office-title-actions">
          <button
            type="button"
            className="apply-palette-btn"
            onClick={() => {
              setFileMenuOpen(false);
              setShortcutsOpen(false);
              setPaletteOpen(true);
              setPaletteQuery("");
            }}
            title={t("commandPalette")}
            aria-label={t("commandPalette")}
            aria-keyshortcuts="Control+K Meta+K"
          >
            <IconSearch size={15} />
            <span>{t("searchCommands")}</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className="icon subtle title-icon"
            onClick={openFind}
            aria-label={t("searchDoc")}
            aria-keyshortcuts="Control+F Meta+F"
            title={`${t("searchDoc")} (Ctrl+F)`}
          >
            <IconSearch size={17} />
          </button>
          <button
            type="button"
            className="icon subtle title-icon"
            onClick={doUndo}
            disabled={readonly}
            aria-label={t("undo")}
            aria-keyshortcuts="Control+Z Meta+Z"
            title={`${t("undo")} (Ctrl+Z)`}
          >
            <IconUndo size={17} />
          </button>
          <button
            type="button"
            className="icon subtle title-icon"
            onClick={doRedo}
            disabled={readonly}
            aria-label={t("redo")}
            aria-keyshortcuts="Control+Y Meta+Y"
            title={`${t("redo")} (Ctrl+Y)`}
          >
            <IconRedo size={17} />
          </button>
          <button
            type="button"
            className="save-btn primary"
            onClick={() => void doSave()}
            disabled={readonly || saveState === "saving"}
            aria-label={saveState === "saving" ? t("saving") : saveState === "saved" ? t("saved") : t("saveNow")}
            aria-keyshortcuts="Control+S Meta+S"
          >
            {saveState === "saved" ? <IconCheck size={15} /> : <IconSave size={15} />}
            <span className="save-btn-label" aria-hidden="true">
              <span className={saveState === "saving" ? undefined : "is-hidden"}>{t("saving")}</span>
              <span className={saveState === "saved" ? undefined : "is-hidden"}>{t("saved")}</span>
              <span className={saveState === "saving" || saveState === "saved" ? "is-hidden" : undefined}>{t("saveNow")}</span>
            </span>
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
                  setPaletteOpen(false);
                  setShortcutsOpen(false);
                  setFileMenuOpen((v) => !v);
                } else {
                  setActiveTab(tab);
                  setFileMenuOpen(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
                const list = Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
                const index = list.indexOf(e.currentTarget);
                if (index < 0 || list.length === 0) return;
                e.preventDefault();
                const next =
                  e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowRight" ? (index + 1) % list.length : (index - 1 + list.length) % list.length;
                list[next]?.focus();
              }}
            >
              {t(TAB_LABEL[tab])}
            </button>
          ))}
          <div className="office-tabs-spacer" />
          <button
            type="button"
            className="tabs-hint"
            onClick={() => {
              setFileMenuOpen(false);
              setPaletteOpen(true);
              setPaletteQuery("");
            }}
            aria-label={t("commandPalette")}
          >
            <IconSparkles size={14} />
            <span>{t("commandPalette")}</span>
          </button>
        </nav>
        <div
          className={`office-ribbon office-ribbon-tab-${activeTab}${isCompactRibbon && doc.kind === "writer" && activeTab === "layout" ? " is-mobile-layout" : ""}`}
          role="toolbar"
          aria-label={t("menu")}
        >
          {renderRibbon()}
        </div>
        {fileMenuOpen && (
          <>
            <div className="menu-scrim" onClick={() => setFileMenuOpen(false)} aria-hidden="true" />
            <div
              className="file-menu"
              role="menu"
              aria-label={t("fileMenu")}
              ref={fileMenuRef}
              onKeyDown={(e) => {
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
                const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
                if (items.length === 0) return;
                e.preventDefault();
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (index + 1 + items.length) % items.length : (index - 1 + items.length) % items.length;
                items[next]?.focus();
              }}
            >
              <button type="button" role="menuitem" onClick={() => { setFileMenuOpen(false); void doSave(); }} disabled={readonly}>
                <IconSave size={17} />
                <span>{t("save")}</span>
                <kbd>Ctrl+S</kbd>
              </button>
              {officeFormatsForKind(doc.kind).map((format) => (
                <button key={format} type="button" role="menuitem" onClick={() => exportOffice(format)}>
                  <IconDownload size={17} />
                  <span>{t("exportOfficeFormat", { format: format.toUpperCase() })}</span>
                </button>
              ))}
              <button type="button" role="menuitem" onClick={() => exportAs("txt")}>
                <IconDownload size={17} />
                <span>{t("exportTxt")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => exportAs("md")}>
                <IconDownload size={17} />
                <span>{t("exportMarkdown")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => exportAs("html")}>
                <IconDownload size={17} />
                <span>{t("exportHtml")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => exportAs("csv")}>
                <IconDownload size={17} />
                <span>{t("exportCsv")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setFileMenuOpen(false); window.print(); }}>
                <IconPrint size={17} />
                <span>{t("print")}</span>
              </button>
              <div className="file-menu-divider" role="separator" />
              <button type="button" role="menuitem" onClick={() => { setFileMenuOpen(false); setShortcutsOpen(true); }}>
                <IconInfo size={17} />
                <span>{t("shortcutsHelp")}</span>
                <kbd>?</kbd>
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
                    {totalWords} {t("words")} · {saveStatusLabel}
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

      {connState !== "connected" && connState !== "readonly" && (
        <div
          className={`connection-banner${connState === "disconnected" ? " is-disconnected" : " is-reconnecting"}`}
          role={connState === "disconnected" ? "alert" : "status"}
          aria-live={connState === "disconnected" ? "assertive" : "polite"}
          data-testid="connection-banner"
        >
          <span className="connection-banner-text">{connectionBannerText}</span>
          <button
            type="button"
            className="connection-reconnect-btn"
            onClick={() => void reconnectNow()}
            disabled={reconnectBusy}
            aria-label={reconnectLabel}
            aria-busy={reconnectBusy}
            title={reconnectLabel}
          >
            <IconRefresh size={14} />
            <span>{reconnectLabel}</span>
          </button>
        </div>
      )}
      {permissionReadonly && (
        <div className="readonly-banner" role="status">
          <IconEye size={15} /> {t("readOnlyMode")}
        </div>
      )}
      {commandFeedback && (
        <div
          className={`editor-command-feedback ${commandFeedback.tone === "error" ? "is-error" : "is-status"}`}
          role={commandFeedback.tone === "error" ? "alert" : "status"}
          aria-live={commandFeedback.tone === "error" ? "assertive" : "polite"}
          aria-atomic="true"
        >
          <span>{commandFeedback.message}</span>
        </div>
      )}

      <div className="office-body">
        {navOpen && (
          <aside className="office-nav" aria-label={t("navigation")}>
            {renderNavigation()}
          </aside>
        )}
        <main className="office-surface" id="tfo-main-content" tabIndex={-1} ref={surfaceRef} aria-label={t("editor")}>
          {findOpen && (
            <div className="find-bar" role="search" aria-label={t("searchDoc")} aria-busy={findPending}>
              <div className="find-row">
                <IconSearch size={15} />
                <input
                  className="find-input"
                  aria-label={t("searchDoc")}
                  aria-describedby={findError ? "tfo-find-status tfo-find-error" : "tfo-find-status"}
                  aria-invalid={Boolean(findError)}
                  placeholder={t("findPlaceholder")}
                  value={findQuery}
                  onChange={(e) => {
                    setFindQuery(e.target.value);
                    setFindIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      jumpToFind(e.shiftKey ? -1 : 1);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      closeFind();
                    }
                  }}
                />
                <span className="find-count" aria-hidden="true">
                  {findCountText}
                </span>
                <span className="tfo-visually-hidden" id="tfo-find-status" role="status" aria-live="polite" aria-atomic="true">
                  {findStatusText}
                </span>
                <button type="button" className="icon subtle" onClick={() => jumpToFind(-1)} disabled={findMatchTotal === 0} aria-label={t("findPrev")} title={t("findPrev")}>
                  <IconChevronLeft size={15} />
                </button>
                <button type="button" className="icon subtle rotate-180" onClick={() => jumpToFind(1)} disabled={findMatchTotal === 0} aria-label={t("findNext")} title={t("findNext")}>
                  <IconChevronLeft size={15} />
                </button>
                <button
                  type="button"
                  className={`icon subtle find-toggle-replace${replaceOpen ? " is-active" : ""}`}
                  onClick={() => {
                    const next = !replaceOpen;
                    setReplaceOpen(next);
                    if (next) requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".replace-input")?.focus());
                  }}
                  aria-pressed={replaceOpen}
                  aria-label={t("toggleReplace")}
                  title={t("toggleReplace")}
                >
                  <IconEdit size={15} />
                </button>
                <button type="button" className="icon subtle" onClick={closeFind} aria-label={t("closeFind")} title={t("closeFind")}>
                  <IconClose size={15} />
                </button>
              </div>
              <div className="find-row find-options-row" role="group" aria-label={t("searchDoc")}>
                <button
                  type="button"
                  className={`icon subtle find-option${findCaseSensitive ? " is-active" : ""}`}
                  aria-pressed={findCaseSensitive}
                  aria-label={t("findCaseSensitive")}
                  title={caseUnavailable ? t("findCapabilityUnavailable") : t("findCaseSensitive")}
                  disabled={caseUnavailable}
                  onClick={() => {
                    setFindCaseSensitive((v) => !v);
                    setFindIndex(0);
                  }}
                >
                  <IconCase size={15} />
                </button>
                <button
                  type="button"
                  className={`icon subtle find-option${findWholeWord ? " is-active" : ""}`}
                  aria-pressed={findWholeWord}
                  aria-label={t("findWholeWord")}
                  title={wholeWordUnavailable ? t("findCapabilityUnavailable") : t("findWholeWord")}
                  disabled={wholeWordUnavailable}
                  onClick={() => {
                    setFindWholeWord((v) => !v);
                    setFindIndex(0);
                  }}
                >
                  <IconWholeWord size={15} />
                </button>
                <button
                  type="button"
                  className={`icon subtle find-option${findRegex ? " is-active" : ""}`}
                  aria-pressed={findRegex}
                  aria-label={t("findRegex")}
                  title={regexUnavailable ? t("findCapabilityUnavailable") : t("findRegex")}
                  disabled={regexUnavailable}
                  onClick={() => {
                    setFindRegex((v) => !v);
                    setFindIndex(0);
                  }}
                >
                  <IconRegex size={15} />
                </button>
              </div>
              {findError && (
                <div className="find-error" id="tfo-find-error" role="alert" aria-live="assertive" aria-atomic="true">
                  {findError}
                </div>
              )}
              {replaceOpen && (
                <div className="find-row find-replace-row">
                  <input
                    className="replace-input"
                    aria-label={t("replacePlaceholder")}
                    placeholder={t("replacePlaceholder")}
                    value={replaceQuery}
                    disabled={readonly}
                    onChange={(e) => setReplaceQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void doReplace(false);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        closeFind();
                      }
                    }}
                  />
                  <button type="button" className="small" disabled={readonly || findMatchTotal === 0} onClick={() => void doReplace(false)}>
                    {t("replaceOne")}
                  </button>
                  <button type="button" className="small" disabled={readonly || findMatchTotal === 0} onClick={() => void doReplace(true)}>
                    {t("replaceAll")}
                  </button>
                </div>
              )}
            </div>
          )}
          <div
            ref={scrollRef}
            className={`surface-scroll surface-${doc.kind}`}
            onContextMenu={(event) => {
              event.preventDefault();
              if (suppressContextMenuRef.current) return;
              if (lastPointerTypeRef.current === "touch") {
                longPressCancelRef.current();
                suppressClickRef.current = true;
                suppressContextMenuRef.current = true;
                if (contextMenu) return;
              }
              openContextMenu(event.clientX, event.clientY, event.target);
            }}
            onClickCapture={(event) => {
              if (!suppressClickRef.current) return;
              suppressClickRef.current = false;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <DocumentSurface
              doc={doc}
              permission={(connectionDown ? "viewer" : permission) as Permission}
              locale={locale}
              selectedId={selectedId}
              selectedShapeId={selectedShapeId}
              activeMatch={activeFindMatch}
              zoom={zoom}
              t={t}
              onSelect={setSelectedId}
              onSelectShape={setSelectedShapeId}
              replaceText={replaceText}
              updateBlock={updateBlock}
              addBlockAfter={addBlockAfter}
              deleteBlock={deleteBlock}
              setCell={setCell}
              setTableCell={setTableCell}
              updateSlide={updateSlide}
              updateShape={updateShape}
              addShape={addShape}
              deleteShape={deleteShape}
            />
            <A11yMirror
              doc={doc}
              selectedId={selectedId}
              selectedShapeId={selectedShapeId}
              onSelect={setSelectedId}
              onSelectShape={(slideId, shapeId) => {
                setSelectedId(slideId);
                setSelectedShapeId(shapeId);
              }}
              t={t}
            />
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
                {kindLabel(doc.kind, t)} · {totalWords} {t("words")}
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
          readOnly={permissionReadonly}
          csrfToken={csrfToken}
          serverToolsAvailable={Boolean(serverToolsAvailable)}
          onOpenAccountSettings={onOpenAccountSettings}
          onExecuteCommands={executeAiCommands}
        />

        <aside className="editor-rail" role="toolbar" aria-label={t("viewGroup")} aria-orientation="vertical">
          <button
            type="button"
            className={`rail-btn${aiOpen ? " is-active" : ""}`}
            onClick={() => setAiOpen((v) => !v)}
            aria-label={t("aiAssistant")}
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
            aria-label={t("toggleA11y")}
            aria-pressed={a11yVisible}
            title={t("toggleA11y")}
          >
            <IconA11y size={19} />
            <span>{t("a11yRail")}</span>
          </button>
          <button
            type="button"
            className={`rail-btn${navOpen ? " is-active" : ""}`}
            onClick={() => setNavOpen((v) => !v)}
            aria-label={t("navigation")}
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
            aria-label={t("searchDoc")}
            aria-pressed={findOpen}
            title={t("searchDoc")}
          >
            <IconSearch size={19} />
            <span>{t("searchDoc")}</span>
          </button>
          <button
            type="button"
            className="rail-btn"
            onClick={() => { setFileMenuOpen(true); setActiveTab("home"); }}
            aria-label={t("documentInfo")}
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
        </div>
        <div className="statusbar-center">
          {!connectionDown && (
            <>
              <span className="tfo-status-dot" data-tone={stateTone} aria-hidden="true" />
              <span>{stateLabel}</span>
              <span className="status-sep" aria-hidden="true" />
            </>
          )}
          <span>{saveStatusLabel}</span>
        </div>
        <div className="statusbar-right">
          <span className="status-muted">
            {totalChars} {t("charsLabel")}
          </span>
          {doc.kind !== "calc" && (
            <>
              <span className="status-sep" aria-hidden="true" />
              <div className="zoom-controls" role="group" aria-label={t("zoomLabel")}>
                <button type="button" className="icon subtle" onClick={zoomOut} aria-label={t("zoomOut")} title={t("zoomOut")}>
                  <IconMinus size={14} />
                </button>
                <span className="zoom-value" data-testid="zoom-value" aria-live="polite" aria-atomic="true">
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
          <div className="palette-card tfo-card" role="dialog" aria-modal="true" aria-label={t("commandPalette")} ref={paletteRef} tabIndex={-1}>
            <div className="palette-input-row">
              <IconSearch size={18} />
              <input
                ref={paletteInputRef}
                role="combobox"
                aria-expanded="true"
                aria-controls="tfo-palette-list"
                aria-autocomplete="list"
                aria-activedescendant={filteredCommands[paletteIndex] ? `tfo-palette-opt-${filteredCommands[paletteIndex]!.id}` : undefined}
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
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    setPaletteIndex(0);
                  } else if (e.key === "End") {
                    e.preventDefault();
                    setPaletteIndex(Math.max(0, filteredCommands.length - 1));
                  } else if (e.key === "Enter" && filteredCommands[paletteIndex]) {
                    e.preventDefault();
                    runPaletteCommand(filteredCommands[paletteIndex]!);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setPaletteOpen(false);
                  }
                }}
                placeholder={t("searchCommands")}
                aria-label={t("searchCommands")}
              />
              <kbd>Esc</kbd>
            </div>
            <div className="palette-list" id="tfo-palette-list" role="listbox" aria-label={t("commandPalette")}>
              {filteredCommands.length === 0 && (
                <p className="palette-empty" role="status" aria-live="polite">
                  {t("noCommands")}
                </p>
              )}
              {filteredCommands.map((cmd, i) => (
                <button
                  key={cmd.id}
                  id={`tfo-palette-opt-${cmd.id}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === paletteIndex}
                  className={`palette-item${i === paletteIndex ? " is-active" : ""}`}
                  onMouseEnter={() => setPaletteIndex(i)}
                  onClick={() => runPaletteCommand(cmd)}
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

      {shortcutsOpen && (
        <div className="tfo-dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setShortcutsOpen(false); }}>
          <div className="tfo-dialog tfo-card" role="dialog" aria-modal="true" aria-labelledby="tfo-shortcuts-title" ref={shortcutsRef} tabIndex={-1}>
            <div className="dialog-head">
              <h2 id="tfo-shortcuts-title">{t("shortcutsHelp")}</h2>
              <button type="button" className="icon subtle" onClick={() => setShortcutsOpen(false)} aria-label={t("close")}>
                <IconClose size={17} />
              </button>
            </div>
            <ul className="shortcut-list">
              <li><span>{t("commandPalette")}</span><kbd>Ctrl+K</kbd></li>
              <li><span>{t("searchDoc")}</span><kbd>Ctrl+F</kbd></li>
              <li><span>{t("save")}</span><kbd>Ctrl+S</kbd></li>
              <li><span>{t("undo")}</span><kbd>Ctrl+Z</kbd></li>
              <li><span>{t("redo")}</span><kbd>Ctrl+Y</kbd></li>
              <li><span>{t("print")}</span><kbd>Ctrl+P</kbd></li>
              <li><span>{t("bold")}</span><kbd>Ctrl+B</kbd></li>
              <li><span>{t("italic")}</span><kbd>Ctrl+I</kbd></li>
              <li><span>{t("underline")}</span><kbd>Ctrl+U</kbd></li>
              <li><span>{t("shortcutNavigate")}</span><kbd>↑ ↓</kbd></li>
              <li><span>{t("close")}</span><kbd>Esc</kbd></li>
              <li><span>{t("shortcutsHelp")}</span><kbd>?</kbd></li>
            </ul>
            <div className="tfo-dialog-actions">
              <button type="button" onClick={() => setShortcutsOpen(false)}>
                {t("close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {presenting && doc.kind === "impress" && (() => {
        const slides = doc.impress?.slides ?? [];
        const slide = slides[Math.max(0, Math.min(slides.length - 1, presentIndex))] ?? slides[0];
        if (!slide) return null;
        return (
          <div className="presentation-overlay" role="dialog" aria-modal="true" aria-label={t("present")} ref={presentationRef} tabIndex={-1}>
            <div
              className={`presentation-slide${Array.isArray(slide.shapes) ? " has-shapes" : ""}`}
              data-layout={slide.layout ?? "title-content"}
              style={slide.background ? { background: slide.background } : undefined}
            >
              <div className="presentation-accent" aria-hidden="true" />
              {Array.isArray(slide.shapes) ? (
                <div className="presentation-shapes">
                  {slide.shapes.map((shape) => {
                    const imageSrc = shape.kind === "image" ? shapeImageSrc(shape) : undefined;
                    return (
                      <div key={shape.id} className={`presentation-shape slide-shape-${shape.kind}`} style={slideShapeStyle(shape)}>
                        {shape.kind === "image" ? (
                          imageSrc ? <img className="slide-shape-image" src={imageSrc} alt={shape.name ?? ""} /> : null
                        ) : (
                          <span>{shape.text ?? shape.name ?? ""}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  <h2>{slide.title || t("slideTitle")}</h2>
                  {slide.body && (
                    <div className="presentation-body">
                      {slide.body.split("\n").filter(Boolean).map((line, i) => (
                        <p key={i}>{line}</p>
                      ))}
                    </div>
                  )}
                </>
              )}
              {slide.notes && <p className="presentation-notes">{slide.notes}</p>}
            </div>
            <div className="presentation-controls" role="group">
              <button
                type="button"
                className="presentation-btn"
                onClick={() => setPresentIndex((i) => Math.max(0, i - 1))}
                disabled={presentIndex <= 0}
                aria-label={t("prevSlide")}
              >
                <IconChevronLeft size={18} />
              </button>
              <span className="presentation-counter">
                {t("slideOf", { page: presentIndex + 1, total: slides.length })}
              </span>
              <button
                type="button"
                className="presentation-btn"
                onClick={() => setPresentIndex((i) => Math.min(slides.length - 1, i + 1))}
                disabled={presentIndex >= slides.length - 1}
                aria-label={t("nextSlide")}
              >
                <IconChevronLeft size={18} className="rotate-180" />
              </button>
              <button type="button" className="presentation-exit" onClick={() => setPresenting(false)}>
                <IconClose size={15} /> {t("exitPresent")}
              </button>
            </div>
          </div>
        );
      })()}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          label={t("contextMenu")}
          onClose={closeContextMenu}
        />
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite" aria-atomic="true">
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
