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
/** Enter the syncing state only when a transfer takes longer than this. */
export const SYNC_STATUS_DELAY_MS = 600;
/** Hold the syncing state for at least this long once entered. */
export const SYNC_MIN_VISIBLE_MS = 700;
/** Keep "Synced" after a connection completes so quick retries do not flap. */
export const SYNC_CONNECTED_COOLDOWN_MS = 1_500;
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

export type RawSyncStatus = "idle" | "syncing" | "success" | "error";

/** Quiet connection state shown by Overview and Sync. */
export type SyncUiStatus = "connected" | "disconnected" | "syncing";

export interface SyncUiStatusInput {
  mode: "local_only" | "tailscale_only";
  status: RawSyncStatus;
  streamConnected: boolean;
  online?: boolean | null;
  lastConnectedAt: number | null;
  now: number;
}

/**
 * Connected shows "Synced", disconnected shows "Waiting...", and syncing
 * renders nothing so transient transfers never flash a full status badge.
 */
export function getSyncLabel(status: SyncUiStatus): string | null {
  switch (status) {
    case "connected":
      return "Synced";
    case "disconnected":
      return "Waiting...";
    case "syncing":
      return null;
  }
}

function inConnectedCooldown(options: SyncUiStatusInput): boolean {
  if (options.lastConnectedAt === null) return false;
  const elapsed = options.now - options.lastConnectedAt;
  return elapsed >= 0 && elapsed < SYNC_CONNECTED_COOLDOWN_MS;
}

/** Resolve the quiet UI state from the low-level sync snapshot. */
export function resolveSyncUiStatus(options: SyncUiStatusInput): SyncUiStatus {
  if (options.mode === "local_only") return "disconnected";
  if (options.status === "syncing") return "syncing";
  if (options.online === false) return "disconnected";
  const streamHealthy = options.streamConnected && options.status !== "error";
  if (streamHealthy) return "connected";
  if (inConnectedCooldown(options)) return "connected";
  return "disconnected";
}

/**
 * Time until a cooldown-held "Synced" must switch to "Waiting...".
 * Returns 0 when the state is stable or already disconnected.
 */
export function syncUiHoldRemainingMs(options: SyncUiStatusInput): number {
  if (options.mode === "local_only") return 0;
  if (options.status === "syncing" || options.online === false) return 0;
  const streamHealthy = options.streamConnected && options.status !== "error";
  if (streamHealthy) return 0;
  if (!inConnectedCooldown(options)) return 0;
  return Math.max(
    0,
    SYNC_CONNECTED_COOLDOWN_MS - Math.max(0, options.now - (options.lastConnectedAt ?? 0)),
  );
}

/** Pending changes are secondary info, shown only for an active desktop sync. */
export function shouldShowPendingChanges(mode: string, pendingCount: number): boolean {
  return mode !== "local_only" && pendingCount > 0;
}

/** The Settings gear shows an amber dot only while desktop sync is waiting. */
export function shouldShowSettingsSyncDot(mode: string, status: SyncUiStatus): boolean {
  return mode !== "local_only" && status === "disconnected";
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
