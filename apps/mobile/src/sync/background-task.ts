import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import type { SyncMode } from "@pita/sync-core";
import { initializePitaDatabase } from "../db/startup";
import { provisionBackgroundSqlCipherKey, removeBackgroundSqlCipherKey } from "../lib/db-key";
import { getSyncMode } from "../lib/prefs";
import { runLiveP2PSync } from "./live-sync";

export const BACKGROUND_SYNC_TASK = "pita-background-sync";
/** OS floor is 15 minutes; iOS may run far less often than this hint. */
export const BACKGROUND_SYNC_MINIMUM_INTERVAL_MINUTES = 30;

// TaskManager.defineTask must run at module scope so the handler exists when
// the OS launches the app in the background without a mounted React tree.
if (Platform.OS !== "web") {
  TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
    try {
      if (getSyncMode() !== "local_only") {
        // Headless background launches may not mount the root layout, so the
        // encrypted database must be opened explicitly with the device-only
        // background key copy before syncing.
        await initializePitaDatabase({ background: true });
        await runLiveP2PSync({ reason: "background" });
      }
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

/** Register for background sync when any sync mode is on, unregister when off. */
export async function syncBackgroundTaskForMode(mode?: SyncMode): Promise<boolean> {
  if (Platform.OS === "web") return false;
  const activeMode = mode ?? getSyncMode();
  try {
    if (activeMode === "local_only") {
      if (await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK)) {
        await BackgroundTask.unregisterTaskAsync(BACKGROUND_SYNC_TASK);
      }
      await removeBackgroundSqlCipherKey();
      return false;
    }
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      await removeBackgroundSqlCipherKey();
      return false;
    }
    await provisionBackgroundSqlCipherKey();
    if (!(await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK))) {
      await BackgroundTask.registerTaskAsync(BACKGROUND_SYNC_TASK, {
        minimumInterval: BACKGROUND_SYNC_MINIMUM_INTERVAL_MINUTES,
      });
    }
    return true;
  } catch {
    // Background scheduling is best-effort; foreground sync still works.
    return false;
  }
}
