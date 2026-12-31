/**
 * Rich document surfaces for Writer, Calc, Impress and PDF.
 * DOM-based editing surfaces styled like real paper/slides on a gray canvas,
 * paired with the hidden semantic mirror for assistive technology.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  evaluateCellValue,
  formatCellDisplay,
  type CalcCellStyle,
  type DocData,
  type Permission,
  type TextAlign,
  type WriterBlock
} from "@tfo/core";

export interface SurfaceProps {
  doc: DocData;
  permission: Permission;
  locale: string;
  selectedId: string;
  zoom: number;
  t: (key: string, values?: Record<string, string | number>) => string;
  onSelect: (id: string) => void;
  replaceText: (targetId: string, next: string) => void;
  updateBlock: (targetId: string, patch: Record<string, unknown>) => void;
  setTableCell: (targetId: string, row: number, col: number, value: string) => void;
  addBlockAfter: (afterId: string, blockType?: "paragraph" | "heading" | "list") => void;
  deleteBlock: (targetId: string) => void;
  setCell: (row: number, col: number, value: string, select?: boolean) => void;
  updateSlide: (slideId: string, patch: { title?: string; body?: string; notes?: string; layout?: string | null; background?: string | null }) => void;
}

/* ---------------------------------- shared --------------------------------- */

function AutoTextarea({
  value,
  onChange,
  className = "",
  ariaLabel,
  readOnly,
  placeholder,
  onFocus,
  onKeyDown,
  style
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  ariaLabel: string;
  readOnly?: boolean;
  placeholder?: string;
  onFocus?: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 24)}px`;
  };
  useLayoutEffect(resize, [value]);
  useEffect(() => {
    const onResize = () => resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return (
    <textarea
      ref={ref}
      rows={1}
      className={`doc-textarea ${className}`}
      aria-label={ariaLabel}
      value={value}
      readOnly={readOnly}
      placeholder={placeholder}
      spellCheck
      onFocus={onFocus}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      style={style}
    />
  );
}

/* ---------------------------------- Writer --------------------------------- */

const PAGE_CONTENT_UNITS = 880;

function blockUnits(b: WriterBlock): number {
  if (b.type === "table") {
    const rows = b.rows?.length ?? 1;
    return rows * 34 + 24;
  }
  const base = b.type === "heading" ? 44 - Math.min(b.level ?? 1, 3) * 4 : 30;
  const charsPerLine = b.fontSize && b.fontSize > 20 ? 42 : 72;
  const lines = Math.max(1, Math.ceil((b.text.length || 1) / charsPerLine));
  const lineHeight = (b.type === "heading" ? 1.32 : 1.55) * (b.lineSpacing ?? 1);
  return lines * base * lineHeight + (b.type === "heading" ? 18 : 12) + (b.spaceBefore ?? 0) + (b.spaceAfter ?? 0);
}

export function paginateWriter(doc: DocData): WriterBlock[][] {
  const blocks = doc.writer?.blocks ?? [];
  const pages: WriterBlock[][] = [];
  let current: WriterBlock[] = [];
  let used = 0;
  for (const block of blocks) {
    const units = blockUnits(block);
    if (current.length > 0 && used + units > PAGE_CONTENT_UNITS) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(block);
    used += units;
  }
  if (current.length > 0 || pages.length === 0) pages.push(current);
  return pages;
}

const FONT_STACKS: Record<string, string> = {
  Inter: '"Inter", "Noto Sans CJK SC", system-ui, sans-serif',
  "Noto Sans": '"Noto Sans", "Noto Sans CJK SC", system-ui, sans-serif',
  "Noto Serif": '"Noto Serif", "Noto Serif CJK SC", Georgia, serif',
  "Liberation Serif": '"Liberation Serif", "Times New Roman", serif',
  Carlito: "Carlito, Calibri, sans-serif",
  Caladea: "Caladea, Cambria, serif"
};

function WriterBlockView({
  block,
  index,
  listNumber,
  selected,
  readonly,
  t,
  onSelect,
  replaceText,
  updateBlock,
  setTableCell,
  addBlockAfter,
  deleteBlock,
  onEnterEmpty
}: {
  block: WriterBlock;
  index: number;
  listNumber: number;
  selected: boolean;
  readonly: boolean;
  t: SurfaceProps["t"];
  onSelect: (id: string) => void;
  replaceText: (id: string, next: string) => void;
  updateBlock: (id: string, patch: Record<string, unknown>) => void;
  setTableCell: SurfaceProps["setTableCell"];
  addBlockAfter: (id: string, type?: "paragraph" | "heading" | "list") => void;
  deleteBlock: (id: string) => void;
  onEnterEmpty?: () => void;
}) {
  const defaultSize = block.type === "heading" ? (block.level === 1 ? 30 : block.level === 2 ? 24 : 19) : 15.5;
  const style: CSSProperties = {
    textAlign: (block.align ?? "left") as TextAlign,
    fontWeight: block.bold || block.type === "heading" ? 700 : 400,
    fontStyle: block.italic ? "italic" : "normal",
    textDecoration: [block.underline ? "underline" : "", block.strike ? "line-through" : ""].filter(Boolean).join(" ") || "none",
    fontSize: `${block.fontSize ?? defaultSize}px`,
    fontFamily: block.fontFamily ? (FONT_STACKS[block.fontFamily] ?? block.fontFamily) : undefined,
    color: block.color,
    backgroundColor: block.highlight,
    lineHeight: block.lineSpacing ?? undefined
  };
  const blockStyle: CSSProperties = {
    marginInlineStart: (block.indent ?? 0) * 22,
    marginTop: block.spaceBefore ? `${block.spaceBefore}px` : undefined,
    marginBottom: block.spaceAfter ? `${block.spaceAfter}px` : undefined
  };
  if (block.type === "table") {
    const rows = block.rows ?? [];
    return (
      <div
        className={`doc-block doc-block-table${selected ? " is-selected" : ""}`}
        data-block-id={block.id}
        style={blockStyle}
        onClick={() => onSelect(block.id)}
      >
        <div className="doc-table-wrap">
          <table className="doc-table">
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => {
                    const CellTag = block.headerRow !== false && r === 0 ? "th" : "td";
                    return (
                      <CellTag key={c}>
                        <input
                          className="doc-table-cell"
                          value={cell}
                          readOnly={readonly}
                          aria-label={`${t("insertTable")} ${r + 1}:${c + 1}`}
                          onFocus={() => onSelect(block.id)}
                          onChange={(e) => setTableCell(block.id, r, c, e.target.value)}
                        />
                      </CellTag>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  const Tag = block.type === "heading" ? (`h${Math.min(Math.max(block.level ?? 1, 1), 3)}` as "h1") : "div";
  const marker = block.type === "list" ? (block.listStyle === "number" ? `${listNumber}.` : "•") : "";
  return (
    <div
      className={`doc-block doc-block-${block.type}${selected ? " is-selected" : ""}`}
      data-block-id={block.id}
      style={blockStyle}
      onClick={() => onSelect(block.id)}
    >
      {block.type === "list" && (
        <span className="doc-bullet" aria-hidden="true">
          {marker}
        </span>
      )}
      <Tag className={`doc-block-tag doc-block-tag-${block.type}`}>
        <AutoTextarea
          value={block.text}
          readOnly={readonly}
          ariaLabel={`${t("selectedBlock")} ${index + 1}`}
          placeholder={block.type === "heading" ? t("heading1") : t("startTypingPlaceholder")}
          style={style}
          onFocus={() => onSelect(block.id)}
          onChange={(value) => replaceText(block.id, value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              addBlockAfter(block.id, block.type === "list" ? "list" : "paragraph");
            } else if (e.key === "Backspace" && !e.nativeEvent.isComposing && block.text.length === 0) {
              e.preventDefault();
              onEnterEmpty ? onEnterEmpty() : deleteBlock(block.id);
            } else if (e.key === "Tab" && block.type === "list") {
              e.preventDefault();
              updateBlock(block.id, { indent: Math.min(8, (block.indent ?? 0) + 1) });
            } else if (e.key === "Tab" && block.type !== "list") {
              e.preventDefault();
              updateBlock(block.id, { blockType: "list", listStyle: "bullet" });
            }
          }}
        />
      </Tag>
    </div>
  );
}

function WriterSurface(props: SurfaceProps) {
  const { doc, permission, locale, selectedId, zoom, t } = props;
  const readonly = permission === "viewer";
  const pages = useMemo(() => paginateWriter(doc), [doc]);
  const dateLabel = useMemo(() => new Date().toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" }), [locale]);
  const blocks = doc.writer?.blocks ?? [];
  const pageSetup = doc.writer?.page;
  const margin = pageSetup?.margin ?? 20;
  const pageStyle: CSSProperties = {
    padding: `${Math.max(26, Math.min(64, margin * 2.4))}px ${Math.max(28, Math.min(78, margin * 3.3))}px ${Math.max(22, Math.min(48, margin * 1.8))}px`
  };
  return (
    <div className="doc-pages" style={{ "--tfo-zoom": zoom } as CSSProperties}>
      {pages.map((pageBlocks, pageIndex) => (
        <section
          key={pageIndex}
          className={`doc-page writer-page writer-page-${pageSetup?.orientation ?? "portrait"}`}
          data-paper={pageSetup?.size ?? "a4"}
          style={pageStyle}
          aria-label={`${t("page")} ${pageIndex + 1}`}
        >
          <div className="writer-page-meta">
            <span>{pageSetup?.header || doc.title}</span>
            <span>{dateLabel}</span>
          </div>
          <div className="writer-page-body">
            {pageBlocks.map((block) => {
              const gi = blocks.findIndex((b) => b.id === block.id);
              let listNumber = 1;
              if (block.type === "list" && block.listStyle === "number") {
                for (let k = gi - 1; k >= 0 && blocks[k]?.type === "list" && blocks[k]?.listStyle === "number"; k--) listNumber++;
              }
              return (
                <WriterBlockView
                  key={block.id}
                  block={block}
                  index={gi}
                  listNumber={listNumber}
                  selected={selectedId === block.id}
                  readonly={readonly}
                  t={t}
                  onSelect={props.onSelect}
                  replaceText={props.replaceText}
                  updateBlock={props.updateBlock}
                  setTableCell={props.setTableCell}
                  addBlockAfter={props.addBlockAfter}
                  deleteBlock={props.deleteBlock}
                  onEnterEmpty={() => {
                    if (blocks.length <= 1) return;
                    const prev = blocks[Math.max(0, gi - 1)];
                    props.deleteBlock(block.id);
                    if (prev) props.onSelect(prev.id);
                  }}
                />
              );
            })}
          </div>
          <div className="writer-page-meta writer-page-footer">
            <span>{pageSetup?.footer || doc.title}</span>
            <span>
              {t("page")} {pageIndex + 1} / {pages.length}
            </span>
          </div>
        </section>
      ))}
    </div>
  );
}

/* ---------------------------------- Calc ----------------------------------- */

export function colName(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function calcTextStyle(style: CalcCellStyle | undefined): CSSProperties {
  return {
    fontWeight: style?.bold ? 700 : undefined,
    fontStyle: style?.italic ? "italic" : undefined,
    textDecoration: style?.underline ? "underline" : undefined,
    textAlign: style?.align,
    color: style?.color,
    fontSize: style?.fontSize ? `${style.fontSize}px` : undefined
  };
}

function CalcSurface(props: SurfaceProps) {
  const { doc, permission, locale, t, selectedId, onSelect, setCell } = props;
  const readonly = permission === "viewer";
  const sheet = doc.calc!.sheet;
  const rows = Math.min(sheet.rows, 60);
  const cols = Math.min(sheet.cols, 16);
  const [selR, selC] = useMemo(() => {
    const parts = selectedId.split(",").map(Number);
    if (parts.length === 2 && parts.every(Number.isFinite)) return [parts[0]!, parts[1]!] as const;
    return [0, 0] as const;
  }, [selectedId]);
  const [editing, setEditing] = useState<string | null>(null);
  const selKey = `${selR},${selC}`;
  const selValue = sheet.cells[selKey] ?? "";
  const formulaRef = useRef<HTMLInputElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-cell="${selKey}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selKey]);

  const move = (r: number, c: number) => {
    const nr = Math.max(0, Math.min(rows - 1, r));
    const nc = Math.max(0, Math.min(cols - 1, c));
    setEditing(null);
    onSelect(`${nr},${nc}`);
    requestAnimationFrame(() => {
      gridRef.current?.querySelector<HTMLInputElement>(`[data-cell="${nr},${nc}"]`)?.focus({ preventScroll: true });
    });
  };

  const filled = Object.keys(sheet.cells).length;
  let sum = 0;
  for (const key of Object.keys(sheet.cells)) {
    const [r, c] = key.split(",").map(Number);
    if (r === undefined || c === undefined) continue;
    const value = evaluateCellValue(sheet, r, c);
    if (typeof value === "number" && Number.isFinite(value)) sum += value;
  }

  return (
    <div className="calc-surface" data-testid="calc-surface">
      <div className="calc-formula-bar" role="group" aria-label={t("selectedCell")}>
        <div className="calc-name-box" data-testid="calc-name-box">
          {colName(selC)}
          {selR + 1}
        </div>
        <span className="calc-fx" aria-hidden="true">
          <em>fx</em>
        </span>
        <input
          ref={formulaRef}
          className="calc-formula-input"
          aria-label={t("selectedCell")}
          value={selValue}
          readOnly={readonly}
          placeholder={t("calcFormulaPlaceholder")}
          onChange={(e) => setCell(selR, selC, e.target.value, false)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              move(selR + 1, selC);
            } else if (e.key === "Escape") {
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="calc-formula-hint" aria-hidden="true">
          {formatCellDisplay(sheet, selR, selC, sheet.styles?.[selKey], locale) || t("ready")}
        </span>
      </div>
      <div className="calc-grid-wrap" ref={gridRef}>
        <table className="calc-grid" role="grid" aria-label={sheet.name}>
          <thead>
            <tr>
              <th className="calc-corner" aria-hidden="true" />
              {Array.from({ length: cols }, (_, c) => (
                <th key={c} className={c === selC ? "is-active" : ""} scope="col">
                  {colName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, r) => (
              <tr key={r}>
                <th className={r === selR ? "is-active" : ""} scope="row">
                  {r + 1}
                </th>
                {Array.from({ length: cols }, (_, c) => {
                  const key = `${r},${c}`;
                  const value = sheet.cells[key] ?? "";
                  const style = sheet.styles?.[key];
                  const display = formatCellDisplay(sheet, r, c, style, locale);
                  const isSelected = key === selKey;
                  const isEditing = editing === key && isSelected;
                  const textStyle = calcTextStyle(style);
                  const tdStyle: CSSProperties = { backgroundColor: style?.background && !isSelected ? style.background : undefined };
                  return (
                    <td key={c} className={isSelected ? "is-selected" : ""} style={tdStyle}>
                      <input
                        data-cell={key}
                        aria-label={`${colName(c)}${r + 1}: ${display}`}
                        readOnly={readonly}
                        value={isSelected ? (isEditing ? value : display) : display}
                        style={textStyle}
                        spellCheck={false}
                        autoComplete="off"
                        onFocus={() => {
                          setEditing(key);
                          onSelect(key);
                        }}
                        onBlur={() => {
                          if (editing === key) setEditing(null);
                        }}
                        onChange={(e) => setCell(r, c, e.target.value, true)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            move(r + 1, c);
                          } else if (e.key === "Tab") {
                            e.preventDefault();
                            move(r, c + (e.shiftKey ? -1 : 1));
                          } else if (e.key === "ArrowDown" && e.altKey) {
                            e.preventDefault();
                            move(r + 1, c);
                          } else if (e.key === "ArrowUp" && e.altKey) {
                            e.preventDefault();
                            move(r - 1, c);
                          }
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="calc-sheet-tabs" role="tablist" aria-label={t("sheetsNav")}>
        <span className="calc-sheet-tab" role="tab" aria-selected="true">
          {sheet.name}
        </span>
        <span className="calc-sheet-summary">
          {t("filledCells")} {filled} · Σ {Number.isFinite(sum) ? sum.toLocaleString(locale) : 0}
        </span>
      </div>
    </div>
  );
}

/* --------------------------------- Impress --------------------------------- */

function ImpressSurface(props: SurfaceProps) {
  const { doc, permission, selectedId, t, onSelect, updateSlide } = props;
  const readonly = permission === "viewer";
  const slides = doc.impress?.slides ?? [];
  const slide = slides.find((s) => s.id === selectedId) ?? slides[0];
  if (!slide) return null;
  const slideIndex = slides.findIndex((s) => s.id === slide.id);
  const slideStyle: CSSProperties = slide.background ? { background: slide.background } : {};
  return (
    <div className="impress-surface" data-testid="impress-surface">
      <div className="impress-stage">
        <div
          className="slide-card"
          data-slide-id={slide.id}
          data-layout={slide.layout ?? "title-content"}
          style={slideStyle}
          role="group"
          aria-label={`${t("slideOf", { page: slideIndex + 1, total: slides.length })}`}
        >
          <div className="slide-accent" aria-hidden="true" />
          <AutoTextarea
            className="slide-title-input"
            value={slide.title}
            readOnly={readonly}
            ariaLabel={t("slideTitle")}
            placeholder={t("slideTitle")}
            onFocus={() => onSelect(slide.id)}
            onChange={(v) => updateSlide(slide.id, { title: v })}
          />
          <AutoTextarea
            className="slide-body-input"
            value={slide.body}
            readOnly={readonly}
            ariaLabel={t("slideBody")}
            placeholder={t("slideBody")}
            onFocus={() => onSelect(slide.id)}
            onChange={(v) => updateSlide(slide.id, { body: v })}
          />
          <div className="slide-number" aria-hidden="true">
            {slideIndex + 1}
          </div>
        </div>
      </div>
      <div className="impress-notes">
        <label>
          <span className="impress-notes-label">{t("notes")}</span>
          <AutoTextarea
            className="slide-notes-input"
            value={slide.notes ?? ""}
            readOnly={readonly}
            ariaLabel={t("notes")}
            placeholder={t("addNotePlaceholder")}
            onFocus={() => onSelect(slide.id)}
            onChange={(v) => updateSlide(slide.id, { notes: v })}
          />
        </label>
      </div>
    </div>
  );
}

/* ----------------------------------- PDF ----------------------------------- */

function PdfSurface(props: SurfaceProps) {
  const { doc, permission, locale, selectedId, zoom, t, onSelect, replaceText } = props;
  const readonly = permission === "viewer";
  const pages = doc.pdf?.pages ?? [];
  return (
    <div className="doc-pages" style={{ "--tfo-zoom": zoom } as CSSProperties}>
      {pages.map((page, i) => (
        <section
          key={page.id}
          data-page-id={page.id}
          className={`doc-page pdf-page${selectedId === page.id ? " is-selected" : ""}`}
          aria-label={`${t("page")} ${i + 1}`}
          onClick={() => onSelect(page.id)}
        >
          <div className="writer-page-meta">
            <span>{doc.title}</span>
            <span>PDF</span>
          </div>
          <AutoTextarea
            className="pdf-page-text"
            value={page.text}
            readOnly={readonly}
            ariaLabel={`${t("page")} ${i + 1}`}
            onFocus={() => onSelect(page.id)}
            onChange={(v) => replaceText(page.id, v)}
          />
          <div className="writer-page-meta writer-page-footer">
            <span>{doc.title}</span>
            <span>
              {t("page")} {i + 1} / {pages.length}
            </span>
          </div>
        </section>
      ))}
      <div className="pdf-watermark-note">{t("pdfPrototypeNote")}</div>
      <span className="tfo-visually-hidden">{locale}</span>
    </div>
  );
}

export function DocumentSurface(props: SurfaceProps) {
  switch (props.doc.kind) {
    case "writer":
      return <WriterSurface {...props} />;
    case "calc":
      return <CalcSurface {...props} />;
    case "impress":
      return <ImpressSurface {...props} />;
    case "pdf":
      return <PdfSurface {...props} />;
  }
}
