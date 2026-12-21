import { useSyncExternalStore } from "react";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_STORAGE_KEY,
  isThemePreference,
  paletteFor,
  resolveTheme,
  type ResolvedTheme,
  type ThemePalette,
  type ThemePreference,
} from "@pita/ui-tokens";

interface ThemeSnapshot {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  palette: ThemePalette;
}

const mediaQuery =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

function readStoredPreference(): ThemePreference {
  if (typeof window === "undefined") return DEFAULT_THEME_PREFERENCE;
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : DEFAULT_THEME_PREFERENCE;
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

function resolveCurrent(preference: ThemePreference): ResolvedTheme {
  return resolveTheme(preference, mediaQuery?.matches ? "dark" : "light");
}

function applyDocumentTheme(theme: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

let preference = readStoredPreference();
let resolved = resolveCurrent(preference);
let snapshot: ThemeSnapshot = {
  preference,
  resolved,
  palette: paletteFor(resolved),
};
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = { preference, resolved, palette: paletteFor(resolved) };
  for (const listener of listeners) listener();
}

applyDocumentTheme(resolved);

let initialized = false;

/** Attach system-scheme and cross-window storage listeners once. */
export function initTheme(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  const handleSystemChange = () => {
    if (preference !== "system") return;
    const next = resolveCurrent(preference);
    if (next === resolved) return;
    resolved = next;
    applyDocumentTheme(resolved);
    publish();
  };

  if (mediaQuery) {
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleSystemChange);
    } else {
      mediaQuery.addListener(handleSystemChange);
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    preference = readStoredPreference();
    resolved = resolveCurrent(preference);
    applyDocumentTheme(resolved);
    publish();
  });
}

export function setThemePreference(next: ThemePreference): void {
  if (next === preference) return;
  preference = next;
  resolved = resolveCurrent(next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable in locked-down webviews; keep the in-memory choice.
  }
  applyDocumentTheme(resolved);
  publish();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThemeSnapshot {
  return snapshot;
}

export function useTheme(): ThemeSnapshot & { setPreference: (next: ThemePreference) => void } {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...current, setPreference: setThemePreference };
}
