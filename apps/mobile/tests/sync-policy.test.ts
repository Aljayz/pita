import { describe, expect, it } from "vitest";
import {
  HEARTBEAT_INTERVAL_MS,
  LOCAL_CHANGE_DEBOUNCE_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SYNC_CONNECTED_COOLDOWN_MS,
  SYNC_MIN_VISIBLE_MS,
  SYNC_STATUS_DELAY_MS,
  WS_RECONNECT_BASE_MS,
  WS_RECONNECT_MAX_MS,
  desktopEventsUrl,
  getSyncLabel,
  hasSyncActivity,
  isChangesAvailableMessage,
  isNetworkOnline,
  remainingVisibleMs,
  resolveSyncUiStatus,
  retryBackoffMs,
  shouldShowPendingChanges,
  shouldShowSettingsSyncDot,
  shouldShowSyncing,
  shouldStampLastSynced,
  syncUiHoldRemainingMs,
  wsReconnectDelayMs,
} from "../src/sync/sync-policy";

describe("sync timing policy", () => {
  it("debounces local changes and keeps a slow foreground fallback", () => {
    expect(LOCAL_CHANGE_DEBOUNCE_MS).toBeGreaterThanOrEqual(500);
    expect(LOCAL_CHANGE_DEBOUNCE_MS).toBeLessThanOrEqual(1000);
    expect(HEARTBEAT_INTERVAL_MS).toBeGreaterThanOrEqual(60_000);
    expect(HEARTBEAT_INTERVAL_MS).toBeLessThanOrEqual(120_000);
    expect(SYNC_STATUS_DELAY_MS).toBeGreaterThanOrEqual(500);
    expect(SYNC_STATUS_DELAY_MS).toBeLessThanOrEqual(800);
    expect(SYNC_MIN_VISIBLE_MS).toBeGreaterThanOrEqual(600);
    expect(SYNC_MIN_VISIBLE_MS).toBeLessThanOrEqual(800);
    expect(SYNC_CONNECTED_COOLDOWN_MS).toBeGreaterThanOrEqual(1_000);
    expect(SYNC_CONNECTED_COOLDOWN_MS).toBeLessThanOrEqual(2_000);
  });

  it("uses exponential retry backoff capped at the maximum", () => {
    expect(retryBackoffMs(0)).toBe(0);
    expect(retryBackoffMs(1)).toBe(RETRY_BASE_MS);
    expect(retryBackoffMs(2)).toBe(RETRY_BASE_MS * 2);
    expect(retryBackoffMs(3)).toBe(RETRY_BASE_MS * 4);
    expect(retryBackoffMs(50)).toBe(RETRY_MAX_MS);
  });

  it("uses exponential WebSocket reconnect delays capped at the maximum", () => {
    expect(wsReconnectDelayMs(0)).toBe(WS_RECONNECT_BASE_MS);
    expect(wsReconnectDelayMs(1)).toBe(WS_RECONNECT_BASE_MS * 2);
    expect(wsReconnectDelayMs(2)).toBe(WS_RECONNECT_BASE_MS * 4);
    expect(wsReconnectDelayMs(50)).toBe(WS_RECONNECT_MAX_MS);
  });

  it("keeps 'Syncing changes…' visible for the minimum duration", () => {
    expect(remainingVisibleMs(1000, 1100)).toBe(600);
    expect(remainingVisibleMs(1000, 1600)).toBe(100);
    expect(remainingVisibleMs(1000, 2000)).toBe(0);
  });
});

describe("sync status visibility", () => {
  it("stays silent for empty background checks", () => {
    expect(shouldShowSyncing({ manual: false, pendingCount: 0 })).toBe(false);
    expect(
      shouldShowSyncing({ manual: false, pendingCount: 0, remoteChangesAvailable: false }),
    ).toBe(false);
  });

  it("shows syncing for manual taps, pending outbox rows and remote events", () => {
    expect(shouldShowSyncing({ manual: true, pendingCount: 0 })).toBe(true);
    expect(shouldShowSyncing({ manual: false, pendingCount: 2 })).toBe(true);
    expect(
      shouldShowSyncing({ manual: false, pendingCount: 0, remoteChangesAvailable: true }),
    ).toBe(true);
  });

  it("detects actual data movement", () => {
    expect(
      hasSyncActivity({ insertedRemoteChanges: 0, pushedChanges: 0, uploadedMedia: 0 }),
    ).toBe(false);
    expect(
      hasSyncActivity({ insertedRemoteChanges: 1, pushedChanges: 0, uploadedMedia: 0 }),
    ).toBe(true);
    expect(
      hasSyncActivity({ insertedRemoteChanges: 0, pushedChanges: 1, uploadedMedia: 0 }),
    ).toBe(true);
    expect(
      hasSyncActivity({ insertedRemoteChanges: 0, pushedChanges: 0, uploadedMedia: 1 }),
    ).toBe(true);
  });

  it("keeps the old timestamp on empty background checks", () => {
    expect(
      shouldStampLastSynced({ manual: false, lastSyncedAt: 1234, hasActivity: false }),
    ).toBe(false);
    expect(
      shouldStampLastSynced({ manual: false, lastSyncedAt: 1234, hasActivity: true }),
    ).toBe(true);
    expect(
      shouldStampLastSynced({ manual: false, lastSyncedAt: null, hasActivity: false }),
    ).toBe(true);
    expect(
      shouldStampLastSynced({ manual: true, lastSyncedAt: 1234, hasActivity: false }),
    ).toBe(true);
  });
});

const baseUiInput = {
  mode: "tailscale_only" as const,
  status: "idle" as const,
  streamConnected: false,
  online: true,
  lastConnectedAt: null,
  now: 10_000,
};

describe("quiet sync status labels", () => {
  it("maps connected, disconnected and syncing to stable labels", () => {
    expect(getSyncLabel("connected")).toBe("Synced");
    expect(getSyncLabel("disconnected")).toBe("Waiting...");
    expect(getSyncLabel("syncing")).toBeNull();
  });

  it("hides the label while syncing and waits when offline", () => {
    expect(
      resolveSyncUiStatus({ ...baseUiInput, status: "syncing", streamConnected: true }),
    ).toBe("syncing");
    expect(resolveSyncUiStatus({ ...baseUiInput, online: false })).toBe("disconnected");
    expect(resolveSyncUiStatus({ ...baseUiInput, mode: "local_only" })).toBe("disconnected");
  });

  it("shows connected only while the stream is healthy or within cooldown", () => {
    expect(
      resolveSyncUiStatus({ ...baseUiInput, status: "success", streamConnected: true }),
    ).toBe("connected");
    expect(
      resolveSyncUiStatus({
        ...baseUiInput,
        status: "success",
        streamConnected: false,
        lastConnectedAt: 9_500,
      }),
    ).toBe("connected");
    expect(
      resolveSyncUiStatus({
        ...baseUiInput,
        status: "success",
        streamConnected: false,
        lastConnectedAt: 7_000,
      }),
    ).toBe("disconnected");
    expect(
      resolveSyncUiStatus({
        ...baseUiInput,
        status: "error",
        streamConnected: true,
        lastConnectedAt: 9_500,
      }),
    ).toBe("connected");
    expect(
      resolveSyncUiStatus({ ...baseUiInput, status: "error", streamConnected: true }),
    ).toBe("disconnected");
  });

  it("schedules the cooldown expiry only for held connected states", () => {
    expect(
      syncUiHoldRemainingMs({
        ...baseUiInput,
        status: "success",
        streamConnected: false,
        lastConnectedAt: 9_500,
      }),
    ).toBe(1_000);
    expect(
      syncUiHoldRemainingMs({
        ...baseUiInput,
        status: "success",
        streamConnected: true,
        lastConnectedAt: 9_500,
      }),
    ).toBe(0);
    expect(
      syncUiHoldRemainingMs({ ...baseUiInput, online: false, lastConnectedAt: 9_500 }),
    ).toBe(0);
    expect(
      syncUiHoldRemainingMs({
        ...baseUiInput,
        status: "success",
        streamConnected: false,
        lastConnectedAt: 7_000,
      }),
    ).toBe(0);
  });

  it("shows pending changes only when desktop sync is on", () => {
    expect(shouldShowPendingChanges("tailscale_only", 3)).toBe(true);
    expect(shouldShowPendingChanges("tailscale_only", 0)).toBe(false);
    expect(shouldShowPendingChanges("local_only", 3)).toBe(false);
  });

  it("shows the Settings gear dot only while desktop sync is waiting", () => {
    expect(shouldShowSettingsSyncDot("tailscale_only", "disconnected")).toBe(true);
    expect(shouldShowSettingsSyncDot("tailscale_only", "connected")).toBe(false);
    expect(shouldShowSettingsSyncDot("tailscale_only", "syncing")).toBe(false);
    expect(shouldShowSettingsSyncDot("local_only", "disconnected")).toBe(false);
  });
});

describe("desktop event stream helpers", () => {
  it("builds the authenticated WebSocket URL from the desktop address", () => {
    expect(desktopEventsUrl("http://100.110.141.18:47821")).toBe(
      "ws://100.110.141.18:47821/api/v1/sync/events",
    );
    expect(desktopEventsUrl("https://desktop.example:47821/")).toBe(
      "wss://desktop.example:47821/api/v1/sync/events",
    );
    expect(() => desktopEventsUrl("not-a-url")).toThrow(RangeError);
  });

  it("only accepts changes_available events", () => {
    expect(isChangesAvailableMessage('{"type":"changes_available"}')).toBe(true);
    expect(isChangesAvailableMessage('{"type":"changes_available","at":1}')).toBe(true);
    expect(isChangesAvailableMessage('{"type":"ready"}')).toBe(false);
    expect(isChangesAvailableMessage("not-json")).toBe(false);
    expect(isChangesAvailableMessage(null)).toBe(false);
  });

  it("treats connected local networks as online even without internet validation", () => {
    expect(isNetworkOnline({ isConnected: true, isInternetReachable: false })).toBe(true);
    expect(isNetworkOnline({ isConnected: false, isInternetReachable: true })).toBe(false);
    expect(isNetworkOnline({ isConnected: null, isInternetReachable: true })).toBe(true);
    expect(isNetworkOnline({})).toBe(true);
  });
});
