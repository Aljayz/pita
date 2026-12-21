import { AppState } from "react-native";
import * as Network from "expo-network";
import type { SyncMode } from "@pita/sync-core";
import { isValidPairingSecret } from "@pita/validation";
import { getPitaDatabase } from "../db/startup";
import { getOrCreateDeviceId } from "../lib/device-id";
import { getDesktopSyncUrl, getSyncMode, getWifiOnlyUploads } from "../lib/prefs";
import {
  getPairingSecret,
  loadCloudE2eeKeyHex,
  loadSupabaseCredentials,
} from "../lib/secure-store";
import { getValidSupabaseAccessToken } from "../lib/supabase";
import { createMobileSupabaseRelay } from "./cloud-relay";
import { syncReceiptMediaToTransfer } from "./media-sync";
import { createDesktopP2PClient } from "./p2p-client";
import { createMobileSyncEngine } from "./sync-engine";

/**
 * Foreground live sync controller. Pulls and pushes HLC deltas over desktop
 * P2P and/or the optional BYO Supabase cloud relay, uploads receipt blobs from
 * the local CAS before metadata rows are pushed, and keeps small status state
 * that mobile screens can subscribe to.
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

export interface CloudSyncSummary {
  peerKey: string;
  pullReceived: number;
  conflictsResolved: number;
  pushedChanges: number;
  mediaUploaded: number;
  mediaAlreadyPresent: number;
  mediaErrors: string[];
}

export interface LiveSyncResult {
  desktop: DesktopSyncSummary;
  cloud: CloudSyncSummary | null;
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
}

let snapshot: LiveSyncSnapshot = {
  status: "idle",
  mode: "local_only",
  startedAt: null,
  lastSyncedAt: null,
  lastResult: null,
  lastError: null,
};

const listeners = new Set<() => void>();

function updateSnapshot(patch: Partial<LiveSyncSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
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
  includeCloud?: boolean;
}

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

async function isWifiConnection(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    return state.type === Network.NetworkStateType.WIFI;
  } catch {
    return true;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function executeLiveSync(
  options: RunLiveSyncOptions,
): Promise<LiveSyncResult | null> {
  const mode = options.mode ?? getSyncMode();
  if (mode === "local_only") {
    if (snapshot.mode !== mode || snapshot.status !== "idle") {
      updateSnapshot({ mode, status: "idle", startedAt: null, lastError: null });
    }
    if (options.manual) {
      throw new Error("Sync is off. Choose Desktop sync or Desktop + cloud to turn it on.");
    }
    return null;
  }
  if (snapshot.mode !== mode) {
    updateSnapshot({ mode });
  }

  const includeCloud = options.includeCloud ?? mode === "tailscale_plus_cloud";
  const desktopUrl = (options.desktopUrl ?? getDesktopSyncUrl()).trim().replace(/\/+$/, "");
  const pairingSecret = options.pairingSecret ?? (await getPairingSecret()) ?? "";
  const hasDesktopConfig = Boolean(desktopUrl) && isValidPairingSecret(pairingSecret);
  const credentials = includeCloud ? await loadSupabaseCredentials() : null;

  if (mode === "tailscale_only" && !hasDesktopConfig) {
    if (options.manual) throw new Error("Enter the desktop address and pairing code before syncing.");
    return null;
  }
  if (includeCloud && !credentials && !hasDesktopConfig) {
    if (options.manual) {
      throw new Error("Set up desktop sync or cloud sync before syncing.");
    }
    return null;
  }

  updateSnapshot({ status: "syncing", startedAt: Date.now(), lastError: null });
  const startedAt = Date.now();

  try {
    const database = getPitaDatabase();
    const deviceId = await getOrCreateDeviceId();
    const engine = createMobileSyncEngine({ database, deviceId });

    let desktop = emptyDesktopSummary(desktopUrl);
    let desktopSkipped = true;
    let desktopError: unknown = null;
    if (hasDesktopConfig) {
      try {
        const client = createDesktopP2PClient({
          baseUrl: desktopUrl,
          localDeviceId: deviceId,
          pairingSecret,
        });
        const pull = await engine.pullFromPeer(client.peerKey, client);
        const media = await syncReceiptMediaToTransfer(client, `desktop:${client.baseUrl}`);
        const push = await engine.pushToPeer(client.peerKey, client);
        desktop = {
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
        desktopSkipped = false;
      } catch (error) {
        desktopError = error;
        if (!includeCloud) throw error;
      }
    }

    let cloud: CloudSyncSummary | null = null;
    let cloudError: unknown = null;
    if (includeCloud && credentials) {
      try {
        const accessToken = await getValidSupabaseAccessToken({
          projectUrl: credentials.projectUrl,
          publishableKey: credentials.publishableKey,
        });
        const e2eeKeyHex = await loadCloudE2eeKeyHex();
        if (!e2eeKeyHex) {
          throw new Error(
            "Set a cloud encryption passphrase before using cloud sync.",
          );
        }
        const relay = createMobileSupabaseRelay({
          projectUrl: credentials.projectUrl,
          publishableKey: credentials.publishableKey,
          userAccessToken: accessToken,
          e2eeKeyHex,
        });
        const cloudPull = await engine.pullFromPeer(relay.peerKey, relay);
        let cloudMedia = {
          total: 0,
          uploaded: 0,
          alreadyPresent: 0,
          errors: [] as string[],
        };
        const allowedToUploadMedia =
          !getWifiOnlyUploads() || (await isWifiConnection());
        if (allowedToUploadMedia) {
          cloudMedia = await syncReceiptMediaToTransfer(relay, `cloud:${credentials.projectUrl}`);
        } else {
          cloudMedia.errors.push("Receipt uploads wait for Wi-Fi only.");
        }
        const cloudPush = await engine.pushToPeer(relay.peerKey, relay);
        cloud = {
          peerKey: relay.peerKey,
          pullReceived: cloudPull.received,
          conflictsResolved: cloudPull.skippedOlder,
          pushedChanges: cloudPush.pushedChanges,
          mediaUploaded: cloudMedia.uploaded,
          mediaAlreadyPresent: cloudMedia.alreadyPresent,
          mediaErrors: cloudMedia.errors,
        };
      } catch (error) {
        cloudError = error;
      }
    }

    if (desktopSkipped && cloud === null) {
      if (cloudError) throw cloudError;
      if (desktopError) throw desktopError;
      if (!options.manual) return null;
    }

    const result: LiveSyncResult = {
      desktop,
      cloud,
      elapsedMs: Date.now() - startedAt,
      mediaUploaded: desktop.mediaUploaded + (cloud?.mediaUploaded ?? 0),
      conflictsResolved: desktop.conflictsResolved + (cloud?.conflictsResolved ?? 0),
      desktopSkipped,
    };
    updateSnapshot({
      status: "success",
      startedAt: null,
      lastSyncedAt: Date.now(),
      lastResult: result,
      lastError: errorMessage(desktopError ?? cloudError ?? ""),
    });
    return result;
  } catch (error) {
    updateSnapshot({
      status: "error",
      startedAt: null,
      lastError: errorMessage(error),
    });
    throw error;
  }
}

let activeRun: Promise<LiveSyncResult | null> | null = null;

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

/** Fire-and-forget trigger used after local writes. */
export function triggerLiveSync(): void {
  void runLiveP2PSync().catch(() => {
    // Background errors are kept in the snapshot; manual sync surfaces them.
  });
}

/** Start the foreground auto-sync loop. Returns a cleanup function. */
export function startLiveSyncLoop(intervalMs: number = 1500): () => void {
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    if (AppState.currentState !== "active") return;
    triggerLiveSync();
  };
  const subscription = AppState.addEventListener("change", (nextState) => {
    if (nextState === "active") tick();
  });
  const timer = setInterval(tick, intervalMs);
  tick();
  return () => {
    stopped = true;
    clearInterval(timer);
    subscription.remove();
  };
}
