import type {
  HlcChange,
  PullSyncRequest,
  PullSyncResponse,
  PushSyncRequest,
  PushSyncResponse,
} from "./wire";

/**
 * Pluggable cloud relay interface. Supabase (BYO project, publishable key only)
 * is the first planned adapter; future relays implement the same contract
 * without touching the HLC/LWW engine.
 */

export type CloudRelayErrorCode =
  | "not_configured"
  | "auth"
  | "network"
  | "rate_limited"
  | "server"
  | "invalid_response"
  | "decryption";

export class CloudRelayError extends Error {
  readonly code: CloudRelayErrorCode;
  readonly status: number | null;

  constructor(code: CloudRelayErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = "CloudRelayError";
    this.code = code;
    this.status = status;
  }
}

export interface CloudRelayConnectionResult {
  ok: boolean;
  /** HTTP status of the probe when a response was received. */
  status: number | null;
  message: string;
}

export interface MediaUploadResult {
  sha256: string;
  /** True when the relay already had the blob (deduplicated upload skipped). */
  alreadyPresent: boolean;
}

export interface CloudRelayProvider {
  /** Stable id used for sync_cursors.peer_key, e.g. "supabase:<project_ref>". */
  readonly peerKey: string;
  /** Human-readable adapter name for Settings. */
  readonly displayName: string;

  /**
   * Probe reachability and key validity. Never call GET /rest/v1/ directly
   * (it returns 401 for publishable keys); use /auth/v1/health or a table route.
   */
  testConnection(): Promise<CloudRelayConnectionResult>;

  /** Pull ordered, user-scoped changes after `since_hlc`. */
  pullChanges(request: PullSyncRequest): Promise<PullSyncResponse>;

  /** Push changes idempotently; returns the accepted count and server max HLC. */
  pushChanges(request: PushSyncRequest): Promise<PushSyncResponse>;

  /** HEAD check for an immutable media blob. */
  hasMedia(sha256: string): Promise<boolean>;

  /** Download a media blob, or null when absent. */
  getMedia(sha256: string): Promise<Uint8Array | null>;

  /** Upload a media blob after the caller verified its SHA-256 locally. */
  putMedia(sha256: string, bytes: Uint8Array, contentType: string): Promise<MediaUploadResult>;
}

/** Minimal structural check for a pulled change before handing it to the LWW engine. */
export function isWireHlcChange(value: unknown): value is HlcChange {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.hlc === "string" &&
    typeof candidate.table_name === "string" &&
    typeof candidate.row_id === "string" &&
    typeof candidate.column_name === "string" &&
    (typeof candidate.value_json === "string" || candidate.value_json === null) &&
    typeof candidate.origin_device_id === "string"
  );
}
