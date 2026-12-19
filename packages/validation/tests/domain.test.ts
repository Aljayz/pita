import { describe, expect, it } from "vitest";
import {
  accountSchema,
  billOccurrenceSchema,
  budgetSchema,
  budgetWithAllocationsSchema,
  institutionSchema,
  itemizationDifferenceMinor,
  itemizedReceiptSchema,
  recurringBillSchema,
  transactionSchema,
  type Transaction,
  type TransactionItem,
} from "../src";

const HLC = "001766148000000-000a-0193c9f2a1b4";
const ID_A = "0193c9f2-a1b4-7c3d-8e9f-0123456789ab";
const ID_B = "0193c9f2-a1b4-7c3d-8e9f-0123456789ac";
const ID_C = "0193c9f2-a1b4-7c3d-8e9f-0123456789ad";
const HASH = "a".repeat(64);

function baseTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: ID_A,
    accountId: ID_B,
    transferPeerAccountId: null,
    transferGroupId: null,
    categoryId: ID_C,
    kind: "expense",
    amountMinor: 125050,
    currencyCode: "USD",
    occurredAt: 1766148000000,
    merchant: "Whole Foods",
    title: "Weekly groceries",
    notes: null,
    status: "cleared",
    recurringBillId: null,
    updatedHlc: HLC,
    deletedAt: null,
    ...overrides,
  };
}

function baseItem(overrides: Partial<TransactionItem> = {}): TransactionItem {
  return {
    id: ID_B,
    transactionId: ID_A,
    categoryId: null,
    name: "Milk",
    quantityMilli: 1000,
    unitLabel: null,
    unitPriceMinor: 125050,
    lineTotalMinor: 125050,
    skuOrNote: null,
    sortOrder: 0,
    updatedHlc: HLC,
    deletedAt: null,
    ...overrides,
  };
}

describe("institutionSchema", () => {
  it("accepts a valid institution", () => {
    const result = institutionSchema.safeParse({
      id: ID_A,
      name: "Maya Bank",
      kind: "ewallet",
      brandColor: "#0E6B4E",
      logoMode: "preset",
      isArchived: 0,
      updatedHlc: HLC,
    });
    expect(result.success).toBe(true);
  });

  it("requires an https logo url when logoMode is url", () => {
    const result = institutionSchema.safeParse({
      id: ID_A,
      name: "Maya Bank",
      kind: "bank",
      logoMode: "url",
      updatedHlc: HLC,
    });
    expect(result.success).toBe(false);
  });

  it("requires a media hash when logoMode is local", () => {
    expect(
      institutionSchema.safeParse({
        id: ID_A,
        name: "Cash",
        kind: "cash",
        logoMode: "local",
        updatedHlc: HLC,
      }).success,
    ).toBe(false);
    expect(
      institutionSchema.safeParse({
        id: ID_A,
        name: "Cash",
        kind: "cash",
        logoMode: "local",
        logoMediaSha256: HASH,
        updatedHlc: HLC,
      }).success,
    ).toBe(true);
  });
});

describe("accountSchema", () => {
  it("rejects floating point amounts and bad currency codes", () => {
    expect(
      accountSchema.safeParse({
        id: ID_A,
        institutionId: ID_B,
        name: "Everyday",
        accountType: "checking",
        currencyCode: "USD",
        openingBalanceMinor: 12.5,
        openingBalanceDate: 1766148000000,
        updatedHlc: HLC,
      }).success,
    ).toBe(false);
    expect(
      accountSchema.safeParse({
        id: ID_A,
        institutionId: ID_B,
        name: "Everyday",
        accountType: "checking",
        currencyCode: "usd",
        openingBalanceMinor: 0,
        openingBalanceDate: 1766148000000,
        updatedHlc: HLC,
      }).success,
    ).toBe(false);
    expect(
      accountSchema.safeParse({
        id: ID_A,
        institutionId: ID_B,
        name: "Everyday",
        accountNumberLast4: "4242",
        accountType: "checking",
        currencyCode: "USD",
        openingBalanceMinor: 100000,
        openingBalanceDate: 1766148000000,
        updatedHlc: HLC,
      }).success,
    ).toBe(true);
  });
});

describe("transactionSchema", () => {
  it("accepts a valid expense", () => {
    expect(transactionSchema.safeParse(baseTransaction()).success).toBe(true);
    expect(transactionSchema.safeParse(baseTransaction({ tags: "work,lunch" })).success).toBe(true);
  });

  it("requires categoryId on expense and income", () => {
    expect(transactionSchema.safeParse(baseTransaction({ categoryId: null })).success).toBe(false);
    expect(transactionSchema.safeParse(baseTransaction({ kind: "income", categoryId: null })).success).toBe(false);
  });

  it("requires peer account and group on transfers and rejects same-account peer", () => {
    const validTransfer = baseTransaction({
      kind: "transfer_out",
      categoryId: null,
      transferPeerAccountId: ID_C,
      transferGroupId: ID_A,
    });
    expect(transactionSchema.safeParse(validTransfer).success).toBe(true);
    expect(
      transactionSchema.safeParse({ ...validTransfer, transferPeerAccountId: null }).success,
    ).toBe(false);
    expect(transactionSchema.safeParse({ ...validTransfer, transferGroupId: null }).success).toBe(false);
    expect(
      transactionSchema.safeParse({ ...validTransfer, transferPeerAccountId: ID_B }).success,
    ).toBe(false);
  });

  it("rejects transfer fields on non-transfer kinds", () => {
    expect(
      transactionSchema.safeParse(baseTransaction({ transferPeerAccountId: ID_C })).success,
    ).toBe(false);
  });
});

describe("itemizedReceiptSchema", () => {
  it("accepts items that sum to the transaction amount", () => {
    const receipt = {
      transaction: baseTransaction({ amountMinor: 125050 }),
      items: [
        baseItem({ id: ID_B, lineTotalMinor: 25050, unitPriceMinor: 25050, name: "Milk" }),
        baseItem({ id: ID_C, lineTotalMinor: 100000, unitPriceMinor: 100000, name: "Groceries" }),
      ],
    };
    expect(itemizedReceiptSchema.safeParse(receipt).success).toBe(true);
  });

  it("reports the minor-unit difference when totals do not match", () => {
    const receipt = {
      transaction: baseTransaction({ amountMinor: 125050 }),
      items: [baseItem({ lineTotalMinor: 125000 })],
    };
    const result = itemizedReceiptSchema.safeParse(receipt);
    expect(result.success).toBe(false);
    if (!result.success) {
      const text = result.error.issues.map((issue) => issue.message).join(" ");
      expect(text).toContain("50 minor units");
    }
    expect(itemizationDifferenceMinor(125050, [125000])).toBe(50);
  });

  it("ignores soft-deleted items when summing", () => {
    const receipt = {
      transaction: baseTransaction({ amountMinor: 125050 }),
      items: [
        baseItem({ id: ID_B, lineTotalMinor: 125050 }),
        baseItem({ id: ID_C, lineTotalMinor: 999, deletedAt: 1766148000000 }),
      ],
    };
    expect(itemizedReceiptSchema.safeParse(receipt).success).toBe(true);
  });

  it("rejects empty item lists and mismatched transaction ids", () => {
    expect(
      itemizedReceiptSchema.safeParse({ transaction: baseTransaction(), items: [] }).success,
    ).toBe(false);
    expect(
      itemizedReceiptSchema.safeParse({
        transaction: baseTransaction(),
        items: [baseItem({ transactionId: ID_C })],
      }).success,
    ).toBe(false);
  });
});

describe("budgets, bills and occurrences", () => {
  it("accepts quarterly and annual budget periods and rejects unknown ones", () => {
    const base = {
      id: ID_A,
      name: "Long-term plan",
      startDay: 1,
      currencyCode: "PHP",
      rolloverEnabled: 1,
      updatedHlc: HLC,
    };
    expect(budgetSchema.safeParse({ ...base, periodType: "monthly" }).success).toBe(true);
    expect(budgetSchema.safeParse({ ...base, periodType: "quarterly" }).success).toBe(true);
    expect(budgetSchema.safeParse({ ...base, periodType: "annual" }).success).toBe(true);
    expect(budgetSchema.safeParse({ ...base, periodType: "yearly" }).success).toBe(false);
  });

  it("rejects allocations above the total limit", () => {
    const result = budgetWithAllocationsSchema.safeParse({
      budget: {
        id: ID_A,
        name: "Household",
        periodType: "monthly",
        startDay: 1,
        currencyCode: "USD",
        rolloverEnabled: 1,
        totalLimitMinor: 500000,
        updatedHlc: HLC,
      },
      allocations: [
        {
          id: ID_B,
          budgetId: ID_A,
          categoryId: ID_C,
          limitMinor: 400000,
          alertThresholdPct: 80,
          updatedHlc: HLC,
        },
        {
          id: ID_C,
          budgetId: ID_A,
          categoryId: ID_B,
          limitMinor: 200000,
          alertThresholdPct: 80,
          updatedHlc: HLC,
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("validates recurring bill dates and cadence", () => {
    const base = {
      id: ID_A,
      name: "Internet",
      amountMinor: 60000,
      currencyCode: "USD",
      cadenceUnit: "month",
      cadenceInterval: 1,
      anchorDateYmd: "2026-01-15",
      nextDueYmd: "2026-12-15",
      remindDaysBefore: 3,
      remindTimeHhmm: "09:00",
      isAutoPay: 0,
      isPaused: 0,
      updatedHlc: HLC,
    };
    expect(recurringBillSchema.safeParse(base).success).toBe(true);
    expect(recurringBillSchema.safeParse({ ...base, nextDueYmd: "2026-02-30" }).success).toBe(false);
    expect(recurringBillSchema.safeParse({ ...base, remindTimeHhmm: "24:00" }).success).toBe(false);
  });

  it("requires paid fields for paid occurrences and forbids them otherwise", () => {
    const base = {
      id: ID_A,
      recurringBillId: ID_B,
      dueYmd: "2026-12-15",
      expectedAmountMinor: 60000,
      updatedHlc: HLC,
    };
    expect(billOccurrenceSchema.safeParse({ ...base, state: "upcoming" }).success).toBe(true);
    expect(billOccurrenceSchema.safeParse({ ...base, state: "paid" }).success).toBe(false);
    expect(
      billOccurrenceSchema.safeParse({
        ...base,
        state: "paid",
        paidTransactionId: ID_C,
        paidAt: 1766148000000,
      }).success,
    ).toBe(true);
    expect(
      billOccurrenceSchema.safeParse({
        ...base,
        state: "skipped",
        paidAt: 1766148000000,
      }).success,
    ).toBe(false);
  });
});
