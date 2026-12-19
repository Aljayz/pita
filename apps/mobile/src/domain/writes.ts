import { generateUuidV7 } from "@pita/shared-schema";
import {
  accountSchema,
  institutionSchema,
  itemizationDifferenceMinor,
  transactionItemSchema,
  transactionSchema,
} from "@pita/validation";
import {
  deleteLocalRow,
  formatHlc,
  insertLocalRow,
  updateLocalRow,
  type LocalMutationSession,
  type SqlScalar,
} from "@pita/sync-core";
import { getPitaDatabase } from "../db/startup";
import { createExpoLocalMutationSession } from "../db/mutations";
import { getOrCreateDeviceId } from "../lib/device-id";
import { triggerLiveSync } from "../sync/live-sync";
import { getMobileHlcClock } from "./clock";
import type { PreparedReceipt } from "./receipts";
import type { NewAccountInput, TransactionDraftKind, TransactionSplitInput, TransactionStatus } from "./types";

/** Placeholder HLC used only for Zod form validation before insert. */
const VALIDATION_HLC = formatHlc(0, 0, "validate");

export interface LocalWriteContext {
  db: ReturnType<typeof getPitaDatabase>;
  deviceId: string;
  session: LocalMutationSession;
  clock: ReturnType<typeof getMobileHlcClock>;
}

export async function getLocalWriteContext(): Promise<LocalWriteContext> {
  const db = getPitaDatabase();
  const deviceId = await getOrCreateDeviceId();
  return {
    db,
    deviceId,
    session: createExpoLocalMutationSession(db),
    clock: getMobileHlcClock(db, deviceId),
  };
}

function normalizeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function normalizeTags(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const tags = value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  return tags.length === 0 ? null : tags.join(",");
}

function assertValidTransaction(payload: Record<string, unknown>): void {
  const parsed = transactionSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`${issue?.message ?? "Invalid transaction."}${where}`);
  }
}

export interface TransactionInput {
  accountId: string;
  categoryId: string | null;
  kind: TransactionDraftKind;
  amountMinor: number;
  occurredAt: number;
  title: string;
  merchant?: string | null;
  notes?: string | null;
  tags?: string | null;
  status?: TransactionStatus;
  items?: readonly TransactionSplitInput[];
  receipt?: PreparedReceipt | null;
}

export interface TransactionUpdateInput {
  accountId?: string;
  categoryId?: string | null;
  kind?: TransactionDraftKind;
  amountMinor?: number;
  occurredAt?: number;
  title?: string;
  merchant?: string | null;
  notes?: string | null;
  tags?: string | null;
  status?: TransactionStatus;
  receipt?: PreparedReceipt | null;
}

export interface TransactionMutationResult {
  id: string;
  hlc: string;
  changedColumns: string[];
}

interface ExistingTransactionRow {
  id: string;
  account_id: string;
  transfer_peer_account_id: string | null;
  transfer_group_id: string | null;
  category_id: string | null;
  kind: TransactionDraftKind | "transfer_out" | "transfer_in" | "adjustment";
  amount_minor: number;
  currency_code: string;
  occurred_at: number;
  merchant: string | null;
  title: string;
  notes: string | null;
  tags: string | null;
  status: TransactionStatus;
  recurring_bill_id: string | null;
  updated_hlc: string;
}

async function attachReceiptRows(
  session: LocalMutationSession,
  clock: LocalWriteContext["clock"],
  transactionId: string,
  receipt: PreparedReceipt,
): Promise<void> {
  const media = await session.get<{ sha256: string }>(
    "SELECT sha256 FROM media_assets WHERE sha256 = ?",
    [receipt.sha256],
  );
  if (!media) {
    await insertLocalRow(session, clock, "media_assets", {
      sha256: receipt.sha256,
      mime_type: receipt.mimeType,
      byte_size: receipt.byteSize,
      width: receipt.width,
      height: receipt.height,
      ext: receipt.ext,
      kind: "receipt",
      source_url: null,
      created_at: receipt.createdAt,
      deleted_at: null,
    });
  }

  const countRow = await session.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM transaction_receipts WHERE transaction_id = ? AND deleted_at IS NULL",
    [transactionId],
  );
  const pageIndex = Number(countRow?.count ?? 0);
  await insertLocalRow(session, clock, "transaction_receipts", {
    id: generateUuidV7(),
    transaction_id: transactionId,
    media_sha256: receipt.sha256,
    page_index: pageIndex,
    caption: null,
    ocr_text: null,
    deleted_at: null,
  });

  // Queue the already-written CAS blob for later relay/peer upload.
  await session.run(
    `INSERT INTO local_media_state (sha256, local_path, uploaded_to_relay, verified_at)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(sha256) DO UPDATE SET
       local_path = excluded.local_path,
       verified_at = excluded.verified_at`,
    [receipt.sha256, receipt.relativePath, Date.now()],
  );
}

function validateSplitItems(
  items: readonly TransactionSplitInput[],
  amountMinor: number,
  transactionIdForValidation: string,
): void {
  if (items.length === 0) return;
  for (const [index, item] of items.entries()) {
    const parsed = transactionItemSchema.safeParse({
      id: generateUuidV7(),
      transactionId: transactionIdForValidation,
      categoryId: item.categoryId,
      name: item.name.trim(),
      quantityMilli: 1000,
      unitLabel: null,
      unitPriceMinor: item.amountMinor,
      lineTotalMinor: item.amountMinor,
      skuOrNote: null,
      sortOrder: index,
      updatedHlc: VALIDATION_HLC,
      deletedAt: null,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Split ${index + 1}: ${issue?.message ?? "invalid line item"}`);
    }
  }
  const difference = itemizationDifferenceMinor(
    amountMinor,
    items.map((item) => item.amountMinor),
  );
  if (difference !== 0) {
    throw new Error("Split totals must equal the transaction amount.");
  }
}

/**
 * Atomically insert one transaction, its optional split items and receipt
 * link. Every domain row goes through insertLocalRow so the same SQLite
 * transaction also holds all hlc_changes outbox entries.
 */
export async function createTransaction(input: TransactionInput): Promise<TransactionMutationResult> {
  const ctx = await getLocalWriteContext();
  const id = generateUuidV7();
  const account = ctx.db.getFirstSync<{ currency_code: string }>(
    "SELECT currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [input.accountId],
  );
  if (!account) {
    throw new Error("Choose an account for this transaction.");
  }
  const title = input.title.trim();
  const merchant = normalizeText(input.merchant);
  const notes = normalizeText(input.notes);
  const tags = normalizeTags(input.tags);
  const status = input.status ?? "cleared";
  const items = input.items ?? [];

  assertValidTransaction({
    id,
    accountId: input.accountId,
    transferPeerAccountId: null,
    transferGroupId: null,
    categoryId: input.categoryId,
    kind: input.kind,
    amountMinor: input.amountMinor,
    currencyCode: account.currency_code,
    occurredAt: input.occurredAt,
    merchant,
    title,
    notes,
    tags,
    status,
    recurringBillId: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  validateSplitItems(items, input.amountMinor, id);

  const result = await ctx.session.transaction(async () => {
    const record = await insertLocalRow(ctx.session, ctx.clock, "transactions", {
      id,
      account_id: input.accountId,
      transfer_peer_account_id: null,
      transfer_group_id: null,
      category_id: input.categoryId,
      kind: input.kind,
      amount_minor: input.amountMinor,
      currency_code: account.currency_code,
      occurred_at: input.occurredAt,
      merchant,
      title,
      notes,
      tags,
      status,
      recurring_bill_id: null,
      deleted_at: null,
    });

    for (const [index, item] of items.entries()) {
      await insertLocalRow(ctx.session, ctx.clock, "transaction_items", {
        id: generateUuidV7(),
        transaction_id: id,
        category_id: item.categoryId,
        name: item.name.trim(),
        quantity_milli: 1000,
        unit_label: null,
        unit_price_minor: item.amountMinor,
        line_total_minor: item.amountMinor,
        sku_or_note: null,
        sort_order: index,
        deleted_at: null,
      });
    }

    if (input.receipt) {
      await attachReceiptRows(ctx.session, ctx.clock, id, input.receipt);
    }

    return { id, hlc: record.hlc, changedColumns: [...record.columns] };
  });
  triggerLiveSync();
  return result;
}

/**
 * Update only the columns that actually changed. Editing amount or category
 * therefore appends exactly one field-level hlc_changes delta per changed
 * column, with no duplicate outbox entries for untouched fields.
 */
export async function updateTransaction(
  id: string,
  input: TransactionUpdateInput,
): Promise<TransactionMutationResult> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<ExistingTransactionRow>(
    `SELECT id, account_id, transfer_peer_account_id, transfer_group_id, category_id,
            kind, amount_minor, currency_code, occurred_at, merchant, title, notes,
            tags, status, recurring_bill_id, updated_hlc
     FROM transactions WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
  if (!existing) {
    throw new Error("Transaction not found.");
  }

  const accountId = input.accountId ?? existing.account_id;
  const account = ctx.db.getFirstSync<{ currency_code: string }>(
    "SELECT currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [accountId],
  );
  if (!account) {
    throw new Error("Choose an account for this transaction.");
  }

  const merged = {
    accountId,
    categoryId: input.categoryId !== undefined ? input.categoryId : existing.category_id,
    kind: input.kind ?? existing.kind,
    amountMinor: input.amountMinor ?? existing.amount_minor,
    currencyCode: account.currency_code,
    occurredAt: input.occurredAt ?? existing.occurred_at,
    merchant: input.merchant !== undefined ? normalizeText(input.merchant) : existing.merchant,
    title: input.title !== undefined ? input.title.trim() : existing.title,
    notes: input.notes !== undefined ? normalizeText(input.notes) : existing.notes,
    tags: input.tags !== undefined ? normalizeTags(input.tags) : existing.tags,
    status: input.status ?? existing.status,
  };

  assertValidTransaction({
    id: existing.id,
    accountId: merged.accountId,
    transferPeerAccountId: existing.transfer_peer_account_id,
    transferGroupId: existing.transfer_group_id,
    categoryId: merged.categoryId,
    kind: merged.kind,
    amountMinor: merged.amountMinor,
    currencyCode: merged.currencyCode,
    occurredAt: merged.occurredAt,
    merchant: merged.merchant,
    title: merged.title,
    notes: merged.notes,
    tags: merged.tags,
    status: merged.status,
    recurringBillId: existing.recurring_bill_id,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });

  const candidates: Record<string, SqlScalar> = {
    account_id: merged.accountId,
    category_id: merged.categoryId,
    kind: merged.kind,
    amount_minor: merged.amountMinor,
    currency_code: merged.currencyCode,
    occurred_at: merged.occurredAt,
    merchant: merged.merchant,
    title: merged.title,
    notes: merged.notes,
    tags: merged.tags,
    status: merged.status,
  };
  const existingRecord = existing as unknown as Record<string, unknown>;
  const changes: Record<string, SqlScalar> = {};
  for (const [column, value] of Object.entries(candidates)) {
    const current = existingRecord[column];
    const normalizedCurrent = current === undefined ? null : current;
    if (normalizedCurrent !== value) {
      changes[column] = value;
    }
  }

  const result = await ctx.session.transaction(async () => {
    let hlc = existing.updated_hlc;
    let changedColumns: string[] = [];
    if (Object.keys(changes).length > 0) {
      const record = await updateLocalRow(ctx.session, ctx.clock, "transactions", id, changes);
      hlc = record.hlc;
      changedColumns = [...record.columns];
    }
    if (input.receipt) {
      await attachReceiptRows(ctx.session, ctx.clock, id, input.receipt);
    }
    return { id, hlc, changedColumns };
  });
  triggerLiveSync();
  return result;
}

/** Soft delete: sets deleted_at and appends its deletion HLC delta. */
export async function softDeleteTransaction(id: string): Promise<TransactionMutationResult> {
  const ctx = await getLocalWriteContext();
  const record = await deleteLocalRow(ctx.session, ctx.clock, "transactions", id, Date.now());
  triggerLiveSync();
  return { id, hlc: record.hlc, changedColumns: [...record.columns] };
}

export interface AccountMutationResult {
  institutionId: string;
  accountId: string;
  hlc: string;
}

export async function createAccount(input: NewAccountInput): Promise<AccountMutationResult> {
  const ctx = await getLocalWriteContext();
  const institutionId = generateUuidV7();
  const accountId = generateUuidV7();
  const now = Date.now();
  const institutionName = input.institutionName.trim();
  const accountName = input.accountName.trim();
  const currencyCode = input.currencyCode.trim().toUpperCase();
  const includeInNetWorth = input.includeInNetWorth === false ? 0 : 1;

  const parsedInstitution = institutionSchema.safeParse({
    id: institutionId,
    name: institutionName,
    shortName: null,
    kind: input.institutionKind,
    brandColor: null,
    logoMode: "none",
    logoUrl: null,
    logoMediaSha256: null,
    isArchived: 0,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  if (!parsedInstitution.success) {
    throw new Error(parsedInstitution.error.issues[0]?.message ?? "Invalid institution.");
  }
  const parsedAccount = accountSchema.safeParse({
    id: accountId,
    institutionId,
    name: accountName,
    accountNumberLast4: null,
    accountType: input.accountType,
    currencyCode,
    openingBalanceMinor: input.openingBalanceMinor,
    openingBalanceDate: now,
    creditLimitMinor: null,
    includeInNetWorth,
    sortOrder: 0,
    notes: null,
    updatedHlc: VALIDATION_HLC,
    deletedAt: null,
  });
  if (!parsedAccount.success) {
    const issue = parsedAccount.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`${issue?.message ?? "Invalid account."}${where}`);
  }

  const result = await ctx.session.transaction(async () => {
    await insertLocalRow(ctx.session, ctx.clock, "institutions", {
      id: institutionId,
      name: institutionName,
      short_name: null,
      kind: input.institutionKind,
      brand_color: null,
      logo_mode: "none",
      logo_url: null,
      logo_media_sha256: null,
      is_archived: 0,
      deleted_at: null,
    });
    const accountRecord = await insertLocalRow(ctx.session, ctx.clock, "accounts", {
      id: accountId,
      institution_id: institutionId,
      name: accountName,
      account_number_last4: null,
      account_type: input.accountType,
      currency_code: currencyCode,
      opening_balance_minor: input.openingBalanceMinor,
      opening_balance_date: now,
      credit_limit_minor: null,
      include_in_net_worth: includeInNetWorth,
      sort_order: 0,
      notes: null,
      deleted_at: null,
    });
    return { institutionId, accountId, hlc: accountRecord.hlc };
  });
  triggerLiveSync();
  return result;
}
