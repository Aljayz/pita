import type { SQLiteDatabase } from "expo-sqlite";
import {
  createSyncEngineStore,
  type SyncEngineStore,
  type SyncSqlScalar,
  type SyncSqlSession,
} from "@pita/sync-core";

/**
 * Adapt expo-sqlite's synchronous API to SyncEngineStore. SQLCipher is already
 * keyed on this database handle by initializePitaDatabase().
 */
export function createExpoSyncEngineStore(database: SQLiteDatabase): SyncEngineStore {
  const session: SyncSqlSession = {
    run(sql, params: readonly SyncSqlScalar[] = []) {
      return Number(database.runSync(sql, [...params]).changes);
    },
    get<T>(sql: string, params: readonly SyncSqlScalar[] = []) {
      return database.getFirstSync<T>(sql, [...params]);
    },
    all<T>(sql: string, params: readonly SyncSqlScalar[] = []) {
      return database.getAllSync<T>(sql, [...params]);
    },
    transaction<T>(task: () => T): T {
      let result: T | undefined;
      let completed = false;
      database.withTransactionSync(() => {
        result = task();
        completed = true;
      });
      if (!completed) throw new Error("Sync transaction did not complete.");
      return result as T;
    },
  };
  return createSyncEngineStore(session);
}
