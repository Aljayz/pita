import * as Crypto from "expo-crypto";
import {
  MediaCasResolver,
  type AllowedMediaExtension,
} from "@pita/sync-core";
import {
  base64ToBytes,
  createMobileMediaCasLocalStore,
  getMobileMediaCasRoot,
} from "../media/local-cas";

export interface PreparedReceipt {
  sha256: string;
  ext: AllowedMediaExtension;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  relativePath: string;
  localPath: string;
  createdAt: number;
}

/**
 * SHA-256 via expo-crypto's native digest (works on Hermes where
 * crypto.subtle is unavailable).
 */
export async function expoSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, copy);
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function createMobileMediaResolver(): MediaCasResolver {
  return new MediaCasResolver({
    rootDir: getMobileMediaCasRoot(),
    localStore: createMobileMediaCasLocalStore(),
    hashBytes: expoSha256Hex,
  });
}

export interface PrepareReceiptOptions {
  width?: number | null;
  height?: number | null;
}

/**
 * Decode a captured photo, compute its SHA-256, and write the bytes into the
 * local content-addressed store (deduplicated by digest). The returned
 * metadata is attached to the transaction when the form saves.
 */
export async function prepareReceiptFromBase64(
  base64: string,
  mimeType: string = "image/jpeg",
  options: PrepareReceiptOptions = {},
): Promise<PreparedReceipt> {
  const bytes = base64ToBytes(base64);
  if (bytes.byteLength === 0) {
    throw new Error("The receipt photo is empty.");
  }
  const resolver = createMobileMediaResolver();
  const result = await resolver.ingestLocal(bytes, mimeType);
  return {
    sha256: result.sha256,
    ext: result.ext,
    mimeType,
    byteSize: bytes.byteLength,
    width: options.width ?? null,
    height: options.height ?? null,
    relativePath: result.relativePath,
    localPath: result.path,
    createdAt: Date.now(),
  };
}
