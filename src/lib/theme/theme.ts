import { useCallback, useEffect, useSyncExternalStore } from "react";

export const THEME_STORAGE_KEY = "shelf.theme";
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export interface ThemeState {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
}

export function parseThemePreference(value: string | null | undefined): ThemePreference {
  if (value === "light" || value === "dark" || value === "system") {
    return value;
  }
  return "system";
}

export function readThemePreference(): ThemePreference {
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Theme still applies for this visit when storage is unavailable.
  }
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  try {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function resolveTheme(
  preference: ThemePreference,
  systemTheme: ResolvedTheme = getSystemTheme(),
): ResolvedTheme {
  return preference === "system" ? systemTheme : preference;
}

export function applyTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
}

const listeners = new Set<() => void>();
let currentState: ThemeState | null = null;
let teardownSystemListeners: (() => void) | null = null;
let boundMediaQuery: MediaQueryList | null = null;

function computeState(
  preference: ThemePreference = readThemePreference(),
  systemTheme: ResolvedTheme = getSystemTheme(),
): ThemeState {
  return {
    preference,
    resolvedTheme: resolveTheme(preference, systemTheme),
  };
}

function getSnapshot(): ThemeState {
  if (!currentState) {
    currentState = computeState();
  }
  return currentState;
}

const SERVER_SNAPSHOT: ThemeState = {
  preference: "system",
  resolvedTheme: "light",
};

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(next: ThemeState): void {
  const prev = currentState;
  currentState = next;
  applyTheme(next.resolvedTheme);
  if (!prev || prev.preference !== next.preference || prev.resolvedTheme !== next.resolvedTheme) {
    notify();
  }
}

function ensureSystemListeners(): void {
  if (typeof window === "undefined") return;
  const media = typeof window.matchMedia === "function" ? window.matchMedia(DARK_MEDIA_QUERY) : null;
  if (teardownSystemListeners && boundMediaQuery === media) return;
  if (teardownSystemListeners) {
    teardownSystemListeners();
    teardownSystemListeners = null;
  }
  boundMediaQuery = media;

  const handleMediaChange = (event?: MediaQueryListEvent) => {
    const preference = currentState?.preference ?? readThemePreference();
    const systemTheme: ResolvedTheme = event ? (event.matches ? "dark" : "light") : getSystemTheme();
    commitState({
      preference,
      resolvedTheme: resolveTheme(preference, systemTheme),
    });
  };

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    commitState(computeState(readThemePreference(), getSystemTheme()));
  };

  media?.addEventListener?.("change", handleMediaChange);
  window.addEventListener("storage", handleStorage);

  teardownSystemListeners = () => {
    media?.removeEventListener?.("change", handleMediaChange);
    window.removeEventListener("storage", handleStorage);
  };
}

function cleanupSystemListeners(): void {
  if (listeners.size > 0) return;
  teardownSystemListeners?.();
  teardownSystemListeners = null;
  boundMediaQuery = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureSystemListeners();
  return () => {
    listeners.delete(listener);
    cleanupSystemListeners();
  };
}

export function setThemePreference(preference: ThemePreference): void {
  const normalized = parseThemePreference(preference);
  writeThemePreference(normalized);
  commitState(computeState(normalized, getSystemTheme()));
}

export function syncTheme(): ThemeState {
  const next = computeState(readThemePreference(), getSystemTheme());
  commitState(next);
  return next;
}

/**
 * Reset internal cached state (primarily for unit tests).
 */
export function resetThemeState(): void {
  teardownSystemListeners?.();
  teardownSystemListeners = null;
  boundMediaQuery = null;
  currentState = null;
}

export function useTheme() {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => SERVER_SNAPSHOT);

  useEffect(() => {
    ensureSystemListeners();
    const next = computeState(readThemePreference(), getSystemTheme());
    commitState(next);
  }, []);

  const setPreference = useCallback((preference: ThemePreference) => {
    setThemePreference(preference);
  }, []);

  return {
    preference: state.preference,
    resolvedTheme: state.resolvedTheme,
    setPreference,
  };
}
