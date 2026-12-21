import { gcm } from "@noble/ciphers/aes.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes as nobleRandomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * End-to-end encryption for the optional cloud relay.
 *
 * The cloud database is a blind relay: values and media are encrypted on the
 * device with AES-256-GCM before upload. The key is derived from a user
 * passphrase with PBKDF2-HMAC-SHA256 and a salt bound to the project URL, so
 * every paired device that enters the same passphrase derives the same key
 * without storing the passphrase.
 *
 * Wire format (value_json):
 *   pita-e2ee:v1:<base64url(12-byte nonce || ciphertext || 16-byte GCM tag)>
 *
 * Media format (stored bytes):
 *   "PITAE2EE1" || 12-byte nonce || ciphertext || 16-byte GCM tag
 *
 * AAD binds each ciphertext to its row/column or media digest. This stops a
 * relay from swapping ciphertexts between fields or files.
 */

export const E2EE_ENVELOPE_PREFIX = "pita-e2ee:v1:";
export const E2EE_MEDIA_MAGIC = utf8ToBytes("PITAE2EE1");
export const E2EE_KEY_BYTES = 32;
export const E2EE_NONCE_BYTES = 12;
export const E2EE_PBKDF2_ITERATIONS = 600_000;
export const SYNC_PASSPHRASE_MIN_LENGTH = 12;
export const SYNC_PASSPHRASE_MAX_LENGTH = 256;

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export class E2eeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "E2eeError";
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64URL_ALPHABET[(triple >> 18) & 63];
    out += BASE64URL_ALPHABET[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += BASE64URL_ALPHABET[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += BASE64URL_ALPHABET[triple & 63];
  }
  return out;
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new E2eeError("Encrypted value has invalid base64url encoding.");
  }
  const padding = (4 - (value.length % 4)) % 4;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padding);
  const lookup = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded[i];
    const c1 = padded[i + 1];
    const c2 = padded[i + 2];
    const c3 = padded[i + 3];
    if (c0 === "=" || c1 === "=") break;
    const a = lookup.indexOf(c0 ?? "");
    const b = lookup.indexOf(c1 ?? "");
    const c = c2 && c2 !== "=" ? lookup.indexOf(c2) : 0;
    const d = c3 && c3 !== "=" ? lookup.indexOf(c3) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new E2eeError("Encrypted value has invalid base64url encoding.");
    }
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    bytes.push((triple >> 16) & 255);
    if (c2 && c2 !== "=") bytes.push((triple >> 8) & 255);
    if (c3 && c3 !== "=") bytes.push(triple & 255);
  }
  return new Uint8Array(bytes);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function bytesToUtf8(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  while (index < bytes.byteLength) {
    const first = bytes[index++] ?? 0;
    let codePoint: number;
    if (first < 0x80) {
      codePoint = first;
    } else if ((first & 0xe0) === 0xc0) {
      codePoint = ((first & 0x1f) << 6) | ((bytes[index++] ?? 0) & 0x3f);
    } else if ((first & 0xf0) === 0xe0) {
      codePoint =
        ((first & 0x0f) << 12) |
        (((bytes[index++] ?? 0) & 0x3f) << 6) |
        ((bytes[index++] ?? 0) & 0x3f);
    } else if ((first & 0xf8) === 0xf0) {
      codePoint =
        ((first & 0x07) << 18) |
        (((bytes[index++] ?? 0) & 0x3f) << 12) |
        (((bytes[index++] ?? 0) & 0x3f) << 6) |
        ((bytes[index++] ?? 0) & 0x3f);
    } else {
      throw new E2eeError("Decrypted value is not valid UTF-8.");
    }
    out += String.fromCodePoint(codePoint);
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function isValidE2eeKeyHex(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/**
 * Derive the 256-bit sync key (64 lowercase hex chars) from a passphrase.
 * Salt is deterministic per project URL so every device derives the same key.
 */
export function deriveSyncKeyHex(
  passphrase: string,
  projectUrl: string,
  iterations: number = E2EE_PBKDF2_ITERATIONS,
): string {
  const phrase = typeof passphrase === "string" ? passphrase : "";
  if (phrase.length < SYNC_PASSPHRASE_MIN_LENGTH) {
    throw new E2eeError(
      `Sync passphrase must be at least ${SYNC_PASSPHRASE_MIN_LENGTH} characters.`,
    );
  }
  if (phrase.length > SYNC_PASSPHRASE_MAX_LENGTH) {
    throw new E2eeError(
      `Sync passphrase must be at most ${SYNC_PASSPHRASE_MAX_LENGTH} characters.`,
    );
  }
  const normalizedUrl = projectUrl.trim().replace(/\/+$/, "");
  if (!normalizedUrl) {
    throw new E2eeError("Supabase project URL is required to derive the sync key.");
  }
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new E2eeError("PBKDF2 iteration count must be a positive integer.");
  }
  const salt = utf8ToBytes(`pita-e2ee:v1:${normalizedUrl}`);
  const key = pbkdf2(sha256, phrase, salt, { c: iterations, dkLen: E2EE_KEY_BYTES });
  return bytesToHex(key);
}

export function sha256HexBytes(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export interface E2eeChangeMeta {
  hlc: string;
  table_name: string;
  row_id: string;
  column_name: string;
}

export function e2eeChangeAad(meta: E2eeChangeMeta): string {
  return `${E2EE_ENVELOPE_PREFIX}change|${meta.hlc}|${meta.table_name}|${meta.row_id}|${meta.column_name}`;
}

export function e2eeMediaAad(sha256Hex: string): string {
  return `${E2EE_ENVELOPE_PREFIX}media|${sha256Hex}`;
}

export function isE2eeEnvelope(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith(E2EE_ENVELOPE_PREFIX);
}

export interface CloudE2eeOptions {
  /** Random byte source; defaults to @noble/hashes randomBytes (WebCrypto). */
  randomBytes?: (length: number) => Uint8Array;
}

export interface CloudE2ee {
  /** Derive a new encryptor for a different key. */
  withKeyHex(keyHex: string, options?: CloudE2eeOptions): CloudE2ee;
  encryptString(plaintext: string, aad: string): string;
  decryptString(envelope: string, aad: string): string;
  encryptBytes(plaintext: Uint8Array, aad: string): Uint8Array;
  decryptBytes(envelope: Uint8Array, aad: string): Uint8Array;
  encryptChangeValue(valueJson: string | null, meta: E2eeChangeMeta): string;
  decryptChangeValue(valueJson: string | null, meta: E2eeChangeMeta): string | null;
  encryptMedia(bytes: Uint8Array, sha256Hex: string): Uint8Array;
  decryptMedia(envelope: Uint8Array, sha256Hex: string): Uint8Array;
}

export function createCloudE2ee(keyHex: string, options: CloudE2eeOptions = {}): CloudE2ee {
  const normalizedKeyHex = keyHex.trim().toLowerCase();
  if (!isValidE2eeKeyHex(normalizedKeyHex)) {
    throw new E2eeError("Cloud encryption key must be 64 lowercase hex characters.");
  }
  const key = hexToBytes(normalizedKeyHex);
  const random = options.randomBytes ?? ((length: number) => nobleRandomBytes(length));

  const nextNonce = (): Uint8Array => {
    const nonce = random(E2EE_NONCE_BYTES);
    if (!(nonce instanceof Uint8Array) || nonce.byteLength !== E2EE_NONCE_BYTES) {
      throw new E2eeError("Random byte source must return 12 bytes for AES-GCM nonces.");
    }
    return nonce;
  };

  const encryptBytesWithPrefix = (plaintext: Uint8Array, aad: string, prefix: Uint8Array | null): Uint8Array => {
    const nonce = nextNonce();
    const ciphertext = gcm(key, nonce, utf8ToBytes(aad)).encrypt(plaintext);
    return prefix ? concatBytes([prefix, nonce, ciphertext]) : concatBytes([nonce, ciphertext]);
  };

  const decryptBytesWithPrefix = (envelope: Uint8Array, aad: string, prefix: Uint8Array | null): Uint8Array => {
    const headerLength = prefix ? prefix.byteLength : 0;
    if (prefix && !bytesEqual(envelope.subarray(0, headerLength), prefix)) {
      throw new E2eeError("Encrypted media has an invalid header.");
    }
    if (envelope.byteLength < headerLength + E2EE_NONCE_BYTES + 16) {
      throw new E2eeError("Encrypted payload is too short.");
    }
    const nonce = envelope.subarray(headerLength, headerLength + E2EE_NONCE_BYTES);
    const ciphertext = envelope.subarray(headerLength + E2EE_NONCE_BYTES);
    try {
      return gcm(key, nonce, utf8ToBytes(aad)).decrypt(ciphertext);
    } catch {
      throw new E2eeError("Could not decrypt payload. Check the sync passphrase and key.");
    }
  };

  const encryptString = (plaintext: string, aad: string): string => {
    const combined = encryptBytesWithPrefix(utf8ToBytes(plaintext), aad, null);
    return `${E2EE_ENVELOPE_PREFIX}${bytesToBase64Url(combined)}`;
  };

  const decryptString = (envelope: string, aad: string): string => {
    if (!isE2eeEnvelope(envelope)) {
      throw new E2eeError("Value is not an encrypted cloud envelope.");
    }
    const combined = base64UrlToBytes(envelope.slice(E2EE_ENVELOPE_PREFIX.length));
    if (combined.byteLength < E2EE_NONCE_BYTES + 16) {
      throw new E2eeError("Encrypted value is too short.");
    }
    const bytes = decryptBytesWithPrefix(combined, aad, null);
    return bytesToUtf8(bytes);
  };

  const encryptMedia = (bytes: Uint8Array, sha256Hex: string): Uint8Array =>
    encryptBytesWithPrefix(bytes, e2eeMediaAad(sha256Hex), E2EE_MEDIA_MAGIC);

  const decryptMedia = (envelope: Uint8Array, sha256Hex: string): Uint8Array => {
    const plaintext = decryptBytesWithPrefix(envelope, e2eeMediaAad(sha256Hex), E2EE_MEDIA_MAGIC);
    const digest = sha256HexBytes(plaintext);
    if (digest !== sha256Hex.toLowerCase()) {
      throw new E2eeError("Decrypted media failed its SHA-256 integrity check.");
    }
    return plaintext;
  };

  const api: CloudE2ee = {
    withKeyHex: (nextKeyHex, nextOptions) => createCloudE2ee(nextKeyHex, nextOptions),

    encryptString,
    decryptString,

    encryptBytes: (plaintext, aad) => encryptBytesWithPrefix(plaintext, aad, null),
    decryptBytes: (envelope, aad) => decryptBytesWithPrefix(envelope, aad, null),

    encryptChangeValue(valueJson: string | null, meta: E2eeChangeMeta): string {
      return encryptString(valueJson ?? "null", e2eeChangeAad(meta));
    },

    decryptChangeValue(valueJson: string | null, meta: E2eeChangeMeta): string | null {
      if (valueJson === null) return null;
      // Legacy plaintext rows uploaded before encryption was enabled stay readable.
      if (!isE2eeEnvelope(valueJson)) return valueJson;
      const plaintext = decryptString(valueJson, e2eeChangeAad(meta));
      return plaintext === "null" ? null : plaintext;
    },

    encryptMedia,
    decryptMedia,
  };

  return api;
}
