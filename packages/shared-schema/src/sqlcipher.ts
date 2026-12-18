/**
 * SQLCipher guard helpers.
 *
 * Plain SQLite silently ignores `PRAGMA key`, so every database open MUST call
 * assertCipherAvailable() before keying the database and abort if SQLCipher is
 * missing. Never store unencrypted financial data.
 */

export const SQLCIPHER_UNAVAILABLE_MESSAGE =
  "SQLCipher unavailable: refusing to store unencrypted financial data.";

export interface CipherVersionReader {
  /** Reads the first column of the first row, e.g. expo-sqlite getFirstAsync. */
  getFirstAsync<T>(source: string): Promise<T | null>;
}

export async function readCipherVersion(db: CipherVersionReader): Promise<string | null> {
  const row = await db.getFirstAsync<Record<string, unknown>>("PRAGMA cipher_version");
  if (!row) return null;
  const value = row.cipher_version ?? row["cipher_version"];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Throws unless the SQLite build reports a SQLCipher version string. */
export async function assertCipherAvailable(db: CipherVersionReader): Promise<string> {
  const version = await readCipherVersion(db);
  if (!version) {
    throw new Error(SQLCIPHER_UNAVAILABLE_MESSAGE);
  }
  return version;
}

/** Escape a value for a single-quoted SQL string literal. */
export function escapeSqlLiteral(value: string): string {
  if (value.includes("\u0000")) {
    throw new RangeError("SQL literal must not contain NUL bytes");
  }
  return value.replace(/'/g, "''");
}

/**
 * Build a `PRAGMA key` statement using the raw-key form compatible with both
 * SQLCipher 3 and 4: `PRAGMA key = 'x'<64-hex>'` passes raw 256-bit key bytes.
 * For passphrases, pass an already escaped value.
 */
export function buildPragmaKeySql(key: string): string {
  return `PRAGMA key = '${escapeSqlLiteral(key)}'`;
}

/** Build a raw-key PRAGMA for a 32-byte key encoded as 64 lowercase hex characters. */
export function buildRawKeyPragmaHex(keyHex: string): string {
  if (!/^[0-9a-f]{64}$/.test(keyHex)) {
    throw new RangeError("Raw SQLCipher key must be 64 lowercase hex characters (32 bytes)");
  }
  return `PRAGMA key = "x'${keyHex}'"`;
}
