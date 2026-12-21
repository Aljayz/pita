import {
  CloudRelayError,
  type CloudRelayConnectionResult,
  type CloudRelayProvider,
  type MediaUploadResult,
} from "./cloud-relay";
import type { CloudE2ee } from "./e2ee";
import { E2eeError } from "./e2ee";
import { compareHlc } from "./hlc";
import { isValidSha256Hex } from "./media-cas";
import type { HlcChange, PullSyncRequest, PullSyncResponse, PushSyncRequest, PushSyncResponse } from "./wire";

/**
 * Optional BYO Supabase cloud relay.
 *
 * Uses only the publishable key (`sb_publishable_...`) on the `apikey` header.
 * `sb_secret_...` and service_role keys are rejected before any network call.
 * The user's Auth JWT (when present) goes only on `Authorization`.
 */

export const SUPABASE_PUBLISHABLE_PREFIX = "sb_publishable_";
export const SUPABASE_SECRET_PREFIX = "sb_secret_";
const SUPABASE_PUBLISHABLE_RE = /^sb_publishable_[A-Za-z0-9_-]{8,}$/;
const SUPABASE_MEDIA_BUCKET = "pita-media";

export interface SupabaseCloudRelayOptions {
  projectUrl: string;
  publishableKey: string;
  userAccessToken?: string | null;
  /** Supabase user id used for Storage object paths; derived from the JWT `sub` when omitted. */
  userId?: string | null;
  /** Stable peer key for sync_cursors; defaults to supabase:<project_ref>. */
  peerKey?: string;
  fetchImpl?: typeof fetch;
  storageBucket?: string;
  /** Optional client-side encryption. When set, all values and media are sealed before upload. */
  e2ee?: CloudE2ee | null;
}

/** Hard guard: reject secret/service_role/legacy keys, accept only sb_publishable_.... */
export function assertSupabasePublishableKey(rawKey: string): string {
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (key.startsWith(SUPABASE_SECRET_PREFIX)) {
    throw new CloudRelayError(
      "auth",
      "Supabase secret keys (sb_secret_...) are not allowed. Use your sb_publishable_... key.",
    );
  }
  if (key.toLowerCase().includes("service_role")) {
    throw new CloudRelayError(
      "auth",
      "Supabase service_role keys are not allowed. Use your sb_publishable_... key.",
    );
  }
  if (!key.startsWith(SUPABASE_PUBLISHABLE_PREFIX) || !SUPABASE_PUBLISHABLE_RE.test(key)) {
    throw new CloudRelayError(
      "auth",
      "Only Supabase publishable keys that start with sb_publishable_ are accepted.",
    );
  }
  return key;
}

function normalizeProjectUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new CloudRelayError("not_configured", "Supabase project URL is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new CloudRelayError("not_configured", "Supabase project URL is invalid.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new CloudRelayError(
      "not_configured",
      "Enter only the Supabase project base URL, e.g. https://<project-ref>.supabase.co",
    );
  }
  return parsed.origin;
}

function defaultPeerKey(projectUrl: string): string {
  const url = new URL(projectUrl);
  const hosted = /^([a-z0-9][a-z0-9-]{0,62})\.supabase\.co$/i.exec(url.hostname);
  if (hosted?.[1]) return `supabase:${hosted[1].toLowerCase()}`;
  const slug = url.hostname
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `supabase:${slug || "custom"}`;
}

function decodeJwtSub(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const atobFn = (globalThis as { atob?: (input: string) => string }).atob;
    if (typeof atobFn !== "function") return null;
    const payload: unknown = JSON.parse(atobFn(padded));
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const sub = (payload as Record<string, unknown>).sub;
      return typeof sub === "string" && sub.length > 0 ? sub : null;
    }
    return null;
  } catch {
    return null;
  }
}

function toHlcChange(row: unknown): HlcChange {
  if (!row || typeof row !== "object") {
    throw new CloudRelayError("invalid_response", "Supabase returned a non-object change row.");
  }
  const value = row as Record<string, unknown>;
  if (
    typeof value.hlc !== "string" ||
    typeof value.table_name !== "string" ||
    typeof value.row_id !== "string" ||
    typeof value.column_name !== "string" ||
    typeof value.origin_device_id !== "string" ||
    (value.value_json !== null && value.value_json !== undefined && typeof value.value_json !== "string")
  ) {
    throw new CloudRelayError("invalid_response", "Supabase returned a malformed sync change row.");
  }
  return {
    hlc: value.hlc,
    table_name: value.table_name,
    row_id: value.row_id,
    column_name: value.column_name,
    value_json: (value.value_json as string | null | undefined) ?? null,
    origin_device_id: value.origin_device_id,
    applied_locally: 0,
  };
}

export function createSupabaseCloudRelay(options: SupabaseCloudRelayOptions): CloudRelayProvider {
  const projectUrl = normalizeProjectUrl(options.projectUrl);
  const publishableKey = assertSupabasePublishableKey(options.publishableKey);
  const userAccessToken = options.userAccessToken ?? null;
  const peerKey = options.peerKey ?? defaultPeerKey(projectUrl);
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  const bucket = options.storageBucket ?? SUPABASE_MEDIA_BUCKET;
  const e2ee = options.e2ee ?? null;

  const baseHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { apikey: publishableKey };
    if (userAccessToken) headers.Authorization = `Bearer ${userAccessToken}`;
    return headers;
  };

  const request = async (
    path: string,
    init: RequestInit,
    context: string,
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchImpl(`${projectUrl}${path}`, init);
    } catch (error) {
      throw new CloudRelayError(
        "network",
        `Could not reach Supabase (${context}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new CloudRelayError("auth", `Supabase rejected the request (${context}).`, response.status);
    }
    if (response.status === 429) {
      throw new CloudRelayError("rate_limited", `Supabase rate limit reached (${context}).`, response.status);
    }
    if (response.status >= 500) {
      throw new CloudRelayError("server", `Supabase server error (${context}).`, response.status);
    }
    return response;
  };

  const mediaPath = (sha256: string): string => {
    if (!isValidSha256Hex(sha256)) {
      throw new RangeError("Media sha256 must be 64 lowercase hex characters");
    }
    const userId = options.userId ?? decodeJwtSub(userAccessToken);
    if (!userId) {
      throw new CloudRelayError("auth", "A signed-in Supabase user session is required for media.");
    }
    return `${bucket}/${encodeURIComponent(userId)}/${sha256}`;
  };

  return {
    peerKey,
    displayName: "Supabase cloud relay",

    async testConnection(): Promise<CloudRelayConnectionResult> {
      try {
        const response = await fetchImpl(`${projectUrl}/auth/v1/health`, {
          method: "GET",
          headers: baseHeaders(),
        });
        return {
          ok: response.ok,
          status: response.status,
          message: response.ok
            ? "Connected to your Supabase project."
            : `Supabase health check failed with HTTP ${response.status}.`,
        };
      } catch (error) {
        return {
          ok: false,
          status: null,
          message:
            error instanceof Error ? `Could not reach Supabase: ${error.message}` : "Could not reach Supabase.",
        };
      }
    },

    async pullChanges(pull: PullSyncRequest): Promise<PullSyncResponse> {
      const response = await request(
        "/rest/v1/rpc/pull_sync_changes",
        {
          method: "POST",
          headers: { ...baseHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ p_since_hlc: pull.since_hlc, p_limit: pull.limit }),
        },
        "pull_sync_changes",
      );
      if (!response.ok) {
        throw new CloudRelayError(
          "server",
          `Supabase pull failed with HTTP ${response.status}.`,
          response.status,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new CloudRelayError("invalid_response", "Supabase pull response was not valid JSON.");
      }
      if (!Array.isArray(payload)) {
        throw new CloudRelayError("invalid_response", "Supabase pull response was not an array.");
      }
      let changes = payload.map(toHlcChange);
      if (e2ee) {
        try {
          changes = changes.map((change) => ({
            ...change,
            value_json: e2ee.decryptChangeValue(change.value_json, change),
          }));
        } catch (error) {
          if (error instanceof E2eeError) {
            throw new CloudRelayError("decryption", error.message);
          }
          throw error;
        }
      }
      return { changes, has_more: changes.length >= pull.limit };
    },

    async pushChanges(push: PushSyncRequest): Promise<PushSyncResponse> {
      if (push.changes.some((change) => change.origin_device_id !== push.origin_device_id)) {
        throw new CloudRelayError("auth", "All pushed changes must come from origin_device_id.");
      }
      const rows = push.changes.map((change) => ({
        hlc: change.hlc,
        table_name: change.table_name,
        row_id: change.row_id,
        column_name: change.column_name,
        value_json: e2ee ? e2ee.encryptChangeValue(change.value_json, change) : change.value_json,
        origin_device_id: change.origin_device_id,
      }));
      const response = await request(
        "/rest/v1/sync_changes?on_conflict=user_id,hlc,table_name,row_id,column_name",
        {
          method: "POST",
          headers: {
            ...baseHeaders(),
            "Content-Type": "application/json",
            Prefer: "resolution=ignore-duplicates,return=representation",
          },
          body: JSON.stringify(rows),
        },
        "push sync_changes",
      );
      if (!response.ok) {
        throw new CloudRelayError(
          "server",
          `Supabase push failed with HTTP ${response.status}.`,
          response.status,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new CloudRelayError("invalid_response", "Supabase push response was not valid JSON.");
      }
      const inserted = Array.isArray(payload) ? payload : [];
      let serverMaxHlc: string | null = null;
      for (const row of inserted) {
        const hlc = row && typeof row === "object" ? (row as Record<string, unknown>).hlc : null;
        if (typeof hlc === "string") {
          serverMaxHlc = serverMaxHlc === null || compareHlc(hlc, serverMaxHlc) > 0 ? hlc : serverMaxHlc;
        }
      }
      return { accepted_count: inserted.length, server_max_hlc: serverMaxHlc };
    },

    async hasMedia(sha256: string): Promise<boolean> {
      const response = await request(
        `/storage/v1/object/${mediaPath(sha256)}`,
        { method: "HEAD", headers: baseHeaders() },
        "has media",
      );
      if (response.status === 404) return false;
      if (!response.ok) {
        throw new CloudRelayError("server", `Supabase media check failed with HTTP ${response.status}.`, response.status);
      }
      return true;
    },

    async getMedia(sha256: string): Promise<Uint8Array | null> {
      const response = await request(
        `/storage/v1/object/${mediaPath(sha256)}`,
        { method: "GET", headers: baseHeaders() },
        "get media",
      );
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new CloudRelayError("server", `Supabase media download failed with HTTP ${response.status}.`, response.status);
      }
      const buffer = await response.arrayBuffer();
      const downloaded = new Uint8Array(buffer);
      if (!e2ee) return downloaded;
      try {
        return e2ee.decryptMedia(downloaded, sha256);
      } catch (error) {
        if (error instanceof E2eeError) {
          throw new CloudRelayError("decryption", error.message);
        }
        throw error;
      }
    },

    async putMedia(sha256: string, bytes: Uint8Array, contentType: string): Promise<MediaUploadResult> {
      if (!isValidSha256Hex(sha256)) {
        throw new RangeError("Media sha256 must be 64 lowercase hex characters");
      }
      const uploadBytes = e2ee ? e2ee.encryptMedia(bytes, sha256) : bytes;
      const response = await request(
        `/storage/v1/object/${mediaPath(sha256)}`,
        {
          method: "POST",
          headers: {
            ...baseHeaders(),
            "Content-Type": contentType,
            "x-upsert": "true",
          },
          body: uploadBytes as unknown as BodyInit,
        },
        "put media",
      );
      if (!response.ok) {
        throw new CloudRelayError("server", `Supabase media upload failed with HTTP ${response.status}.`, response.status);
      }
      return { sha256, alreadyPresent: false };
    },
  };
}
