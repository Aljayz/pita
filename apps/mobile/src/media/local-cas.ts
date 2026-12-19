import * as FileSystem from "expo-file-system/legacy";
import type { MediaCasLocalStore } from "@pita/sync-core";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    output += BASE64_ALPHABET[(triple >> 18) & 63];
    output += BASE64_ALPHABET[(triple >> 12) & 63];
    output += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 63] : "=";
    output += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 63] : "=";
  }
  return output;
}

export function base64ToBytes(input: string): Uint8Array {
  const cleaned = input.replace(/[^A-Za-z0-9+/=]/g, "");
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const byteLength = Math.floor((cleaned.length * 3) / 4) - padding;
  const bytes = new Uint8Array(Math.max(0, byteLength));
  let outIndex = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const a = BASE64_ALPHABET.indexOf(cleaned[i] ?? "A");
    const b = BASE64_ALPHABET.indexOf(cleaned[i + 1] ?? "A");
    const cChar = cleaned[i + 2];
    const dChar = cleaned[i + 3];
    const c = cChar && cChar !== "=" ? BASE64_ALPHABET.indexOf(cChar) : 0;
    const d = dChar && dChar !== "=" ? BASE64_ALPHABET.indexOf(dChar) : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIndex < bytes.length) bytes[outIndex++] = (triple >> 16) & 255;
    if (outIndex < bytes.length) bytes[outIndex++] = (triple >> 8) & 255;
    if (outIndex < bytes.length) bytes[outIndex++] = triple & 255;
  }
  return bytes;
}

/** Local CAS blob storage in the app's document directory (SHA-256 sharded files). */
export function createMobileMediaCasLocalStore(): MediaCasLocalStore {
  const root = FileSystem.documentDirectory ?? FileSystem.cacheDirectory;
  if (!root) {
    throw new Error("No writable filesystem directory is available for local media storage.");
  }
  return {
    async has(path) {
      const info = await FileSystem.getInfoAsync(path);
      return info.exists;
    },
    async read(path) {
      try {
        const base64 = await FileSystem.readAsStringAsync(path, {
          encoding: FileSystem.EncodingType.Base64,
        });
        return base64ToBytes(base64);
      } catch {
        return null;
      }
    },
    async write(path, bytes) {
      const lastSlash = path.lastIndexOf("/");
      if (lastSlash > 0) {
        await FileSystem.makeDirectoryAsync(path.slice(0, lastSlash), {
          intermediates: true,
        });
      }
      await FileSystem.writeAsStringAsync(path, bytesToBase64(bytes), {
        encoding: FileSystem.EncodingType.Base64,
      });
    },
  };
}

export function getMobileMediaCasRoot(): string {
  const root = FileSystem.documentDirectory ?? FileSystem.cacheDirectory;
  if (!root) {
    throw new Error("No writable filesystem directory is available for local media storage.");
  }
  return root.replace(/\/+$/, "");
}
