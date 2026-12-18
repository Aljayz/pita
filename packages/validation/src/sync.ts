import { z } from "zod";
import { isSyncableColumn, isSyncableTable } from "@pita/sync-core";
import { DEFAULT_PULL_LIMIT, MAX_PULL_LIMIT } from "@pita/sync-core";
import {
  booleanFlagSchema,
  deviceIdSchema,
  hlcSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  requiredText,
  sha256Schema,
  UUID_V7_PATTERN,
  uuidV7Schema,
} from "./common";

/**
 * Wire payload schemas shared by the Tailscale P2P listener, the in-app sync
 * engine and optional cloud relays. Field names are snake_case and match
 * packages/sync-core/src/wire.ts.
 */

export const syncModeSchema = z.enum(["local_only", "tailscale_only", "tailscale_plus_cloud"]);

/** Peer key for sync_cursors: 'tailscale:<device_id>' or 'supabase:<project_ref>'. */
export const PEER_KEY_PATTERN = /^(?:tailscale:[0-9a-z][0-9a-z-]{0,63}|supabase:[a-z0-9-]{1,64})$/;
export const peerKeySchema = z
  .string()
  .regex(PEER_KEY_PATTERN, {
    error: "Peer key must be 'tailscale:<device_id>' or 'supabase:<project_ref>'",
  });

function isJsonScalar(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      parsed === null ||
      typeof parsed === "string" ||
      typeof parsed === "number" ||
      typeof parsed === "boolean"
    );
  } catch {
    return false;
  }
}

export const hlcChangeSchema = z
  .object({
    hlc: hlcSchema,
    table_name: z.string().min(1).max(64),
    row_id: z.string().min(1).max(64),
    column_name: z.string().min(1).max(64),
    /** JSON-encoded scalar value (string, number, boolean, null) or null for SQL NULL. */
    value_json: z.string().nullable(),
    origin_device_id: deviceIdSchema,
    applied_locally: booleanFlagSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (!isSyncableTable(value.table_name)) {
      ctx.addIssue({
        code: "custom",
        path: ["table_name"],
        message: `Table '${value.table_name}' is not syncable (allowed: domain tables only; hlc_changes, sync_cursors and local_media_state are local-only)`,
      });
      return;
    }
    if (!isSyncableColumn(value.table_name, value.column_name)) {
      ctx.addIssue({
        code: "custom",
        path: ["column_name"],
        message: `Column '${value.column_name}' is not a syncable field on ${value.table_name}`,
      });
    }
    if (value.table_name === "media_assets") {
      if (!sha256Schema.safeParse(value.row_id).success) {
        ctx.addIssue({
          code: "custom",
          path: ["row_id"],
          message: "media_assets row_id must be a lowercase SHA-256 digest",
        });
      }
    } else if (!UUID_V7_PATTERN.test(value.row_id)) {
      ctx.addIssue({
        code: "custom",
        path: ["row_id"],
        message: "row_id must be a lowercase UUIDv7 identifier",
      });
    }
    if (value.value_json !== null && !isJsonScalar(value.value_json)) {
      ctx.addIssue({
        code: "custom",
        path: ["value_json"],
        message: "value_json must be a JSON-encoded string, number, boolean or null",
      });
    }
  });

export const pullSyncRequestSchema = z.object({
  since_hlc: hlcSchema.nullable(),
  limit: z
    .number()
    .refine((value) => Number.isSafeInteger(value) && value >= 1 && value <= MAX_PULL_LIMIT, {
      error: `limit must be an integer between 1 and ${MAX_PULL_LIMIT}`,
    })
    .default(DEFAULT_PULL_LIMIT),
});

export const pullSyncResponseSchema = z.object({
  changes: z.array(hlcChangeSchema).max(MAX_PULL_LIMIT),
  has_more: z.boolean(),
});

export const pushSyncRequestSchema = z
  .object({
    changes: z
      .array(hlcChangeSchema)
      .max(MAX_PULL_LIMIT * 5, { error: "Push batch is too large; split it into smaller batches" }),
    origin_device_id: deviceIdSchema,
  })
  .superRefine((value, ctx) => {
    value.changes.forEach((change, index) => {
      if (change.origin_device_id !== value.origin_device_id) {
        ctx.addIssue({
          code: "custom",
          path: ["changes", index, "origin_device_id"],
          message: "Pushed changes must all originate from origin_device_id",
        });
      }
    });
  });

export const pushSyncResponseSchema = z.object({
  accepted_count: nonNegativeIntSchema,
  server_max_hlc: hlcSchema.nullable(),
});

export const syncHealthResponseSchema = z.object({
  device_id: deviceIdSchema,
  schema_version: positiveIntSchema,
  max_hlc: hlcSchema.nullable(),
  app_version: requiredText(1, 64),
});

export type HlcChangePayload = z.infer<typeof hlcChangeSchema>;
export type PullSyncRequestPayload = z.infer<typeof pullSyncRequestSchema>;
export type PullSyncResponsePayload = z.infer<typeof pullSyncResponseSchema>;
export type PushSyncRequestPayload = z.infer<typeof pushSyncRequestSchema>;
export type PushSyncResponsePayload = z.infer<typeof pushSyncResponseSchema>;
export type SyncHealthResponsePayload = z.infer<typeof syncHealthResponseSchema>;
