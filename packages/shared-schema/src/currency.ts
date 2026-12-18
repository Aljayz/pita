/**
 * Integer minor-unit currency helpers.
 *
 * Invariant: every monetary amount in Pita is stored as an INTEGER of minor
 * units (e.g. 125050 = 1250.50 for a 2-decimal currency) plus an ISO-4217 code.
 * Floating-point math must never touch stored amounts; parsing and formatting
 * below use string arithmetic only.
 */

const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF",
  "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF",
]);

const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

const FOUR_DECIMAL = new Set(["CLF", "UYW"]);

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;
const AMOUNT_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

export type CurrencyCode = string;

/** Number of decimal digits used by a currency (2 by default). */
export function getCurrencyExponent(currencyCode: string): number {
  const code = currencyCode.trim().toUpperCase();
  if (!CURRENCY_CODE_RE.test(code)) {
    throw new RangeError(`Invalid ISO-4217 currency code: ${JSON.stringify(currencyCode)}`);
  }
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  if (FOUR_DECIMAL.has(code)) return 4;
  return 2;
}

export function isValidCurrencyCode(value: unknown): value is string {
  return typeof value === "string" && CURRENCY_CODE_RE.test(value);
}

/** Convert a major-unit decimal string (e.g. "1,250.50" without separators) to exact minor units. */
export function parseAmountToMinor(input: string, currencyCode: string): number {
  const exponent = getCurrencyExponent(currencyCode);
  const raw = input.trim();
  const match = AMOUNT_RE.exec(raw);
  if (!match) {
    throw new RangeError(`Invalid monetary amount: ${JSON.stringify(input)}`);
  }
  const sign = match[1] === "-" ? -1 : 1;
  const whole = match[2] ?? "0";
  const fraction = match[3] ?? "";

  if (fraction.length > exponent) {
    throw new RangeError(
      `Amount ${JSON.stringify(input)} has more than ${exponent} decimal place(s) for ${currencyCode.toUpperCase()}`,
    );
  }
  const paddedFraction = fraction.padEnd(exponent, "0");
  const digits = `${whole}${paddedFraction}`.replace(/^0+(?=\d)/, "");
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor) || !Number.isSafeInteger(sign * minor)) {
    throw new RangeError(`Amount ${JSON.stringify(input)} exceeds safe integer minor units`);
  }
  return sign * minor === 0 ? 0 : sign * minor;
}

/** Convert integer minor units to a plain decimal string (e.g. -125050 -> "-1250.50"). */
export function minorToMajorString(amountMinor: number, currencyCode: string): string {
  assertSafeMinorUnits(amountMinor);
  const exponent = getCurrencyExponent(currencyCode);
  const negative = amountMinor < 0;
  const absolute = Math.abs(amountMinor);
  const digits = String(absolute);
  if (exponent === 0) return `${negative ? "-" : ""}${digits}`;
  const padded = digits.padStart(exponent + 1, "0");
  const whole = padded.slice(0, padded.length - exponent);
  const fraction = padded.slice(padded.length - exponent);
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/** Format integer minor units for display with Intl (locale-aware symbol and grouping). */
export function formatMinor(
  amountMinor: number,
  currencyCode: string,
  locale?: string | string[],
): string {
  const code = currencyCode.trim().toUpperCase();
  const exponent = getCurrencyExponent(code);
  const value = Number(minorToMajorString(amountMinor, code));
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: code,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
  return formatter.format(value === 0 ? 0 : value);
}

export function assertSafeMinorUnits(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(`Monetary amount must be a safe integer minor-unit value, got ${String(amountMinor)}`);
  }
}

/** True when the value is an integer number that can be stored as INTEGER minor units. */
export function isSafeMinorUnits(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Value of one major unit in minor units (100 for USD, 1 for JPY, 1000 for KWD). */
export function minorUnitScale(currencyCode: string): number {
  return 10 ** getCurrencyExponent(currencyCode);
}
