import { describe, expect, it } from "vitest";
import {
  addCadenceYmd,
  canConvertCurrency,
  computeAccountBalanceMinor,
  computeBudgetEnvelope,
  convertMinor,
  daysBetweenYmd,
  parseUserAmountToMinor,
  projectUpcomingBills,
  signedTransactionMinor,
} from "../src/finance";

describe("parseUserAmountToMinor (integer monetary guard)", () => {
  it("parses currency symbols and grouping into exact integer minor units", () => {
    expect(parseUserAmountToMinor("$42.50", "USD")).toBe(4250);
    expect(parseUserAmountToMinor("$12.99", "PHP")).toBe(1299);
    expect(parseUserAmountToMinor("₱1,250.50", "PHP")).toBe(125050);
    expect(parseUserAmountToMinor("USD 1,000", "USD")).toBe(100000);
    expect(parseUserAmountToMinor("42.5", "USD")).toBe(4250);
    expect(parseUserAmountToMinor(" -12.50 ", "USD")).toBe(-1250);
    expect(parseUserAmountToMinor("(12.50)", "USD")).toBe(-1250);
    expect(parseUserAmountToMinor("¥1,200", "JPY")).toBe(1200);
    expect(parseUserAmountToMinor("1.250", "KWD")).toBe(1250);
    expect(Object.is(parseUserAmountToMinor("-0.00", "USD"), 0)).toBe(true);
  });

  it("rejects malformed, grouped-wrong, fractional minor-unit and empty input", () => {
    expect(() => parseUserAmountToMinor("", "USD")).toThrow(/Enter an amount/);
    expect(() => parseUserAmountToMinor("abc", "USD")).toThrow(/valid amount/);
    expect(() => parseUserAmountToMinor("$12.999", "USD")).toThrow(/decimal/);
    expect(() => parseUserAmountToMinor("12,50", "USD")).toThrow(/valid amount/);
    expect(() => parseUserAmountToMinor("1.2.3", "USD")).toThrow(/valid amount/);
  });
});

describe("currency conversion and balances", () => {
  it("converts minor units with BigInt rounding without changing source values", () => {
    // 1 USD = 58 PHP: 12.99 USD (1299 cents) -> 753.42 PHP (75342 centavos)
    expect(convertMinor(1299, "USD", "PHP")).toBe(75342);
    expect(convertMinor(1299, "USD", "USD")).toBe(1299);
    expect(convertMinor(1000, "JPY", "PHP")).toBe(38000);
    expect(convertMinor(-1299, "USD", "PHP")).toBe(-75342);
    expect(canConvertCurrency("USD", "PHP")).toBe(true);
    expect(canConvertCurrency("XYZ", "PHP")).toBe(false);
    expect(() => convertMinor(100, "XYZ", "PHP")).toThrow(/No conversion rate/);
    const source = 1299;
    convertMinor(source, "USD", "PHP");
    expect(source).toBe(1299);
  });

  it("computes signed account balances from opening balance and transactions", () => {
    expect(signedTransactionMinor("expense", 1299)).toBe(-1299);
    expect(signedTransactionMinor("income", 500000)).toBe(500000);
    expect(signedTransactionMinor("transfer_out", 10000)).toBe(-10000);
    expect(signedTransactionMinor("transfer_in", 10000)).toBe(10000);
    expect(() => signedTransactionMinor("expense", -1)).toThrow(/non-negative/);
    expect(
      computeAccountBalanceMinor(100000, [
        { kind: "expense", amountMinor: 1299 },
        { kind: "income", amountMinor: 50000 },
        { kind: "transfer_out", amountMinor: 5000 },
      ]),
    ).toBe(143701);
  });
});

describe("envelope budget rollover", () => {
  it("carries unspent balance forward when rollover is enabled", () => {
    const summary = computeBudgetEnvelope({
      limitMinor: 500000,
      spentMinor: 120000,
      rolloverEnabled: true,
      previousRolloverMinor: 40000,
    });
    expect(summary.rolloverInMinor).toBe(40000);
    expect(summary.availableMinor).toBe(540000);
    expect(summary.remainingMinor).toBe(420000);
    expect(summary.rolloverTargetMinor).toBe(420000);
    expect(summary.spentPct).toBe(22);
    expect(summary.status).toBe("healthy");
  });

  it("ignores rollover when disabled and flags over-budget envelopes", () => {
    const disabled = computeBudgetEnvelope({
      limitMinor: 100000,
      spentMinor: 85000,
      rolloverEnabled: false,
      previousRolloverMinor: 50000,
    });
    expect(disabled.availableMinor).toBe(100000);
    expect(disabled.rolloverTargetMinor).toBe(0);
    expect(disabled.spentPct).toBe(85);
    expect(disabled.status).toBe("warning");

    const over = computeBudgetEnvelope({
      limitMinor: 100000,
      spentMinor: 125000,
      rolloverEnabled: true,
    });
    expect(over.remainingMinor).toBe(-25000);
    expect(over.overBudgetMinor).toBe(25000);
    expect(over.rolloverTargetMinor).toBe(0);
    expect(over.status).toBe("over");
  });
});

describe("recurring bill cadence and projections", () => {
  it("advances daily, weekly, monthly and yearly cadences with month-end clamping", () => {
    expect(addCadenceYmd("2026-01-31", "day", 1)).toBe("2026-02-01");
    expect(addCadenceYmd("2026-01-01", "week", 2)).toBe("2026-01-15");
    expect(addCadenceYmd("2026-01-31", "month", 1)).toBe("2026-02-28");
    expect(addCadenceYmd("2028-01-31", "month", 1)).toBe("2028-02-29");
    expect(addCadenceYmd("2026-12-15", "month", 1)).toBe("2027-01-15");
    expect(addCadenceYmd("2024-02-29", "year", 1)).toBe("2025-02-28");
    expect(daysBetweenYmd("2026-12-19", "2026-12-25")).toBe(6);
  });

  it("projects upcoming occurrences, rolls past due dates forward and skips paused bills", () => {
    const bills = [
      {
        id: "bill-rent",
        name: "Rent",
        amountMinor: 1500000,
        currencyCode: "PHP",
        cadenceUnit: "month" as const,
        cadenceInterval: 1,
        nextDueYmd: "2026-11-30",
      },
      {
        id: "bill-internet",
        name: "Internet",
        amountMinor: 60000,
        currencyCode: "USD",
        cadenceUnit: "month" as const,
        cadenceInterval: 1,
        nextDueYmd: "2026-12-22",
      },
      {
        id: "bill-paused",
        name: "Gym",
        amountMinor: 20000,
        currencyCode: "PHP",
        cadenceUnit: "month" as const,
        cadenceInterval: 1,
        nextDueYmd: "2026-12-20",
        isPaused: 1,
      },
    ];
    const upcoming = projectUpcomingBills(bills, "2026-12-19", 30);
    expect(upcoming.map((occurrence) => `${occurrence.name}@${occurrence.dueYmd}`)).toEqual([
      "Internet@2026-12-22",
      "Rent@2026-12-30",
    ]);
    expect(upcoming[0]?.daysUntil).toBe(3);
    expect(upcoming[0]?.isDueSoon).toBe(true);
    expect(upcoming[1]?.isDueSoon).toBe(false);
  });
});
