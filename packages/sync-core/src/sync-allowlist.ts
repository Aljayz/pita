/**
 * Compile-time allowlist of syncable table and column names.
 *
 * Every dynamic SQL identifier from a sync payload MUST be validated against
 * this allowlist before it is interpolated into a statement. Primary keys and
 * the derived `updated_hlc` column are never LWW fields.
 */

export const TABLE_PRIMARY_KEYS = {
  devices: "id",
  media_assets: "sha256",
  institutions: "id",
  accounts: "id",
  categories: "id",
  recurring_bills: "id",
  transactions: "id",
  transaction_items: "id",
  transaction_receipts: "id",
  budgets: "id",
  budget_allocations: "id",
  bill_occurrences: "id",
} as const;

export type SyncableTable = keyof typeof TABLE_PRIMARY_KEYS;

export const SYNC_TABLE_COLUMNS = {
  devices: ["name", "platform", "tailscale_dns", "tailscale_ip", "last_seen_at", "deleted_at"],
  media_assets: [
    "mime_type",
    "byte_size",
    "width",
    "height",
    "ext",
    "kind",
    "source_url",
    "created_at",
    "deleted_at",
  ],
  institutions: [
    "name",
    "short_name",
    "kind",
    "brand_color",
    "logo_mode",
    "logo_url",
    "logo_media_sha256",
    "is_archived",
    "deleted_at",
  ],
  accounts: [
    "institution_id",
    "name",
    "account_number_last4",
    "account_type",
    "currency_code",
    "opening_balance_minor",
    "opening_balance_date",
    "credit_limit_minor",
    "include_in_net_worth",
    "sort_order",
    "notes",
    "deleted_at",
  ],
  categories: ["parent_id", "name", "direction", "icon_name", "color_hex", "sort_order", "deleted_at"],
  recurring_bills: [
    "name",
    "account_id",
    "category_id",
    "merchant",
    "amount_minor",
    "currency_code",
    "cadence_unit",
    "cadence_interval",
    "anchor_date_ymd",
    "next_due_ymd",
    "remind_days_before",
    "remind_time_hhmm",
    "is_auto_pay",
    "is_paused",
    "notes",
    "deleted_at",
  ],
  transactions: [
    "account_id",
    "transfer_peer_account_id",
    "transfer_group_id",
    "category_id",
    "kind",
    "amount_minor",
    "currency_code",
    "occurred_at",
    "merchant",
    "title",
    "notes",
    "tags",
    "status",
    "recurring_bill_id",
    "deleted_at",
  ],
  transaction_items: [
    "transaction_id",
    "category_id",
    "name",
    "quantity_milli",
    "unit_label",
    "unit_price_minor",
    "line_total_minor",
    "sku_or_note",
    "sort_order",
    "deleted_at",
  ],
  transaction_receipts: ["transaction_id", "media_sha256", "page_index", "caption", "ocr_text", "deleted_at"],
  budgets: [
    "name",
    "period_type",
    "start_day",
    "currency_code",
    "rollover_enabled",
    "total_limit_minor",
    "deleted_at",
  ],
  budget_allocations: ["budget_id", "category_id", "limit_minor", "alert_threshold_pct", "deleted_at"],
  bill_occurrences: [
    "recurring_bill_id",
    "due_ymd",
    "expected_amount_minor",
    "state",
    "paid_transaction_id",
    "paid_at",
    "deleted_at",
  ],
} as const satisfies Record<SyncableTable, readonly string[]>;

export type SyncableColumn<T extends SyncableTable> = (typeof SYNC_TABLE_COLUMNS)[T][number];

/** Tables that are local-only or the mutation log itself; never synced as domain rows. */
export const NON_SYNCABLE_TABLES = ["hlc_changes", "sync_cursors", "local_media_state"] as const;

const SYNCABLE_TABLE_SET = new Set<string>(Object.keys(TABLE_PRIMARY_KEYS));
const COLUMN_SETS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(SYNC_TABLE_COLUMNS).map(([table, columns]) => [table, new Set<string>(columns)]),
);

export function isSyncableTable(tableName: string): tableName is SyncableTable {
  return SYNCABLE_TABLE_SET.has(tableName);
}

export function isSyncableColumn(tableName: string, columnName: string): boolean {
  if (!isSyncableTable(tableName)) return false;
  return COLUMN_SETS.get(tableName)?.has(columnName) ?? false;
}

export function getSyncableColumns(tableName: SyncableTable): readonly string[] {
  return SYNC_TABLE_COLUMNS[tableName];
}

export function getTablePrimaryKey(tableName: SyncableTable): string {
  return TABLE_PRIMARY_KEYS[tableName];
}

/** Throws when a wire payload names a table/column outside the allowlist. */
export function assertSyncableField(tableName: string, columnName: string): asserts tableName is SyncableTable {
  if (!isSyncableTable(tableName)) {
    throw new Error(`Unknown or non-syncable table: ${JSON.stringify(tableName)}`);
  }
  if (!isSyncableColumn(tableName, columnName)) {
    throw new Error(`Unknown or non-syncable column ${JSON.stringify(columnName)} on table ${tableName}`);
  }
}
