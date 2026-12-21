import { describe, expect, it } from "vitest";
import {
  HEARTBEAT_INTERVAL_MS,
  LOCAL_CHANGE_DEBOUNCE_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SYNC_MIN_VISIBLE_MS,
  SYNC_STATUS_DELAY_MS,
  WS_RECONNECT_BASE_MS,
  WS_RECONNECT_MAX_MS,
  desktopEventsUrl,
  hasSyncActivity,
  isChangesAvailableMessage,
  isNetworkOnline,
  remainingVisibleMs,
  retryBackoffMs,
  shouldShowSyncing,
  shouldStampLastSynced,
  wsReconnectDelayMs,
} from "../src/sync/sync-policy";

describe("sync timing policy", () => {
  it("debounces local changes and keeps a slow foreground fallback", () => {
    expect(LOCAL_CHANGE_DEBOUNCE_MS).toBeGreaterThanOrEqual(500);
    expect(LOCAL_CHANGE_DEBOUNCE_MS).toBeLessThanOrEqual(1000);
    expect(HEARTBEAT_INTERVAL_MS).toBeGreaterThanOrEqual(60_000);
    expect(HEARTBEAT_INTERVAL_MS).toBeLessThanOrEqual(120_000);
    expect(SYNC_STATUS_DELAY_MS).toBe(300);
    expect(SYNC_MIN_VISIBLE_MS).toBeGreaterThanOrEqual(600);
    expect(SYNC_MIN_VISIBLE_MS).toBeLessThanOrEqual(800);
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
