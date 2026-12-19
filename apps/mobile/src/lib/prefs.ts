import { createMMKV } from "react-native-mmkv";
import type { SyncMode } from "@pita/sync-core";
import {
  DEFAULT_THEME_PREFERENCE,
  isThemePreference,
  type ThemePreference,
} from "@pita/ui-tokens";

/**
 * Non-secret preferences (sync mode toggles, UI settings). Never store keys,
 * tokens or personal financial data here.
 */
export const prefs = createMMKV({
  id: "pita-prefs",
  compareBeforeSet: true,
});

const SYNC_MODE_KEY = "sync.mode";
const DEFAULT_SYNC_MODE: SyncMode = "local_only";

const SYNC_MODES: readonly SyncMode[] = ["local_only", "tailscale_only", "tailscale_plus_cloud"];

export function getSyncMode(): SyncMode {
  const stored = prefs.getString(SYNC_MODE_KEY);
  return stored && (SYNC_MODES as readonly string[]).includes(stored)
    ? (stored as SyncMode)
    : DEFAULT_SYNC_MODE;
}

export function setSyncMode(mode: SyncMode): void {
  prefs.set(SYNC_MODE_KEY, mode);
}

const WIFI_ONLY_UPLOADS_KEY = "sync.wifi_only_uploads";

export function getWifiOnlyUploads(): boolean {
  return prefs.getBoolean(WIFI_ONLY_UPLOADS_KEY) ?? true;
}

export function setWifiOnlyUploads(enabled: boolean): void {
  prefs.set(WIFI_ONLY_UPLOADS_KEY, enabled);
}

const DESKTOP_SYNC_URL_KEY = "sync.desktop_url";

export function getDesktopSyncUrl(): string {
  return prefs.getString(DESKTOP_SYNC_URL_KEY) ?? "";
}

export function setDesktopSyncUrl(url: string): void {
  prefs.set(DESKTOP_SYNC_URL_KEY, url.trim().replace(/\/+$/, ""));
}

const THEME_PREFERENCE_KEY = "ui.theme";

export function getThemePreference(): ThemePreference {
  const stored = prefs.getString(THEME_PREFERENCE_KEY);
  return isThemePreference(stored) ? stored : DEFAULT_THEME_PREFERENCE;
}

export function setThemePreference(preference: ThemePreference): void {
  prefs.set(THEME_PREFERENCE_KEY, preference);
}
