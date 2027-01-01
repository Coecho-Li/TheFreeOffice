/**
 * Semantic mirror + input proxy. The DOM mirror carries document structure and
 * names for assistive technology; keyboard/IME input goes through the textarea
 * proxy so selection and composition match the visual canvas.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useRef } from "react";
import type { DocData, Permission } from "@tfo/core";
import { buildA11yMirror } from "@tfo/core";

export interface A11yMirrorProps {
  doc: DocData;
  selectedId?: string;
  selectedShapeId?: string | null;
  onSelect?: (id: string) => void;
  onSelectShape?: (slideId: string, shapeId: string) => void;
  t: (key: string, values?: Record<string, string | number>) => string;
}

export function A11yMirror({ doc, selectedId, selectedShapeId, onSelect, onSelectShape, t }: A11yMirrorProps) {
  const nodes = buildA11yMirror(doc);
  return (
    <div className="tfo-a11y-mirror" role="document" aria-label={doc.title} data-testid="a11y-mirror">
      <div className="tfo-visually-hidden">
        {nodes.map((n) => (
          <SemanticNode
            key={n.id}
            node={n}
            selectedId={selectedId}
            selectedShapeId={selectedShapeId}
            onSelect={onSelect}
            onSelectShape={onSelectShape}
          />
        ))}
      </div>
      <span className="tfo-visually-hidden">{t("a11yCanvas")}</span>
    </div>
  );
}

function SemanticNode({
  node,
  selectedId,
  selectedShapeId,
  onSelect,
  onSelectShape
}: {
  node: ReturnType<typeof buildA11yMirror>[number];
  selectedId?: string;
  selectedShapeId?: string | null;
  onSelect?: (id: string) => void;
  onSelectShape?: (slideId: string, shapeId: string) => void;
}) {
  const common = {
    id: `a11y-${node.id}`,
    "aria-label": node.name,
    "aria-current": node.id === selectedId ? ("true" as const) : undefined,
    "data-selected": node.id === selectedId ? "true" : undefined,
    onClick: () => onSelect?.(node.id)
  };
  if (node.role === "heading") {
    const H = (`h${Math.min(node.level ?? 1, 6)}`) as "h1";
    return <H {...common}>{node.text}</H>;
  }
  if (node.role === "grid") {
    return (
      <div {...common} role="grid" aria-label={node.name} aria-rowcount={node.rowCount} aria-colcount={node.colCount}>
        {node.children?.map((row) => (
          <div key={row.id} role="row" aria-rowindex={(row.rowIndex ?? 0) + 1}>
            {row.children?.map((cell) => (
              <span
                key={cell.id}
                role="gridcell"
                aria-label={cell.name}
                aria-rowindex={(cell.rowIndex ?? 0) + 1}
                aria-colindex={(cell.colIndex ?? 0) + 1}
                aria-selected={cell.id === selectedId}
                data-selected={cell.id === selectedId ? "true" : undefined}
                onClick={() => onSelect?.(cell.id)}
              >
                {cell.text}
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (node.role === "list") {
    return (
      <ul role="list" aria-label={node.name}>
        {node.children?.map((c) => {
          const shapePrefix = `${c.id}:shape:`;
          return (
            <li
              key={c.id}
              role="listitem"
              aria-label={c.name}
              data-selected={c.id === selectedId ? "true" : undefined}
              onClick={() => onSelect?.(c.id)}
            >
              {c.text}
              {c.children?.map((child) => {
                const shapeId = child.id.startsWith(shapePrefix) ? child.id.slice(shapePrefix.length) : undefined;
                const childSelected = Boolean(
                  shapeId && c.id === selectedId && selectedShapeId && shapeId === selectedShapeId
                );
                return (
                  <span
                    key={child.id}
                    role="paragraph"
                    aria-label={child.name}
                    data-selected={childSelected ? "true" : child.id === selectedId ? "true" : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (shapeId && onSelectShape) {
                        onSelect?.(c.id);
                        onSelectShape(c.id, shapeId);
                      } else {
                        onSelect?.(child.id);
                      }
                    }}
                  >
                    {child.text}
                  </span>
                );
              })}
            </li>
          );
        })}
      </ul>
    );
  }
  if (node.role === "region") {
    return (
      <section role="region" aria-label={node.name} data-selected={node.id === selectedId ? "true" : undefined} onClick={() => onSelect?.(node.id)}>
        {node.text}
      </section>
    );
  }
  return (
    <p role="paragraph" data-selected={node.id === selectedId ? "true" : undefined} onClick={() => onSelect?.(node.id)}>
      {node.text}
    </p>
  );
}

export interface InputProxyProps {
  selectedId?: string;
  permission: Permission;
  onText: (text: string, composing: boolean) => void;
  onBackspace?: () => void;
  t: (key: string) => string;
  label?: string;
}

export function InputProxy({ selectedId, permission, onText, onBackspace, t, label }: InputProxyProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const composing = useRef(false);
  useEffect(() => {
    // keep proxy focused for keyboard capture while canvas has visual focus
    if (selectedId && permission !== "viewer") ref.current?.focus({ preventScroll: true });
  }, [selectedId, permission]);
  return (
    <textarea
      ref={ref}
      className="tfo-input-proxy tfo-visually-hidden"
      aria-label={label ?? t("inputProxy")}
      data-testid="input-proxy"
      readOnly={permission === "viewer"}
      value=""
      onChange={(e) => {
        const value = e.target.value;
        if (value) onText(value, composing.current);
        e.target.value = "";
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        const value = (e.target as HTMLTextAreaElement).value;
        if (value) onText(value, false);
        (e.target as HTMLTextAreaElement).value = "";
      }}
      onKeyDown={(e) => {
        if (e.key === "Backspace" && !composing.current) {
          e.preventDefault();
          onBackspace?.();
        }
      }}
    />
  );
}
