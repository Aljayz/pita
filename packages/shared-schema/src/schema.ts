import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

/**
 * Canonical Drizzle schema. This mirrors migrations/0000_initial.sql.
 * CHECK constraints and partial-index predicates live in the SQL migration;
 * keep both files in sync (tests execute the DDL and compare columns).
 */

export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  platform: text("platform", {
    enum: ["ios", "android", "windows", "macos", "linux"],
  }).notNull(),
  tailscaleDns: text("tailscale_dns"),
  tailscaleIp: text("tailscale_ip"),
  lastSeenAt: integer("last_seen_at"),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const mediaAssets = sqliteTable("media_assets", {
  sha256: text("sha256").primaryKey(),
  mimeType: text("mime_type").notNull(),
  byteSize: integer("byte_size").notNull(),
  width: integer("width"),
  height: integer("height"),
  ext: text("ext").notNull(),
  kind: text("kind", {
    enum: ["receipt", "bank_logo", "avatar", "attachment"],
  }).notNull(),
  sourceUrl: text("source_url"),
  createdAt: integer("created_at").notNull(),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const institutions = sqliteTable("institutions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  shortName: text("short_name"),
  kind: text("kind", {
    enum: ["bank", "ewallet", "cash", "credit", "investment", "other"],
  }).notNull(),
  brandColor: text("brand_color"),
  logoMode: text("logo_mode", {
    enum: ["preset", "url", "local", "none"],
  }).notNull(),
  logoUrl: text("logo_url"),
  logoMediaSha256: text("logo_media_sha256").references(() => mediaAssets.sha256),
  isArchived: integer("is_archived").notNull().default(0),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  institutionId: text("institution_id")
    .notNull()
    .references(() => institutions.id),
  name: text("name").notNull(),
  accountNumberLast4: text("account_number_last4"),
  accountType: text("account_type", {
    enum: ["checking", "savings", "ewallet", "cash", "credit_card", "loan"],
  }).notNull(),
  currencyCode: text("currency_code").notNull(),
  openingBalanceMinor: integer("opening_balance_minor").notNull().default(0),
  openingBalanceDate: integer("opening_balance_date").notNull(),
  creditLimitMinor: integer("credit_limit_minor"),
  includeInNetWorth: integer("include_in_net_worth").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  notes: text("notes"),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  parentId: text("parent_id").references((): AnySQLiteColumn => categories.id),
  name: text("name").notNull(),
  direction: text("direction", {
    enum: ["expense", "income", "both"],
  }).notNull(),
  iconName: text("icon_name").notNull(),
  colorHex: text("color_hex").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const recurringBills = sqliteTable("recurring_bills", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  accountId: text("account_id").references(() => accounts.id),
  categoryId: text("category_id").references(() => categories.id),
  merchant: text("merchant"),
  amountMinor: integer("amount_minor").notNull(),
  currencyCode: text("currency_code").notNull(),
  cadenceUnit: text("cadence_unit", {
    enum: ["day", "week", "month", "year"],
  }).notNull(),
  cadenceInterval: integer("cadence_interval").notNull().default(1),
  anchorDateYmd: text("anchor_date_ymd").notNull(),
  nextDueYmd: text("next_due_ymd").notNull(),
  remindDaysBefore: integer("remind_days_before").notNull().default(3),
  remindTimeHhmm: text("remind_time_hhmm").notNull().default("09:00"),
  isAutoPay: integer("is_auto_pay").notNull().default(0),
  isPaused: integer("is_paused").notNull().default(0),
  notes: text("notes"),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const transactions = sqliteTable(
  "transactions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    transferPeerAccountId: text("transfer_peer_account_id").references(() => accounts.id),
    transferGroupId: text("transfer_group_id"),
    categoryId: text("category_id").references(() => categories.id),
    kind: text("kind", {
      enum: ["expense", "income", "transfer_out", "transfer_in", "adjustment"],
    }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currencyCode: text("currency_code").notNull(),
    occurredAt: integer("occurred_at").notNull(),
    merchant: text("merchant"),
    title: text("title").notNull(),
    notes: text("notes"),
    tags: text("tags"),
    status: text("status", { enum: ["pending", "cleared", "reconciled"] })
      .notNull()
      .default("cleared"),
    recurringBillId: text("recurring_bill_id").references(() => recurringBills.id),
    updatedHlc: text("updated_hlc").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    index("idx_tx_account_date")
      .on(t.accountId, t.occurredAt)
      .where(sql`deleted_at IS NULL`),
    index("idx_tx_category_date")
      .on(t.categoryId, t.occurredAt)
      .where(sql`deleted_at IS NULL`),
    index("idx_tx_transfer_group")
      .on(t.transferGroupId)
      .where(sql`transfer_group_id IS NOT NULL`),
  ],
);

export const transactionItems = sqliteTable(
  "transaction_items",
  {
    id: text("id").primaryKey(),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => transactions.id),
    categoryId: text("category_id").references(() => categories.id),
    name: text("name").notNull(),
    quantityMilli: integer("quantity_milli").notNull().default(1000),
    unitLabel: text("unit_label"),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    lineTotalMinor: integer("line_total_minor").notNull(),
    skuOrNote: text("sku_or_note"),
    sortOrder: integer("sort_order").notNull().default(0),
    updatedHlc: text("updated_hlc").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_tx_items_tx").on(t.transactionId).where(sql`deleted_at IS NULL`)],
);

export const transactionReceipts = sqliteTable(
  "transaction_receipts",
  {
    id: text("id").primaryKey(),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => transactions.id),
    mediaSha256: text("media_sha256")
      .notNull()
      .references(() => mediaAssets.sha256),
    pageIndex: integer("page_index").notNull().default(0),
    caption: text("caption"),
    ocrText: text("ocr_text"),
    updatedHlc: text("updated_hlc").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_tx_receipts_tx").on(t.transactionId).where(sql`deleted_at IS NULL`)],
);

export const budgets = sqliteTable("budgets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  periodType: text("period_type", {
    enum: ["monthly", "biweekly", "weekly", "quarterly", "annual", "custom"],
  }).notNull(),
  startDay: integer("start_day").notNull().default(1),
  currencyCode: text("currency_code").notNull(),
  rolloverEnabled: integer("rollover_enabled").notNull().default(0),
  totalLimitMinor: integer("total_limit_minor"),
  updatedHlc: text("updated_hlc").notNull(),
  deletedAt: integer("deleted_at"),
});

export const budgetAllocations = sqliteTable(
  "budget_allocations",
  {
    id: text("id").primaryKey(),
    budgetId: text("budget_id")
      .notNull()
      .references(() => budgets.id),
    categoryId: text("category_id")
      .notNull()
      .references(() => categories.id),
    limitMinor: integer("limit_minor").notNull(),
    alertThresholdPct: integer("alert_threshold_pct").notNull().default(80),
    updatedHlc: text("updated_hlc").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    uniqueIndex("idx_budget_alloc_unique")
      .on(t.budgetId, t.categoryId)
      .where(sql`deleted_at IS NULL`),
  ],
);

export const billOccurrences = sqliteTable(
  "bill_occurrences",
  {
    id: text("id").primaryKey(),
    recurringBillId: text("recurring_bill_id")
      .notNull()
      .references(() => recurringBills.id),
    dueYmd: text("due_ymd").notNull(),
    expectedAmountMinor: integer("expected_amount_minor").notNull(),
    state: text("state", { enum: ["upcoming", "paid", "skipped"] }).notNull(),
    paidTransactionId: text("paid_transaction_id").references(() => transactions.id),
    paidAt: integer("paid_at"),
    updatedHlc: text("updated_hlc").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    uniqueIndex("idx_bill_occ_unique")
      .on(t.recurringBillId, t.dueYmd)
      .where(sql`deleted_at IS NULL`),
  ],
);

/** Field-level LWW mutation log (append-only outbox and inbox). */
export const hlcChanges = sqliteTable(
  "hlc_changes",
  {
    hlc: text("hlc").notNull(),
    tableName: text("table_name").notNull(),
    rowId: text("row_id").notNull(),
    columnName: text("column_name").notNull(),
    valueJson: text("value_json"),
    originDeviceId: text("origin_device_id").notNull(),
    appliedLocally: integer("applied_locally").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.tableName, t.rowId, t.columnName, t.hlc] }),
    index("idx_hlc_changes_seq").on(t.hlc),
  ],
);

/** Local-only sync metadata. Never emitted into hlc_changes. */
export const syncCursors = sqliteTable("sync_cursors", {
  peerKey: text("peer_key").primaryKey(),
  lastPulledHlc: text("last_pulled_hlc").notNull(),
  lastPushedHlc: text("last_pushed_hlc").notNull(),
  lastSuccessAt: integer("last_success_at"),
  lastError: text("last_error"),
});

export const localMediaState = sqliteTable("local_media_state", {
  sha256: text("sha256")
    .primaryKey()
    .references(() => mediaAssets.sha256),
  localPath: text("local_path"),
  uploadedToRelay: integer("uploaded_to_relay").notNull().default(0),
  verifiedAt: integer("verified_at"),
});

export type DeviceRow = typeof devices.$inferSelect;
export type NewDeviceRow = typeof devices.$inferInsert;
export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type NewMediaAssetRow = typeof mediaAssets.$inferInsert;
export type InstitutionRow = typeof institutions.$inferSelect;
export type NewInstitutionRow = typeof institutions.$inferInsert;
export type AccountRow = typeof accounts.$inferSelect;
export type NewAccountRow = typeof accounts.$inferInsert;
export type CategoryRow = typeof categories.$inferSelect;
export type NewCategoryRow = typeof categories.$inferInsert;
export type RecurringBillRow = typeof recurringBills.$inferSelect;
export type NewRecurringBillRow = typeof recurringBills.$inferInsert;
export type TransactionRow = typeof transactions.$inferSelect;
export type NewTransactionRow = typeof transactions.$inferInsert;
export type TransactionItemRow = typeof transactionItems.$inferSelect;
export type NewTransactionItemRow = typeof transactionItems.$inferInsert;
export type TransactionReceiptRow = typeof transactionReceipts.$inferSelect;
export type NewTransactionReceiptRow = typeof transactionReceipts.$inferInsert;
export type BudgetRow = typeof budgets.$inferSelect;
export type NewBudgetRow = typeof budgets.$inferInsert;
export type BudgetAllocationRow = typeof budgetAllocations.$inferSelect;
export type NewBudgetAllocationRow = typeof budgetAllocations.$inferInsert;
export type BillOccurrenceRow = typeof billOccurrences.$inferSelect;
export type NewBillOccurrenceRow = typeof billOccurrences.$inferInsert;
export type HlcChangeRow = typeof hlcChanges.$inferSelect;
export type NewHlcChangeRow = typeof hlcChanges.$inferInsert;
export type SyncCursorRow = typeof syncCursors.$inferSelect;
export type NewSyncCursorRow = typeof syncCursors.$inferInsert;
export type LocalMediaStateRow = typeof localMediaState.$inferSelect;
export type NewLocalMediaStateRow = typeof localMediaState.$inferInsert;

/** All Drizzle tables keyed by their SQL table name. */
export const schemaTables = {
  devices,
  media_assets: mediaAssets,
  institutions,
  accounts,
  categories,
  recurring_bills: recurringBills,
  transactions,
  transaction_items: transactionItems,
  transaction_receipts: transactionReceipts,
  budgets,
  budget_allocations: budgetAllocations,
  bill_occurrences: billOccurrences,
  hlc_changes: hlcChanges,
  sync_cursors: syncCursors,
  local_media_state: localMediaState,
} as const;
