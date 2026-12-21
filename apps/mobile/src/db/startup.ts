import type { SQLiteDatabase } from "expo-sqlite";
import { readCipherVersion } from "@pita/shared-schema";
import { getBackgroundSqlCipherKey, getOrCreateSqlCipherKey } from "../lib/db-key";
import { openPitaDatabase } from "./client";
import { ensureDefaultCategories } from "./seed";

let activeDatabase: SQLiteDatabase | null = null;
let activeCipherVersion: string | null = null;
let startupPromise: Promise<DatabaseStartupResult> | null = null;

export interface DatabaseStartupResult {
  database: SQLiteDatabase;
  cipherVersion: string;
}

async function bootDatabase(background: boolean): Promise<DatabaseStartupResult> {
  let keyHex: string;
  if (background) {
    const backgroundKey = await getBackgroundSqlCipherKey();
    if (!backgroundKey) {
      throw new Error(
        "Background sync key is not set up. Open Pita and enable sync again.",
      );
    }
    keyHex = backgroundKey;
  } else {
    keyHex = await getOrCreateSqlCipherKey();
  }
  const database = await openPitaDatabase(keyHex);
  const cipherVersion = await readCipherVersion(database);
  if (!cipherVersion) {
    try {
      await database.closeAsync();
    } catch {
      // Ignore close failures; the guard error is what matters.
    }
    throw new Error("SQLCipher unavailable: refusing to store unencrypted financial data.");
  }
  await ensureDefaultCategories(database);
  activeDatabase = database;
  activeCipherVersion = cipherVersion;
  return { database, cipherVersion };
}

/**
 * Boot gate for Expo Router: provision the master key, assert SQLCipher and
 * run Drizzle migrations before any screen mounts. Repeated calls share one
 * startup promise so a database handle is only opened once.
 */
export function initializePitaDatabase(options: { background?: boolean } = {}): Promise<DatabaseStartupResult> {
  if (activeDatabase && activeCipherVersion) {
    return Promise.resolve({ database: activeDatabase, cipherVersion: activeCipherVersion });
  }
  if (!startupPromise) {
    startupPromise = bootDatabase(options.background === true).catch((error: unknown) => {
      startupPromise = null;
      throw error;
    });
  }
  return startupPromise;
}

export function getPitaDatabase(): SQLiteDatabase {
  if (!activeDatabase) {
    throw new Error("Pita database has not been initialized.");
  }
  return activeDatabase;
}
