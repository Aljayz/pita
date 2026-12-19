import { z } from "zod";
import {
  booleanFlagSchema,
  currencyCodeSchema,
  deviceIdSchema,
  hexColorSchema,
  hhmmSchema,
  hlcSchema,
  minorUnitsSchema,
  nonNegativeIntSchema,
  nonNegativeMinorUnitsSchema,
  optionalText,
  positiveIntSchema,
  requiredText,
  sha256Schema,
  timestampMsSchema,
  uuidV7Schema,
  ymdSchema,
} from "./common";

/**
 * Domain schemas for institutions, accounts, categories, transactions,
 * itemized receipts, budgets, budget allocations, recurring bills and bill
 * occurrences. Field names mirror migrations/0000_initial.sql.
 */

const nullableTimestamp = timestampMsSchema.nullable().optional();

/* -------------------------------------------------------------------------- */
/* Institutions                                                               */
/* -------------------------------------------------------------------------- */

export const institutionKindSchema = z.enum(["bank", "ewallet", "cash", "credit", "investment", "other"]);
export const logoModeSchema = z.enum(["preset", "url", "local", "none"]);

export const institutionSchema = z
  .object({
    id: uuidV7Schema,
    name: requiredText(1, 120),
    shortName: optionalText(40),
    kind: institutionKindSchema,
    brandColor: hexColorSchema.nullable().optional(),
    logoMode: logoModeSchema,
    logoUrl: z.string().trim().max(2048).nullable().optional(),
    logoMediaSha256: sha256Schema.nullable().optional(),
    isArchived: booleanFlagSchema.default(0),
    updatedHlc: hlcSchema,
    deletedAt: nullableTimestamp,
  })
  .superRefine((value, ctx) => {
    if (value.logoMode === "url") {
      if (!value.logoUrl || !/^https:\/\//i.test(value.logoUrl)) {
        ctx.addIssue({
          code: "custom",
          path: ["logoUrl"],
          message: "logoMode 'url' requires an https:// logoUrl",
        });
      }
    }
    if (value.logoMode === "local" && !value.logoMediaSha256) {
      ctx.addIssue({
        code: "custom",
        path: ["logoMediaSha256"],
        message: "logoMode 'local' requires a logoMediaSha256",
      });
    }
  });

/* -------------------------------------------------------------------------- */
/* Accounts                                                                   */
/* -------------------------------------------------------------------------- */

export const accountTypeSchema = z.enum(["checking", "savings", "ewallet", "cash", "credit_card", "loan"]);

export const accountSchema = z.object({
  id: uuidV7Schema,
  institutionId: uuidV7Schema,
  name: requiredText(1, 120),
  accountNumberLast4: z
    .string()
    .regex(/^\d{4}$/, { error: "accountNumberLast4 must be exactly 4 digits" })
    .nullable()
    .optional(),
  accountType: accountTypeSchema,
  currencyCode: currencyCodeSchema,
  openingBalanceMinor: minorUnitsSchema.default(0),
  openingBalanceDate: timestampMsSchema,
  creditLimitMinor: nonNegativeMinorUnitsSchema.nullable().optional(),
  includeInNetWorth: booleanFlagSchema.default(1),
  sortOrder: nonNegativeIntSchema.default(0),
  notes: optionalText(2000),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

/* -------------------------------------------------------------------------- */
/* Categories                                                                 */
/* -------------------------------------------------------------------------- */

export const categoryDirectionSchema = z.enum(["expense", "income", "both"]);

export const categorySchema = z.object({
  id: uuidV7Schema,
  parentId: uuidV7Schema.nullable().optional(),
  name: requiredText(1, 80),
  direction: categoryDirectionSchema,
  iconName: requiredText(1, 64),
  colorHex: hexColorSchema,
  sortOrder: nonNegativeIntSchema.default(0),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

/* -------------------------------------------------------------------------- */
/* Transactions                                                               */
/* -------------------------------------------------------------------------- */

export const transactionKindSchema = z.enum(["expense", "income", "transfer_out", "transfer_in", "adjustment"]);
export const transactionStatusSchema = z.enum(["pending", "cleared", "reconciled"]);

export const transactionSchema = z
  .object({
    id: uuidV7Schema,
    accountId: uuidV7Schema,
    transferPeerAccountId: uuidV7Schema.nullable().optional(),
    transferGroupId: uuidV7Schema.nullable().optional(),
    categoryId: uuidV7Schema.nullable().optional(),
    kind: transactionKindSchema,
    amountMinor: nonNegativeMinorUnitsSchema,
    currencyCode: currencyCodeSchema,
    occurredAt: timestampMsSchema,
    merchant: optionalText(120),
    title: requiredText(1, 160),
    notes: optionalText(4000),
    tags: optionalText(500),
    status: transactionStatusSchema.default("cleared"),
    recurringBillId: uuidV7Schema.nullable().optional(),
    updatedHlc: hlcSchema,
    deletedAt: nullableTimestamp,
  })
  .superRefine((value, ctx) => {
    const isTransfer = value.kind === "transfer_out" || value.kind === "transfer_in";

    if (isTransfer) {
      if (!value.transferPeerAccountId) {
        ctx.addIssue({
          code: "custom",
          path: ["transferPeerAccountId"],
          message: "Transfer transactions require a transferPeerAccountId",
        });
      }
      if (!value.transferGroupId) {
        ctx.addIssue({
          code: "custom",
          path: ["transferGroupId"],
          message: "Transfer transactions require a transferGroupId shared by both legs",
        });
      }
      if (value.transferPeerAccountId && value.transferPeerAccountId === value.accountId) {
        ctx.addIssue({
          code: "custom",
          path: ["transferPeerAccountId"],
          message: "A transfer cannot have the same account as its peer",
        });
      }
      if (value.categoryId) {
        ctx.addIssue({
          code: "custom",
          path: ["categoryId"],
          message: "Transfers are not categorized; leave categoryId empty",
        });
      }
    } else {
      if (value.transferPeerAccountId) {
        ctx.addIssue({
          code: "custom",
          path: ["transferPeerAccountId"],
          message: "Only transfer_out / transfer_in transactions may set transferPeerAccountId",
        });
      }
      if (value.transferGroupId) {
        ctx.addIssue({
          code: "custom",
          path: ["transferGroupId"],
          message: "Only transfer_out / transfer_in transactions may set transferGroupId",
        });
      }
    }

    if ((value.kind === "expense" || value.kind === "income") && !value.categoryId) {
      ctx.addIssue({
        code: "custom",
        path: ["categoryId"],
        message: `${value.kind} transactions require a categoryId`,
      });
    }
  });

/* -------------------------------------------------------------------------- */
/* Receipts & line items                                                      */
/* -------------------------------------------------------------------------- */

export const transactionItemSchema = z.object({
  id: uuidV7Schema,
  transactionId: uuidV7Schema,
  categoryId: uuidV7Schema.nullable().optional(),
  name: requiredText(1, 160),
  /** Quantity scaled by 1000 (e.g. 1500 = 1.5 units). */
  quantityMilli: positiveIntSchema.default(1000),
  unitLabel: optionalText(40),
  unitPriceMinor: minorUnitsSchema,
  lineTotalMinor: minorUnitsSchema,
  skuOrNote: optionalText(200),
  sortOrder: nonNegativeIntSchema.default(0),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

export const transactionReceiptSchema = z.object({
  id: uuidV7Schema,
  transactionId: uuidV7Schema,
  mediaSha256: sha256Schema,
  pageIndex: nonNegativeIntSchema.default(0),
  caption: optionalText(200),
  ocrText: optionalText(20000),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

/** Difference between the parent transaction amount and the sum of its line totals. */
export function itemizationDifferenceMinor(
  transactionAmountMinor: number,
  lineTotalsMinor: readonly number[],
): number {
  let sum = 0n;
  for (const total of lineTotalsMinor) {
    if (!Number.isSafeInteger(total)) {
      throw new RangeError(`Line total must be a safe integer minor-unit amount: ${String(total)}`);
    }
    sum += BigInt(total);
  }
  return Number(BigInt(transactionAmountMinor) - sum);
}

/**
 * Itemized receipt: a transaction plus at least one line item. The sum of
 * line_total_minor MUST equal the parent transaction's amount_minor (zero
 * difference, in the same minor-unit currency).
 */
export const itemizedReceiptSchema = z
  .object({
    transaction: transactionSchema,
    items: z
      .array(transactionItemSchema)
      .min(1, { error: "An itemized receipt needs at least one line item" })
      .max(500, { error: "An itemized receipt cannot have more than 500 line items" }),
  })
  .superRefine((value, ctx) => {
    value.items.forEach((item, index) => {
      if (item.transactionId !== value.transaction.id) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "transactionId"],
          message: "Line item transactionId must match the parent transaction id",
        });
      }
    });

    const activeTotals = value.items
      .filter((item) => item.deletedAt === null || item.deletedAt === undefined)
      .map((item) => item.lineTotalMinor);
    const differenceMinor = itemizationDifferenceMinor(value.transaction.amountMinor, activeTotals);

    if (differenceMinor !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: `Line item totals differ from the transaction amount by ${differenceMinor} minor units`,
      });
    }
  });

/* -------------------------------------------------------------------------- */
/* Budgets                                                                    */
/* -------------------------------------------------------------------------- */

export const budgetPeriodTypeSchema = z.enum([
  "monthly",
  "biweekly",
  "weekly",
  "quarterly",
  "annual",
  "custom",
]);

export const budgetSchema = z
  .object({
    id: uuidV7Schema,
    name: requiredText(1, 120),
    periodType: budgetPeriodTypeSchema,
    startDay: z
      .number()
      .refine((value) => Number.isSafeInteger(value) && value >= 1 && value <= 31, {
        error: "startDay must be an integer between 1 and 31",
      })
      .default(1),
    currencyCode: currencyCodeSchema,
    rolloverEnabled: booleanFlagSchema.default(0),
    totalLimitMinor: nonNegativeMinorUnitsSchema.nullable().optional(),
    updatedHlc: hlcSchema,
    deletedAt: nullableTimestamp,
  })
  .superRefine((value, ctx) => {
    if (value.periodType === "weekly" && value.startDay > 7) {
      ctx.addIssue({
        code: "custom",
        path: ["startDay"],
        message: "Weekly budgets use startDay 1-7 (day of week)",
      });
    }
    if (value.periodType === "biweekly" && value.startDay > 14) {
      ctx.addIssue({
        code: "custom",
        path: ["startDay"],
        message: "Biweekly budgets use startDay 1-14 (day of the cycle)",
      });
    }
  });

export const budgetAllocationSchema = z.object({
  id: uuidV7Schema,
  budgetId: uuidV7Schema,
  categoryId: uuidV7Schema,
  limitMinor: nonNegativeMinorUnitsSchema,
  alertThresholdPct: z
    .number()
    .refine((value) => Number.isSafeInteger(value) && value >= 1 && value <= 100, {
      error: "alertThresholdPct must be an integer between 1 and 100",
    })
    .default(80),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

/** Budget with allocations. The sum of allocations cannot exceed totalLimitMinor when set. */
export const budgetWithAllocationsSchema = z
  .object({
    budget: budgetSchema,
    allocations: z.array(budgetAllocationSchema).max(200).default([]),
  })
  .superRefine((value, ctx) => {
    value.allocations.forEach((allocation, index) => {
      if (allocation.budgetId !== value.budget.id) {
        ctx.addIssue({
          code: "custom",
          path: ["allocations", index, "budgetId"],
          message: "Allocation budgetId must match the budget id",
        });
      }
    });

    const totalLimit = value.budget.totalLimitMinor;
    if (totalLimit !== null && totalLimit !== undefined) {
      const allocated = value.allocations
        .filter((allocation) => allocation.deletedAt === null || allocation.deletedAt === undefined)
        .reduce((sum, allocation) => sum + allocation.limitMinor, 0);
      if (allocated > totalLimit) {
        ctx.addIssue({
          code: "custom",
          path: ["allocations"],
          message: `Allocations total ${allocated} minor units, exceeding the budget total limit ${totalLimit}`,
        });
      }
    }
  });

/* -------------------------------------------------------------------------- */
/* Recurring bills & occurrences                                              */
/* -------------------------------------------------------------------------- */

export const cadenceUnitSchema = z.enum(["day", "week", "month", "year"]);

export const recurringBillSchema = z.object({
  id: uuidV7Schema,
  name: requiredText(1, 120),
  accountId: uuidV7Schema.nullable().optional(),
  categoryId: uuidV7Schema.nullable().optional(),
  merchant: optionalText(120),
  amountMinor: nonNegativeMinorUnitsSchema,
  currencyCode: currencyCodeSchema,
  cadenceUnit: cadenceUnitSchema,
  cadenceInterval: positiveIntSchema.default(1),
  anchorDateYmd: ymdSchema,
  nextDueYmd: ymdSchema,
  remindDaysBefore: z
    .number()
    .refine((value) => Number.isSafeInteger(value) && value >= 0 && value <= 365, {
      error: "remindDaysBefore must be an integer between 0 and 365",
    })
    .default(3),
  remindTimeHhmm: hhmmSchema.default("09:00"),
  isAutoPay: booleanFlagSchema.default(0),
  isPaused: booleanFlagSchema.default(0),
  notes: optionalText(2000),
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

export const billOccurrenceStateSchema = z.enum(["upcoming", "paid", "skipped"]);

export const billOccurrenceSchema = z
  .object({
    id: uuidV7Schema,
    recurringBillId: uuidV7Schema,
    dueYmd: ymdSchema,
    expectedAmountMinor: minorUnitsSchema,
    state: billOccurrenceStateSchema,
    paidTransactionId: uuidV7Schema.nullable().optional(),
    paidAt: nullableTimestamp,
    updatedHlc: hlcSchema,
    deletedAt: nullableTimestamp,
  })
  .superRefine((value, ctx) => {
    if (value.state === "paid") {
      if (!value.paidTransactionId) {
        ctx.addIssue({
          code: "custom",
          path: ["paidTransactionId"],
          message: "A paid bill occurrence must reference its paidTransactionId",
        });
      }
      if (value.paidAt === null || value.paidAt === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["paidAt"],
          message: "A paid bill occurrence must set paidAt",
        });
      }
    } else {
      if (value.paidTransactionId) {
        ctx.addIssue({
          code: "custom",
          path: ["paidTransactionId"],
          message: "Only paid bill occurrences may set paidTransactionId",
        });
      }
      if (value.paidAt !== null && value.paidAt !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["paidAt"],
          message: "Only paid bill occurrences may set paidAt",
        });
      }
    }
  });

/* -------------------------------------------------------------------------- */
/* Devices & media metadata                                                   */
/* -------------------------------------------------------------------------- */

export const devicePlatformSchema = z.enum(["ios", "android", "windows", "macos", "linux"]);

export const deviceSchema = z.object({
  id: uuidV7Schema,
  name: requiredText(1, 120),
  platform: devicePlatformSchema,
  tailscaleDns: optionalText(255),
  tailscaleIp: z
    .string()
    .max(64)
    .nullable()
    .optional(),
  lastSeenAt: nullableTimestamp,
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

export const mediaKindSchema = z.enum(["receipt", "bank_logo", "avatar", "attachment"]);

export const mediaAssetSchema = z.object({
  sha256: sha256Schema,
  mimeType: requiredText(3, 128),
  byteSize: nonNegativeIntSchema,
  width: nonNegativeIntSchema.nullable().optional(),
  height: nonNegativeIntSchema.nullable().optional(),
  ext: z.string().regex(/^[a-z0-9]{2,5}$/, { error: "ext must be lowercase without a dot" }),
  kind: mediaKindSchema,
  sourceUrl: z.string().trim().max(2048).nullable().optional(),
  createdAt: timestampMsSchema,
  updatedHlc: hlcSchema,
  deletedAt: nullableTimestamp,
});

/* -------------------------------------------------------------------------- */
/* Row-level schemas for sync/log tables                                      */
/* -------------------------------------------------------------------------- */

export const hlcLogRowSchema = z.object({
  hlc: hlcSchema,
  tableName: requiredText(1, 64),
  rowId: requiredText(1, 64),
  columnName: requiredText(1, 64),
  valueJson: z.string().nullable(),
  originDeviceId: deviceIdSchema,
  appliedLocally: booleanFlagSchema.default(1),
});

export const syncCursorSchema = z.object({
  peerKey: requiredText(3, 140),
  lastPulledHlc: z.union([hlcSchema, z.literal("")]),
  lastPushedHlc: z.union([hlcSchema, z.literal("")]),
  lastSuccessAt: nullableTimestamp,
  lastError: optionalText(1000),
});

export type Institution = z.infer<typeof institutionSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Category = z.infer<typeof categorySchema>;
export type Transaction = z.infer<typeof transactionSchema>;
export type TransactionItem = z.infer<typeof transactionItemSchema>;
export type TransactionReceipt = z.infer<typeof transactionReceiptSchema>;
export type ItemizedReceipt = z.infer<typeof itemizedReceiptSchema>;
export type Budget = z.infer<typeof budgetSchema>;
export type BudgetAllocation = z.infer<typeof budgetAllocationSchema>;
export type BudgetWithAllocations = z.infer<typeof budgetWithAllocationsSchema>;
export type RecurringBill = z.infer<typeof recurringBillSchema>;
export type BillOccurrence = z.infer<typeof billOccurrenceSchema>;
export type Device = z.infer<typeof deviceSchema>;
export type MediaAsset = z.infer<typeof mediaAssetSchema>;
