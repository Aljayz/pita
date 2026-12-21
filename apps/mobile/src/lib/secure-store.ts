import * as SecureStore from "expo-secure-store";
import {
  isValidPairingSecret,
  supabaseStoredCredentialsSchema,
  type SupabaseStoredCredentials,
} from "@pita/validation";
import { getOrCreateSqlCipherKey as provisionSqlCipherKey } from "./db-key";

/**
 * Secrets that must never touch plain storage (SQLite, MMKV, AsyncStorage).
 * All values live in iOS Keychain / Android Keystore via expo-secure-store.
 */
export const SECURE_KEYS = {
  sqlcipherKeyHex: "pita.sqlcipher.key",
  pairingSecret: "pita.pairing.secret",
  supabaseCredentials: "pita.supabase.credentials",
  supabaseE2eeKeyHex: "pita.cloud.e2ee-key",
} as const;

/** Key used by supabase-js to persist the signed-in session. */
export const SUPABASE_AUTH_STORAGE_KEY = "pita.supabase.auth.session";
const SESSION_CHUNK_SIZE = 1500;

// AFTER_FIRST_UNLOCK lets background sync read sync secrets after a reboot
// once the user has unlocked the device.
const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

async function getItem(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key, SECURE_STORE_OPTIONS);
}

async function setItem(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, SECURE_STORE_OPTIONS);
}

async function removeItem(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key, SECURE_STORE_OPTIONS);
}

function chunkCountKey(key: string): string {
  return `${key}.n`;
}

function chunkPartKey(key: string, index: number): string {
  return `${key}.${index}`;
}

async function readChunkCount(key: string): Promise<number> {
  const raw = await getItem(chunkCountKey(key));
  const count = raw ? Number.parseInt(raw, 10) : 0;
  return Number.isInteger(count) && count > 0 ? count : 0;
}

async function deleteChunked(key: string): Promise<void> {
  const count = await readChunkCount(key);
  for (let index = 0; index < count; index += 1) {
    await removeItem(chunkPartKey(key, index));
  }
  await removeItem(chunkCountKey(key));
  // Remove a legacy single-item value if an older app version stored one.
  await removeItem(key);
}

/**
 * SecureStore rejects large values on some iOS releases (~2048 bytes), and a
 * Supabase session can be larger. Store it in 1500-character chunks. The
 * chunk count is written last, so a partial write is never read as a session.
 */
async function setChunked(key: string, value: string): Promise<void> {
  const previousCount = await readChunkCount(key);
  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += SESSION_CHUNK_SIZE) {
    chunks.push(value.slice(offset, offset + SESSION_CHUNK_SIZE));
  }
  if (chunks.length === 0) chunks.push("");
  for (let index = 0; index < chunks.length; index += 1) {
    await setItem(chunkPartKey(key, index), chunks[index] ?? "");
  }
  for (let index = chunks.length; index < previousCount; index += 1) {
    await removeItem(chunkPartKey(key, index));
  }
  await setItem(chunkCountKey(key), String(chunks.length));
  await removeItem(key);
}

async function getChunked(key: string): Promise<string | null> {
  const count = await readChunkCount(key);
  if (count > 0) {
    const parts: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const part = await getItem(chunkPartKey(key, index));
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join("");
  }
  return getItem(key);
}

/** Storage adapter handed to supabase-js so session JSON stays in SecureStore. */
export const supabaseAuthStorage = {
  getItem: (key: string) => getChunked(key),
  setItem: (key: string, value: string) => setChunked(key, value),
  removeItem: (key: string) => deleteChunked(key),
};

/** Return the 32-byte SQLCipher raw key (64 hex chars), creating it on first launch. */
export async function getOrCreateSqlCipherKey(): Promise<string> {
  return provisionSqlCipherKey();
}

/** Pairing secret shared by this device and its household peers (HMAC-SHA256 key). */
export async function getPairingSecret(): Promise<string | null> {
  return getItem(SECURE_KEYS.pairingSecret);
}

export async function setPairingSecret(secret: string): Promise<void> {
  const trimmed = secret.trim();
  if (!isValidPairingSecret(trimmed)) {
    throw new RangeError(
      "Pairing secret must be 16 to 256 printable ASCII characters with no spaces.",
    );
  }
  await setItem(SECURE_KEYS.pairingSecret, trimmed);
}

export async function clearPairingSecret(): Promise<void> {
  await removeItem(SECURE_KEYS.pairingSecret);
}

/** Load BYO Supabase credentials. Invalid or missing values return null. */
export async function loadSupabaseCredentials(): Promise<SupabaseStoredCredentials | null> {
  const raw = await getItem(SECURE_KEYS.supabaseCredentials);
  if (!raw) return null;
  try {
    const parsed = supabaseStoredCredentialsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Save BYO Supabase credentials after validating URL and publishable key. */
export async function saveSupabaseCredentials(input: SupabaseStoredCredentials): Promise<SupabaseStoredCredentials> {
  const parsed = supabaseStoredCredentialsSchema.parse(input);
  // Session tokens are owned by supabase-js auth storage, never this record.
  const stored = {
    projectUrl: parsed.projectUrl,
    publishableKey: parsed.publishableKey,
  };
  await setItem(SECURE_KEYS.supabaseCredentials, JSON.stringify(stored));
  return parsed;
}

/** Remove only the stored Supabase Auth session (sign out keeps cloud config). */
export async function clearSupabaseSession(): Promise<void> {
  await deleteChunked(SUPABASE_AUTH_STORAGE_KEY);
}

/** Load the derived cloud encryption key, if the user set a passphrase. */
export async function loadCloudE2eeKeyHex(): Promise<string | null> {
  const keyHex = await getItem(SECURE_KEYS.supabaseE2eeKeyHex);
  return keyHex && /^[0-9a-f]{64}$/.test(keyHex) ? keyHex : null;
}

/** Store the derived cloud encryption key in SecureStore. */
export async function saveCloudE2eeKeyHex(keyHex: string): Promise<void> {
  const normalized = keyHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new RangeError("Cloud encryption key must be 64 lowercase hex characters.");
  }
  await setItem(SECURE_KEYS.supabaseE2eeKeyHex, normalized);
}

export async function clearCloudE2eeKey(): Promise<void> {
  await removeItem(SECURE_KEYS.supabaseE2eeKeyHex);
}

/** Disconnect: wipe stored credentials, session and encryption key without touching local data. */
export async function clearSupabaseCredentials(): Promise<void> {
  await removeItem(SECURE_KEYS.supabaseCredentials);
  await clearSupabaseSession();
  await clearCloudE2eeKey();
}
