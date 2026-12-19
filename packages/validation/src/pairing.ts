/**
 * Desktop P2P QR pairing payload.
 *
 * Format: pita://pair?v=1&endpoint=<urlencoded http(s) base URL>&secret=<urlencoded>[&device=<id>]
 * The secret matches the desktop Stronghold / PITA_SYNC_SECRET rules: 16-256
 * printable ASCII characters with no whitespace.
 */

export const PAIRING_QR_VERSION = 1;
export const PAIRING_SECRET_MIN_LENGTH = 16;
export const PAIRING_SECRET_MAX_LENGTH = 256;

const PAIRING_SECRET_PATTERN = /^[\x21-\x7e]{16,256}$/;
const PAIRING_ENDPOINT_PATTERN =
  /^(https?):\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/;
const PAIRING_DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface PairingQrPayload {
  endpoint: string;
  secret: string;
  deviceId: string | null;
}

export type PairingQrParseResult =
  | { ok: true; payload: PairingQrPayload }
  | { ok: false; error: string };

export function isValidPairingSecret(value: string): boolean {
  return PAIRING_SECRET_PATTERN.test(value);
}

/** Normalize an http(s) base URL; paths, queries and fragments are rejected. */
export function normalizePairingEndpoint(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.length === 0 || trimmed.length > 2048 || /\s/.test(trimmed)) return null;
  const match = PAIRING_ENDPOINT_PATTERN.exec(trimmed);
  if (!match) return null;
  const port = match[3];
  if (port) {
    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
  }
  return trimmed;
}

export interface BuildPairingQrInput {
  endpoint: string;
  secret: string;
  deviceId?: string | null;
}

export function buildPairingQr(input: BuildPairingQrInput): string {
  const endpoint = normalizePairingEndpoint(input.endpoint);
  if (!endpoint) {
    throw new RangeError("Pairing QR endpoint must be an http(s) base URL.");
  }
  if (!isValidPairingSecret(input.secret)) {
    throw new RangeError(
      "Pairing secret must be 16 to 256 printable ASCII characters with no spaces.",
    );
  }
  const deviceId = input.deviceId?.trim() || null;
  if (deviceId && !PAIRING_DEVICE_ID_PATTERN.test(deviceId)) {
    throw new RangeError("Pairing device id contains unsupported characters.");
  }
  const parts = [
    `v=${PAIRING_QR_VERSION}`,
    `endpoint=${encodeURIComponent(endpoint)}`,
    `secret=${encodeURIComponent(input.secret)}`,
  ];
  if (deviceId) parts.push(`device=${encodeURIComponent(deviceId)}`);
  return `pita://pair?${parts.join("&")}`;
}

function decodePart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function parsePairingQr(input: string): PairingQrParseResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: "QR code is empty." };
  const match = /^pita:\/\/pair\/?(?:\?(.*))?$/i.exec(raw);
  if (!match) {
    return { ok: false, error: "This is not a Pita Desktop pairing code." };
  }
  const query = match[1] ?? "";
  if (!query) {
    return { ok: false, error: "Pairing QR code is missing the endpoint and secret." };
  }

  const params = new Map<string, string>();
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      return { ok: false, error: "Pairing QR code is malformed." };
    }
    const key = decodePart(pair.slice(0, separator));
    const value = decodePart(pair.slice(separator + 1));
    if (key === null || value === null) {
      return { ok: false, error: "Pairing QR code contains invalid encoding." };
    }
    params.set(key, value);
  }

  const version = params.get("v");
  if (version !== undefined && version !== String(PAIRING_QR_VERSION)) {
    return { ok: false, error: "This pairing QR code uses an unsupported version." };
  }

  const endpoint = normalizePairingEndpoint(params.get("endpoint") ?? "");
  if (!endpoint) {
    return {
      ok: false,
      error: "Pairing QR endpoint must be an http(s) base URL, e.g. http://100.64.0.10:47821.",
    };
  }

  const secret = params.get("secret") ?? "";
  if (!isValidPairingSecret(secret)) {
    return {
      ok: false,
      error: "Pairing secret must be 16 to 256 printable ASCII characters with no spaces.",
    };
  }

  const rawDeviceId = params.get("device")?.trim() ?? "";
  if (rawDeviceId && !PAIRING_DEVICE_ID_PATTERN.test(rawDeviceId)) {
    return { ok: false, error: "Pairing QR code contains an invalid device id." };
  }

  return {
    ok: true,
    payload: { endpoint, secret, deviceId: rawDeviceId || null },
  };
}
