/**
 * Canvas visual renderer: visible layer of the Canvas + semantic mirror pair.
 * The canvas is deliberately aria-hidden; assistive tech uses the DOM mirror.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useRef } from "react";
import { t as translate, type DocData, type Locale, type Permission } from "@tfo/core";

export interface EditorCanvasProps {
  doc: DocData;
  width?: number;
  height?: number;
  zoom?: number;
  selectedId?: string;
  permission: Permission;
  locale: string;
}

function font(size: number, bold = false): string {
  return `${bold ? "700" : "400"} ${size}px "Inter", "Noto Sans CJK SC", system-ui, sans-serif`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (!para) {
      out.push("");
      continue;
    }
    let line = "";
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

export function EditorCanvas({ doc, width = 820, height = 620, zoom = 1, selectedId, permission, locale }: EditorCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    canvas.width = Math.round(width * zoom * dpr);
    canvas.height = Math.round(height * zoom * dpr);
    canvas.style.width = `${Math.round(width * zoom)}px`;
    canvas.style.height = `${Math.round(height * zoom)}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
    const css = getComputedStyle(canvas);
    const page = css.getPropertyValue("--tfo-color-canvas").trim() || "#ffffff";
    const ink = css.getPropertyValue("--tfo-color-canvas-text").trim() || "#111827";
    const accent = css.getPropertyValue("--tfo-color-accent").trim() || "#1456b8";
    const border = css.getPropertyValue("--tfo-color-border").trim() || "#c7cedb";
    ctx.fillStyle = page;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = ink;
    ctx.textBaseline = "top";
    const margin = 48;

    if (doc.kind === "writer") {
      let y = margin;
      for (const b of doc.writer?.blocks ?? []) {
        if (y > height - margin) break;
        const heading = b.type === "heading";
        const size = heading ? 28 - Math.min(b.level ?? 1, 3) * 3 : b.type === "list" ? 15 : 17;
        ctx.font = font(size, heading);
        const lines = wrapText(ctx, (b.type === "list" ? "• " : "") + (b.text || (selectedId === b.id ? "" : " ")), width - margin * 2);
        if (selectedId === b.id) {
          ctx.fillStyle = "rgba(20, 86, 184, 0.10)";
          ctx.fillRect(margin - 12, y - 4, width - margin * 2 + 24, Math.max(lines.length, 1) * size * 1.45 + 8);
          ctx.fillStyle = ink;
        }
        for (const line of lines) {
          ctx.fillText(line, margin, y);
          y += size * 1.45;
        }
        y += heading ? 14 : 8;
      }
    } else if (doc.kind === "calc") {
      const sheet = doc.calc!.sheet;
      const rows = Math.min(sheet.rows, 20);
      const cols = Math.min(sheet.cols, 10);
      const cellW = Math.floor((width - margin) / cols);
      const cellH = 30;
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = margin + c * cellW;
          const y = margin + r * cellH;
          const key = `${r},${c}`;
          if (selectedId === key) {
            ctx.fillStyle = "rgba(20, 86, 184, 0.12)";
            ctx.fillRect(x, y, cellW, cellH);
          }
          ctx.strokeRect(x, y, cellW, cellH);
          ctx.fillStyle = ink;
          ctx.font = font(13, r === 0);
          const val = (sheet.cells[key] ?? "").slice(0, 14);
          ctx.fillText(val, x + 6, y + 7);
        }
      }
    } else if (doc.kind === "impress") {
      const slides = doc.impress?.slides ?? [];
      let y = margin;
      slides.forEach((s, i) => {
        if (y + 180 > height) return;
        ctx.strokeStyle = border;
        ctx.strokeRect(margin, y, width - margin * 2, 160);
        ctx.fillStyle = ink;
        ctx.font = font(24, true);
        ctx.fillText(s.title || translate(locale as Locale, "editorCanvasSlide", { index: i + 1 }), margin + 24, y + 24);
        ctx.font = font(16);
        const lines = wrapText(ctx, s.body, width - margin * 2 - 48).slice(0, 4);
        let ly = y + 68;
        for (const line of lines) {
          ctx.fillText(line, margin + 24, ly);
          ly += 24;
        }
        y += 184;
      });
      if (slides.length === 0) {
        ctx.font = font(16);
        ctx.fillText(translate(locale as Locale, "editorCanvasNoSlides"), margin, margin);
      }
    } else {
      let y = margin;
      for (const p of doc.pdf?.pages ?? []) {
        ctx.font = font(15);
        const lines = wrapText(ctx, p.text, width - margin * 2);
        for (const line of lines) {
          if (y > height - margin) return;
          ctx.fillText(line, margin, y);
          y += 22;
        }
        y += 16;
      }
    }
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, width, 3);
    void permission;
  }, [doc, width, height, zoom, selectedId, permission, locale]);

  return <canvas ref={ref} className="tfo-canvas" aria-hidden="true" data-testid="editor-canvas" />;
}
