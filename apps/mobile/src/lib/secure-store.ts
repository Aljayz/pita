import * as SecureStore from "expo-secure-store";
import { isValidPairingSecret } from "@pita/validation";
import { getOrCreateSqlCipherKey as provisionSqlCipherKey } from "./db-key";

/**
 * Secrets that must never touch plain storage (SQLite, MMKV, AsyncStorage).
 * All values live in iOS Keychain / Android Keystore via expo-secure-store.
 */
export const SECURE_KEYS = {
  sqlcipherKeyHex: "pita.sqlcipher.key",
  pairingSecret: "pita.pairing.secret",
} as const;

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
