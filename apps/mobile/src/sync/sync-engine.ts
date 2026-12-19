import type { SQLiteDatabase } from "expo-sqlite";
import { HlcClock, SyncEngine } from "@pita/sync-core";
import { createExpoSyncEngineStore } from "./sync-store";

export interface MobileSyncEngineOptions {
  database: SQLiteDatabase;
  deviceId: string;
  pullLimit?: number;
  pushLimit?: number;
}

/** Build a SyncEngine backed by the booted SQLCipher database. */
export function createMobileSyncEngine(options: MobileSyncEngineOptions): SyncEngine {
  const store = createExpoSyncEngineStore(options.database);
  const clock = new HlcClock({ deviceId: options.deviceId, now: () => Date.now() });
  return new SyncEngine({
    deviceId: options.deviceId,
    store,
    clock,
    pullLimit: options.pullLimit,
    pushLimit: options.pushLimit,
  });
}
