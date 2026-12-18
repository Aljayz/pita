import { z } from "zod";
import { isValidCurrencyCode } from "@pita/shared-schema/currency";

/**
 * Shared primitive schemas. Every monetary field is an INTEGER minor-unit
 * number paired with an ISO-4217 currency code; floats are rejected.
 */

export const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const HLC_PATTERN = /^\d{15}-[0-9a-f]{4}-[0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?$/;
export const DEVICE_ID_PATTERN = /^[0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?$/;
export const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
export const SQL_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export const uuidV7Schema = z.string().regex(UUID_V7_PATTERN, {
  error: "Expected a lowercase UUIDv7 identifier",
});

export const sha256Schema = z.string().regex(SHA256_PATTERN, {
  error: "Expected a lowercase 64-character hex SHA-256 digest",
});

export const hlcSchema = z
  .string()
  .regex(HLC_PATTERN, { error: "Expected HLC format <15-digit wall_ms>-<4-digit hex counter>-<device_id>" });

export const deviceIdSchema = z.string().regex(DEVICE_ID_PATTERN, {
  error: "Device id must be 1-64 lowercase alphanumeric or dash characters",
});

export const currencyCodeSchema = z
  .string()
  .length(3, { error: "Currency code must be 3 letters (ISO-4217), e.g. USD" })
  .refine((value) => isValidCurrencyCode(value), {
    error: "Currency code must be 3 uppercase ISO-4217 letters, e.g. USD",
  });

/** Any safe integer minor-unit amount (can be negative, e.g. opening balances). */
export const minorUnitsSchema = z
  .number({ error: "Amount must be a number in integer minor units" })
  .refine((value) => Number.isSafeInteger(value), {
    error: "Amount must be a safe integer in minor units (no decimals)",
  });

/** Non-negative safe integer minor units (transaction amounts, limits). */
export const nonNegativeMinorUnitsSchema = minorUnitsSchema.refine((value) => value >= 0, {
  error: "Amount must be zero or greater",
});

/** Non-negative integer (counts, sort order, flags). */
export const nonNegativeIntSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value >= 0, { error: "Expected a non-negative integer" });

export const positiveIntSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value >= 1, { error: "Expected a positive integer" });

/** Unix epoch milliseconds. */
export const timestampMsSchema = nonNegativeIntSchema;

/** 0 or 1 boolean-as-integer flag matching SQLite CHECK-free INTEGER flags. */
export const booleanFlagSchema = z.union([z.literal(0), z.literal(1)]);

/** YYYY-MM-DD calendar date that actually exists (rejects 2026-02-30). */
export const ymdSchema = z
  .string()
  .regex(YMD_PATTERN, { error: "Expected a date in YYYY-MM-DD format" })
  .refine((value) => {
    const [year, month, day] = value.split("-").map((part) => Number.parseInt(part, 10));
    if (year === undefined || month === undefined || day === undefined) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    );
  }, { error: "Date does not exist on the calendar" });

export const hhmmSchema = z.string().regex(HHMM_PATTERN, {
  error: "Expected a 24-hour time in HH:MM format",
});

export const hexColorSchema = z.string().regex(HEX_COLOR_PATTERN, {
  error: "Expected a hex color like #0E6B4E",
});

/** Optional nullable short text: trims, allows null, enforces max length. */
export function optionalText(maxLength: number) {
  return z.string().trim().max(maxLength, { error: `Must be at most ${maxLength} characters` }).nullable().optional();
}

export function requiredText(minLength: number, maxLength: number) {
  return z
    .string()
    .trim()
    .min(minLength, { error: `Must be at least ${minLength} character(s)` })
    .max(maxLength, { error: `Must be at most ${maxLength} characters` });
}

/** https:// URL (no credentials); used for logo URLs and Supabase project URLs. */
export const httpsUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.hostname.length > 0
      );
    } catch {
      return false;
    }
  }, { error: "Expected an https:// URL without embedded credentials" });
