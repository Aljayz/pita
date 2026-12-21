import { addCadenceYmd, projectUpcomingBills, type ProjectedBillOccurrence } from "@pita/shared-schema/finance";
import { generateUuidV7 } from "@pita/shared-schema";
import { billOccurrenceSchema, recurringBillSchema, transactionSchema } from "@pita/validation";
import {
  deleteLocalRow,
  formatHlc,
  insertLocalRow,
  updateLocalRow,
  type SqlScalar,
} from "@pita/sync-core";
import { getPitaDatabase } from "../db/startup";
import { triggerLiveSync } from "../sync/live-sync";
import { localYmd, parseLocalDateInput } from "./queries";
import type {
  BillCadenceUnit,
  DuplicateBillPayment,
  RecurringBillInput,
  RecurringBillView,
} from "./types";
import { getLocalWriteContext } from "./writes";

/** Placeholder HLC used only for Zod validation before insert/update. */
const VALIDATION_HLC = formatHlc(0, 0, "validate");

interface BillRow {
  id: string;
  name: string;
  account_id: string | null;
  account_name: string | null;
  category_id: string | null;
  category_name: string | null;
  merchant: string | null;
  amount_minor: number;
  currency_code: string;
  cadence_unit: BillCadenceUnit;
  cadence_interval: number;
  anchor_date_ymd: string;
  next_due_ymd: string;
  remind_days_before: number;
  remind_time_hhmm: string;
  is_auto_pay: number;
  is_paused: number;
  notes: string | null;
}

function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function mapBill(row: BillRow): RecurringBillView {
  return {
    id: row.id,
    name: row.name,
    accountId: row.account_id,
    accountName: row.account_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    merchant: row.merchant,
    amountMinor: toNumber(row.amount_minor),
    currencyCode: row.currency_code,
    cadenceUnit: row.cadence_unit,
    cadenceInterval: toNumber(row.cadence_interval),
    anchorDateYmd: row.anchor_date_ymd,
    nextDueYmd: row.next_due_ymd,
    remindDaysBefore: toNumber(row.remind_days_before),
    remindTimeHhmm: row.remind_time_hhmm,
    isAutoPay: toNumber(row.is_auto_pay),
    isPaused: toNumber(row.is_paused),
    notes: row.notes,
  };
}

const BILL_SELECT = `SELECT rb.id, rb.name, rb.account_id, a.name AS account_name,
       rb.category_id, c.name AS category_name, rb.merchant, rb.amount_minor,
       rb.currency_code, rb.cadence_unit, rb.cadence_interval, rb.anchor_date_ymd,
       rb.next_due_ymd, rb.remind_days_before, rb.remind_time_hhmm, rb.is_auto_pay,
       rb.is_paused, rb.notes
FROM recurring_bills rb
LEFT JOIN accounts a ON a.id = rb.account_id
LEFT JOIN categories c ON c.id = rb.category_id`;

export function listRecurringBills(): RecurringBillView[] {
  const db = getPitaDatabase();
  const rows = db.getAllSync<BillRow>(
    `${BILL_SELECT}
     WHERE rb.deleted_at IS NULL
     ORDER BY rb.next_due_ymd ASC, rb.name ASC`,
  );
  return rows.map(mapBill);
}

export function getRecurringBill(id: string): RecurringBillView | null {
  return listRecurringBills().find((bill) => bill.id === id) ?? null;
}

export function listUpcomingBillOccurrences(
  horizonDays: number = 90,
  todayYmd: string = localYmd(),
): ProjectedBillOccurrence[] {
  const bills = listRecurringBills();
  return projectUpcomingBills(
    bills.map((bill) => ({
      id: bill.id,
      name: bill.name,
      amountMinor: bill.amountMinor,
      currencyCode: bill.currencyCode,
      cadenceUnit: bill.cadenceUnit,
      cadenceInterval: bill.cadenceInterval,
      nextDueYmd: bill.nextDueYmd,
      isPaused: bill.isPaused,
      accountId: bill.accountId,
      categoryId: bill.categoryId,
      merchant: bill.merchant,
    })),
    todayYmd,
    horizonDays,
  );
}

function billCycleDueForDate(bill: RecurringBillView, ymd: string): string {
  let due = bill.anchorDateYmd;
  if (ymd <= due) return due;
  let guard = 0;
  while (guard < 20_000) {
    const next = addCadenceYmd(due, bill.cadenceUnit, bill.cadenceInterval);
    if (next > ymd) return due;
    due = next;
    guard += 1;
  }
  return due;
}

export function findDuplicateBillPayments(): DuplicateBillPayment[] {
  const db = getPitaDatabase();
  const bills = listRecurringBills();
  const billById = new Map(bills.map((bill) => [bill.id, bill] as const));
  const rows = db.getAllSync<{
    id: string;
    recurring_bill_id: string;
    title: string;
    amount_minor: number;
    currency_code: string;
    occurred_at: number;
  }>(
    `SELECT id, recurring_bill_id, title, amount_minor, currency_code, occurred_at
     FROM transactions
     WHERE deleted_at IS NULL AND recurring_bill_id IS NOT NULL
     ORDER BY occurred_at ASC, id ASC`,
  );

  const groups = new Map<
    string,
    {
      bill: RecurringBillView;
      periodDueYmd: string;
      transactions: DuplicateBillPayment["transactions"];
    }
  >();
  for (const row of rows) {
    const bill = billById.get(row.recurring_bill_id);
    if (!bill) continue;
    const periodDueYmd = billCycleDueForDate(bill, localYmd(row.occurred_at));
    const key = `${bill.id}|${periodDueYmd}`;
    const existing = groups.get(key);
    const tx = {
      id: row.id,
      title: row.title,
      amountMinor: toNumber(row.amount_minor),
      currencyCode: row.currency_code,
      occurredAt: toNumber(row.occurred_at),
    };
    if (existing) existing.transactions.push(tx);
    else groups.set(key, { bill, periodDueYmd, transactions: [tx] });
  }

  return [...groups.values()]
    .filter((group) => group.transactions.length >= 2)
    .map((group) => ({
      billId: group.bill.id,
      billName: group.bill.name,
      periodDueYmd: group.periodDueYmd,
      transactions: group.transactions,
    }));
}

interface PreparedBill {
  name: string;
  accountId: string | null;
  categoryId: string | null;
  merchant: string | null;
  amountMinor: number;
  currencyCode: string;
  cadenceUnit: BillCadenceUnit;
  cadenceInterval: number;
  anchorDateYmd: string;
  nextDueYmd: string;
  remindDaysBefore: number;
  remindTimeHhmm: string;
  isAutoPay: number;
  isPaused: number;
  notes: string | null;
}

function normalizeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function prepareBill(
  db: ReturnType<typeof getPitaDatabase>,
  id: string,
  input: RecurringBillInput,
): PreparedBill {
  const candidate = {
    id,
    name: input.name.trim(),
    accountId: input.accountId,
    categoryId: input.categoryId,
    merchant: normalizeText(input.merchant),
    amountMinor: input.amountMinor,
    currencyCode: input.currencyCode.trim().toUpperCase(),
    cadenceUnit: input.cadenceUnit,
    cadenceInterval: input.cadenceInterval,
    anchorDateYmd: input.anchorDateYmd.trim(),
    nextDueYmd: input.nextDueYmd.trim(),
    remindDaysBefore: input.remindDaysBefore,
    remindTimeHhmm: input.remindTimeHhmm.trim(),
    isAutoPay: input.isAutoPay ? 1 : 0,
    isPaused: input.isPaused ? 1 : 0,
    notes: normalizeText(input.notes),
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  };
  const parsed = recurringBillSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`${issue?.message ?? "Invalid recurring bill."}${where}`);
  }
  if (parsed.data.accountId) {
    const account = db.getFirstSync<{ id: string }>(
      "SELECT id FROM accounts WHERE id = ? AND deleted_at IS NULL",
      [parsed.data.accountId],
    );
    if (!account) throw new Error("Select an existing account.");
  }
  if (parsed.data.categoryId) {
    const category = db.getFirstSync<{ id: string }>(
      "SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL",
      [parsed.data.categoryId],
    );
    if (!category) throw new Error("Select an existing category.");
  }

  return {
    name: parsed.data.name,
    accountId: parsed.data.accountId ?? null,
    categoryId: parsed.data.categoryId ?? null,
    merchant: parsed.data.merchant ?? null,
    amountMinor: parsed.data.amountMinor,
    currencyCode: parsed.data.currencyCode,
    cadenceUnit: parsed.data.cadenceUnit,
    cadenceInterval: parsed.data.cadenceInterval,
    anchorDateYmd: parsed.data.anchorDateYmd,
    nextDueYmd: parsed.data.nextDueYmd,
    remindDaysBefore: parsed.data.remindDaysBefore,
    remindTimeHhmm: parsed.data.remindTimeHhmm,
    isAutoPay: parsed.data.isAutoPay,
    isPaused: parsed.data.isPaused,
    notes: parsed.data.notes ?? null,
  };
}

export async function createRecurringBill(
  input: RecurringBillInput,
): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const id = generateUuidV7();
  const prepared = prepareBill(ctx.db, id, input);
  const result = await ctx.session.transaction(async () => {
    await insertLocalRow(ctx.session, ctx.clock, "recurring_bills", {
      id,
      name: prepared.name,
      account_id: prepared.accountId,
      category_id: prepared.categoryId,
      merchant: prepared.merchant,
      amount_minor: prepared.amountMinor,
      currency_code: prepared.currencyCode,
      cadence_unit: prepared.cadenceUnit,
      cadence_interval: prepared.cadenceInterval,
      anchor_date_ymd: prepared.anchorDateYmd,
      next_due_ymd: prepared.nextDueYmd,
      remind_days_before: prepared.remindDaysBefore,
      remind_time_hhmm: prepared.remindTimeHhmm,
      is_auto_pay: prepared.isAutoPay,
      is_paused: prepared.isPaused,
      notes: prepared.notes,
      deleted_at: null,
    });
    return { id };
  });
  triggerLiveSync();
  return result;
}

export async function updateRecurringBill(
  id: string,
  input: RecurringBillInput,
): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<BillRow>(
    `${BILL_SELECT} WHERE rb.id = ? AND rb.deleted_at IS NULL`,
    [id],
  );
  if (!existing) {
    throw new Error("Recurring bill not found.");
  }
  const prepared = prepareBill(ctx.db, id, input);
  const candidate: Record<string, SqlScalar> = {
    name: prepared.name,
    account_id: prepared.accountId,
    category_id: prepared.categoryId,
    merchant: prepared.merchant,
    amount_minor: prepared.amountMinor,
    currency_code: prepared.currencyCode,
    cadence_unit: prepared.cadenceUnit,
    cadence_interval: prepared.cadenceInterval,
    anchor_date_ymd: prepared.anchorDateYmd,
    next_due_ymd: prepared.nextDueYmd,
    remind_days_before: prepared.remindDaysBefore,
    remind_time_hhmm: prepared.remindTimeHhmm,
    is_auto_pay: prepared.isAutoPay,
    is_paused: prepared.isPaused,
    notes: prepared.notes,
  };
  const existingRecord = existing as unknown as Record<string, unknown>;
  const changes: Record<string, SqlScalar> = {};
  for (const [column, value] of Object.entries(candidate)) {
    if ((existingRecord[column] ?? null) !== value) changes[column] = value;
  }
  const result = await ctx.session.transaction(async () => {
    if (Object.keys(changes).length > 0) {
      await updateLocalRow(ctx.session, ctx.clock, "recurring_bills", id, changes);
    }
    return { id };
  });
  triggerLiveSync();
  return result;
}

export async function setRecurringBillPaused(
  id: string,
  paused: boolean,
): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<{ is_paused: number }>(
    "SELECT is_paused FROM recurring_bills WHERE id = ? AND deleted_at IS NULL",
    [id],
  );
  if (!existing) throw new Error("Recurring bill not found.");
  const next = paused ? 1 : 0;
  if (toNumber(existing.is_paused) === next) return { id };
  await ctx.session.transaction(async () => {
    await updateLocalRow(ctx.session, ctx.clock, "recurring_bills", id, { is_paused: next });
  });
  triggerLiveSync();
  return { id };
}

export async function deleteRecurringBill(id: string): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<{ id: string }>(
    "SELECT id FROM recurring_bills WHERE id = ? AND deleted_at IS NULL",
    [id],
  );
  if (!existing) throw new Error("Recurring bill not found.");
  const occurrences = ctx.db.getAllSync<{ id: string }>(
    "SELECT id FROM bill_occurrences WHERE recurring_bill_id = ? AND deleted_at IS NULL",
    [id],
  );
  const result = await ctx.session.transaction(async () => {
    const deletedAt = Date.now();
    for (const occurrence of occurrences) {
      await deleteLocalRow(
        ctx.session,
        ctx.clock,
        "bill_occurrences",
        occurrence.id,
        deletedAt,
      );
    }
    await deleteLocalRow(ctx.session, ctx.clock, "recurring_bills", id, deletedAt);
    return { id };
  });
  triggerLiveSync();
  return result;
}

export async function markBillPaid(
  billId: string,
  paidAt: number = Date.now(),
): Promise<{ transactionId: string; occurrenceId: string; nextDueYmd: string }> {
  const ctx = await getLocalWriteContext();
  const bill = ctx.db.getFirstSync<BillRow>(
    `${BILL_SELECT} WHERE rb.id = ? AND rb.deleted_at IS NULL`,
    [billId],
  );
  if (!bill) throw new Error("Recurring bill not found.");
  if (toNumber(bill.is_paused) === 1) {
    throw new Error("Resume this bill before marking it paid.");
  }
  if (!bill.account_id) {
    throw new Error("Choose an account for this bill before marking it paid.");
  }
  const account = ctx.db.getFirstSync<{ id: string; currency_code: string }>(
    "SELECT id, currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [bill.account_id],
  );
  if (!account) {
    throw new Error("The bill account is missing or deleted.");
  }
  if (!bill.category_id) {
    throw new Error("Choose a category for this bill before marking it paid.");
  }
  const category = ctx.db.getFirstSync<{ id: string }>(
    "SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL",
    [bill.category_id],
  );
  if (!category) {
    throw new Error("The bill category is missing or deleted.");
  }

  const dueYmd = bill.next_due_ymd;
  const existingOccurrence = ctx.db.getFirstSync<{
    id: string;
    state: "upcoming" | "paid" | "skipped";
  }>(
    `SELECT id, state FROM bill_occurrences
     WHERE recurring_bill_id = ? AND due_ymd = ? AND deleted_at IS NULL`,
    [billId, dueYmd],
  );
  if (existingOccurrence?.state === "paid") {
    throw new Error("This bill occurrence is already paid.");
  }
  if (existingOccurrence?.state === "skipped") {
    throw new Error("This bill occurrence was skipped.");
  }

  const transactionId = generateUuidV7();
  const occurrenceId = existingOccurrence?.id ?? generateUuidV7();
  const occurredAt = parseLocalDateInput(dueYmd);
  const title = bill.name.trim();
  const amountMinor = toNumber(bill.amount_minor);
  const currencyCode = account.currency_code;

  const parsedTransaction = transactionSchema.safeParse({
    id: transactionId,
    accountId: bill.account_id,
    transferPeerAccountId: null,
    transferGroupId: null,
    categoryId: bill.category_id,
    kind: "expense",
    amountMinor,
    currencyCode,
    occurredAt,
    merchant: bill.merchant,
    title,
    notes: bill.notes,
    tags: null,
    status: "cleared",
    recurringBillId: bill.id,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  if (!parsedTransaction.success) {
    const issue = parsedTransaction.error.issues[0];
    throw new Error(issue?.message ?? "Could not validate the bill payment transaction.");
  }

  const parsedOccurrence = billOccurrenceSchema.safeParse({
    id: occurrenceId,
    recurringBillId: bill.id,
    dueYmd,
    expectedAmountMinor: amountMinor,
    state: "paid",
    paidTransactionId: transactionId,
    paidAt,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  if (!parsedOccurrence.success) {
    const issue = parsedOccurrence.error.issues[0];
    throw new Error(issue?.message ?? "Could not validate the paid bill occurrence.");
  }

  const nextDueYmd = addCadenceYmd(
    dueYmd,
    bill.cadence_unit,
    toNumber(bill.cadence_interval),
  );
  const result = await ctx.session.transaction(async () => {
    if (!existingOccurrence) {
      await insertLocalRow(ctx.session, ctx.clock, "bill_occurrences", {
        id: occurrenceId,
        recurring_bill_id: bill.id,
        due_ymd: dueYmd,
        expected_amount_minor: amountMinor,
        state: "upcoming",
        paid_transaction_id: null,
        paid_at: null,
        deleted_at: null,
      });
    }
    await insertLocalRow(ctx.session, ctx.clock, "transactions", {
      id: transactionId,
      account_id: bill.account_id,
      transfer_peer_account_id: null,
      transfer_group_id: null,
      category_id: bill.category_id,
      kind: "expense",
      amount_minor: amountMinor,
      currency_code: currencyCode,
      occurred_at: occurredAt,
      merchant: bill.merchant,
      title,
      notes: bill.notes,
      tags: null,
      status: "cleared",
      recurring_bill_id: bill.id,
      deleted_at: null,
    });
    await updateLocalRow(ctx.session, ctx.clock, "bill_occurrences", occurrenceId, {
      state: "paid",
      paid_transaction_id: transactionId,
      paid_at: paidAt,
    });
    await updateLocalRow(ctx.session, ctx.clock, "recurring_bills", bill.id, {
      next_due_ymd: nextDueYmd,
    });
    return { transactionId, occurrenceId, nextDueYmd };
  });
  triggerLiveSync();
  return result;
}
