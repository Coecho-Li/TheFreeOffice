/**
 * Internal focus-management helpers for modal surfaces. Not exported from the
 * package entry point; only used by editor UI components.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type RefLike<T> = { readonly current: T | null };

/** Active traps in open order; only the most recently opened trap handles keys. */
const trapStack: symbol[] = [];

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function getFocusable(root: HTMLElement | null): HTMLElement[] {
  if (!root || typeof window === "undefined") return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("hidden")) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

/**
 * Keeps keyboard focus inside an open modal/menu/sidebar, closes on Escape, and
 * returns focus to the element that triggered it. Focus capture happens in an
 * effect, so triggers must not use `autoFocus` (the hook focuses `initialFocus`
 * or the first focusable descendant instead).
 */
export function useFocusTrap(
  open: boolean,
  containerRef: RefLike<HTMLElement>,
  options: {
    initialFocus?: RefLike<HTMLElement>;
    onEscape?: () => void;
  } = {}
) {
  const restoreRef = useRef<HTMLElement | null>(null);
  const tokenRef = useRef<symbol>(Symbol("focus-trap"));
  const onEscapeRef = useRef(options.onEscape);
  onEscapeRef.current = options.onEscape;

  useEffect(() => {
    if (!open) return;
    const token = tokenRef.current;
    trapStack.push(token);
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const root = containerRef.current;
    const preferred = options.initialFocus?.current;
    const target = preferred && !preferred.hasAttribute("disabled") ? preferred : getFocusable(root)[0] ?? root;
    let cancelled = false;
    const focusFrame = requestAnimationFrame(() => {
      if (!cancelled) target?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (trapStack[trapStack.length - 1] !== token) return;
      if (e.key === "Escape") {
        if (onEscapeRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }

      const container = containerRef.current;
      if (!container) return;
      const active = document.activeElement;
      const focusInside = Boolean(active && (active === container || container.contains(active)));

      if (e.key !== "Tab") return;
      const items = getFocusable(container);
      if (items.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey) {
        if (!focusInside || active === first || active === container) {
          e.preventDefault();
          last.focus();
        }
      } else if (!focusInside || active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelled = true;
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", onKeyDown, true);
      const stackIndex = trapStack.indexOf(token);
      if (stackIndex >= 0) trapStack.splice(stackIndex, 1);
      const restoreTarget = restoreRef.current;
      restoreRef.current = null;
      if (restoreTarget && restoreTarget.isConnected) {
        requestAnimationFrame(() => {
          if (restoreTarget.isConnected) restoreTarget.focus();
        });
      }
    };
    // containerRef is stable; options are read through onEscapeRef and at open time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, containerRef]);
}
