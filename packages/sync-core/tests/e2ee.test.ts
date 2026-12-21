import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CLOUD_SETUP_SQL } from "../src";
import {
  E2EE_ENVELOPE_PREFIX,
  E2eeError,
  createCloudE2ee,
  deriveSyncKeyHex,
  e2eeChangeAad,
  isE2eeEnvelope,
  sha256HexBytes,
} from "../src/e2ee";
import { CloudRelayError } from "../src/cloud-relay";
import { createSupabaseCloudRelay } from "../src/supabase-relay";
import type { HlcChange } from "../src/wire";

const KEY_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
const FIXED_NONCE = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const META = {
  hlc: "001766148000000-0001-0193c9f2a1b4",
  table_name: "transactions",
  row_id: "0193c9f2-a1b4-7c3d-8e9f-0123456789ab",
  column_name: "notes",
};

function fixedRandom() {
  return FIXED_NONCE;
}

describe("embedded cloud setup SQL", () => {
  it("matches supabase/setup.sql exactly", () => {
    const fileSql = readFileSync(resolve(__dirname, "../../../supabase/setup.sql"), "utf8");
    expect(CLOUD_SETUP_SQL).toBe(fileSql);
  });
});

describe("cloud e2ee primitives", () => {
  it("derives a stable 256-bit key from passphrase and project URL", () => {
    const keyA = deriveSyncKeyHex("correct horse battery staple", "https://abc.supabase.co", 1000);
    const keyB = deriveSyncKeyHex("correct horse battery staple", "https://abc.supabase.co/", 1000);
    const keyC = deriveSyncKeyHex("correct horse battery staple", "https://def.supabase.co", 1000);
    expect(keyA).toMatch(/^[0-9a-f]{64}$/);
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(() => deriveSyncKeyHex("short", "https://abc.supabase.co")).toThrow(E2eeError);
  });

  it("encrypts and decrypts values with AES-256-GCM and binds AAD", () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const envelope = e2ee.encryptChangeValue('"lunch"', META);
    expect(envelope.startsWith(E2EE_ENVELOPE_PREFIX)).toBe(true);
    expect(isE2eeEnvelope(envelope)).toBe(true);
    expect(envelope).not.toContain("lunch");
    expect(e2ee.decryptChangeValue(envelope, META)).toBe('"lunch"');
    expect(() =>
      e2ee.decryptChangeValue(envelope, { ...META, column_name: "title" }),
    ).toThrow(E2eeError);
    expect(() => e2ee.decryptChangeValue(`${envelope}AA`, META)).toThrow(E2eeError);
  });

  it("round-trips null values, unicode, and legacy plaintext rows", () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const nullEnvelope = e2ee.encryptChangeValue(null, META);
    expect(nullEnvelope.startsWith(E2EE_ENVELOPE_PREFIX)).toBe(true);
    expect(e2ee.decryptChangeValue(nullEnvelope, META)).toBeNull();
    expect(e2ee.decryptChangeValue('"legacy plain"', META)).toBe('"legacy plain"');
    expect(e2ee.decryptChangeValue(null, META)).toBeNull();

    const unicode = e2ee.encryptString("₱1,250.50 🍚", "aad");
    expect(e2ee.decryptString(unicode, "aad")).toBe("₱1,250.50 🍚");
  });

  it("encrypts media bytes, verifies the digest, and rejects tampering", () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const plain = new TextEncoder().encode("receipt-bytes");
    const sha = sha256HexBytes(plain);
    const sealed = e2ee.encryptMedia(plain, sha);
    expect(new TextDecoder().decode(sealed.subarray(0, 9))).toBe("PITAE2EE1");
    expect(e2ee.decryptMedia(sealed, sha)).toEqual(plain);
    expect(() => e2ee.decryptMedia(sealed, "0".repeat(64))).toThrow(E2eeError);
    const tampered = sealed.slice();
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => e2ee.decryptMedia(tampered, sha)).toThrow(E2eeError);
  });

  it("matches a fixed AES-GCM test vector for cross-language desktop compatibility", () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const aad = e2eeChangeAad(META);
    const envelope = e2ee.encryptString('"hello"', aad);
    expect(envelope).toBe(
      "pita-e2ee:v1:AAECAwQFBgcICQoLZWqzd6mK4L5pqH8858aQuFxwGqMbyak",
    );
  });
});

describe("Supabase relay with client-side encryption", () => {
  const HLC = META.hlc;
  const PUBLISHABLE = "sb_publishable_test_key_1234567890";

  function fakeFetch(handler: (call: { url: string; method: string; headers: Record<string, string>; body: unknown }) => Response) {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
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
      } else if (init?.body instanceof Uint8Array) {
        body = init.body;
      }
      const call = {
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

  it("pushes ciphertext, decrypts pull rows, and keeps legacy plaintext readable", async () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const pushedEnvelope = e2ee.encryptChangeValue('"BPI"', {
      hlc: HLC,
      table_name: "institutions",
      row_id: META.row_id,
      column_name: "name",
    });
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.includes("pull_sync_changes")) {
        return jsonResponse([
          {
            hlc: HLC,
            table_name: "institutions",
            row_id: META.row_id,
            column_name: "name",
            value_json: pushedEnvelope,
            origin_device_id: "dev-phone",
          },
          {
            hlc: "001766148000001-0000-dev-phone",
            table_name: "institutions",
            row_id: META.row_id,
            column_name: "short_name",
            value_json: '"Legacy"',
            origin_device_id: "dev-phone",
          },
        ]);
      }
      return jsonResponse([]);
    });
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      userAccessToken: "e30.eyJzdWIiOiJ1c2VyLTEifQ.sig",
      fetchImpl,
      e2ee,
    });

    const change: HlcChange = {
      hlc: HLC,
      table_name: "institutions",
      row_id: META.row_id,
      column_name: "name",
      value_json: '"BPI"',
      origin_device_id: "dev-phone",
    };
    await relay.pushChanges({ changes: [change], origin_device_id: "dev-phone" });
    const pushBody = calls[0]?.body as Array<{ value_json: string }>;
    expect(pushBody[0]?.value_json.startsWith(E2EE_ENVELOPE_PREFIX)).toBe(true);
    expect(JSON.stringify(pushBody)).not.toContain("BPI");

    const pulled = await relay.pullChanges({ since_hlc: null, limit: 50 });
    expect(pulled.changes[0]?.value_json).toBe('"BPI"');
    expect(pulled.changes[1]?.value_json).toBe('"Legacy"');

    const wrongKeyRelay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      userAccessToken: "e30.eyJzdWIiOiJ1c2VyLTEifQ.sig",
      fetchImpl,
      e2ee: createCloudE2ee("f".repeat(64), { randomBytes: fixedRandom }),
    });
    await expect(wrongKeyRelay.pullChanges({ since_hlc: null, limit: 50 })).rejects.toMatchObject({
      code: "decryption",
    });
    await expect(wrongKeyRelay.pullChanges({ since_hlc: null, limit: 50 })).rejects.toBeInstanceOf(
      CloudRelayError,
    );
  });

  it("uploads encrypted media bytes and decrypts downloads with digest verification", async () => {
    const e2ee = createCloudE2ee(KEY_HEX, { randomBytes: fixedRandom });
    const plain = new Uint8Array([104, 105, 33]);
    const sha = sha256HexBytes(plain);
    let uploaded: Uint8Array | null = null;
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === "POST" && call.url.includes("/storage/v1/object/")) {
        uploaded = call.body as Uint8Array;
        return jsonResponse({ Key: `user-1/${sha}` });
      }
      if (call.method === "GET" && call.url.includes("/storage/v1/object/")) {
        return new Response((uploaded ?? new Uint8Array()) as unknown as BodyInit, {
          status: 200,
        });
      }
      if (call.method === "HEAD") return new Response(null, { status: 404 });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const relay = createSupabaseCloudRelay({
      projectUrl: "https://abcdefghijklmnop.supabase.co",
      publishableKey: PUBLISHABLE,
      userAccessToken: "e30.eyJzdWIiOiJ1c2VyLTEifQ.sig",
      fetchImpl,
      e2ee,
    });

    expect(await relay.hasMedia(sha)).toBe(false);
    await relay.putMedia(sha, plain, "image/png");
    expect(uploaded).not.toBeNull();
    expect(uploaded).not.toEqual(plain);
    expect(await relay.getMedia(sha)).toEqual(plain);
    expect(calls.filter((call) => call.url.includes("/storage/v1/object/"))).toHaveLength(3);
  });
});
