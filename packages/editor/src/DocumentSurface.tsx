/**
 * Rich document surfaces for Writer, Calc, Impress and PDF.
 * DOM-based editing surfaces styled like real paper/slides on a gray canvas,
 * paired with the hidden semantic mirror for assistive technology.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  FIRST_SECTION_ID,
  evaluateCellValue,
  formatCellDisplay,
  resolvePageSetup,
  type CalcCellStyle,
  type DocData,
  type FindMatch,
  type HeaderFooterFieldName,
  type HeaderFooterSet,
  type HeaderFooterSlot,
  type PageNumberFormat,
  type Permission,
  type ResolvedPageSetup,
  type SlideShape,
  type TextAlign,
  type WriterBlock,
  type WriterSection,
  type WriterSectionStartType
} from "@tfo/core";

export interface SurfaceProps {
  doc: DocData;
  permission: Permission;
  locale: string;
  selectedId: string;
  selectedShapeId?: string | null;
  activeMatch?: FindMatch | null;
  zoom: number;
  t: (key: string, values?: Record<string, string | number>) => string;
  onSelect: (id: string) => void;
  onSelectShape?: (shapeId: string | null) => void;
  replaceText: (targetId: string, next: string) => void;
  updateBlock: (targetId: string, patch: Record<string, unknown>) => void;
  setTableCell: (targetId: string, row: number, col: number, value: string) => void;
  addBlockAfter: (afterId: string, blockType?: "paragraph" | "heading" | "list") => void;
  deleteBlock: (targetId: string) => void;
  setCell: (row: number, col: number, value: string, select?: boolean) => void;
  updateSlide: (slideId: string, patch: { title?: string; body?: string; notes?: string; layout?: string | null; background?: string | null }) => void;
  updateShape?: (slideId: string, shapeId: string, patch: Record<string, unknown>) => void;
  addShape?: (slideId: string, patch?: Record<string, unknown>) => void;
  deleteShape?: (slideId: string, shapeId: string) => void;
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

const MM_PER_PX = 25.4 / 96;

const SECTION_START_LABEL_KEYS: Record<WriterSectionStartType, string> = {
  continuous: "sectionStartContinuous",
  nextPage: "sectionStartNextPage",
  nextColumn: "sectionStartNextColumn",
  evenPage: "sectionStartEvenPage",
  oddPage: "sectionStartOddPage"
};

export interface WriterPageModel {
  key: string;
  blocks: WriterBlock[];
  setup: ResolvedPageSetup;
  sectionId: string;
  sectionIndex: number;
  pageInSection: number;
  pageNumber: number;
}

interface WriterContentBox {
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  contentWidth: number;
  contentHeight: number;
  columnCount: number;
  columnGap: number;
  columnWidth: number;
}

function writerContentBox(setup: ResolvedPageSetup): WriterContentBox {
  const gutterLeft = setup.gutterPosition === "left" ? setup.gutter : 0;
  const gutterRight = setup.gutterPosition === "right" ? setup.gutter : 0;
  const gutterTop = setup.gutterPosition === "top" ? setup.gutter : 0;
  const paddingTop = setup.margins.top + gutterTop;
  const paddingRight = setup.margins.right + gutterRight;
  const paddingBottom = setup.margins.bottom;
  const paddingLeft = setup.margins.left + gutterLeft;
  const contentWidth = Math.max(10, setup.widthMm - paddingLeft - paddingRight);
  const contentHeight = Math.max(10, setup.heightMm - paddingTop - paddingBottom);
  const columnCount = Math.max(1, Math.min(12, Math.round(setup.columns.count || 1)));
  const columnGap = Math.max(0, setup.columns.gapMm || 0);
  const columnWidth = Math.max(10, (contentWidth - columnGap * (columnCount - 1)) / columnCount);
  return { paddingTop, paddingRight, paddingBottom, paddingLeft, contentWidth, contentHeight, columnCount, columnGap, columnWidth };
}

function measureBlockHeightMm(block: WriterBlock, columnWidthMm: number): number {
  if (block.type === "pageBreak" || block.type === "sectionBreak") return 7;
  if (block.type === "table") {
    const rows = block.rows?.length ?? 1;
    return rows * 8 + 4;
  }
  const fontSizePx = block.fontSize ?? (block.type === "heading" ? (block.level === 1 ? 30 : block.level === 2 ? 24 : 19) : 15.5);
  const fontSizeMm = fontSizePx * MM_PER_PX;
  const lineHeight = (block.type === "heading" ? 1.28 : 1.55) * (block.lineSpacing ?? 1);
  const avgCharMm = Math.max(1.6, fontSizeMm * (block.type === "heading" ? 0.58 : 0.52));
  const usableWidth = Math.max(10, columnWidthMm - (block.indent ?? 0) * 22 * MM_PER_PX);
  const charsPerLine = Math.max(1, Math.floor(usableWidth / avgCharMm));
  const textLength = Math.max(1, block.text.length);
  const lines = Math.max(1, Math.ceil(textLength / charsPerLine));
  const spacing = ((block.spaceBefore ?? 0) + (block.spaceAfter ?? 0)) * MM_PER_PX + (block.type === "heading" ? 3 : 2);
  return lines * fontSizeMm * lineHeight + spacing;
}

/**
 * Geometry-driven page preview layout. Real LOK layout/pagination is still a
 * follow-up; this model-driven approximation uses resolved mm geometry,
 * column count and explicit page/section break nodes.
 */
export function layoutWriterPages(doc: DocData): WriterPageModel[] {
  const writer = doc.writer;
  const blocks = writer?.blocks ?? [];
  const sections = writer?.sections ?? [];
  const firstSetup = resolvePageSetup(writer?.page);
  const pages: WriterPageModel[] = [];

  const makePage = (
    setup: ResolvedPageSetup,
    sectionId: string,
    sectionIndex: number,
    pageInSection: number,
    pageNumber: number,
    blocksForPage: WriterBlock[] = []
  ): WriterPageModel => ({
    key: `${sectionId}-${sectionIndex}-${pageNumber}`,
    blocks: blocksForPage,
    setup,
    sectionId,
    sectionIndex,
    pageInSection,
    pageNumber
  });

  let page = makePage(firstSetup, FIRST_SECTION_ID, 0, 0, firstSetup.pageNumbering.start ?? 1);
  let flowSetup = firstSetup;
  let flowSectionId = FIRST_SECTION_ID;
  let flowSectionIndex = 0;
  let geom = writerContentBox(flowSetup);
  let capacity = geom.contentHeight * geom.columnCount;
  let used = 0;

  const startNewPage = (setup: ResolvedPageSetup, sectionId: string, sectionIndex: number, pageInSection: number, pageNumber: number) => {
    pages.push(page);
    page = makePage(setup, sectionId, sectionIndex, pageInSection, pageNumber);
    flowSetup = setup;
    flowSectionId = sectionId;
    flowSectionIndex = sectionIndex;
    geom = writerContentBox(flowSetup);
    capacity = geom.contentHeight * geom.columnCount;
    used = 0;
  };

  for (const block of blocks) {
    if (block.type === "pageBreak") {
      page.blocks.push(block);
      used += measureBlockHeightMm(block, geom.columnWidth);
      const nextPageInSection = flowSectionId === page.sectionId ? page.pageInSection + 1 : 1;
      const nextPageNumber = page.pageNumber + 1;
      startNewPage(flowSetup, flowSectionId, flowSectionIndex, nextPageInSection, nextPageNumber);
      continue;
    }
    if (block.type === "sectionBreak") {
      page.blocks.push(block);
      used += measureBlockHeightMm(block, geom.columnWidth);
      const sectionArrayIndex = sections.findIndex((item) => item.id === block.sectionId);
      const nextSection: WriterSection | undefined = sectionArrayIndex >= 0 ? sections[sectionArrayIndex] : undefined;
      const nextSetup = nextSection ? resolvePageSetup(nextSection.page) : flowSetup;
      const nextStartType: WriterSectionStartType = nextSection?.startType ?? "nextPage";
      const nextSectionId = nextSection?.id ?? flowSectionId;
      const nextSectionIndex = sectionArrayIndex >= 0 ? sectionArrayIndex + 1 : flowSectionIndex;
      if (nextStartType === "continuous") {
        flowSetup = nextSetup;
        flowSectionId = nextSectionId;
        flowSectionIndex = nextSectionIndex;
        geom = writerContentBox(flowSetup);
        capacity = geom.contentHeight * geom.columnCount;
      } else {
        const nextPageNumber = nextSetup.pageNumbering.start ?? page.pageNumber + 1;
        startNewPage(nextSetup, nextSectionId, nextSectionIndex, 0, nextPageNumber);
      }
      continue;
    }
    const height = measureBlockHeightMm(block, geom.columnWidth);
    if (page.blocks.length > 0 && used + height > capacity) {
      const nextPageInSection = flowSectionId === page.sectionId ? page.pageInSection + 1 : 1;
      startNewPage(flowSetup, flowSectionId, flowSectionIndex, nextPageInSection, page.pageNumber + 1);
    }
    page.blocks.push(block);
    used += height;
  }
  if (page.blocks.length > 0 || pages.length === 0) pages.push(page);
  return pages;
}

export function paginateWriter(doc: DocData): WriterBlock[][] {
  return layoutWriterPages(doc).map((page) => page.blocks);
}

const ROMAN_NUMERALS: Array<[number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];

function toRoman(value: number): string {
  let n = Math.max(1, Math.trunc(value));
  let out = "";
  for (const [amount, token] of ROMAN_NUMERALS) {
    while (n >= amount) {
      out += token;
      n -= amount;
    }
  }
  return out;
}

function toLetters(value: number): string {
  let n = Math.max(1, Math.trunc(value));
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function toChineseNumber(value: number, legal: boolean): string {
  const n = Math.max(0, Math.trunc(value));
  if (n >= 100000) return String(n);
  if (n === 0) return legal ? "零" : "零";
  const digits = legal ? ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"] : ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const units = legal ? ["", "拾", "佰", "仟", "萬"] : ["", "十", "百", "千", "万"];
  const text = String(n);
  let out = "";
  let zeroPending = false;
  for (let i = 0; i < text.length; i++) {
    const digit = Number(text[i]);
    const unit = units[text.length - 1 - i] ?? "";
    if (digit === 0) {
      zeroPending = true;
      continue;
    }
    if (zeroPending && out) out += digits[0] ?? "";
    zeroPending = false;
    out += (digits[digit] ?? "") + unit;
  }
  return out;
}

export function formatPageNumber(value: number, format: PageNumberFormat): string {
  const n = Math.max(1, Math.trunc(Number.isFinite(value) ? value : 1));
  switch (format) {
    case "decimalZero":
      return String(n).padStart(2, "0");
    case "upperRoman":
      return toRoman(n);
    case "lowerRoman":
      return toRoman(n).toLowerCase();
    case "upperLetter":
      return toLetters(n);
    case "lowerLetter":
      return toLetters(n).toLowerCase();
    case "chineseCounting":
      return toChineseNumber(n, false);
    case "chineseLegal":
      return toChineseNumber(n, true);
    case "decimal":
    default:
      return String(n);
  }
}

function resolveFieldText(field: HeaderFooterFieldName, pageNumber: number, totalPages: number, format: PageNumberFormat): string {
  if (field === "PAGE") return formatPageNumber(pageNumber, format);
  if (field === "NUMPAGES") return formatPageNumber(totalPages, format);
  // DATE and TIME are intentionally safe placeholders; the model contains no
  // evaluated clock value and the UI must not invent one.
  return `{${field}}`;
}

function pickHeaderFooterSlot(set: HeaderFooterSet, setup: ResolvedPageSetup, page: WriterPageModel): HeaderFooterSlot | null {
  let variant: "default" | "first" | "even" = "default";
  if (setup.differentFirstPage && page.pageInSection === 0) variant = "first";
  else if (setup.oddEven) variant = page.pageNumber % 2 === 0 ? "even" : "default";
  const slot = set[variant];
  if (!slot || !slot.enabled || slot.paragraphs.length === 0) return null;
  return slot;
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
  activeMatch,
  readonly,
  t,
  onSelect,
  replaceText,
  setTableCell,
  addBlockAfter,
  deleteBlock,
  breakDetail,
  onEnterEmpty
}: {
  block: WriterBlock;
  index: number;
  listNumber: number;
  selected: boolean;
  activeMatch?: FindMatch | null;
  readonly: boolean;
  t: SurfaceProps["t"];
  onSelect: (id: string) => void;
  replaceText: (id: string, next: string) => void;
  setTableCell: SurfaceProps["setTableCell"];
  addBlockAfter: (id: string, type?: "paragraph" | "heading" | "list") => void;
  deleteBlock: (id: string) => void;
  breakDetail?: string;
  onEnterEmpty?: () => void;
}) {
  if (block.type === "pageBreak" || block.type === "sectionBreak") {
    const label = block.type === "pageBreak" ? t("pageBreakBlock") : t("sectionBreakBlock");
    const ariaLabel = breakDetail ? `${label} ${breakDetail}` : label;
    return (
      <div
        className={`doc-block doc-block-break doc-block-${block.type}${selected ? " is-selected" : ""}`}
        data-block-id={block.id}
        onClick={() => onSelect(block.id)}
      >
        <button
          type="button"
          className="doc-break-btn"
          aria-label={ariaLabel}
          aria-pressed={selected}
          title={ariaLabel}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(block.id);
          }}
          onFocus={() => onSelect(block.id)}
          onKeyDown={(e) => {
            if (readonly) return;
            if (e.key === "Delete" || e.key === "Backspace") {
              e.preventDefault();
              e.stopPropagation();
              deleteBlock(block.id);
            }
          }}
        >
          <span className="doc-break-label">{label}</span>
          {breakDetail && <span className="doc-break-detail">{breakDetail}</span>}
        </button>
      </div>
    );
  }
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
        className={`doc-block doc-block-table${selected ? " is-selected" : ""}${activeMatch?.targetId === block.id ? " has-find-match" : ""}`}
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
                          className={`doc-table-cell${activeMatch?.targetId === block.id && activeMatch.row === r && activeMatch.col === c ? " is-find-active" : ""}`}
                          data-table-row={r}
                          data-table-col={c}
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
  const blockFindActive = activeMatch?.targetId === block.id && activeMatch.row === undefined && activeMatch.col === undefined;
  return (
    <div
      className={`doc-block doc-block-${block.type}${selected ? " is-selected" : ""}${blockFindActive ? " is-find-active" : ""}`}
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
            }
          }}
        />
      </Tag>
    </div>
  );
}

function WriterSurface(props: SurfaceProps) {
  const { doc, permission, selectedId, zoom, t } = props;
  const readonly = permission === "viewer";
  const pages = useMemo(() => layoutWriterPages(doc), [doc]);
  const blocks = doc.writer?.blocks ?? [];
  const sections = doc.writer?.sections ?? [];
  const totalPages = pages.length;
  const sectionInfo = useMemo(() => {
    const map = new Map<string, { number: number; startType: WriterSectionStartType }>();
    let index = 0;
    for (const block of blocks) {
      if (block.type !== "sectionBreak") continue;
      const byId = sections.find((item) => item.id === block.sectionId);
      const section = byId ?? sections[index];
      map.set(block.id, { number: index + 2, startType: section?.startType ?? "nextPage" });
      index++;
    }
    return map;
  }, [blocks, sections]);

  const renderSlot = (slot: HeaderFooterSlot, page: WriterPageModel) => {
    const setup = page.setup;
    return slot.paragraphs.map((paragraph, pi) => (
      <p key={pi} className="writer-hf-line" style={{ textAlign: paragraph.align ?? "left" }}>
        {paragraph.runs.map((run, ri) =>
          run.field !== undefined ? (
            <span key={ri} className="writer-hf-field" data-field={run.field}>
              {resolveFieldText(run.field, page.pageNumber, totalPages, setup.pageNumbering.format)}
            </span>
          ) : (
            <span key={ri}>{run.text}</span>
          )
        )}
      </p>
    ));
  };

  return (
    <div className="doc-pages" style={{ "--tfo-zoom": zoom } as CSSProperties}>
      {pages.map((page, pageIndex) => {
        const setup = page.setup;
        const geom = writerContentBox(setup);
        const headerSlot = pickHeaderFooterSlot(setup.headers, setup, page);
        const footerSlot = pickHeaderFooterSlot(setup.footers, setup, page);
        const pageStyle: CSSProperties = {
          width: `${setup.widthMm}mm`,
          minHeight: `${setup.heightMm}mm`
        };
        const bodyStyle: CSSProperties = {
          paddingTop: `${geom.paddingTop}mm`,
          paddingRight: `${geom.paddingRight}mm`,
          paddingBottom: `${geom.paddingBottom}mm`,
          paddingLeft: `${geom.paddingLeft}mm`,
          ...(geom.columnCount > 1
            ? {
                columnCount: geom.columnCount,
                columnGap: `${geom.columnGap}mm`,
                columnFill: "auto" as const,
                columnRule: setup.columns.separator ? "1px solid rgba(100, 112, 134, 0.35)" : undefined
              }
            : {})
        };
        const headerStyle: CSSProperties = {
          top: `${setup.headerDistance}mm`,
          left: `${geom.paddingLeft}mm`,
          right: `${geom.paddingRight}mm`
        };
        const footerStyle: CSSProperties = {
          bottom: `${setup.footerDistance}mm`,
          left: `${geom.paddingLeft}mm`,
          right: `${geom.paddingRight}mm`
        };
        return (
          <section
            key={page.key}
            className={`doc-page writer-page writer-page-${setup.orientation}`}
            data-paper={setup.size}
            data-section={page.sectionId}
            style={pageStyle}
            aria-label={`${t("page")} ${pageIndex + 1}`}
          >
            {headerSlot && (
              <header className="writer-page-hf writer-page-header" style={headerStyle}>
                {renderSlot(headerSlot, page)}
              </header>
            )}
            <div className="writer-page-body" style={bodyStyle}>
              {page.blocks.map((block) => {
                const gi = blocks.findIndex((b) => b.id === block.id);
                let listNumber = 1;
                if (block.type === "list" && block.listStyle === "number") {
                  for (let k = gi - 1; k >= 0 && blocks[k]?.type === "list" && blocks[k]?.listStyle === "number"; k--) listNumber++;
                }
                const info = sectionInfo.get(block.id);
                const breakDetail = info
                  ? `${t("sectionNumber", { number: info.number })} ${t(SECTION_START_LABEL_KEYS[info.startType])}`
                  : undefined;
                return (
                  <WriterBlockView
                    key={block.id}
                    block={block}
                    index={gi}
                    listNumber={listNumber}
                    selected={selectedId === block.id}
                    activeMatch={props.activeMatch}
                    readonly={readonly}
                    t={t}
                    onSelect={props.onSelect}
                    replaceText={props.replaceText}
                    setTableCell={props.setTableCell}
                    addBlockAfter={props.addBlockAfter}
                    deleteBlock={props.deleteBlock}
                    breakDetail={block.type === "sectionBreak" ? breakDetail : undefined}
                    onEnterEmpty={() => {
                      if (blocks.length <= 1) return;
                      props.deleteBlock(block.id);
                    }}
                  />
                );
              })}
            </div>
            {footerSlot && (
              <footer className="writer-page-hf writer-page-footer-slot" style={footerStyle}>
                {renderSlot(footerSlot, page)}
              </footer>
            )}
          </section>
        );
      })}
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
  const { doc, permission, locale, t, selectedId, activeMatch, onSelect, setCell } = props;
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
                  const isFindActive = activeMatch?.targetId === key;
                  const isEditing = editing === key && isSelected;
                  const textStyle = calcTextStyle(style);
                  const tdStyle: CSSProperties = { backgroundColor: style?.background && !isSelected ? style.background : undefined };
                  return (
                    <td key={c} className={`${isSelected ? "is-selected" : ""}${isFindActive ? " is-find-active" : ""}`.trim()} style={tdStyle} role="gridcell" aria-selected={isSelected}>
                      <input
                        data-cell={key}
                        tabIndex={isSelected ? 0 : -1}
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

export function shapeImageSrc(shape: SlideShape): string | undefined {
  const image = shape.image;
  if (!image) return undefined;
  if (image.dataBase64) return `data:${image.mime ?? "image/png"};base64,${image.dataBase64.replace(/\s+/g, "")}`;
  return image.href || undefined;
}

export function slideShapeStyle(shape: SlideShape): CSSProperties {
  const style: CSSProperties = {
    left: `${shape.x * 100}%`,
    top: `${shape.y * 100}%`,
    width: `${shape.width * 100}%`,
    height: `${shape.height * 100}%`,
    ...(shape.rotation ? { transform: `rotate(${shape.rotation}deg)` } : {}),
    ...(shape.fill === "none" ? { background: "transparent" } : shape.fill ? { background: shape.fill } : {}),
    ...(shape.stroke && shape.stroke !== "none"
      ? { border: `${shape.strokeWidth ?? 1}px solid ${shape.stroke}` }
      : shape.stroke === "none"
        ? { border: "none" }
        : {}),
    ...(shape.color ? { color: shape.color } : {}),
    ...(shape.fontSize ? { fontSize: `clamp(7px, ${((shape.fontSize / 720) * 100).toFixed(3)}cqw, 160px)` } : {}),
    fontWeight: shape.bold ? 700 : undefined,
    fontStyle: shape.italic ? "italic" : undefined,
    textDecoration: shape.underline ? "underline" : undefined,
    textAlign: shape.align,
    justifyContent: shape.verticalAlign === "middle" ? "center" : shape.verticalAlign === "bottom" ? "flex-end" : "flex-start",
    ...((shape.geometry ?? "").toLowerCase() === "ellipse" ||
    (shape.geometry ?? "").toLowerCase() === "circle" ||
    (shape.geometry ?? "").toLowerCase() === "oval"
      ? { borderRadius: "50%" }
      : {})
  };
  return style;
}

function ImpressSurface(props: SurfaceProps) {
  const {
    doc,
    permission,
    selectedId,
    selectedShapeId,
    activeMatch,
    t,
    onSelect,
    onSelectShape,
    updateSlide,
    updateShape,
    deleteShape
  } = props;
  const readonly = permission === "viewer";
  const slides = doc.impress?.slides ?? [];
  const slide = slides.find((s) => s.id === selectedId) ?? slides[0];
  if (!slide) return null;
  const slideIndex = slides.findIndex((s) => s.id === slide.id);
  const slideStyle: CSSProperties = slide.background ? { background: slide.background } : {};
  const slideHasMatch = activeMatch?.targetId === slide.id;
  const titleFindActive = slideHasMatch && (activeMatch?.field ?? "title") === "title";
  const bodyFindActive = slideHasMatch && activeMatch?.field === "body";
  const notesFindActive = slideHasMatch && activeMatch?.field === "notes";
  const hasShapeModel = Array.isArray(slide.shapes);
  const shapes = hasShapeModel ? slide.shapes! : [];
  return (
    <div className="impress-surface" data-testid="impress-surface">
      <div className="impress-stage">
        <div
          className={`slide-card${slideHasMatch ? " has-find-match" : ""}${hasShapeModel ? " has-shape-model" : ""}`}
          data-slide-id={slide.id}
          data-layout={slide.layout ?? "title-content"}
          style={slideStyle}
          role="group"
          aria-label={`${t("slideOf", { page: slideIndex + 1, total: slides.length })}`}
          onMouseDown={(e) => {
            if (!hasShapeModel) return;
            const target = e.target as Element | null;
            if (target && target.closest(".slide-shape")) return;
            onSelectShape?.(null);
          }}
        >
          <div className="slide-accent" aria-hidden="true" />
          {hasShapeModel ? (
            <div className="slide-shapes">
              {shapes.map((shape) => {
                const selected = selectedShapeId === shape.id;
                const shapeFindActive = slideHasMatch && activeMatch?.field === "shape" && activeMatch.shapeId === shape.id;
                const imageSrc = shape.kind === "image" ? shapeImageSrc(shape) : undefined;
                const editableText = shape.kind === "text-box" || shape.kind === "shape" || Boolean(shape.placeholder);
                return (
                  <div
                    key={shape.id}
                    className={`slide-shape slide-shape-${shape.kind}${selected ? " is-selected" : ""}${shapeFindActive ? " is-find-active" : ""}`}
                    data-shape-id={shape.id}
                    data-shape-kind={shape.kind}
                    style={slideShapeStyle(shape)}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onSelect(slide.id);
                      onSelectShape?.(shape.id);
                    }}
                  >
                    {shape.kind === "image" ? (
                      imageSrc ? (
                        <img className="slide-shape-image" src={imageSrc} alt={shape.name ?? ""} draggable={false} />
                      ) : (
                        <span className="slide-shape-unknown-label">{shape.name ?? t("insertImage")}</span>
                      )
                    ) : editableText ? (
                      <textarea
                        className="slide-shape-input"
                        aria-label={`${t("shapeText")}${shape.name ? `: ${shape.name}` : ""}`}
                        value={shape.text ?? ""}
                        readOnly={readonly}
                        placeholder={shape.placeholder === "title" ? t("slideTitle") : shape.placeholder === "body" || shape.placeholder === "subtitle" ? t("slideBody") : t("shapeText")}
                        spellCheck
                        onFocus={() => {
                          onSelect(slide.id);
                          onSelectShape?.(shape.id);
                        }}
                        onChange={(e) => updateShape?.(slide.id, shape.id, { text: e.target.value })}
                      />
                    ) : (
                      <span className="slide-shape-text">{shape.text ?? shape.name ?? ""}</span>
                    )}
                    {selected && !readonly && (
                      <button
                        type="button"
                        className="slide-shape-delete"
                        aria-label={t("deleteShape")}
                        title={t("deleteShape")}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteShape?.(slide.id, shape.id);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <>
              <AutoTextarea
                className={`slide-title-input${titleFindActive ? " is-find-active" : ""}`}
                value={slide.title}
                readOnly={readonly}
                ariaLabel={t("slideTitle")}
                placeholder={t("slideTitle")}
                onFocus={() => onSelect(slide.id)}
                onChange={(v) => updateSlide(slide.id, { title: v })}
              />
              <AutoTextarea
                className={`slide-body-input${bodyFindActive ? " is-find-active" : ""}`}
                value={slide.body}
                readOnly={readonly}
                ariaLabel={t("slideBody")}
                placeholder={t("slideBody")}
                onFocus={() => onSelect(slide.id)}
                onChange={(v) => updateSlide(slide.id, { body: v })}
              />
            </>
          )}
          <div className="slide-number" aria-hidden="true">
            {slideIndex + 1}
          </div>
        </div>
      </div>
      <div className="impress-notes">
        <label>
          <span className="impress-notes-label">{t("notes")}</span>
          <AutoTextarea
            className={`slide-notes-input${notesFindActive ? " is-find-active" : ""}`}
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
  const { doc, permission, locale, selectedId, activeMatch, zoom, t, onSelect, replaceText } = props;
  const readonly = permission === "viewer";
  const pages = doc.pdf?.pages ?? [];
  return (
    <div className="doc-pages" style={{ "--tfo-zoom": zoom } as CSSProperties}>
      {pages.map((page, i) => (
        <section
          key={page.id}
          data-page-id={page.id}
          className={`doc-page pdf-page${selectedId === page.id ? " is-selected" : ""}${activeMatch?.targetId === page.id ? " has-find-match" : ""}`}
          aria-label={`${t("page")} ${i + 1}`}
          onClick={() => onSelect(page.id)}
        >
          <div className="writer-page-meta">
            <span>{doc.title}</span>
            <span>PDF</span>
          </div>
          <AutoTextarea
            className={`pdf-page-text${activeMatch?.targetId === page.id ? " is-find-active" : ""}`}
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
