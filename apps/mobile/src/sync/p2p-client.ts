import type {
  HlcChange,
  MediaUploadResult,
  PullSyncRequest,
  PullSyncResponse,
  PushSyncRequest,
  PushSyncResponse,
  SyncTransport,
} from "@pita/sync-core";
import { hmacSha256Hex } from "./hmac";

/**
 * Lightweight fetch client for the desktop Axum sync listener over the local
 * network or Tailscale fabric. Every request is authenticated with the shared
 * pairing secret (X-Device-Id / X-Timestamp / X-Signature).
 */

export class P2PSyncError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "P2PSyncError";
    this.status = status;
  }
}

export interface DesktopP2PClientOptions {
  /** e.g. http://100.x.y.z:47821 or http://192.168.1.20:47821 */
  baseUrl: string;
  localDeviceId: string;
  pairingSecret: string;
  /** Peer key for sync_cursors; defaults to tailscale:<sanitized-host>. */
  peerKey?: string;
  fetchImpl?: typeof fetch;
  /** Unix seconds for the HMAC timestamp; defaults to the wall clock. */
  now?: () => number;
}

export interface DesktopP2PClient extends SyncTransport {
  readonly peerKey: string;
  readonly baseUrl: string;
  hasMedia(sha256: string): Promise<boolean>;
  getMedia(sha256: string): Promise<Uint8Array | null>;
  putMedia(sha256: string, bytes: Uint8Array, contentType: string): Promise<MediaUploadResult>;
  /** Signed non-mutating pull that proves the desktop accepted our HMAC credentials. */
  verifyPairing(timeoutMs?: number): Promise<{ latencyMs: number }>;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new RangeError("Desktop sync URL must start with http:// or https://");
  }
  return trimmed;
}

export function desktopPeerKey(baseUrl: string): string {
  const match = /^https?:\/\/([^/:?#]+)/i.exec(baseUrl);
  const host = (match?.[1] ?? "desktop").toLowerCase();
  const sanitized = host.replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return `tailscale:${sanitized || "desktop"}`;
}

function isHlcChange(value: unknown): value is HlcChange {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.hlc === "string" &&
    typeof row.table_name === "string" &&
    typeof row.row_id === "string" &&
    typeof row.column_name === "string" &&
    typeof row.origin_device_id === "string" &&
    (row.value_json === null || row.value_json === undefined || typeof row.value_json === "string")
  );
}

export function createDesktopP2PClient(options: DesktopP2PClientOptions): DesktopP2PClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  if (!options.localDeviceId) throw new RangeError("localDeviceId is required");
  if (!options.pairingSecret) throw new RangeError("pairingSecret is required");
  const fetchImpl = options.fetchImpl ?? (fetch as typeof fetch);
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const peerKey = options.peerKey ?? desktopPeerKey(baseUrl);

  const signedHeaders = async (): Promise<Record<string, string>> => {
    const timestamp = String(Math.floor(now()));
    const signature = await hmacSha256Hex(
      options.pairingSecret,
      `${options.localDeviceId}\n${timestamp}`,
    );
    return {
      "X-Device-Id": options.localDeviceId,
      "X-Timestamp": timestamp,
      "X-Signature": signature,
    };
  };

  const request = async (
    path: string,
    init: RequestInit,
    signed = true,
  ): Promise<Response> => {
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
      ...(signed ? await signedHeaders() : {}),
    };
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw new P2PSyncError(
        `Could not reach desktop peer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new P2PSyncError("Desktop peer rejected the pairing credentials.", response.status);
    }
    return response;
  };

  return {
    peerKey,
    baseUrl,

    async pullChanges(requestBody: PullSyncRequest): Promise<PullSyncResponse> {
      const query = new URLSearchParams();
      if (requestBody.since_hlc) query.set("since", requestBody.since_hlc);
      query.set("peer_id", options.localDeviceId);
      query.set("limit", String(requestBody.limit));
      const response = await request(`/api/v1/sync/pull?${query.toString()}`, {
        method: "GET",
      });
      if (!response.ok) {
        throw new P2PSyncError(`Desktop pull failed with HTTP ${response.status}.`, response.status);
      }
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object") {
        throw new P2PSyncError("Desktop pull returned an invalid payload.");
      }
      const data = payload as Record<string, unknown>;
      if (!Array.isArray(data.changes) || !data.changes.every(isHlcChange)) {
        throw new P2PSyncError("Desktop pull returned malformed changes.");
      }
      return {
        changes: data.changes.map((change) => ({
          ...change,
          value_json: change.value_json ?? null,
          applied_locally: 0,
        })),
        has_more: Boolean(data.has_more),
      };
    },

    async pushChanges(requestBody: PushSyncRequest): Promise<PushSyncResponse> {
      const response = await request("/api/v1/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      if (!response.ok) {
        throw new P2PSyncError(`Desktop push failed with HTTP ${response.status}.`, response.status);
      }
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object") {
        throw new P2PSyncError("Desktop push returned an invalid payload.");
      }
      const data = payload as Record<string, unknown>;
      if (typeof data.accepted_count !== "number") {
        throw new P2PSyncError("Desktop push response is missing accepted_count.");
      }
      const serverMax =
        typeof data.server_max_hlc === "string"
          ? data.server_max_hlc
          : typeof data.current_hlc === "string"
            ? data.current_hlc
            : null;
      return { accepted_count: data.accepted_count, server_max_hlc: serverMax };
    },

    async hasMedia(sha256: string): Promise<boolean> {
      const response = await request(`/api/v1/media/${sha256}`, { method: "HEAD" });
      if (response.status === 404) return false;
      if (!response.ok) {
        throw new P2PSyncError(`Desktop media check failed with HTTP ${response.status}.`, response.status);
      }
      return true;
    },

    async getMedia(sha256: string): Promise<Uint8Array | null> {
      const response = await request(`/api/v1/media/${sha256}`, { method: "GET" });
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new P2PSyncError(`Desktop media download failed with HTTP ${response.status}.`, response.status);
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    async putMedia(sha256: string, bytes: Uint8Array, contentType: string): Promise<MediaUploadResult> {
      const response = await request(`/api/v1/media/${sha256}`, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: bytes as unknown as BodyInit,
      });
      if (!response.ok) {
        throw new P2PSyncError(`Desktop media upload failed with HTTP ${response.status}.`, response.status);
      }
      return { sha256, alreadyPresent: false };
    },

    async verifyPairing(timeoutMs = 5000): Promise<{ latencyMs: number }> {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const query = new URLSearchParams();
        query.set("peer_id", options.localDeviceId);
        query.set("limit", "1");
        const response = await request(`/api/v1/sync/pull?${query.toString()}`, {
          method: "GET",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new P2PSyncError(`Desktop pairing check failed with HTTP ${response.status}.`, response.status);
        }
        const payload: unknown = await response.json();
        if (
          !payload ||
          typeof payload !== "object" ||
          !Array.isArray((payload as Record<string, unknown>).changes)
        ) {
          throw new P2PSyncError("Desktop pairing check returned an invalid payload.");
        }
        return { latencyMs: Date.now() - startedAt };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new P2PSyncError(
            `Timed out after ${Number((timeoutMs / 1000).toFixed(1))} seconds.`,
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
