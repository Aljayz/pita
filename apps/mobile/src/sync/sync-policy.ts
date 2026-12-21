/**
 * Pure timing, visibility and reachability rules shared by the mobile sync
 * controller. Kept free of React Native imports so the behavior is unit
 * testable under Node.
 */

export type SyncTriggerReason =
  | "local_change"
  | "remote_change"
  | "foreground"
  | "network"
  | "pairing"
  | "heartbeat"
  | "background"
  | "manual";

/** Batch rapid local edits before pushing them to the desktop. */
export const LOCAL_CHANGE_DEBOUNCE_MS = 600;
/** Only show "Syncing changes…" when a transfer is actually still running. */
export const SYNC_STATUS_DELAY_MS = 300;
/** Stay on "Syncing changes…" long enough to avoid a quick flash. */
export const SYNC_MIN_VISIBLE_MS = 700;
/** Slow foreground safety-net check used only when real-time events are down. */
export const HEARTBEAT_INTERVAL_MS = 90_000;
/** Exponential retry delays after the desktop cannot be reached. */
export const RETRY_BASE_MS = 2_000;
export const RETRY_MAX_MS = 120_000;
/** Exponential reconnect delays for the real-time desktop event stream. */
export const WS_RECONNECT_BASE_MS = 1_000;
export const WS_RECONNECT_MAX_MS = 30_000;

export interface NetworkReachability {
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
}

export function retryBackoffMs(failures: number): number {
  if (!Number.isFinite(failures) || failures <= 0) return 0;
  const exponent = Math.min(Math.floor(failures) - 1, 30);
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent);
}

export function wsReconnectDelayMs(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt <= 0) return WS_RECONNECT_BASE_MS;
  const exponent = Math.min(Math.floor(attempt), 30);
  return Math.min(WS_RECONNECT_MAX_MS, WS_RECONNECT_BASE_MS * 2 ** exponent);
}

/**
 * Treat any active network as reachable so LAN/Tailscale sync still works
 * when the network has no internet validation.
 */
export function isNetworkOnline(state: NetworkReachability): boolean {
  if (typeof state.isConnected === "boolean") return state.isConnected;
  if (typeof state.isInternetReachable === "boolean") return state.isInternetReachable;
  return true;
}

export function desktopEventsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/^https:\/\//i.test(trimmed)) {
    return `${trimmed.replace(/^https:\/\//i, "wss://")}/api/v1/sync/events`;
  }
  if (/^http:\/\//i.test(trimmed)) {
    return `${trimmed.replace(/^http:\/\//i, "ws://")}/api/v1/sync/events`;
  }
  throw new RangeError("Desktop sync URL must start with http:// or https://");
}

export function isChangesAvailableMessage(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return false;
    return (parsed as Record<string, unknown>).type === "changes_available";
  } catch {
    return false;
  }
}

/**
 * Background checks stay silent unless there are local outbox changes, the
 * desktop reported incoming changes, or the user tapped Sync now.
 */
export function shouldShowSyncing(options: {
  manual: boolean;
  pendingCount: number;
  remoteChangesAvailable?: boolean;
}): boolean {
  return (
    options.manual ||
    options.pendingCount > 0 ||
    options.remoteChangesAvailable === true
  );
}

export function hasSyncActivity(options: {
  insertedRemoteChanges: number;
  pushedChanges: number;
  uploadedMedia: number;
}): boolean {
  return (
    options.insertedRemoteChanges > 0 ||
    options.pushedChanges > 0 ||
    options.uploadedMedia > 0
  );
}

/**
 * Keep the previous "Synced just now" timestamp on empty background checks.
 * Stamp it only when data actually moved, on a manual sync, or on the first
 * successful connection.
 */
export function shouldStampLastSynced(options: {
  manual: boolean;
  lastSyncedAt: number | null;
  hasActivity: boolean;
}): boolean {
  return options.manual || options.hasActivity || options.lastSyncedAt === null;
}

export function remainingVisibleMs(
  shownAt: number,
  now: number,
  minVisibleMs: number = SYNC_MIN_VISIBLE_MS,
): number {
  return Math.max(0, minVisibleMs - Math.max(0, now - shownAt));
}
