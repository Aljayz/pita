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
 */
export const SQLCIPHER_KEY_RECORD = "pita.sqlcipher.key";
export const SQLCIPHER_KEY_BYTES = 32;
export const SQLCIPHER_KEY_HEX_PATTERN = /^[0-9a-f]{64}$/;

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
  const options = sqlCipherKeyStoreOptions();
  const existing = await SecureStore.getItemAsync(SQLCIPHER_KEY_RECORD, options);
  if (existing && SQLCIPHER_KEY_HEX_PATTERN.test(existing)) {
    return existing;
  }
  const created = await generateMasterKeyHex();
  await SecureStore.setItemAsync(SQLCIPHER_KEY_RECORD, created, options);
  return created;
}
