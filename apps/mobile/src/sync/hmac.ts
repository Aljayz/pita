import * as Crypto from "expo-crypto";

/**
 * HMAC-SHA256 for the desktop P2P pairing protocol.
 * Signature = hex HMAC-SHA256(pairing_secret, "{device_id}\n{timestamp}").
 * Built from expo-crypto's native SHA-256 digest so it works on Hermes.
 */

const BLOCK_SIZE = 64;

function utf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, copy);
  return new Uint8Array(digest);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  let key = utf8Bytes(secret);
  if (key.length > BLOCK_SIZE) key = await sha256(key);

  const paddedKey = new Uint8Array(BLOCK_SIZE);
  paddedKey.set(key);
  const innerPad = new Uint8Array(BLOCK_SIZE);
  const outerPad = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    innerPad[i] = (paddedKey[i] ?? 0) ^ 0x36;
    outerPad[i] = (paddedKey[i] ?? 0) ^ 0x5c;
  }

  const messageBytes = utf8Bytes(message);
  const inner = new Uint8Array(BLOCK_SIZE + messageBytes.length);
  inner.set(innerPad, 0);
  inner.set(messageBytes, BLOCK_SIZE);
  const innerHash = await sha256(inner);

  const outer = new Uint8Array(BLOCK_SIZE + innerHash.length);
  outer.set(outerPad, 0);
  outer.set(innerHash, BLOCK_SIZE);
  const mac = await sha256(outer);

  let hex = "";
  for (const byte of mac) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
