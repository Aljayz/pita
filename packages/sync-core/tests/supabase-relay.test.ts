import { describe, expect, it } from "vitest";
import { CloudRelayError } from "../src/cloud-relay";
import { createSupabaseCloudRelay, assertSupabasePublishableKey } from "../src/supabase-relay";
import type { HlcChange } from "../src/wire";

const HLC = "001766148000000-0001-0193c9f2a1b4";
const ROW_ID = "0193c9f2-a1b4-7c3d-8e9f-0123456789ab";
const PUBLISHABLE = "sb_publishable_test_key_1234567890";

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(handler: (call: RecordedCall) => Response): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key.toLowerCase()] = value;
      }
    }
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: RecordedCall = {
      url: typeof input === "string" ? input : input.toString(),
      method: init?.method ?? "GET",
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Supabase CloudRelayProvider strict key guard", () => {
  it("immediately rejects sb_secret_ keys before any network call", () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
    expect(() =>
      createSupabaseCloudRelay({
        projectUrl: "https://abcdefghijklmnop.supabase.co",
        publishableKey: "sb_secret_do_not_use_1234567890",
        fetchImpl,
      }),
    ).toThrow(CloudRelayError);
    expect(calls).toHaveLength(0);
    expect(() => assertSupabasePublishableKey("sb_secret_abcdefgh")).toThrow(/secret keys/i);
  });

  it("rejects legacy anon keys, service_role keys, empty keys and invalid project URLs", () => {
    const badKeys = [
      "",
      "   ",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.sig",
      "sb_publishable_short",
      "sb_service_role_12345678",
      "sk_live_12345678",
    ];
    for (const key of badKeys) {
      expect(() => assertSupabasePublishableKey(key)).toThrow(CloudRelayError);
    }
    expect(() =>
      createSupabaseCloudRelay({
        projectUrl: "http://abcdefghijklmnop.supabase.co",
        publishableKey: PUBLISHABLE,
      }),
    ).toThrow(/Supabase project base URL/);
  });

  it("accepts sb_publishable_ keys and derives a stable peer key", () => {
    expect(assertSupabasePublishableKey(`  ${PUBLISHABLE}  `)).toBe(PUBLISHABLE);
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
    });
    expect(relay.peerKey).toBe("supabase:abcdefghijklmnop");
  });
});

describe("Supabase CloudRelayProvider push/pull and media", () => {
  it("pulls via the pull_sync_changes RPC and maps rows to remote changes", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse([
        {
          user_id: "user-1",
          hlc: HLC,
          table_name: "institutions",
          row_id: ROW_ID,
          column_name: "name",
          value_json: '"BPI"',
          origin_device_id: "dev-phone",
          created_at: "2026-12-19T00:00:00Z",
        },
      ]),
    );
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      fetchImpl,
    });

    const result = await relay.pullChanges({ since_hlc: "001766147000000-0000-000000000000", limit: 25 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://abcdefghijklmnop.supabase.co/rest/v1/rpc/pull_sync_changes");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.apikey).toBe(PUBLISHABLE);
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(calls[0]?.body).toEqual({
      p_since_hlc: "001766147000000-0000-000000000000",
      p_limit: 25,
    });
    expect(result).toEqual({
      changes: [
        {
          hlc: HLC,
          table_name: "institutions",
          row_id: ROW_ID,
          column_name: "name",
          value_json: '"BPI"',
          origin_device_id: "dev-phone",
          applied_locally: 0,
        },
      ],
      has_more: false,
    });
  });

  it("pushes to sync_changes with ignore-duplicates and puts the JWT only on Authorization", async () => {
    const change: HlcChange = {
      hlc: HLC,
      table_name: "institutions",
      row_id: ROW_ID,
      column_name: "name",
      value_json: '"BPI"',
      origin_device_id: "dev-phone",
      applied_locally: 1,
    };
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse([
        {
          user_id: "user-1",
          hlc: HLC,
          table_name: "institutions",
          row_id: ROW_ID,
          column_name: "name",
          value_json: '"BPI"',
          origin_device_id: "dev-phone",
        },
      ]),
    );
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      userAccessToken: "header.payload.signature",
      fetchImpl,
    });

    const result = await relay.pushChanges({ changes: [change], origin_device_id: "dev-phone" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://abcdefghijklmnop.supabase.co/rest/v1/sync_changes?on_conflict=user_id,hlc,table_name,row_id,column_name",
    );
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.apikey).toBe(PUBLISHABLE);
    expect(calls[0]?.headers.authorization).toBe("Bearer header.payload.signature");
    expect(calls[0]?.headers.prefer).toBe("resolution=ignore-duplicates,return=representation");
    expect(calls[0]?.body).toEqual([
      {
        hlc: HLC,
        table_name: "institutions",
        row_id: ROW_ID,
        column_name: "name",
        value_json: '"BPI"',
        origin_device_id: "dev-phone",
      },
    ]);
    expect(result).toEqual({ accepted_count: 1, server_max_hlc: HLC });
  });

  it("rejects mixed origin_device_id batches before calling Supabase", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      fetchImpl,
    });
    await expect(
      relay.pushChanges({
        changes: [
          {
            hlc: HLC,
            table_name: "institutions",
            row_id: ROW_ID,
            column_name: "name",
            value_json: '"BPI"',
            origin_device_id: "other-device",
          },
        ],
        origin_device_id: "dev-phone",
      }),
    ).rejects.toThrow(/origin_device_id/);
    expect(calls).toHaveLength(0);
  });

  it("tests the connection via /auth/v1/health and transfers media through the pita-media bucket", async () => {
    const sha = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith("/auth/v1/health")) return jsonResponse({ ok: true });
      if (call.method === "HEAD") return new Response(null, { status: 404 });
      if (call.method === "POST" && call.url.includes("/storage/v1/object/")) {
        return jsonResponse({ Key: `user-1/${sha}` });
      }
      if (call.method === "GET" && call.url.includes("/storage/v1/object/")) {
        return new Response(new Uint8Array([104, 105]), { status: 200 });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      userAccessToken: "e30.eyJzdWIiOiJ1c2VyLTEifQ.sig",
      fetchImpl,
    });

    const health = await relay.testConnection();
    expect(health).toEqual({ ok: true, status: 200, message: "Connected to your Supabase project." });

    expect(await relay.hasMedia(sha)).toBe(false);
    const upload = await relay.putMedia(sha, new Uint8Array([104, 105]), "image/png");
    expect(upload).toEqual({ sha256: sha, alreadyPresent: false });
    const bytes = await relay.getMedia(sha);
    expect(bytes).toEqual(new Uint8Array([104, 105]));

    const mediaCalls = calls.filter((call) => call.url.includes("/storage/v1/object/"));
    expect(mediaCalls).toHaveLength(3);
    expect(mediaCalls[0]?.url).toBe(
      `https://abcdefghijklmnop.supabase.co/storage/v1/object/pita-media/user-1/${sha}`,
    );
    expect(mediaCalls[1]?.headers["content-type"]).toBe("image/png");
    expect(mediaCalls[1]?.headers["x-upsert"]).toBe("true");
    expect(mediaCalls[1]?.headers.authorization).toBe("Bearer e30.eyJzdWIiOiJ1c2VyLTEifQ.sig");
  });
});
