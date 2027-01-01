/**
 * Runtime shell detection shared by desktop and mobile entry points.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useState } from "react";

export type Shell = "desktop" | "mobile";
export type ShellPreference = Shell | "auto";

/** Keep in sync with the responsive breakpoint in editor.css. */
export const MOBILE_MAX_WIDTH = 760;

const LEGACY_MOBILE_PATH = /^\/m(?:\/|$)/;

type LegacyMediaQueryList = MediaQueryList & {
  addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
};

function isLegacyMobilePath(pathname: string): boolean {
  return LEGACY_MOBILE_PATH.test(pathname);
}

/**
 * Detect the appropriate shell for the current browser/viewport.
 *
 * Rules, in order:
 * 1. Server-less/SSR environments default to desktop.
 * 2. The legacy `/m` and `/m/...` paths always request the mobile shell.
 * 3. A narrow viewport (<= 760px) uses the mobile shell.
 * 4. Coarse pointer or no-hover input (phones/tablets/touch-first UI) is mobile.
 * 5. Any touch capability (navigator.maxTouchPoints > 0, including hybrid
 *    touch laptops) is mobile.
 */
export function detectShell(): Shell {
  if (typeof window === "undefined") return "desktop";
  if (isLegacyMobilePath(window.location.pathname)) return "mobile";
  if (window.innerWidth <= MOBILE_MAX_WIDTH) return "mobile";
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
    const resolved = resolveShell(preference);
    setShell((previous) => (previous === resolved ? previous : resolved));
    if (preference !== "auto") return;
    if (typeof window === "undefined") return;

    const update = () => {
      const next = detectShell();
      setShell((previous) => (previous === next ? previous : next));
    };

    const cleanups: (() => void)[] = [];
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    cleanups.push(() => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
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
          mql.addEventListener("change", update);
          cleanups.push(() => mql.removeEventListener("change", update));
        } else {
          mql.addListener?.(update);
          cleanups.push(() => mql.removeListener?.(update));
        }
      }
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [preference]);

  return shell;
}
