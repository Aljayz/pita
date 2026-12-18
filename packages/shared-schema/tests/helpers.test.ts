import { describe, expect, it } from "vitest";
import {
  SQLCIPHER_UNAVAILABLE_MESSAGE,
  assertCipherAvailable,
  buildPragmaKeySql,
  buildRawKeyPragmaHex,
  escapeSqlLiteral,
} from "../src/sqlcipher";
import { generateUuidV7, isUuidV7, uuidV7Timestamp } from "../src/uuidv7";
import { DEFAULT_CATEGORIES, buildSeedCategories } from "../src/seed";

describe("UUIDv7", () => {
  it("generates valid, time-ordered identifiers", () => {
    const a = generateUuidV7(1_766_148_000_000);
    const b = generateUuidV7(1_766_148_000_001);
    expect(isUuidV7(a)).toBe(true);
    expect(isUuidV7(b)).toBe(true);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidV7Timestamp(a)).toBe(1_766_148_000_000);
    expect(uuidV7Timestamp(b)).toBe(1_766_148_000_001);
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 500 }, () => generateUuidV7())).size).toBe(500);
  });

  it("rejects non-v7 values", () => {
    expect(isUuidV7("018f4f4e-8c1a-7000-8000-000000000000")).toBe(true);
    expect(isUuidV7("018f4f4e-8c1a-4000-8000-000000000000")).toBe(false);
    expect(isUuidV7("018F4F4E-8C1A-7000-8000-000000000000")).toBe(false);
    expect(isUuidV7("not-a-uuid")).toBe(false);
    expect(uuidV7Timestamp("nope")).toBeNull();
    expect(() => generateUuidV7(-1)).toThrow(RangeError);
  });
});

describe("SQLCipher helpers", () => {
  it("requires a cipher_version row before keying", async () => {
    const okDb = { getFirstAsync: async <T>() => ({ cipher_version: "4.7.0 community" }) as T };
    await expect(assertCipherAvailable(okDb)).resolves.toBe("4.7.0 community");

    const plainDb = { getFirstAsync: async <T>() => ({ cipher_version: "" }) as T };
    await expect(assertCipherAvailable(plainDb)).rejects.toThrow(SQLCIPHER_UNAVAILABLE_MESSAGE);

    const nullDb = { getFirstAsync: async <T>() => null as T };
    await expect(assertCipherAvailable(nullDb)).rejects.toThrow(/SQLCipher unavailable/);
  });

  it("escapes SQL literals and validates raw keys", () => {
    expect(escapeSqlLiteral("it's")).toBe("it''s");
    expect(() => escapeSqlLiteral("a\u0000b")).toThrow(RangeError);
    expect(buildPragmaKeySql("it's")).toBe("PRAGMA key = 'it''s'");
    const raw = "a".repeat(64);
    expect(buildRawKeyPragmaHex(raw)).toBe("PRAGMA key = \"x'" + raw + "'\"");
    expect(() => buildRawKeyPragmaHex("A".repeat(64))).toThrow(RangeError);
    expect(() => buildRawKeyPragmaHex("a".repeat(63))).toThrow(RangeError);
  });
});

describe("seed defaults", () => {
  it("builds deterministic default categories", () => {
    let n = 0;
    const rows = buildSeedCategories({ newId: () => `id-${++n}`, hlc: "000000000000001-0000-dev" });
    expect(rows).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(rows[0]).toEqual({
      id: "id-1",
      parent_id: null,
      name: "Groceries",
      direction: "expense",
      icon_name: "shopping-cart",
      color_hex: "#0E6B4E",
      sort_order: 10,
      updated_hlc: "000000000000001-0000-dev",
      deleted_at: null,
    });
    expect(rows.some((r) => r.direction === "income")).toBe(true);
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
    expect(rows.every((r) => /^#[0-9A-F]{6}$/i.test(r.color_hex))).toBe(true);
  });

  it("uses UUIDv7 ids by default and rejects duplicate ids", () => {
    const rows = buildSeedCategories({ hlc: "h" });
    expect(rows.every((r) => isUuidV7(r.id))).toBe(true);
    expect(() => buildSeedCategories({ newId: () => "same", hlc: "h" })).toThrow(/duplicate/);
  });
});
