/**
 * Canvas + semantic mirror model (0042 / WAI-ARIA).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { DocData } from "./types.ts";
import { effectiveSlideShapes } from "./impress.ts";

export interface A11yNode {
  id: string;
  role: "heading" | "paragraph" | "grid" | "row" | "gridcell" | "list" | "listitem" | "document" | "region";
  name?: string;
  text?: string;
  level?: number;
  rowIndex?: number;
  colIndex?: number;
  rowCount?: number;
  colCount?: number;
  children?: A11yNode[];
}

export function buildA11yMirror(doc: DocData): A11yNode[] {
  const rootId = "doc-root";
  switch (doc.kind) {
    case "writer": {
      const blocks = doc.writer?.blocks ?? [];
      return blocks.map((b) => ({
        id: b.id,
        role: b.type === "heading" ? "heading" : b.type === "list" ? "listitem" : "paragraph",
        ...(b.type === "heading" ? { level: b.level ?? 1 } : {}),
        text: b.text
      }));
    }
    case "calc": {
      const sheet = doc.calc!.sheet;
      const rows: A11yNode[] = [];
      const populatedRows = new Set<number>([0]);
      for (const key of Object.keys(sheet.cells)) populatedRows.add(Number(key.split(",")[0]));
      // The mirror exposes a windowed viewport in real LOK; for synthetic documents show populated rows + first 20.
      const maxRow = Math.min(sheet.rows - 1, Math.max(19, ...populatedRows));
      for (let r = 0; r <= maxRow; r++) {
        const cells: A11yNode[] = [];
        for (let c = 0; c < Math.min(sheet.cols, 12); c++) {
          const key = `${r},${c}`;
          cells.push({
            id: `cell-${r}-${c}`,
            role: "gridcell",
            rowIndex: r,
            colIndex: c,
            name: `${String.fromCharCode(65 + c)}${r + 1}`,
            text: sheet.cells[key] ?? ""
          });
        }
        rows.push({ id: `row-${r}`, role: "row", rowIndex: r, children: cells });
      }
      return [
        {
          id: `sheet-${sheet.name}`,
          role: "grid",
          name: sheet.name,
          rowCount: sheet.rows,
          colCount: sheet.cols,
          children: rows
        }
      ];
    }
    case "impress": {
      const slides = doc.impress?.slides ?? [];
      return [
        {
          id: rootId,
          role: "list",
          name: doc.title,
          children: slides.map((s, i) => {
            const hasShapeModel = Array.isArray(s.shapes);
            const shapes = effectiveSlideShapes(s);
            const shapeText = shapes.map((shape) => shape.text ?? "").filter(Boolean).join("\n");
            const slideText = hasShapeModel ? shapeText : [s.title, s.body].filter(Boolean).join("\n");
            const shapeChildren: A11yNode[] = hasShapeModel
              ? shapes
                  .filter((shape) => Boolean(shape.text?.trim()))
                  .map((shape) => ({
                    id: `${s.id}:shape:${shape.id}`,
                    role: "paragraph" as const,
                    name: shape.name ?? shape.placeholder ?? shape.kind,
                    text: shape.text ?? ""
                  }))
              : [];
            return {
              id: s.id,
              role: "listitem" as const,
              name: `Slide ${i + 1}: ${s.title || "Untitled"}`,
              text: [slideText, s.notes ? `Notes: ${s.notes}` : ""].filter(Boolean).join("\n"),
              ...(shapeChildren.length > 0 ? { children: shapeChildren } : {})
            };
          })
        }
      ];
    }
    case "pdf": {
      const pages = doc.pdf?.pages ?? [];
      return pages.map((p, i) => ({
        id: p.id,
        role: "region",
        name: `Page ${i + 1}`,
        text: p.text
      }));
    }
  }
}

export function flattenMirror(nodes: A11yNode[]): A11yNode[] {
  const out: A11yNode[] = [];
  const walk = (n: A11yNode) => {
    out.push(n);
    for (const c of n.children ?? []) walk(c);
  };
  for (const n of nodes) walk(n);
  return out;
}

export function mirrorNodeById(nodes: A11yNode[], id: string): A11yNode | undefined {
  return flattenMirror(nodes).find((n) => n.id === id);
}
