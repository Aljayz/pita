import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * SQLCipher master key provisioning.
 *
 * The 256-bit master key is generated with expo-crypto and stored only in the
 * platform keystore (iOS Keychain / Android Keystore) via expo-secure-store.
 * On Android devices with biometrics available, reading or creating the key
 * asks for authentication and confirmation; devices without biometrics fall
 * back to the normal Keystore-backed SecureStore entry.
 *
 * Background sync needs to open the same encrypted database while the device
 * is locked. While any sync mode is enabled we keep a second, device-only copy
 * of the key in a non-biometric SecureStore entry that becomes readable after
 * the first unlock (iOS AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, Android
 * unauthenticated Keystore entry). Turning sync off deletes that copy, so the
 * default local-only mode keeps the stronger biometric-protected key only.
 */
export const SQLCIPHER_KEY_RECORD = "pita.sqlcipher.key";
export const SQLCIPHER_BACKGROUND_KEY_RECORD = "pita.sqlcipher.background-key";
export const SQLCIPHER_KEY_BYTES = 32;
export const SQLCIPHER_KEY_HEX_PATTERN = /^[0-9a-f]{64}$/;

let cachedPrimaryKeyHex: string | null = null;

export function sqlCipherKeyStoreOptions(): SecureStore.SecureStoreOptions {
  const options: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  };
  if (Platform.OS === "android") {
    options.requireConfirmation = true;
    if (SecureStore.canUseBiometricAuthentication()) {
      options.requireAuthentication = true;
      options.authenticationPrompt = "Authenticate to unlock your Pita data";
    }
  }
  return options;
}

/**
 * Device-only key copy used by the headless background sync task. It never
 * leaves the device, is not readable before the first unlock, and exists only
 * while sync is enabled.
 */
export function sqlCipherBackgroundKeyStoreOptions(): SecureStore.SecureStoreOptions {
  return {
    keychainService: "pita.sqlcipher.background",
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  };
}

async function generateMasterKeyHex(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(SQLCIPHER_KEY_BYTES);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Return the 32-byte SQLCipher raw key (64 lowercase hex chars), creating it on first launch. */
export async function getOrCreateSqlCipherKey(): Promise<string> {
  if (cachedPrimaryKeyHex) return cachedPrimaryKeyHex;
  const options = sqlCipherKeyStoreOptions();
  const existing = await SecureStore.getItemAsync(SQLCIPHER_KEY_RECORD, options);
  if (existing && SQLCIPHER_KEY_HEX_PATTERN.test(existing)) {
    cachedPrimaryKeyHex = existing;
    return existing;
  }
  const created = await generateMasterKeyHex();
  await SecureStore.setItemAsync(SQLCIPHER_KEY_RECORD, created, options);
  cachedPrimaryKeyHex = created;
  return created;
}

/** Create or refresh the background-readable key copy while sync is on. */
export async function provisionBackgroundSqlCipherKey(): Promise<void> {
  const keyHex = await getOrCreateSqlCipherKey();
  const options = sqlCipherBackgroundKeyStoreOptions();
  const existing = await SecureStore.getItemAsync(SQLCIPHER_BACKGROUND_KEY_RECORD, options);
  if (existing === keyHex) return;
  await SecureStore.setItemAsync(SQLCIPHER_BACKGROUND_KEY_RECORD, keyHex, options);
}

/** Read the background copy only; headless tasks never touch the biometric entry. */
export async function getBackgroundSqlCipherKey(): Promise<string | null> {
  const value = await SecureStore.getItemAsync(
    SQLCIPHER_BACKGROUND_KEY_RECORD,
    sqlCipherBackgroundKeyStoreOptions(),
  );
  return value && SQLCIPHER_KEY_HEX_PATTERN.test(value) ? value : null;
}

/** Remove the background copy when sync is off or unavailable. */
export async function removeBackgroundSqlCipherKey(): Promise<void> {
  await SecureStore.deleteItemAsync(
    SQLCIPHER_BACKGROUND_KEY_RECORD,
    sqlCipherBackgroundKeyStoreOptions(),
  );
}
