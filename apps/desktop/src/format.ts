import { formatMinor, minorToMajorString } from "@pita/shared-schema/currency";
import {
  BASELINE_CURRENCY,
  canConvertCurrency,
  convertMinor,
  parseUserAmountToMinor,
} from "@pita/shared-schema/finance";

export type ParseAmountResult =
  | { ok: true; minor: number; preview: string }
  | { ok: false; error: string };

export function tryParseAmount(input: string, currencyCode: string): ParseAmountResult {
  try {
    const minor = parseUserAmountToMinor(input, currencyCode);
    return { ok: true, minor, preview: formatMinor(minor, currencyCode) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function minorToInput(minor: number, currencyCode: string): string {
  return minorToMajorString(minor, currencyCode);
}

/** Convert a minor amount to the PHP baseline for display only. Returns null if no rate exists. */
export function convertToBaseOrNull(amountMinor: number, currencyCode: string): number | null {
  try {
    if (!canConvertCurrency(currencyCode, BASELINE_CURRENCY)) return null;
    return convertMinor(amountMinor, currencyCode, BASELINE_CURRENCY);
  } catch {
    return null;
  }
}

export function convertCurrencyAmountsTo(
  amounts: ReadonlyArray<{ currencyCode: string; amountMinor: number }>,
  targetCurrency: string,
): { totalMinor: number; convertedAny: boolean; missingCurrency: boolean } {
  let total = 0;
  let convertedAny = false;
  let missingCurrency = false;
  for (const entry of amounts) {
    try {
      if (!canConvertCurrency(entry.currencyCode, targetCurrency)) {
        missingCurrency = true;
        continue;
      }
      total += convertMinor(entry.amountMinor, entry.currencyCode, targetCurrency);
      convertedAny = true;
    } catch {
      missingCurrency = true;
    }
  }
  return { totalMinor: total, convertedAny, missingCurrency };
}

export function sumToBaseMinor(
  amounts: ReadonlyArray<{ currencyCode: string; amountMinor: number }>,
): { totalMinor: number; convertedAny: boolean; missingCurrency: boolean } {
  return convertCurrencyAmountsTo(amounts, BASELINE_CURRENCY);
}

export function formatApproxBase(totalBaseMinor: number): string {
  return `≈ ${formatMinor(totalBaseMinor, BASELINE_CURRENCY)}`;
}

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const compactDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatDate(ms: number): string {
  return shortDateFormatter.format(new Date(ms));
}

export function formatCompactDate(ms: number): string {
  return compactDateFormatter.format(new Date(ms));
}

export function formatTime(ms: number | null): string {
  if (ms === null) return "Never";
  const diff = Math.max(0, Date.now() - ms);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 30) return "Just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return timeFormatter.format(new Date(ms));
}

export function formatClock(ms: number): string {
  return timeFormatter.format(new Date(ms));
}

export function formatShortHash(hash: string, length = 12): string {
  return hash.length <= length ? hash : `${hash.slice(0, length)}…`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateInputFromMs(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function todayInput(): string {
  return dateInputFromMs(Date.now());
}

/** Parse a local YYYY-MM-DD date at local noon, avoiding UTC boundary shifts. */
export function msFromDateInput(input: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

export function todayYmd(): string {
  return dateInputFromMs(Date.now());
}

export function monthWindow(): { startMs: number; endMs: number; label: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0);
  const label = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(now);
  return { startMs: start.getTime(), endMs: end.getTime(), label };
}

export function formatYmdLabel(ymd: string): string {
  const ms = msFromDateInput(ymd);
  if (ms === null) return ymd;
  return compactDateFormatter.format(new Date(ms));
}

export function formatDueLabel(daysUntil: number): string {
  if (daysUntil < 0) return `${Math.abs(daysUntil)}d overdue`;
  if (daysUntil === 0) return "Due today";
  if (daysUntil === 1) return "Tomorrow";
  return `In ${daysUntil} days`;
}

export { formatMinor, BASELINE_CURRENCY };
