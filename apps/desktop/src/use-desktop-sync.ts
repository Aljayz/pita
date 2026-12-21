import { useCallback, useEffect, useRef, useState } from "react";
import { syncStatus } from "./api";
import {
  listenerStatusToUi,
  SYNC_CONNECTED_COOLDOWN_MS,
  SYNC_MIN_VISIBLE_MS,
  SYNC_STATUS_DELAY_MS,
  type SyncUiStatus,
} from "./sync-ui";

/**
 * Poll the desktop listener and expose the calm UI status with the same
 * debounce rules as mobile: brief syncing blips are ignored, syncing stays
 * visible for a minimum time, and "Synced" holds briefly after disconnecting.
 */
export function useDesktopSyncStatus(revision = 0): {
  uiStatus: SyncUiStatus;
  refresh: () => void;
} {
  const [raw, setRaw] = useState<SyncUiStatus>("disconnected");
  const [uiStatus, setUiStatus] = useState<SyncUiStatus>("disconnected");
  const uiRef = useRef<SyncUiStatus>("disconnected");
  const shownAtRef = useRef(0);
  const lastConnectedAtRef = useRef(0);

  const poll = useCallback(async () => {
    try {
      const status = await syncStatus();
      setRaw(listenerStatusToUi(status.listener?.status));
    } catch {
      setRaw("disconnected");
    }
  }, []);

  useEffect(() => {
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => window.clearInterval(timer);
  }, [poll, revision]);

  useEffect(() => {
    let timer: number | undefined;
    const commit = (next: SyncUiStatus) => {
      const now = Date.now();
      if (next === "syncing") shownAtRef.current = now;
      if (next === "connected") lastConnectedAtRef.current = now;
      uiRef.current = next;
      setUiStatus(next);
    };
    const schedule = (next: SyncUiStatus, delayMs: number) => {
      if (delayMs <= 0) {
        commit(next);
        return;
      }
      timer = window.setTimeout(() => commit(next), delayMs);
    };
    const now = Date.now();
    const current = uiRef.current;
    if (raw === "connected") {
      const hold = current === "syncing"
        ? Math.max(0, SYNC_MIN_VISIBLE_MS - (now - shownAtRef.current))
        : 0;
      schedule("connected", hold);
    } else if (raw === "syncing") {
      schedule("syncing", current === "syncing" ? 0 : SYNC_STATUS_DELAY_MS);
    } else if (current === "syncing") {
      schedule("disconnected", Math.max(0, SYNC_MIN_VISIBLE_MS - (now - shownAtRef.current)));
    } else if (
      current === "connected" &&
      now - lastConnectedAtRef.current < SYNC_CONNECTED_COOLDOWN_MS
    ) {
      schedule(
        "disconnected",
        SYNC_CONNECTED_COOLDOWN_MS - (now - lastConnectedAtRef.current),
      );
    } else {
      schedule("disconnected", 0);
    }
    return () => window.clearTimeout(timer);
  }, [raw]);

  return { uiStatus, refresh: () => void poll() };
}
