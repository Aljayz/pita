/**
 * Quiet sync status rules shared by the desktop header, Overview, and Settings.
 * "Synced" when the phone sync listener is running, "Waiting..." when it is not,
 * and no label while a listener is starting. The fixed-height slot in the UI
 * keeps surrounding controls still while the label is hidden.
 */

export type SyncUiStatus = "connected" | "disconnected" | "syncing";

/** Enter the syncing state only when starting takes longer than this. */
export const SYNC_STATUS_DELAY_MS = 600;
/** Hold the syncing state for at least this long once entered. */
export const SYNC_MIN_VISIBLE_MS = 700;
/** Keep "Synced" after connection ends so quick retries do not flap. */
export const SYNC_CONNECTED_COOLDOWN_MS = 1_500;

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

export function listenerStatusToUi(status: string | null | undefined): SyncUiStatus {
  if (status === "running") return "connected";
  if (status === "starting") return "syncing";
  return "disconnected";
}

/** The Settings gear shows an amber dot only while sync is waiting. */
export function shouldShowSettingsSyncDot(status: SyncUiStatus): boolean {
  return status === "disconnected";
}
