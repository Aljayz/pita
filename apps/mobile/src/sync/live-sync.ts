import { AppState } from "react-native";
import * as Network from "expo-network";
import type { SyncMode } from "@pita/sync-core";
import { isValidPairingSecret } from "@pita/validation";
import { onLocalOutboxWrite } from "../db/mutations";
import { getPitaDatabase } from "../db/startup";
import { getOrCreateDeviceId } from "../lib/device-id";
import { getDesktopSyncUrl, getSyncMode } from "../lib/prefs";
import { getPairingSecret } from "../lib/secure-store";
import { connectDesktopEvents, type DesktopEventsHandle } from "./desktop-events";
import { syncReceiptMediaToTransfer } from "./media-sync";
import { createDesktopP2PClient, desktopPeerKey } from "./p2p-client";
import { createMobileSyncEngine } from "./sync-engine";
import {
  HEARTBEAT_INTERVAL_MS,
  LOCAL_CHANGE_DEBOUNCE_MS,
  SYNC_MIN_VISIBLE_MS,
  SYNC_STATUS_DELAY_MS,
  hasSyncActivity,
  isNetworkOnline,
  remainingVisibleMs,
  resolveSyncUiStatus,
  retryBackoffMs,
  shouldShowSyncing,
  shouldStampLastSynced,
  syncUiHoldRemainingMs,
  type SyncTriggerReason,
  type SyncUiStatus,
} from "./sync-policy";

/**
 * Foreground live sync controller. Pulls and pushes HLC deltas over desktop
 * P2P, uploads receipt blobs from the local CAS before metadata rows are
 * pushed, and keeps small status state that mobile screens can subscribe to.
 *
 * Triggers:
 * - local outbox commits (debounced batch push)
 * - desktop WebSocket "changes_available" events (immediate pull)
 * - foreground resume, network restore, pairing changes and manual Sync now
 * - a slow fallback heartbeat only while active and the stream is unhealthy
 */

export interface DesktopSyncSummary {
  peerKey: string;
  baseUrl: string;
  pullReceived: number;
  pullInsertedChanges: number;
  pullNewRows: number;
  conflictsResolved: number;
  pushedChanges: number;
  mediaUploaded: number;
  mediaAlreadyPresent: number;
  mediaErrors: string[];
  elapsedMs: number;
}

export interface LiveSyncResult {
  desktop: DesktopSyncSummary;
  elapsedMs: number;
  mediaUploaded: number;
  conflictsResolved: number;
  /** True when desktop was not configured or could not be reached. */
  desktopSkipped?: boolean;
}

export type LiveSyncStatus = "idle" | "syncing" | "success" | "error";

export interface LiveSyncSnapshot {
  status: LiveSyncStatus;
  mode: SyncMode;
  startedAt: number | null;
  lastSyncedAt: number | null;
  lastResult: LiveSyncResult | null;
  lastError: string | null;
  /** True while the authenticated desktop change stream is connected. */
  streamConnected: boolean;
  /** Quiet UI connection state derived from the stream and recent syncs. */
  uiStatus: SyncUiStatus;
  /** Local outbox changes newer than the desktop push cursor. */
  pendingCount: number;
}

let snapshot: LiveSyncSnapshot = {
  status: "idle",
  mode: "local_only",
  startedAt: null,
  lastSyncedAt: null,
  lastResult: null,
  lastError: null,
  streamConnected: false,
  uiStatus: "disconnected",
  pendingCount: 0,
};

const listeners = new Set<() => void>();

function updateSnapshot(patch: Partial<LiveSyncSnapshot>): void {
  const next = { ...snapshot, ...patch };
  const keys = Object.keys(patch) as Array<keyof LiveSyncSnapshot>;
  if (keys.every((key) => next[key] === snapshot[key])) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export function getLiveSyncSnapshot(): LiveSyncSnapshot {
  return snapshot;
}

export function subscribeLiveSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface RunLiveSyncOptions {
  mode?: SyncMode;
  desktopUrl?: string;
  pairingSecret?: string;
  /** Manual sync throws configuration errors; background sync skips silently. */
  manual?: boolean;
  reason?: SyncTriggerReason;
  /** The desktop announced new changes, so a visible transfer is expected. */
  remoteChangesAvailable?: boolean;
}

export interface TriggerLiveSyncOptions {
  reason?: SyncTriggerReason;
  remoteChangesAvailable?: boolean;
  /** Local-change triggers debounce unless immediate is requested. */
  immediate?: boolean;
}

let activeRun: Promise<LiveSyncResult | null> | null = null;
let consecutiveFailures = 0;
let nextAttemptAt = 0;
let foreground = AppState.currentState === "active";
let online: boolean | null = null;
let eventsConnected = false;
let realtimeGeneration = 0;
let realtimeHandle: DesktopEventsHandle | null = null;
let realtimeKey: string | null = null;
let localChangeTimer: ReturnType<typeof setTimeout> | null = null;
let loopCleanup: (() => void) | null = null;
let lastConnectedAt: number | null = null;
let uiStatusTimer: ReturnType<typeof setTimeout> | null = null;

function emptyDesktopSummary(baseUrl = ""): DesktopSyncSummary {
  return {
    peerKey: "desktop",
    baseUrl,
    pullReceived: 0,
    pullInsertedChanges: 0,
    pullNewRows: 0,
    conflictsResolved: 0,
    pushedChanges: 0,
    mediaUploaded: 0,
    mediaAlreadyPresent: 0,
    mediaErrors: [],
    elapsedMs: 0,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetBackoff(): void {
  consecutiveFailures = 0;
  nextAttemptAt = 0;
}

function setStreamConnected(connected: boolean): void {
  if (eventsConnected === connected) return;
  eventsConnected = connected;
  if (connected) lastConnectedAt = Date.now();
  updateSnapshot({ streamConnected: connected });
  refreshSyncUiStatus();
}

function closeRealtimeConnection(): void {
  realtimeGeneration += 1;
  const handle = realtimeHandle;
  realtimeHandle = null;
  realtimeKey = null;
  if (handle) handle.close();
  setStreamConnected(false);
}

async function refreshRealtimeConnection(force = false): Promise<void> {
  const generation = ++realtimeGeneration;
  const mode = getSyncMode();
  const url = getDesktopSyncUrl().trim().replace(/\/+$/, "");
  if (!foreground || online === false || mode === "local_only" || !url) {
    closeRealtimeConnection();
    return;
  }

  let secret = "";
  try {
    secret = (await getPairingSecret()) ?? "";
  } catch {
    secret = "";
  }
  if (generation !== realtimeGeneration) return;
  if (!isValidPairingSecret(secret)) {
    closeRealtimeConnection();
    return;
  }

  let deviceId = "";
  try {
    deviceId = await getOrCreateDeviceId();
  } catch {
    return;
  }
  if (generation !== realtimeGeneration) return;

  const key = `${url}|${deviceId}|${secret}`;
  if (!force && realtimeHandle && realtimeKey === key) return;

  const previous = realtimeHandle;
  realtimeHandle = null;
  realtimeKey = null;
  if (previous) previous.close();

  realtimeKey = key;
  realtimeHandle = connectDesktopEvents({
    baseUrl: url,
    deviceId,
    pairingSecret: secret,
    onChangesAvailable: () => {
      resetBackoff();
      triggerLiveSync({
        reason: "remote_change",
        remoteChangesAvailable: true,
        immediate: true,
      });
    },
    onConnected: () => {
      resetBackoff();
      setStreamConnected(true);
      // Catch up on changes missed while the stream was disconnected.
      triggerLiveSync({ reason: "heartbeat", immediate: true });
    },
    onDisconnected: () => {
      setStreamConnected(false);
    },
  });
}

/**
 * Count local outbox changes that are still newer than the peer's push
 * cursor. Used to keep empty background checks silent.
 */
function countPendingOutbox(peerKey: string): number {
  try {
    const database = getPitaDatabase();
    const cursor = database.getFirstSync<{ last_pushed_hlc: string | null }>(
      "SELECT last_pushed_hlc FROM sync_cursors WHERE peer_key = ?",
      [peerKey],
    );
    const row = database.getFirstSync<{ count: number }>(
      "SELECT COUNT(*) AS count FROM hlc_changes WHERE applied_locally = 1 AND hlc > ?",
      [cursor?.last_pushed_hlc ?? ""],
    );
    return Number(row?.count ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Refresh the local outbox count shown as secondary sync info. Counts only
 * local changes newer than the desktop push cursor, so the pill disappears
 * when the phone is caught up.
 */
export function refreshPendingCount(baseUrl?: string): void {
  if (getSyncMode() === "local_only") {
    updateSnapshot({ pendingCount: 0 });
    return;
  }
  const url = (baseUrl ?? getDesktopSyncUrl()).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(url)) {
    updateSnapshot({ pendingCount: 0 });
    return;
  }
  updateSnapshot({ pendingCount: countPendingOutbox(desktopPeerKey(url)) });
}

function currentSyncUiInput() {
  return {
    mode: snapshot.mode,
    status: snapshot.status,
    streamConnected: snapshot.streamConnected,
    online,
    lastConnectedAt,
    now: Date.now(),
  } as const;
}

/**
 * Recompute the quiet UI state and schedule the cooldown expiry that moves
 * "Synced" to "Waiting..." after the desktop stops answering.
 */
function refreshSyncUiStatus(): void {
  const input = currentSyncUiInput();
  const next = resolveSyncUiStatus(input);
  if (snapshot.uiStatus !== next) updateSnapshot({ uiStatus: next });
  if (uiStatusTimer) {
    clearTimeout(uiStatusTimer);
    uiStatusTimer = null;
  }
  const holdMs = syncUiHoldRemainingMs(input);
  if (holdMs > 0) {
    uiStatusTimer = setTimeout(() => {
      uiStatusTimer = null;
      refreshSyncUiStatus();
    }, holdMs);
  }
}

async function executeLiveSync(
  options: RunLiveSyncOptions,
): Promise<LiveSyncResult | null> {
  const mode = options.mode ?? getSyncMode();
  if (mode === "local_only") {
    closeRealtimeConnection();
    updateSnapshot({ mode, status: "idle", startedAt: null, lastError: null, pendingCount: 0 });
    refreshSyncUiStatus();
    if (options.manual) {
      throw new Error("Sync is off. Choose Desktop sync to turn it on.");
    }
    return null;
  }
  if (snapshot.mode !== mode) {
    updateSnapshot({ mode });
    refreshSyncUiStatus();
  }

  const desktopUrl = (options.desktopUrl ?? getDesktopSyncUrl()).trim().replace(/\/+$/, "");
  const pairingSecret = options.pairingSecret ?? (await getPairingSecret()) ?? "";
  const hasDesktopConfig = Boolean(desktopUrl) && isValidPairingSecret(pairingSecret);

  if (!hasDesktopConfig) {
    if (options.manual) throw new Error("Enter the desktop address and pairing code before syncing.");
    return null;
  }

  const manual = options.manual === true || options.reason === "manual";
  const reason = options.reason ?? (manual ? "manual" : "heartbeat");
  if (reason !== "background") void refreshRealtimeConnection();
  if (!manual) {
    if (reason !== "background" && AppState.currentState !== "active") return null;
    if (reason !== "background" && online === false) return null;
    if (Date.now() < nextAttemptAt) return null;
  }

  const startedAt = Date.now();
  const database = getPitaDatabase();
  const deviceId = await getOrCreateDeviceId();
  const engine = createMobileSyncEngine({ database, deviceId });
  const client = createDesktopP2PClient({
    baseUrl: desktopUrl,
    localDeviceId: deviceId,
    pairingSecret,
  });

  const pendingCount = countPendingOutbox(client.peerKey);
  const allowVisible =
    reason !== "background" &&
    shouldShowSyncing({
      manual,
      pendingCount,
      remoteChangesAvailable: options.remoteChangesAvailable,
    });

  let shownAt: number | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  if (allowVisible) {
    showTimer = setTimeout(() => {
      showTimer = null;
      shownAt = Date.now();
      updateSnapshot({ status: "syncing", startedAt, lastError: null });
      refreshSyncUiStatus();
    }, SYNC_STATUS_DELAY_MS);
  }

  const finishVisibleDelay = async (): Promise<void> => {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    if (shownAt !== null) {
      const wait = remainingVisibleMs(shownAt, Date.now(), SYNC_MIN_VISIBLE_MS);
      if (wait > 0) await delay(wait);
    }
  };

  try {
    const pull = await engine.pullFromPeer(client.peerKey, client);
    const media = await syncReceiptMediaToTransfer(client, `desktop:${client.baseUrl}`);
    const push = await engine.pushToPeer(client.peerKey, client);
    const pendingAfter = countPendingOutbox(client.peerKey);
    const desktop: DesktopSyncSummary = {
      peerKey: client.peerKey,
      baseUrl: client.baseUrl,
      pullReceived: pull.received,
      pullInsertedChanges: pull.insertedChanges,
      pullNewRows: pull.newRows,
      conflictsResolved: pull.skippedOlder,
      pushedChanges: push.pushedChanges,
      mediaUploaded: media.uploaded,
      mediaAlreadyPresent: media.alreadyPresent,
      mediaErrors: media.errors,
      elapsedMs: Date.now() - startedAt,
    };

    const result: LiveSyncResult = {
      desktop,
      elapsedMs: Date.now() - startedAt,
      mediaUploaded: desktop.mediaUploaded,
      conflictsResolved: desktop.conflictsResolved,
      desktopSkipped: false,
    };

    const hasActivity = hasSyncActivity({
      insertedRemoteChanges: pull.insertedChanges,
      pushedChanges: push.pushedChanges,
      uploadedMedia: media.uploaded,
    });
    const stamp = shouldStampLastSynced({
      manual,
      lastSyncedAt: snapshot.lastSyncedAt,
      hasActivity,
    });
    const completedAt = Date.now();
    const resultChanged = hasActivity || manual || snapshot.lastResult === null;

    await finishVisibleDelay();
    resetBackoff();
    lastConnectedAt = completedAt;
    updateSnapshot({
      status: "success",
      startedAt: null,
      lastSyncedAt: stamp ? completedAt : snapshot.lastSyncedAt,
      lastResult: resultChanged ? result : snapshot.lastResult,
      lastError: "",
      pendingCount: pendingAfter,
    });
    refreshSyncUiStatus();
    return result;
  } catch (error) {
    consecutiveFailures += 1;
    nextAttemptAt = Date.now() + retryBackoffMs(consecutiveFailures);
    await finishVisibleDelay();
    updateSnapshot({
      status: "error",
      startedAt: null,
      lastError: errorMessage(error),
      pendingCount: countPendingOutbox(client.peerKey),
    });
    refreshSyncUiStatus();
    throw error;
  }
}

/**
 * Run one pull → media upload → push cycle. Concurrent background triggers
 * share the current cycle. A manual sync waits for that cycle and then runs.
 */
export function runLiveP2PSync(
  options: RunLiveSyncOptions = {},
): Promise<LiveSyncResult | null> {
  if (activeRun) {
    if (!options.manual) return activeRun;
    return activeRun
      .catch(() => null)
      .then(() => runLiveP2PSync({ ...options, manual: true }));
  }
  const run = executeLiveSync(options);
  activeRun = run;
  const clear = () => {
    if (activeRun === run) activeRun = null;
  };
  run.then(clear, clear);
  return run;
}

function scheduleLocalChangeSync(): void {
  if (localChangeTimer) clearTimeout(localChangeTimer);
  localChangeTimer = setTimeout(() => {
    localChangeTimer = null;
    void runLiveP2PSync({ reason: "local_change" }).catch(() => {
      // Background errors are kept in the snapshot; manual sync surfaces them.
    });
  }, LOCAL_CHANGE_DEBOUNCE_MS);
}

/**
 * Fire-and-forget trigger used after local writes and lifecycle events.
 * Local changes are debounced to batch rapid edits; remote, pairing and
 * lifecycle triggers run immediately.
 */
export function triggerLiveSync(options: TriggerLiveSyncOptions = {}): void {
  const reason = options.reason ?? "local_change";
  if (reason === "local_change" && options.immediate !== true) {
    scheduleLocalChangeSync();
    return;
  }
  if (reason === "pairing") {
    refreshPendingCount();
    void refreshRealtimeConnection(true);
  }
  void runLiveP2PSync({
    reason,
    remoteChangesAvailable: options.remoteChangesAvailable,
  }).catch(() => {
    // Background errors are kept in the snapshot; manual sync surfaces them.
  });
}

/**
 * Start the foreground event-driven sync controller. Listens for desktop
 * change notifications, app resume, network restore and local outbox commits.
 * Falls back to a slow heartbeat only while active and the stream is down.
 */
export function startLiveSyncLoop(
  heartbeatMs: number = HEARTBEAT_INTERVAL_MS,
): () => void {
  if (loopCleanup) return loopCleanup;

  let stopped = false;
  foreground = AppState.currentState === "active";
  online = null;
  const initialMode = getSyncMode();
  if (snapshot.mode !== initialMode) updateSnapshot({ mode: initialMode });
  refreshPendingCount();
  refreshSyncUiStatus();

  const handleNetwork = (state: Network.NetworkState): void => {
    if (stopped) return;
    const nowOnline = isNetworkOnline(state);
    const wasOffline = online === false;
    online = nowOnline;
    if (!nowOnline) {
      closeRealtimeConnection();
      refreshSyncUiStatus();
      return;
    }
    refreshSyncUiStatus();
    if (wasOffline) {
      resetBackoff();
      if (foreground) {
        void refreshRealtimeConnection();
        triggerLiveSync({ reason: "network", immediate: true });
      }
    }
  };

  const appStateSubscription = AppState.addEventListener("change", (nextState) => {
    if (stopped) return;
    const isActive = nextState === "active";
    if (isActive === foreground) return;
    foreground = isActive;
    if (isActive) {
      resetBackoff();
      void refreshRealtimeConnection();
      triggerLiveSync({ reason: "foreground", immediate: true });
    } else {
      closeRealtimeConnection();
    }
  });

  let networkSubscription: { remove(): void } | null = null;
  try {
    networkSubscription = Network.addNetworkStateListener(handleNetwork);
  } catch {
    networkSubscription = null;
  }
  void Network.getNetworkStateAsync().then(handleNetwork).catch(() => {});

  const timer = setInterval(() => {
    if (stopped || !foreground) return;
    if (online === false) return;
    if (eventsConnected) return;
    triggerLiveSync({ reason: "heartbeat", immediate: true });
  }, heartbeatMs);

  if (foreground) {
    void refreshRealtimeConnection();
    triggerLiveSync({ reason: "foreground", immediate: true });
  }

  const cleanup = () => {
    stopped = true;
    clearInterval(timer);
    appStateSubscription.remove();
    networkSubscription?.remove();
    if (localChangeTimer) {
      clearTimeout(localChangeTimer);
      localChangeTimer = null;
    }
    lastConnectedAt = null;
    closeRealtimeConnection();
    if (uiStatusTimer) {
      clearTimeout(uiStatusTimer);
      uiStatusTimer = null;
    }
    if (loopCleanup === cleanup) loopCleanup = null;
  };
  loopCleanup = cleanup;
  return cleanup;
}

// Any local outbox commit (transaction, account, budget, bill, transfer or
// receipt metadata) schedules a debounced push.
onLocalOutboxWrite(() => {
  refreshPendingCount();
  triggerLiveSync({ reason: "local_change" });
});
