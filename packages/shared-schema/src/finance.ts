import {
  assertSafeMinorUnits,
  getCurrencyExponent,
  isSafeMinorUnits,
  parseAmountToMinor,
} from "./currency";

/**
 * Shared financial calculation helpers.
 *
 * All stored values stay as ISO-4217 integer minor units. Parsing accepts
 * display-formatted strings (currency symbols, grouping commas) but returns
 * exact safe integers. Multi-currency baseline conversion is display-only and
 * never mutates the underlying stored amounts.
 */

export const BASELINE_CURRENCY = "PHP";

/** Indicative PHP value of one major unit, scaled by 1,000,000 (micros). */
export const FALLBACK_FX_RATES_TO_PHP: Readonly<Record<string, number>> = {
  PHP: 1_000_000,
  USD: 58_000_000,
  EUR: 63_000_000,
  GBP: 74_000_000,
  JPY: 380_000,
  SGD: 43_000_000,
  AUD: 38_000_000,
  CAD: 42_000_000,
  HKD: 7_500_000,
  IDR: 3_571,
  MYR: 13_000_000,
  THB: 1_650_000,
  CNY: 8_000_000,
  KRW: 43_000,
  INR: 700_000,
  VND: 2_300,
};

const CURRENCY_TOKEN = "[$€£¥₱₹₩₫฿]|[A-Za-z]{3}";

export type CurrencyRateTable = Readonly<Record<string, number>>;

function normalizeCurrency(currencyCode: string): string {
  const code = currencyCode.trim().toUpperCase();
  getCurrencyExponent(code);
  return code;
}

/**
 * Parse a user-entered display amount into integer minor units.
 * Accepts "$42.50", "₱1,250.50", "USD 42.50", "(12.50)" and "-12.50".
 */
export function parseUserAmountToMinor(input: string, currencyCode: string): number {
  const code = normalizeCurrency(currencyCode);
  let raw = input.trim();
  if (raw.length === 0) {
    throw new RangeError("Enter an amount.");
  }

  let parenthesizedNegative = false;
  if (raw.startsWith("(") && raw.endsWith(")")) {
    parenthesizedNegative = true;
    raw = raw.slice(1, -1).trim();
  }

  const leading = new RegExp(`^(?:${CURRENCY_TOKEN})\\s*`, "i");
  const trailing = new RegExp(`\\s*(?:${CURRENCY_TOKEN})$`, "i");
  raw = raw.replace(leading, "").replace(trailing, "").replace(/\s+/g, "");

  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) {
    throw new RangeError(`Enter a valid amount like 42.50, not ${JSON.stringify(input)}.`);
  }

  const parsed = parseAmountToMinor(raw.replace(/,/g, ""), code);
  const signed = parenthesizedNegative ? -Math.abs(parsed) : parsed;
  if (!isSafeMinorUnits(signed)) {
    throw new RangeError("Amount is too large.");
  }
  return signed === 0 ? 0 : signed;
}

/**
 * Convert integer minor units between currencies for display using an integer
 * rate table (micros of baseline currency per major unit). Uses BigInt
 * arithmetic and rounds half away from zero; throws if a rate is missing.
 */
export function convertMinor(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string = BASELINE_CURRENCY,
  rates: CurrencyRateTable = FALLBACK_FX_RATES_TO_PHP,
): number {
  assertSafeMinorUnits(amountMinor);
  const from = normalizeCurrency(fromCurrency);
  const to = normalizeCurrency(toCurrency);
  if (from === to || amountMinor === 0) return amountMinor;

  const fromRate = rates[from];
  const toRate = rates[to];
  if (!fromRate || !toRate || !Number.isSafeInteger(fromRate) || !Number.isSafeInteger(toRate)) {
    throw new RangeError(`No conversion rate for ${from} -> ${to}.`);
  }

  const fromExponent = getCurrencyExponent(from);
  const toExponent = getCurrencyExponent(to);
  const negative = amountMinor < 0;
  const magnitude = BigInt(Math.abs(amountMinor));
  const numerator = magnitude * BigInt(fromRate) * 10n ** BigInt(toExponent);
  const denominator = BigInt(toRate) * 10n ** BigInt(fromExponent);
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) quotient += 1n;

  const result = Number(quotient) * (negative ? -1 : 1);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError("Converted amount exceeds safe integer minor units.");
  }
  return result === 0 ? 0 : result;
}

/** True when a display conversion rate exists for both currencies. */
export function canConvertCurrency(
  fromCurrency: string,
  toCurrency: string = BASELINE_CURRENCY,
  rates: CurrencyRateTable = FALLBACK_FX_RATES_TO_PHP,
): boolean {
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (from === to) return true;
  return Boolean(rates[from] && rates[to]);
}

export type TransactionKind = "expense" | "income" | "transfer_out" | "transfer_in" | "adjustment";

/** Signed minor-unit impact of one transaction on its account balance. */
export function signedTransactionMinor(kind: TransactionKind, amountMinor: number): number {
  assertSafeMinorUnits(amountMinor);
  if (amountMinor < 0) {
    throw new RangeError("Transaction amounts must be non-negative minor units.");
  }
  return kind === "expense" || kind === "transfer_out" ? -amountMinor : amountMinor;
}

/** opening_balance_minor + sum of signed transaction amounts, in minor units. */
export function computeAccountBalanceMinor(
  openingBalanceMinor: number,
  transactions: readonly { kind: TransactionKind; amountMinor: number }[],
): number {
  assertSafeMinorUnits(openingBalanceMinor);
  let total = BigInt(openingBalanceMinor);
  for (const transaction of transactions) {
    total += BigInt(signedTransactionMinor(transaction.kind, transaction.amountMinor));
  }
  const result = Number(total);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError("Account balance exceeds safe integer minor units.");
  }
  return result;
}

export interface BudgetEnvelopeInput {
  limitMinor: number;
  spentMinor: number;
  rolloverEnabled: boolean;
  /** Unspent balance carried in from the previous period. */
  previousRolloverMinor?: number;
  alertThresholdPct?: number;
}

export type BudgetEnvelopeStatus = "healthy" | "warning" | "over";

export interface BudgetEnvelopeSummary {
  limitMinor: number;
  spentMinor: number;
  /** Unspent balance carried in from the previous period. */
  rolloverInMinor: number;
  /** limit + rolloverIn (the envelope's target balance for the period). */
  availableMinor: number;
  remainingMinor: number;
  /** Unspent amount carried to the next period (0 when rollover is off). */
  rolloverTargetMinor: number;
  spentPct: number;
  overBudgetMinor: number;
  status: BudgetEnvelopeStatus;
}

export function computeBudgetEnvelope(input: BudgetEnvelopeInput): BudgetEnvelopeSummary {
  assertSafeMinorUnits(input.limitMinor);
  assertSafeMinorUnits(input.spentMinor);
  const previous = input.previousRolloverMinor ?? 0;
  assertSafeMinorUnits(previous);
  if (input.limitMinor < 0 || input.spentMinor < 0) {
    throw new RangeError("Budget limits and spending must be non-negative minor units.");
  }

  const rolloverInMinor = input.rolloverEnabled ? Math.max(previous, 0) : 0;
  const availableMinor = input.limitMinor + rolloverInMinor;
  const remainingMinor = availableMinor - input.spentMinor;
  const rolloverTargetMinor = input.rolloverEnabled ? Math.max(remainingMinor, 0) : 0;
  const spentPct = availableMinor > 0 ? Math.round((input.spentMinor * 100) / availableMinor) : input.spentMinor > 0 ? 100 : 0;
  const threshold = input.alertThresholdPct ?? 80;

  let status: BudgetEnvelopeStatus = "healthy";
  if (remainingMinor < 0) status = "over";
  else if (spentPct >= threshold) status = "warning";

  return {
    limitMinor: input.limitMinor,
    spentMinor: input.spentMinor,
    rolloverInMinor,
    availableMinor,
    remainingMinor,
    rolloverTargetMinor,
    spentPct,
    overBudgetMinor: Math.max(-remainingMinor, 0),
    status,
  };
}

/* -------------------------------------------------------------------------- */
/* Recurring bill date projections                                            */
/* -------------------------------------------------------------------------- */

export type CadenceUnit = "day" | "week" | "month" | "year";

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function parseYmdParts(ymd: string): { year: number; month: number; day: number } {
  const match = YMD_RE.exec(ymd);
  if (!match) throw new RangeError(`Invalid YYYY-MM-DD date: ${JSON.stringify(ymd)}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Calendar date does not exist: ${JSON.stringify(ymd)}`);
  }
  return { year, month, day };
}

function formatYmdUtc(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysYmd(ymd: string, days: number): string {
  const { year, month, day } = parseYmdParts(ymd);
  if (!Number.isSafeInteger(days)) throw new RangeError("Day offset must be an integer.");
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return formatYmdUtc(date);
}

/** Advance a calendar date by a recurring cadence, clamping month-end days. */
export function addCadenceYmd(ymd: string, unit: CadenceUnit, interval: number): string {
  if (!Number.isSafeInteger(interval) || interval < 1) {
    throw new RangeError("Cadence interval must be a positive integer.");
  }
  const { year, month, day } = parseYmdParts(ymd);
  switch (unit) {
    case "day":
      return addDaysYmd(ymd, interval);
    case "week":
      return addDaysYmd(ymd, interval * 7);
    case "month":
    case "year": {
      const totalMonths = year * 12 + (month - 1) + (unit === "year" ? interval * 12 : interval);
      const nextYear = Math.floor(totalMonths / 12);
      const nextMonth = (totalMonths % 12) + 1;
      const nextDay = Math.min(day, daysInMonth(nextYear, nextMonth));
      return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
    }
  }
}

function ymdToUtcMs(ymd: string): number {
  const { year, month, day } = parseYmdParts(ymd);
  return Date.UTC(year, month - 1, day);
}

/** Whole calendar days from `fromYmd` to `toYmd` (positive when `toYmd` is later). */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  return Math.round((ymdToUtcMs(toYmd) - ymdToUtcMs(fromYmd)) / DAY_MS);
}

export interface RecurringBillProjectionInput {
  id: string;
  name: string;
  amountMinor: number;
  currencyCode: string;
  cadenceUnit: CadenceUnit;
  cadenceInterval: number;
  nextDueYmd: string;
  isPaused?: boolean | number;
  accountId?: string | null;
  categoryId?: string | null;
  merchant?: string | null;
}

export interface ProjectedBillOccurrence {
  billId: string;
  name: string;
  dueYmd: string;
  amountMinor: number;
  currencyCode: string;
  daysUntil: number;
  isDueSoon: boolean;
  accountId: string | null;
  categoryId: string | null;
  merchant: string | null;
}

/**
 * Project upcoming occurrences of active recurring bills within `horizonDays`
 * from `todayYmd`. Past due dates roll forward by cadence (without writing to
 * the database) so the UI can prompt upcoming bills.
 */
export function projectUpcomingBills(
  bills: readonly RecurringBillProjectionInput[],
  todayYmd: string,
  horizonDays: number = 30,
): ProjectedBillOccurrence[] {
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 0) {
    throw new RangeError("horizonDays must be a non-negative integer.");
  }
  parseYmdParts(todayYmd);

  const occurrences: ProjectedBillOccurrence[] = [];
  for (const bill of bills) {
    if (bill.isPaused === true || bill.isPaused === 1) continue;
    assertSafeMinorUnits(bill.amountMinor);
    let due = bill.nextDueYmd;
    let guard = 0;
    while (daysBetweenYmd(todayYmd, due) < 0 && guard < 1_000) {
      due = addCadenceYmd(due, bill.cadenceUnit, bill.cadenceInterval);
      guard += 1;
    }
    while (guard < 1_000) {
      const daysUntil = daysBetweenYmd(todayYmd, due);
      if (daysUntil > horizonDays) break;
      occurrences.push({
        billId: bill.id,
        name: bill.name,
        dueYmd: due,
        amountMinor: bill.amountMinor,
        currencyCode: bill.currencyCode,
        daysUntil,
        isDueSoon: daysUntil <= 3,
        accountId: bill.accountId ?? null,
        categoryId: bill.categoryId ?? null,
        merchant: bill.merchant ?? null,
      });
      due = addCadenceYmd(due, bill.cadenceUnit, bill.cadenceInterval);
      guard += 1;
    }
  }

  occurrences.sort((a, b) => (a.dueYmd === b.dueYmd ? a.name.localeCompare(b.name) : a.dueYmd < b.dueYmd ? -1 : 1));
  return occurrences;
}
