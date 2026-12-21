import type { SQLiteDatabase } from "expo-sqlite";
import type { LocalMutationSession, SqlScalar } from "@pita/sync-core";

type LocalOutboxListener = () => void;

const localOutboxListeners = new Set<LocalOutboxListener>();

/**
 * Subscribe to committed local outbox writes. Domain operations write their
 * hlc_changes rows in the same SQLite transaction as the row change, so this
 * fires once per committed local mutation and lets sync push after a debounce.
 */
export function onLocalOutboxWrite(listener: LocalOutboxListener): () => void {
  localOutboxListeners.add(listener);
  return () => {
    localOutboxListeners.delete(listener);
  };
}

function notifyLocalOutboxWrite(): void {
  for (const listener of [...localOutboxListeners]) {
    try {
      listener();
    } catch {
      // One failing listener must not block the rest or the write itself.
    }
  }
}

export interface ExpoLocalMutationSessionOptions {
  /** Set false for bootstrap work that should not schedule sync. */
  notifyOutbox?: boolean;
}

/**
 * Adapter from expo-sqlite to the storage-agnostic HLC mutation writer.
 * All writes made through the returned session run inside one SQLite
 * transaction together with their hlc_changes outbox rows. Nested
 * session.transaction() calls join the outer transaction so multi-row domain
 * operations (transaction + splits + receipt) commit atomically.
 */
export function createExpoLocalMutationSession(
  db: SQLiteDatabase,
  options: ExpoLocalMutationSessionOptions = {},
): LocalMutationSession {
  const notifyOutbox = options.notifyOutbox !== false;
  let depth = 0;
  return {
    async run(sql: string, params: readonly SqlScalar[] = []): Promise<void> {
      await db.runAsync(sql, [...params]);
    },
    async get<T>(sql: string, params: readonly SqlScalar[] = []): Promise<T | null> {
      return db.getFirstAsync<T>(sql, [...params]);
    },
    async transaction<T>(task: () => Promise<T>): Promise<T> {
      if (depth > 0) {
        return task();
      }
      depth += 1;
      let result: T | undefined;
      let completed = false;
      try {
        await db.withTransactionAsync(async () => {
          result = await task();
          completed = true;
        });
      } finally {
        depth -= 1;
      }
      if (!completed) {
        throw new Error("SQLite transaction finished without a result.");
      }
      if (notifyOutbox) notifyLocalOutboxWrite();
      return result as T;
    },
  };
}
