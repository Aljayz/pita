import type { SQLiteDatabase } from "expo-sqlite";
import { SyncEngine } from "@pita/sync-core";
import { getMobileHlcClock } from "../domain/clock";
import { createExpoSyncEngineStore } from "./sync-store";

export interface MobileSyncEngineOptions {
  database: SQLiteDatabase;
  deviceId: string;
  pullLimit?: number;
  pushLimit?: number;
}

/**
 * Build a SyncEngine backed by the booted SQLCipher database. It shares the
 * singleton mobile HLC clock so pulled remote HLCs also advance local writes.
 */
export function createMobileSyncEngine(options: MobileSyncEngineOptions): SyncEngine {
  const store = createExpoSyncEngineStore(options.database);
  const clock = getMobileHlcClock(options.database, options.deviceId);
  return new SyncEngine({
    deviceId: options.deviceId,
    store,
    clock,
    pullLimit: options.pullLimit,
    pushLimit: options.pushLimit,
  });
}
