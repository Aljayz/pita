import type { SQLiteDatabase } from "expo-sqlite";
import type { LocalMutationSession, SqlScalar } from "@pita/sync-core";

/**
 * Adapter from expo-sqlite to the storage-agnostic HLC mutation writer.
 * All writes made through the returned session run inside one SQLite
 * transaction together with their hlc_changes outbox rows.
 */
export function createExpoLocalMutationSession(db: SQLiteDatabase): LocalMutationSession {
  return {
    async run(sql: string, params: readonly SqlScalar[] = []): Promise<void> {
      await db.runAsync(sql, [...params]);
    },
    async get<T>(sql: string, params: readonly SqlScalar[] = []): Promise<T | null> {
      return db.getFirstAsync<T>(sql, [...params]);
    },
    async transaction<T>(task: () => Promise<T>): Promise<T> {
      let result: T | undefined;
      let completed = false;
      await db.withTransactionAsync(async () => {
        result = await task();
        completed = true;
      });
      if (!completed) {
        throw new Error("SQLite transaction finished without a result.");
      }
      return result as T;
    },
  };
}
