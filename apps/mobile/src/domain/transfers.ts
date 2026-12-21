import { generateUuidV7 } from "@pita/shared-schema";
import { transactionSchema } from "@pita/validation";
import {
  deleteLocalRow,
  formatHlc,
  insertLocalRow,
  updateLocalRow,
  type SqlScalar,
} from "@pita/sync-core";
import { getPitaDatabase } from "../db/startup";
import { triggerLiveSync } from "../sync/live-sync";
import type { TransferGroupView, TransferInput } from "./types";
import { getLocalWriteContext } from "./writes";

/** Placeholder HLC used only for Zod validation before insert/update. */
const VALIDATION_HLC = formatHlc(0, 0, "validate");

interface TransferLegRow {
  id: string;
  account_id: string;
  account_name: string;
  transfer_peer_account_id: string | null;
  transfer_group_id: string | null;
  category_id: string | null;
  kind: "transfer_out" | "transfer_in";
  amount_minor: number;
  currency_code: string;
  occurred_at: number;
  merchant: string | null;
  title: string;
  notes: string | null;
  tags: string | null;
  status: "pending" | "cleared" | "reconciled";
  recurring_bill_id: string | null;
  updated_hlc: string;
}

interface AccountPairRow {
  id: string;
  name: string;
  currency_code: string;
}

function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

const TRANSFER_SELECT = `SELECT t.id, t.account_id, a.name AS account_name,
       t.transfer_peer_account_id, t.transfer_group_id, t.category_id, t.kind,
       t.amount_minor, t.currency_code, t.occurred_at, t.merchant, t.title,
       t.notes, t.tags, t.status, t.recurring_bill_id, t.updated_hlc
FROM transactions t
JOIN accounts a ON a.id = t.account_id`;

function mapGroup(rows: readonly TransferLegRow[]): TransferGroupView | null {
  if (rows.length === 0) return null;
  const out = rows.find((row) => row.kind === "transfer_out");
  const incoming = rows.find((row) => row.kind === "transfer_in");
  if (!out || !incoming || !out.transfer_group_id) return null;
  return {
    groupId: out.transfer_group_id,
    outTransactionId: out.id,
    inTransactionId: incoming.id,
    fromAccountId: out.account_id,
    fromAccountName: out.account_name,
    toAccountId: incoming.account_id,
    toAccountName: incoming.account_name,
    amountMinor: toNumber(out.amount_minor),
    currencyCode: out.currency_code,
    toAmountMinor: toNumber(incoming.amount_minor),
    toCurrencyCode: incoming.currency_code,
    occurredAt: toNumber(out.occurred_at),
    title: out.title,
    notes: out.notes,
  };
}

export function listTransferGroups(): TransferGroupView[] {
  const db = getPitaDatabase();
  const rows = db.getAllSync<TransferLegRow>(
    `${TRANSFER_SELECT}
     WHERE t.deleted_at IS NULL AND t.transfer_group_id IS NOT NULL
     ORDER BY t.occurred_at DESC, t.id DESC`,
  );
  const byGroup = new Map<string, TransferLegRow[]>();
  for (const row of rows) {
    if (!row.transfer_group_id) continue;
    const current = byGroup.get(row.transfer_group_id);
    if (current) current.push(row);
    else byGroup.set(row.transfer_group_id, [row]);
  }
  return [...byGroup.values()]
    .map((groupRows) => mapGroup(groupRows))
    .filter((group): group is TransferGroupView => group !== null);
}

export function getTransferGroup(groupId: string): TransferGroupView | null {
  const db = getPitaDatabase();
  const rows = db.getAllSync<TransferLegRow>(
    `${TRANSFER_SELECT}
     WHERE t.deleted_at IS NULL AND t.transfer_group_id = ?`,
    [groupId],
  );
  return mapGroup(rows);
}

function loadAccountPair(
  db: ReturnType<typeof getPitaDatabase>,
  fromAccountId: string,
  toAccountId: string,
): { from: AccountPairRow; to: AccountPairRow } {
  if (!fromAccountId || !toAccountId) {
    throw new Error("Choose both accounts for the transfer.");
  }
  if (fromAccountId === toAccountId) {
    throw new Error("Choose two different accounts for the transfer.");
  }
  const from = db.getFirstSync<AccountPairRow>(
    "SELECT id, name, currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [fromAccountId],
  );
  const to = db.getFirstSync<AccountPairRow>(
    "SELECT id, name, currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [toAccountId],
  );
  if (!from || !to) {
    throw new Error("Choose existing accounts for the transfer.");
  }
  if (from.currency_code !== to.currency_code) {
    throw new Error("Choose two accounts with the same currency for a transfer.");
  }
  return { from, to };
}

function normalizeNotes(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function assertValidTransferLeg(payload: Record<string, unknown>): void {
  const parsed = transactionSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`${issue?.message ?? "Invalid transfer."}${where}`);
  }
}

function normalizeTransferInput(input: TransferInput): {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  occurredAt: number;
  notes: string | null;
} {
  const amountMinor = input.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("Transfer amount must be greater than zero.");
  }
  if (!Number.isSafeInteger(input.occurredAt) || input.occurredAt < 0) {
    throw new Error("Transfer date is invalid.");
  }
  return {
    fromAccountId: input.fromAccountId.trim(),
    toAccountId: input.toAccountId.trim(),
    amountMinor,
    occurredAt: input.occurredAt,
    notes: normalizeNotes(input.notes),
  };
}

export async function createTransfer(input: TransferInput): Promise<{ groupId: string }> {
  const ctx = await getLocalWriteContext();
  const normalized = normalizeTransferInput(input);
  const { from, to } = loadAccountPair(
    ctx.db,
    normalized.fromAccountId,
    normalized.toAccountId,
  );
  const groupId = generateUuidV7();
  const outId = generateUuidV7();
  const inId = generateUuidV7();
  const outTitle = `Transfer to ${to.name}`;
  const inTitle = `Transfer from ${from.name}`;

  assertValidTransferLeg({
    id: outId,
    accountId: from.id,
    transferPeerAccountId: to.id,
    transferGroupId: groupId,
    categoryId: null,
    kind: "transfer_out",
    amountMinor: normalized.amountMinor,
    currencyCode: from.currency_code,
    occurredAt: normalized.occurredAt,
    merchant: null,
    title: outTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurringBillId: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  assertValidTransferLeg({
    id: inId,
    accountId: to.id,
    transferPeerAccountId: from.id,
    transferGroupId: groupId,
    categoryId: null,
    kind: "transfer_in",
    amountMinor: normalized.amountMinor,
    currencyCode: to.currency_code,
    occurredAt: normalized.occurredAt,
    merchant: null,
    title: inTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurringBillId: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });

  const result = await ctx.session.transaction(async () => {
    await insertLocalRow(ctx.session, ctx.clock, "transactions", {
      id: outId,
      account_id: from.id,
      transfer_peer_account_id: to.id,
      transfer_group_id: groupId,
      category_id: null,
      kind: "transfer_out",
      amount_minor: normalized.amountMinor,
      currency_code: from.currency_code,
      occurred_at: normalized.occurredAt,
      merchant: null,
      title: outTitle,
      notes: normalized.notes,
      tags: null,
      status: "cleared",
      recurring_bill_id: null,
      deleted_at: null,
    });
    await insertLocalRow(ctx.session, ctx.clock, "transactions", {
      id: inId,
      account_id: to.id,
      transfer_peer_account_id: from.id,
      transfer_group_id: groupId,
      category_id: null,
      kind: "transfer_in",
      amount_minor: normalized.amountMinor,
      currency_code: to.currency_code,
      occurred_at: normalized.occurredAt,
      merchant: null,
      title: inTitle,
      notes: normalized.notes,
      tags: null,
      status: "cleared",
      recurring_bill_id: null,
      deleted_at: null,
    });
    return { groupId };
  });
  triggerLiveSync();
  return result;
}

function loadTransferLegs(
  db: ReturnType<typeof getPitaDatabase>,
  groupId: string,
): TransferLegRow[] {
  const rows = db.getAllSync<TransferLegRow>(
    `${TRANSFER_SELECT}
     WHERE t.deleted_at IS NULL AND t.transfer_group_id = ?`,
    [groupId],
  );
  if (!rows.some((row) => row.kind === "transfer_out") || !rows.some((row) => row.kind === "transfer_in")) {
    throw new Error("Transfer not found or already deleted.");
  }
  return rows;
}

function transactionChanges(
  existing: TransferLegRow,
  next: Record<string, SqlScalar>,
): Record<string, SqlScalar> {
  const changes: Record<string, SqlScalar> = {};
  const existingRecord = existing as unknown as Record<string, unknown>;
  for (const [column, value] of Object.entries(next)) {
    if ((existingRecord[column] ?? null) !== value) changes[column] = value;
  }
  return changes;
}

export async function updateTransfer(
  groupId: string,
  input: TransferInput,
): Promise<{ groupId: string }> {
  const ctx = await getLocalWriteContext();
  const normalized = normalizeTransferInput(input);
  const logs = loadTransferLegs(ctx.db, groupId);
  const out = logs.find((row) => row.kind === "transfer_out");
  const incoming = logs.find((row) => row.kind === "transfer_in");
  if (!out || !incoming) throw new Error("Transfer not found or already deleted.");
  const { from, to } = loadAccountPair(
    ctx.db,
    normalized.fromAccountId,
    normalized.toAccountId,
  );
  const outTitle = `Transfer to ${to.name}`;
  const inTitle = `Transfer from ${from.name}`;

  const nextOut: Record<string, SqlScalar> = {
    account_id: from.id,
    transfer_peer_account_id: to.id,
    category_id: null,
    amount_minor: normalized.amountMinor,
    currency_code: from.currency_code,
    occurred_at: normalized.occurredAt,
    merchant: null,
    title: outTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurring_bill_id: null,
  };
  const nextIn: Record<string, SqlScalar> = {
    account_id: to.id,
    transfer_peer_account_id: from.id,
    category_id: null,
    amount_minor: normalized.amountMinor,
    currency_code: to.currency_code,
    occurred_at: normalized.occurredAt,
    merchant: null,
    title: inTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurring_bill_id: null,
  };

  assertValidTransferLeg({
    id: out.id,
    accountId: from.id,
    transferPeerAccountId: to.id,
    transferGroupId: groupId,
    categoryId: null,
    kind: "transfer_out",
    amountMinor: normalized.amountMinor,
    currencyCode: from.currency_code,
    occurredAt: normalized.occurredAt,
    merchant: null,
    title: outTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurringBillId: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  assertValidTransferLeg({
    id: incoming.id,
    accountId: to.id,
    transferPeerAccountId: from.id,
    transferGroupId: groupId,
    categoryId: null,
    kind: "transfer_in",
    amountMinor: normalized.amountMinor,
    currencyCode: to.currency_code,
    occurredAt: normalized.occurredAt,
    merchant: null,
    title: inTitle,
    notes: normalized.notes,
    tags: null,
    status: "cleared",
    recurringBillId: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });

  const result = await ctx.session.transaction(async () => {
    const outChanges = transactionChanges(out, nextOut);
    if (Object.keys(outChanges).length > 0) {
      await updateLocalRow(ctx.session, ctx.clock, "transactions", out.id, outChanges);
    }
    const inChanges = transactionChanges(incoming, nextIn);
    if (Object.keys(inChanges).length > 0) {
      await updateLocalRow(ctx.session, ctx.clock, "transactions", incoming.id, inChanges);
    }
    return { groupId };
  });
  triggerLiveSync();
  return result;
}

export async function deleteTransfer(groupId: string): Promise<{ groupId: string }> {
  const ctx = await getLocalWriteContext();
  const legs = loadTransferLegs(ctx.db, groupId);
  const result = await ctx.session.transaction(async () => {
    const deletedAt = Date.now();
    for (const leg of legs) {
      await deleteLocalRow(ctx.session, ctx.clock, "transactions", leg.id, deletedAt);
    }
    return { groupId };
  });
  triggerLiveSync();
  return result;
}
