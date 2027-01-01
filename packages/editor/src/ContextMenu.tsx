/**
 * Document context menu: clean-room, accessible popup used by mouse
 * right-click and touch long-press on the document surface.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  shortcut?: string;
  separatorBefore?: boolean;
  danger?: boolean;
}

export interface ContextMenuCloseOptions {
  restoreFocus?: boolean;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  label: string;
  onClose: (options?: ContextMenuCloseOptions) => void;
}

const VIEWPORT_MARGIN = 8;

export function ContextMenu({ x, y, items, label, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState(() => ({ left: x, top: y, ready: false }));

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    let left = x;
    if (left + rect.width > viewportWidth - VIEWPORT_MARGIN) left = x - rect.width;
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;
    if (left + rect.width > viewportWidth - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, viewportWidth - VIEWPORT_MARGIN - rect.width);
    }

    let top = y;
    if (top + rect.height > viewportHeight - VIEWPORT_MARGIN) top = y - rect.height;
    if (top < VIEWPORT_MARGIN) top = VIEWPORT_MARGIN;
    if (top + rect.height > viewportHeight - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - rect.height);
    }

    setPosition({ left, top, ready: true });
  }, [x, y, items.length]);

  useLayoutEffect(() => {
    if (!position.ready) return;
    const menu = menuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    (first ?? menu).focus({ preventScroll: true });
  }, [position.ready]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      onCloseRef.current({ restoreFocus: false });
    };
    const handleScroll = (event: Event) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      onCloseRef.current({ restoreFocus: false });
    };
    const handleResize = () => onCloseRef.current({ restoreFocus: false });
    const handleBlur = () => onCloseRef.current({ restoreFocus: false });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current({ restoreFocus: true });
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, []);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current({ restoreFocus: true });
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      onCloseRef.current({ restoreFocus: true });
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const menu = menuRef.current;
    if (!menu) return;
    const enabled = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    if (enabled.length === 0) return;
    event.preventDefault();
    const activeIndex = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? enabled.length - 1
          : event.key === "ArrowDown"
            ? (activeIndex + 1 + enabled.length) % enabled.length
            : (activeIndex - 1 + enabled.length) % enabled.length;
    enabled[nextIndex]?.focus();
  };

  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: position.left, top: position.top, visibility: position.ready ? "visible" : "hidden" }}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.separatorBefore && <div className="context-menu-divider" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className={`context-menu-item${item.danger ? " danger-text" : ""}`}
            disabled={item.disabled}
            aria-disabled={item.disabled ? "true" : undefined}
            onClick={() => {
              if (item.disabled) return;
              onCloseRef.current({ restoreFocus: true });
              item.onSelect();
            }}
          >
            <span className="context-menu-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="context-menu-label">{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
