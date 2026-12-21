import { describe, expect, it } from "vitest";
import {
  buildCloudQr,
  isValidSupabasePublishableKey,
  parseCloudQr,
  SUPABASE_PUBLISHABLE_KEY_PREFIX,
  supabaseConnectionSchema,
  supabasePeerKey,
  supabaseProjectRefFromUrl,
  supabaseProjectUrlSchema,
  validateSupabasePublishableKey,
} from "../src";

const VALID_KEY = `${SUPABASE_PUBLISHABLE_KEY_PREFIX}abcdefgh_1234567890-ABCDEF`;

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("validateSupabasePublishableKey", () => {
  it("accepts a publishable key and trims whitespace", () => {
    expect(validateSupabasePublishableKey(`  ${VALID_KEY}  `)).toEqual({ ok: true, key: VALID_KEY });
    expect(isValidSupabasePublishableKey(VALID_KEY)).toBe(true);
  });

  it("hard-blocks sb_secret_ keys", () => {
    const result = validateSupabasePublishableKey("sb_secret_abcdefgh_1234567890");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("secret_key");
  });

  it("hard-blocks service_role strings and legacy service_role JWTs", () => {
    const raw = validateSupabasePublishableKey("service_role");
    expect(raw.ok).toBe(false);
    if (!raw.ok) expect(raw.reason).toBe("service_role");

    const jwt = validateSupabasePublishableKey(fakeJwt({ role: "service_role", iss: "supabase" }));
    expect(jwt.ok).toBe(false);
    if (!jwt.ok) expect(jwt.reason).toBe("service_role");
  });

  it("rejects empty, legacy anon JWT and arbitrary values", () => {
    const empty = validateSupabasePublishableKey("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.reason).toBe("empty");

    const anon = validateSupabasePublishableKey(fakeJwt({ role: "anon" }));
    expect(anon.ok).toBe(false);
    if (!anon.ok) expect(anon.reason).toBe("not_publishable");

    const other = validateSupabasePublishableKey("sk-proj-whatever");
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.reason).toBe("not_publishable");
  });

  it("rejects too-short publishable values", () => {
    expect(isValidSupabasePublishableKey("sb_publishable_short")).toBe(false);
  });
});

describe("Supabase project URL", () => {
  it("strips trailing slashes and extracts the project ref", () => {
    expect(supabaseProjectUrlSchema.parse("https://abcdefghijklmnopqrst.supabase.co/")).toBe(
      "https://abcdefghijklmnopqrst.supabase.co",
    );
    expect(supabaseProjectRefFromUrl("https://abcdefghijklmnopqrst.supabase.co")).toBe(
      "abcdefghijklmnopqrst",
    );
    expect(supabasePeerKey("https://abcdefghijklmnopqrst.supabase.co")).toBe(
      "supabase:abcdefghijklmnopqrst",
    );
  });

  it("rejects http, credentials, paths, queries and non-URLs", () => {
    for (const value of [
      "http://abcdefghijklmnopqrst.supabase.co",
      "https://user:pass@abcdefghijklmnopqrst.supabase.co",
      "https://abcdefghijklmnopqrst.supabase.co/rest/v1",
      "https://abcdefghijklmnopqrst.supabase.co?apikey=x",
      "not a url",
    ]) {
      expect(supabaseProjectUrlSchema.safeParse(value).success).toBe(false);
    }
  });

  it("validates a full connection and rejects secret keys with an issue message", () => {
    expect(
      supabaseConnectionSchema.safeParse({
        projectUrl: "https://abcdefghijklmnopqrst.supabase.co",
        publishableKey: VALID_KEY,
      }).success,
    ).toBe(true);

    const bad = supabaseConnectionSchema.safeParse({
      projectUrl: "https://abcdefghijklmnopqrst.supabase.co",
      publishableKey: "sb_secret_abcdefgh_1234567890",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toContain("Row-Level Security");
    }
  });
});

describe("cloud pairing QR", () => {
  it("round-trips project URL, publishable key and passphrase", () => {
    const qr = buildCloudQr({
      projectUrl: "https://abcdefghijklmnopqrst.supabase.co/",
      publishableKey: VALID_KEY,
      passphrase: "correct horse battery staple",
    });
    expect(parseCloudQr(qr)).toEqual({
      ok: true,
      payload: {
        projectUrl: "https://abcdefghijklmnopqrst.supabase.co",
        publishableKey: VALID_KEY,
        passphrase: "correct horse battery staple",
      },
    });
  });

  it("rejects secret keys, weak passphrases and other QR payloads", () => {
    expect(() =>
      buildCloudQr({
        projectUrl: "https://abcdefghijklmnopqrst.supabase.co",
        publishableKey: "sb_secret_abcdefgh_1234567890",
        passphrase: "correct horse battery staple",
      }),
    ).toThrow(/secret key/i);
    expect(
      parseCloudQr(
        `pita://cloud?v=1&url=${encodeURIComponent("https://abcdefghijklmnopqrst.supabase.co")}&key=${encodeURIComponent(VALID_KEY)}&pass=short`,
      ).ok,
    ).toBe(false);
    expect(parseCloudQr("pita://pair?v=1&endpoint=http://x&secret=abcdefghijklmnop").ok).toBe(false);
  });
});
