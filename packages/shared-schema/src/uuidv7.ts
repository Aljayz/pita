/**
 * Client-generated UUIDv7 identifiers (time-ordered, RFC 9562).
 * Private keys never collide across offline devices.
 */

const UUID_V7_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    webCrypto.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function byteToHex(byte: number): string {
  return byte.toString(16).padStart(2, "0");
}

/** Generate a lowercase UUIDv7 string. `timestampMs` defaults to Date.now(). */
export function generateUuidV7(timestampMs: number = Date.now()): string {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || timestampMs > 0xffffffffffff) {
    throw new RangeError(`UUIDv7 timestamp out of range: ${String(timestampMs)}`);
  }
  const bytes = randomBytes(16);
  // 48-bit big-endian timestamp in bytes 0..5.
  bytes[0] = Math.floor(timestampMs / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(timestampMs / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(timestampMs / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(timestampMs / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(timestampMs / 2 ** 8) & 0xff;
  bytes[5] = timestampMs & 0xff;
  // Version 7 in the high nibble of byte 6, random in the low nibble.
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  // Variant 10 in the high two bits of byte 8.
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Array.from(bytes, byteToHex).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isUuidV7(value: unknown): value is string {
  return typeof value === "string" && UUID_V7_RE.test(value);
}

/** Extract the Unix epoch milliseconds encoded in a UUIDv7, or null if malformed. */
export function uuidV7Timestamp(value: string): number | null {
  if (!isUuidV7(value)) return null;
  const hex = value.slice(0, 8) + value.slice(9, 13);
  return Number.parseInt(hex, 16);
}
