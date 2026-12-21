import { describe, expect, it } from "vitest";
import {
  hlcChangeSchema,
  peerKeySchema,
  pullSyncRequestSchema,
  pushSyncRequestSchema,
  syncHealthResponseSchema,
  syncModeSchema,
} from "../src";

const HLC = "001766148000000-000a-0193c9f2a1b4";
const HLC_2 = "001766148000001-0000-0193c9f2a1b4";
const ROW_ID = "0193c9f2-a1b4-7c3d-8e9f-0123456789ab";
const DEVICE = "0193c9f2a1b4";

function change(overrides: Record<string, unknown> = {}) {
  return {
    hlc: HLC,
    table_name: "transactions",
    row_id: ROW_ID,
    column_name: "amount_minor",
    value_json: "125050",
    origin_device_id: DEVICE,
    ...overrides,
  };
}

describe("hlcChangeSchema", () => {
  it("accepts a valid field change", () => {
    expect(hlcChangeSchema.safeParse(change()).success).toBe(true);
    expect(hlcChangeSchema.safeParse(change({ value_json: null })).success).toBe(true);
    expect(hlcChangeSchema.safeParse(change({ value_json: JSON.stringify(null) })).success).toBe(true);
  });

  it("rejects local-only tables and non-allowlisted columns", () => {
    expect(hlcChangeSchema.safeParse(change({ table_name: "hlc_changes" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ table_name: "sync_cursors" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ table_name: "local_media_state" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ column_name: "id" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ column_name: "updated_hlc" })).success).toBe(false);
  });

  it("rejects non-scalar or malformed value_json", () => {
    expect(hlcChangeSchema.safeParse(change({ value_json: '{"a":1}' })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ value_json: "[1,2]" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ value_json: "not json" })).success).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ value_json: '"text"' })).success).toBe(true);
  });

  it("uses sha256 row ids for media_assets and UUIDv7 elsewhere", () => {
    const sha = "b".repeat(64);
    expect(
      hlcChangeSchema.safeParse(change({ table_name: "media_assets", row_id: sha, column_name: "byte_size" }))
        .success,
    ).toBe(true);
    expect(
      hlcChangeSchema.safeParse(change({ table_name: "media_assets", row_id: "bad", column_name: "byte_size" }))
        .success,
    ).toBe(false);
    expect(hlcChangeSchema.safeParse(change({ row_id: "row-1" })).success).toBe(false);
  });
});

describe("sync payload schemas", () => {
  it("defaults and bounds pull limits", () => {
    expect(pullSyncRequestSchema.parse({ since_hlc: null }).limit).toBe(500);
    expect(pullSyncRequestSchema.safeParse({ since_hlc: null, limit: 1000 }).success).toBe(true);
    expect(pullSyncRequestSchema.safeParse({ since_hlc: null, limit: 0 }).success).toBe(false);
    expect(pullSyncRequestSchema.safeParse({ since_hlc: null, limit: 1001 }).success).toBe(false);
    expect(pullSyncRequestSchema.safeParse({ since_hlc: HLC, limit: 500 }).success).toBe(true);
  });

  it("requires pushed changes to match origin_device_id", () => {
    const ok = pushSyncRequestSchema.safeParse({ changes: [change()], origin_device_id: DEVICE });
    expect(ok.success).toBe(true);
    const bad = pushSyncRequestSchema.safeParse({
      changes: [change(), change({ hlc: HLC_2, origin_device_id: "other" })],
      origin_device_id: DEVICE,
    });
    expect(bad.success).toBe(false);
  });

  it("validates health responses and sync modes", () => {
    expect(
      syncHealthResponseSchema.safeParse({
        device_id: DEVICE,
        schema_version: 1,
        max_hlc: HLC,
        app_version: "0.1.0",
      }).success,
    ).toBe(true);
    expect(
      syncHealthResponseSchema.safeParse({
        device_id: DEVICE,
        schema_version: 1,
        max_hlc: null,
        app_version: "0.1.0",
      }).success,
    ).toBe(true);
    expect(syncModeSchema.safeParse("local_only").success).toBe(true);
    expect(syncModeSchema.safeParse("tailscale_only").success).toBe(true);
    expect(syncModeSchema.safeParse("tailscale_plus_cloud").success).toBe(false);
    expect(syncModeSchema.safeParse("lan").success).toBe(false);
  });
});

describe("peerKeySchema", () => {
  it("accepts tailscale peer keys only", () => {
    expect(peerKeySchema.safeParse(`tailscale:${DEVICE}`).success).toBe(true);
    expect(peerKeySchema.safeParse("supabase:abcdefghijklmnopqrst").success).toBe(false);
    expect(peerKeySchema.safeParse("tailscale:").success).toBe(false);
    expect(peerKeySchema.safeParse("http:foo").success).toBe(false);
  });
});
