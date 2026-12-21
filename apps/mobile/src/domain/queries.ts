import { getPitaDatabase } from "../db/startup";
import {
  BASELINE_CURRENCY,
  canConvertCurrency,
  convertMinor,
  projectUpcomingBills,
  type CadenceUnit,
  type RecurringBillProjectionInput,
} from "@pita/shared-schema/finance";
import type {
  AccountSummary,
  CategoryOption,
  CategorySpendSummary,
  DashboardData,
  SyncCursorView,
  TransactionDetail,
  TransactionFilters,
  TransactionItemRow,
  TransactionListItem,
  TransactionPage,
} from "./types";

interface AccountQueryRow {
  id: string;
  institution_id: string;
  institution_name: string;
  institution_kind: string;
  brand_color: string | null;
  name: string;
  account_type: AccountSummary["accountType"];
  currency_code: string;
  opening_balance_minor: number;
  balance_minor: number;
  include_in_net_worth: number;
  sort_order: number;
}

interface CategoryQueryRow {
  id: string;
  parent_id: string | null;
  name: string;
  direction: CategoryOption["direction"];
  icon_name: string;
  color_hex: string;
  sort_order: number;
}

interface TransactionQueryRow {
  id: string;
  account_id: string;
  account_name: string;
  transfer_peer_account_id: string | null;
  transfer_group_id: string | null;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  kind: TransactionListItem["kind"];
  amount_minor: number;
  currency_code: string;
  occurred_at: number;
  merchant: string | null;
  title: string;
  notes: string | null;
  tags: string | null;
  status: TransactionListItem["status"];
  receipt_sha256: string | null;
}

function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function mapAccount(row: AccountQueryRow): AccountSummary {
  return {
    id: row.id,
    institutionId: row.institution_id,
    institutionName: row.institution_name,
    institutionKind: row.institution_kind,
    brandColor: row.brand_color,
    name: row.name,
    accountType: row.account_type,
    currencyCode: row.currency_code,
    openingBalanceMinor: toNumber(row.opening_balance_minor),
    balanceMinor: toNumber(row.balance_minor),
    includeInNetWorth: toNumber(row.include_in_net_worth),
    sortOrder: toNumber(row.sort_order),
  };
}

function mapCategory(row: CategoryQueryRow): CategoryOption {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    direction: row.direction,
    iconName: row.icon_name,
    colorHex: row.color_hex,
    sortOrder: toNumber(row.sort_order),
  };
}

function mapTransaction(row: TransactionQueryRow): TransactionListItem {
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    transferPeerAccountId: row.transfer_peer_account_id,
    transferGroupId: row.transfer_group_id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    categoryColor: row.category_color,
    kind: row.kind,
    amountMinor: toNumber(row.amount_minor),
    currencyCode: row.currency_code,
    occurredAt: toNumber(row.occurred_at),
    merchant: row.merchant,
    title: row.title,
    notes: row.notes,
    tags: row.tags,
    status: row.status,
    receiptSha256: row.receipt_sha256,
  };
}

function convertToBase(amountMinor: number, currencyCode: string): number | null {
  if (!canConvertCurrency(currencyCode, BASELINE_CURRENCY)) return null;
  try {
    return convertMinor(amountMinor, currencyCode, BASELINE_CURRENCY);
  } catch {
    return null;
  }
}

function escapeLikePattern(term: string): string {
  return `%${term.replace(/[!%_]/g, (char) => `!${char}`)}%`;
}

export function localYmd(ms: number = Date.now()): string {
  const date = new Date(ms);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatLocalDateInput(ms: number): string {
  return localYmd(ms);
}

/** Parse YYYY-MM-DD as local midnight; throws a friendly error for bad dates. */
export function parseLocalDateInput(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) throw new RangeError("Use a date in YYYY-MM-DD format.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new RangeError("That calendar date does not exist.");
  }
  return date.getTime();
}

export function listCategories(): CategoryOption[] {
  const db = getPitaDatabase();
  const rows = db.getAllSync<CategoryQueryRow>(
    `SELECT id, parent_id, name, direction, icon_name, color_hex, sort_order
     FROM categories
     WHERE deleted_at IS NULL
     ORDER BY sort_order ASC, name ASC`,
  );
  return rows.map(mapCategory);
}

export function listAccounts(): AccountSummary[] {
  const db = getPitaDatabase();
  const rows = db.getAllSync<AccountQueryRow>(
    `SELECT a.id, a.institution_id, a.name, a.account_type, a.currency_code,
            a.opening_balance_minor, a.include_in_net_worth, a.sort_order,
            i.name AS institution_name, i.kind AS institution_kind, i.brand_color,
            a.opening_balance_minor + COALESCE((
              SELECT SUM(CASE WHEN t.kind IN ('income', 'transfer_in', 'adjustment')
                              THEN t.amount_minor ELSE -t.amount_minor END)
              FROM transactions t
              WHERE t.account_id = a.id AND t.deleted_at IS NULL
            ), 0) AS balance_minor
     FROM accounts a
     JOIN institutions i ON i.id = a.institution_id
     WHERE a.deleted_at IS NULL AND i.deleted_at IS NULL
     ORDER BY a.sort_order ASC, a.name ASC`,
  );
  return rows.map(mapAccount);
}

export function getAccount(id: string): AccountSummary | null {
  return listAccounts().find((account) => account.id === id) ?? null;
}

export function getAccountCurrency(accountId: string): string | null {
  const db = getPitaDatabase();
  const row = db.getFirstSync<{ currency_code: string }>(
    "SELECT currency_code FROM accounts WHERE id = ? AND deleted_at IS NULL",
    [accountId],
  );
  return row?.currency_code ?? null;
}

export function listTransactionsPage(filters: TransactionFilters = {}): TransactionPage {
  const db = getPitaDatabase();
  const limit = Math.max(1, Math.min(filters.limit ?? 25, 200));
  const offset = Math.max(0, filters.offset ?? 0);
  const where: string[] = ["t.deleted_at IS NULL"];
  const params: Array<string | number> = [];

  const search = filters.search?.trim();
  if (search) {
    const pattern = escapeLikePattern(search);
    where.push(
      `(t.title LIKE ? ESCAPE '!' OR COALESCE(t.merchant, '') LIKE ? ESCAPE '!' OR COALESCE(t.tags, '') LIKE ? ESCAPE '!' OR COALESCE(t.notes, '') LIKE ? ESCAPE '!')`,
    );
    params.push(pattern, pattern, pattern, pattern);
  }
  if (filters.accountId) {
    where.push("t.account_id = ?");
    params.push(filters.accountId);
  }
  if (filters.categoryId) {
    where.push("t.category_id = ?");
    params.push(filters.categoryId);
  }
  if (filters.direction === "expense" || filters.direction === "income") {
    where.push("t.kind = ?");
    params.push(filters.direction);
  }

  const rows = db.getAllSync<TransactionQueryRow>(
    `SELECT t.id, t.account_id, a.name AS account_name,
            t.transfer_peer_account_id, t.transfer_group_id, t.category_id,
            c.name AS category_name, c.color_hex AS category_color,
            t.kind, t.amount_minor, t.currency_code, t.occurred_at,
            t.merchant, t.title, t.notes, t.tags, t.status,
            (SELECT tr.media_sha256 FROM transaction_receipts tr
             WHERE tr.transaction_id = t.id AND tr.deleted_at IS NULL
             ORDER BY tr.page_index ASC LIMIT 1) AS receipt_sha256
     FROM transactions t
     JOIN accounts a ON a.id = t.account_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE ${where.join(" AND ")}
     ORDER BY t.occurred_at DESC, t.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit + 1, offset],
  );

  const hasMore = rows.length > limit;
  return {
    rows: rows.slice(0, limit).map(mapTransaction),
    hasMore,
  };
}

export function getTransactionDetail(id: string): TransactionDetail | null {
  const db = getPitaDatabase();
  const row = db.getFirstSync<TransactionQueryRow>(
    `SELECT t.id, t.account_id, a.name AS account_name,
            t.transfer_peer_account_id, t.transfer_group_id, t.category_id,
            c.name AS category_name, c.color_hex AS category_color,
            t.kind, t.amount_minor, t.currency_code, t.occurred_at,
            t.merchant, t.title, t.notes, t.tags, t.status,
            (SELECT tr.media_sha256 FROM transaction_receipts tr
             WHERE tr.transaction_id = t.id AND tr.deleted_at IS NULL
             ORDER BY tr.page_index ASC LIMIT 1) AS receipt_sha256
     FROM transactions t
     JOIN accounts a ON a.id = t.account_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.id = ? AND t.deleted_at IS NULL`,
    [id],
  );
  if (!row) return null;

  const items = db.getAllSync<{
    id: string;
    category_id: string | null;
    name: string;
    quantity_milli: number;
    unit_label: string | null;
    unit_price_minor: number;
    line_total_minor: number;
    sku_or_note: string | null;
    sort_order: number;
  }>(
    `SELECT id, category_id, name, quantity_milli, unit_label, unit_price_minor,
            line_total_minor, sku_or_note, sort_order
     FROM transaction_items
     WHERE transaction_id = ? AND deleted_at IS NULL
     ORDER BY sort_order ASC, id ASC`,
    [id],
  );

  return {
    transaction: mapTransaction(row),
    items: items.map<TransactionItemRow>((item) => ({
      id: item.id,
      categoryId: item.category_id,
      name: item.name,
      quantityMilli: toNumber(item.quantity_milli),
      unitLabel: item.unit_label,
      unitPriceMinor: toNumber(item.unit_price_minor),
      lineTotalMinor: toNumber(item.line_total_minor),
      skuOrNote: item.sku_or_note,
      sortOrder: toNumber(item.sort_order),
    })),
    receiptSha256: row.receipt_sha256,
  };
}

export function listSyncCursors(): SyncCursorView[] {
  const db = getPitaDatabase();
  const rows = db.getAllSync<{
    peer_key: string;
    last_pulled_hlc: string;
    last_pushed_hlc: string;
    last_success_at: number | null;
    last_error: string | null;
  }>(
    `SELECT peer_key, last_pulled_hlc, last_pushed_hlc, last_success_at, last_error
     FROM sync_cursors ORDER BY peer_key ASC`,
  );
  return rows.map((row) => ({
    peerKey: row.peer_key,
    lastPulledHlc: row.last_pulled_hlc || null,
    lastPushedHlc: row.last_pushed_hlc || null,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
  }));
}

export function countLocalChanges(): number {
  const db = getPitaDatabase();
  const row = db.getFirstSync<{ count: number }>(
    "SELECT COUNT(*) AS count FROM hlc_changes WHERE applied_locally = 1",
  );
  return toNumber(row?.count);
}

export function getDashboardData(nowMs: number = Date.now()): DashboardData {
  const db = getPitaDatabase();
  const accounts = listAccounts();
  const categories = listCategories();
  const now = new Date(nowMs);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0).getTime();

  const monthRows = db.getAllSync<{
    kind: string;
    amount_minor: number;
    currency_code: string;
    category_id: string | null;
    category_name: string | null;
    category_color: string | null;
  }>(
    `SELECT t.kind, t.amount_minor, t.currency_code, t.category_id,
            c.name AS category_name, c.color_hex AS category_color
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL
       AND t.occurred_at >= ? AND t.occurred_at < ?
       AND t.kind IN ('expense', 'income')`,
    [monthStart, monthEnd],
  );

  let monthSpent = 0;
  let monthIncome = 0;
  const byCategory = new Map<string, CategorySpendSummary>();
  for (const row of monthRows) {
    const base = convertToBase(toNumber(row.amount_minor), row.currency_code);
    if (base === null) continue;
    if (row.kind === "income") {
      monthIncome += base;
      continue;
    }
    monthSpent += base;
    const key = row.category_id ?? "uncategorized";
    const existing = byCategory.get(key);
    if (existing) {
      existing.amountBaseMinor += base;
    } else {
      byCategory.set(key, {
        categoryId: row.category_id,
        categoryName: row.category_name ?? "Uncategorized",
        categoryColor: row.category_color ?? "#5B6B63",
        amountBaseMinor: base,
      });
    }
  }

  let netWorth = 0;
  for (const account of accounts) {
    if (account.includeInNetWorth !== 1) continue;
    const base = convertToBase(account.balanceMinor, account.currencyCode);
    if (base !== null) netWorth += base;
  }

  const recurringRows = db.getAllSync<{
    id: string;
    name: string;
    account_id: string | null;
    category_id: string | null;
    merchant: string | null;
    amount_minor: number;
    currency_code: string;
    cadence_unit: CadenceUnit;
    cadence_interval: number;
    next_due_ymd: string;
    is_paused: number;
  }>(
    `SELECT id, name, account_id, category_id, merchant, amount_minor, currency_code,
            cadence_unit, cadence_interval, next_due_ymd, is_paused
     FROM recurring_bills
     WHERE deleted_at IS NULL`,
  );
  const bills: RecurringBillProjectionInput[] = recurringRows.map((row) => ({
    id: row.id,
    name: row.name,
    amountMinor: toNumber(row.amount_minor),
    currencyCode: row.currency_code,
    cadenceUnit: row.cadence_unit,
    cadenceInterval: toNumber(row.cadence_interval),
    nextDueYmd: row.next_due_ymd,
    isPaused: toNumber(row.is_paused),
    accountId: row.account_id,
    categoryId: row.category_id,
    merchant: row.merchant,
  }));

  return {
    baseCurrency: BASELINE_CURRENCY,
    netWorthBaseMinor: netWorth,
    monthSpentBaseMinor: monthSpent,
    monthIncomeBaseMinor: monthIncome,
    accounts,
    topCategories: [...byCategory.values()].sort((a, b) => b.amountBaseMinor - a.amountBaseMinor).slice(0, 5),
    recentTransactions: listTransactionsPage({ limit: 5 }).rows,
    upcomingBills: projectUpcomingBills(bills, localYmd(nowMs), 30).slice(0, 4),
    localChangeCount: countLocalChanges(),
    categories,
  };
}
