/**
 * Runtime shell detection shared by desktop and mobile entry points.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useState } from "react";

export type Shell = "desktop" | "mobile";
export type ShellPreference = Shell | "auto";

/** Keep in sync with the responsive breakpoint in editor.css. */
export const MOBILE_MAX_WIDTH = 760;
/** Extra width kept before leaving mobile, avoiding shell flapping near the breakpoint. */
const MOBILE_EXIT_HYSTERESIS = 20;

type LegacyMediaQueryList = MediaQueryList & {
  addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
};

/**
 * Detect the appropriate shell for the current browser/viewport.
 *
 * Rules, in order:
 * 1. Server-less/SSR environments default to desktop.
 * 2. A narrow viewport (<= 760px) uses the mobile shell.
 * 3. Coarse pointer or no-hover input (phones/tablets/touch-first UI) is mobile.
 * 4. Any touch capability (navigator.maxTouchPoints > 0, including hybrid
 *    touch laptops) is mobile.
 */
export function detectShell(previous?: Shell): Shell {
  if (typeof window === "undefined") return "desktop";
  const exitWidth = previous === "mobile" ? MOBILE_MAX_WIDTH + MOBILE_EXIT_HYSTERESIS : MOBILE_MAX_WIDTH;
  if (window.innerWidth <= exitWidth) return "mobile";
  if (typeof window.matchMedia === "function") {
    if (window.matchMedia("(pointer: coarse)").matches) return "mobile";
    if (window.matchMedia("(hover: none)").matches) return "mobile";
  }
  if (typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0) return "mobile";
  return "desktop";
}

/** Resolve an explicit shell prop, falling back to automatic detection. */
export function resolveShell(preference: ShellPreference | undefined = "auto"): Shell {
  if (preference === "desktop" || preference === "mobile") return preference;
  return detectShell();
}

/**
 * React hook returning the active shell. Starts synchronously from detection
 * to avoid a wrong-shell first paint, then tracks viewport/orientation and
 * input-capability media queries while the preference is "auto".
 */
export function useDetectedShell(preference: ShellPreference | undefined = "auto"): Shell {
  const [shell, setShell] = useState<Shell>(() => resolveShell(preference));

  useEffect(() => {
    if (preference !== "auto") {
      const resolved = resolveShell(preference);
      setShell((previous) => (previous === resolved ? previous : resolved));
      return;
    }
    if (typeof window === "undefined") return;

    const update = () => {
      setShell((previous) => {
        const next = detectShell(previous);
        return previous === next ? previous : next;
      });
    };
    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    update();

    const cleanups: (() => void)[] = [];
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("orientationchange", scheduleUpdate);
    cleanups.push(() => {
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("orientationchange", scheduleUpdate);
      if (frame) window.cancelAnimationFrame(frame);
    });

    if (typeof window.matchMedia === "function") {
      const queries = [
        `(max-width: ${MOBILE_MAX_WIDTH}px)`,
        "(pointer: coarse)",
        "(hover: none)"
      ];
      for (const query of queries) {
        const mql = window.matchMedia(query) as LegacyMediaQueryList;
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", scheduleUpdate);
          cleanups.push(() => mql.removeEventListener("change", scheduleUpdate));
        } else {
          mql.addListener?.(scheduleUpdate);
          cleanups.push(() => mql.removeListener?.(scheduleUpdate));
        }
      }
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [preference]);

  return shell;
}
