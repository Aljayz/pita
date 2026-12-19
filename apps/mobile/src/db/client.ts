import * as SQLite from "expo-sqlite";
import { drizzle } from "drizzle-orm/expo-sqlite";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";
import {
  assertCipherAvailable,
  buildRawKeyPragmaHex,
  schemaTables,
} from "@pita/shared-schema";
import { PITA_MIGRATIONS } from "./migrations";

export const DATABASE_NAME = "pita.db";
export const SCHEMA_VERSION = 3;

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
    const cipherVersion = await assertCipherAvailable(db);
    await db.execAsync(buildRawKeyPragmaHex(keyHex));
    await db.execAsync(
      "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF;",
    );
    // Drizzle's SQLite migrator wraps all migrations in one transaction and
    // records them in __drizzle_migrations. Migration 3 rebuilds the budgets
    // table, so foreign-key enforcement stays off until it finishes.
    await migrate(drizzle(db, { schema: schemaTables }), PITA_MIGRATIONS);
    const fkViolations = await db.getAllAsync<Record<string, unknown>>(
      "PRAGMA foreign_key_check",
    );
    if (fkViolations.length > 0) {
      throw new Error(
        `Database migration left ${fkViolations.length} foreign-key violations.`,
      );
    }
    await db.execAsync("PRAGMA foreign_keys = ON;");
    console.log(`[Pita] SQLCipher active: PRAGMA cipher_version = ${cipherVersion}`);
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
