/**
 * Wire types shared by the Tailscale P2P transport and optional cloud relays.
 * Field names are snake_case to match the SQLite schema and HTTP JSON payloads.
 */

export interface HlcChange {
  hlc: string;
  table_name: string;
  row_id: string;
  column_name: string;
  /** JSON-encoded scalar value (string, number or null), or null for SQL NULL. */
  value_json: string | null;
  origin_device_id: string;
  /** 1 when the change was produced locally (outbox), 0 when received from a peer. */
  applied_locally?: number;
}

export type SyncMode = "local_only" | "tailscale_only" | "tailscale_plus_cloud";

export interface PullSyncRequest {
  since_hlc: string | null;
  limit: number;
}

export interface PullSyncResponse {
  changes: HlcChange[];
  has_more: boolean;
}

export interface PushSyncRequest {
  changes: HlcChange[];
  origin_device_id: string;
}

export interface PushSyncResponse {
  accepted_count: number;
  server_max_hlc: string | null;
}

export interface SyncHealthResponse {
  device_id: string;
  schema_version: number;
  max_hlc: string | null;
  app_version: string;
}

export const DEFAULT_PULL_LIMIT = 500;
export const MAX_PULL_LIMIT = 1000;
export const DEFAULT_SYNC_PORT = 47821;
