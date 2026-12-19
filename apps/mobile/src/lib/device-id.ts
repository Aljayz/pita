import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

const DEVICE_ID_KEY = "pita.device.id";
const DEVICE_ID_RE = /^[a-z0-9-]{4,64}$/;

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let cachedDeviceId: string | null = null;

function generateDeviceId(): string {
  const bytes = Crypto.getRandomBytes(8);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Stable lowercase device id used for HLC timestamps, wire origin ids and cursors. */
export async function getOrCreateDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const existing = await SecureStore.getItemAsync(DEVICE_ID_KEY, OPTIONS);
    if (existing && DEVICE_ID_RE.test(existing)) {
      cachedDeviceId = existing;
      return existing;
    }
  } catch {
    // Fall through and provision a fresh id.
  }
  const generated = generateDeviceId();
  await SecureStore.setItemAsync(DEVICE_ID_KEY, generated, OPTIONS);
  cachedDeviceId = generated;
  return generated;
}
