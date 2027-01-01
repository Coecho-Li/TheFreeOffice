/**
 * Shared editor utilities and React hooks.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useMemo, useState } from "react";
import { createI18n, detectLocale, isLocale, localeDir, type Locale, type ViewApiClient, type ViewState } from "@tfo/core";

const LOCALE_KEY = "tfo-locale";

function initialLocale(initial?: Locale): Locale {
  if (initial) return initial;
  if (typeof localStorage !== "undefined") {
    try {
      const saved = localStorage.getItem(LOCALE_KEY);
      if (isLocale(saved)) return saved;
    } catch {
      /* ignore storage restrictions */
    }
  }
  return detectLocale();
}

export function useT(initial?: Locale) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale(initial));
  const setLocale = (next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(LOCALE_KEY, next);
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDir(locale);
  }, [locale]);
  const intl = useMemo(() => createI18n(locale), [locale]);
  const t = (key: string, values?: Record<string, string | number>) => {
    try {
      return intl.formatMessage({ id: key, defaultMessage: key }, values);
    } catch {
      return key;
    }
  };
  return { t, locale, setLocale };
}

export type ThemeMode = "system" | "light" | "dark";

export function useTheme(): { theme: ThemeMode; setTheme: (t: ThemeMode) => void } {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    if (typeof localStorage === "undefined") return "system";
    return (localStorage.getItem("tfo-theme") as ThemeMode | null) ?? "system";
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("tfo-theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  return { theme, setTheme: setThemeState };
}

export function useViewConnection(
  client: ViewApiClient,
  connect: () => Promise<void>,
  onSnapshot: (data: import("@tfo/core").DocData, rev: number) => void
) {
  const [state, setState] = useState<string>("connecting");
  const [permission, setPermission] = useState<string>("viewer");
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const offState = client.on("state", (s: ViewState) => setState(s));
    const offAttached = client.on("attached", (info) => {
      setPermission(info.permission);
      setRev(info.rev);
      onSnapshot(info.snapshot.data, info.rev);
    });
    const offCommitted = client.on("committed", (ev) => {
      setRev(ev.rev);
      // Our own view's optimistic changes are already applied; sync only for
      // commits originating from other views/users.
      if (!ev.view_id || ev.view_id !== client.viewId) {
        client
          .sync()
          .then((snap) => onSnapshot(snap.data, snap.rev))
          .catch(() => undefined);
      }
    });
    const offSync = client.on("message", (msg) => {
      if (msg.type === "resync_required") {
        client
          .sync()
          .then((snap) => onSnapshot(snap.data, snap.rev))
          .catch(() => undefined);
      } else if (msg.type === "permission.changed") {
        setPermission(client.permission);
      }
    });
    connect().catch((err) => {
      console.error("connect failed", err);
      // Keep the real client state: automatic reconnect may already be scheduled.
      setState(client.state);
    });
    return () => {
      offState();
      offAttached();
      offCommitted();
      offSync();
      client.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);
  return { state, permission, setPermission, rev };
}

/** Simple second-resolution countdown used for resend and login-backoff controls. */
export function useCountdown(): [number, (seconds: number) => void] {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((current) => Math.max(0, current - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);
  return [seconds, setSeconds];
}
