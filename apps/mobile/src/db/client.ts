import * as SQLite from "expo-sqlite";
import { assertCipherAvailable, buildRawKeyPragmaHex } from "@pita/shared-schema";
import initialMigrationSql from "../../../../packages/shared-schema/migrations/0000_initial.sql";

export const DATABASE_NAME = "pita.db";
export const SCHEMA_VERSION = 1;

async function migrate(db: SQLite.SQLiteDatabase): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  const current = row?.user_version ?? 0;
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${current} is newer than this app supports (${SCHEMA_VERSION}).`,
    );
  }
  if (current < 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(initialMigrationSql);
      await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }
}

/**
 * Open the local database with a mandatory SQLCipher check.
 *
 * Order matters: check PRAGMA cipher_version BEFORE keying so plain SQLite can
 * never silently accept a key and store unencrypted financial data. Any failure
 * closes the handle and propagates the error so the app can abort boot.
 */
export async function openPitaDatabase(
  keyHex: string,
  databaseName: string = DATABASE_NAME,
): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(databaseName);
  try {
    await assertCipherAvailable(db);
    await db.execAsync(buildRawKeyPragmaHex(keyHex));
    await db.execAsync(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    );
    await migrate(db);
    return db;
  } catch (error) {
    try {
      await db.closeAsync();
    } catch {
      // Ignore close failures; the original error is what matters.
    }
    throw error;
  }
}
