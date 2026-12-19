-- Project Pita canonical SQLite schema (migration 1 / PRAGMA user_version = 1).
-- All monetary values are INTEGER minor units paired with an ISO-4217 currency_code.
-- All primary keys are client-generated UUIDv7 strings except media_assets (SHA-256 hex).
-- Run with PRAGMA foreign_keys = ON; and PRAGMA journal_mode = WAL; after opening.

-- Device registry. Not synced through hlc_changes (device metadata only).
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'linux')),
  tailscale_dns TEXT,
  tailscale_ip TEXT,
  last_seen_at INTEGER,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


-- Immutable binary metadata. Bytes live in the SHA-256 CAS, never in SQLite BLOBs.
CREATE TABLE media_assets (
  sha256 TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  ext TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'bank_logo', 'avatar', 'attachment')),
  source_url TEXT,
  created_at INTEGER NOT NULL,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE institutions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('bank', 'ewallet', 'cash', 'credit', 'investment', 'other')),
  brand_color TEXT,
  logo_mode TEXT NOT NULL CHECK (logo_mode IN ('preset', 'url', 'local', 'none')),
  logo_url TEXT,
  logo_media_sha256 TEXT REFERENCES media_assets(sha256),
  is_archived INTEGER NOT NULL DEFAULT 0,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  name TEXT NOT NULL,
  account_number_last4 TEXT,
  account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings', 'ewallet', 'cash', 'credit_card', 'loan')),
  currency_code TEXT NOT NULL,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  opening_balance_date INTEGER NOT NULL,
  credit_limit_minor INTEGER,
  include_in_net_worth INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('expense', 'income', 'both')),
  icon_name TEXT NOT NULL,
  color_hex TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE recurring_bills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id),
  category_id TEXT REFERENCES categories(id),
  merchant TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency_code TEXT NOT NULL,
  cadence_unit TEXT NOT NULL CHECK (cadence_unit IN ('day', 'week', 'month', 'year')),
  cadence_interval INTEGER NOT NULL DEFAULT 1,
  anchor_date_ymd TEXT NOT NULL,
  next_due_ymd TEXT NOT NULL,
  remind_days_before INTEGER NOT NULL DEFAULT 3,
  remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
  is_auto_pay INTEGER NOT NULL DEFAULT 0,
  is_paused INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  transfer_peer_account_id TEXT REFERENCES accounts(id),
  transfer_group_id TEXT,
  category_id TEXT REFERENCES categories(id),
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer_out', 'transfer_in', 'adjustment')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency_code TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  merchant TEXT,
  title TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'cleared' CHECK (status IN ('pending', 'cleared', 'reconciled')),
  recurring_bill_id TEXT REFERENCES recurring_bills(id),
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

CREATE INDEX idx_tx_account_date ON transactions(account_id, occurred_at DESC) WHERE deleted_at IS NULL;
--> statement-breakpoint

CREATE INDEX idx_tx_category_date ON transactions(category_id, occurred_at DESC) WHERE deleted_at IS NULL;
--> statement-breakpoint

CREATE INDEX idx_tx_transfer_group ON transactions(transfer_group_id) WHERE transfer_group_id IS NOT NULL;
--> statement-breakpoint


CREATE TABLE transaction_items (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  category_id TEXT REFERENCES categories(id),
  name TEXT NOT NULL,
  quantity_milli INTEGER NOT NULL DEFAULT 1000,
  unit_label TEXT,
  unit_price_minor INTEGER NOT NULL,
  line_total_minor INTEGER NOT NULL,
  sku_or_note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

CREATE INDEX idx_tx_items_tx ON transaction_items(transaction_id) WHERE deleted_at IS NULL;
--> statement-breakpoint


CREATE TABLE transaction_receipts (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  media_sha256 TEXT NOT NULL REFERENCES media_assets(sha256),
  page_index INTEGER NOT NULL DEFAULT 0,
  caption TEXT,
  ocr_text TEXT,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

CREATE INDEX idx_tx_receipts_tx ON transaction_receipts(transaction_id) WHERE deleted_at IS NULL;
--> statement-breakpoint


CREATE TABLE budgets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  period_type TEXT NOT NULL CHECK (period_type IN ('monthly', 'biweekly', 'weekly', 'custom')),
  start_day INTEGER NOT NULL DEFAULT 1,
  currency_code TEXT NOT NULL,
  rollover_enabled INTEGER NOT NULL DEFAULT 0,
  total_limit_minor INTEGER,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint


CREATE TABLE budget_allocations (
  id TEXT PRIMARY KEY,
  budget_id TEXT NOT NULL REFERENCES budgets(id),
  category_id TEXT NOT NULL REFERENCES categories(id),
  limit_minor INTEGER NOT NULL CHECK (limit_minor >= 0),
  alert_threshold_pct INTEGER NOT NULL DEFAULT 80,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

CREATE UNIQUE INDEX idx_budget_alloc_unique ON budget_allocations(budget_id, category_id) WHERE deleted_at IS NULL;
--> statement-breakpoint


CREATE TABLE bill_occurrences (
  id TEXT PRIMARY KEY,
  recurring_bill_id TEXT NOT NULL REFERENCES recurring_bills(id),
  due_ymd TEXT NOT NULL,
  expected_amount_minor INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('upcoming', 'paid', 'skipped')),
  paid_transaction_id TEXT REFERENCES transactions(id),
  paid_at INTEGER,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

CREATE UNIQUE INDEX idx_bill_occ_unique ON bill_occurrences(recurring_bill_id, due_ymd) WHERE deleted_at IS NULL;
--> statement-breakpoint


-- Field-level LWW mutation log (append-only outbox and inbox).
CREATE TABLE hlc_changes (
  hlc TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  column_name TEXT NOT NULL,
  value_json TEXT,
  origin_device_id TEXT NOT NULL,
  applied_locally INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (table_name, row_id, column_name, hlc)
);
--> statement-breakpoint

CREATE INDEX idx_hlc_changes_seq ON hlc_changes(hlc ASC);
--> statement-breakpoint


-- Local-only metadata: never emitted into hlc_changes.
CREATE TABLE sync_cursors (
  peer_key TEXT PRIMARY KEY, -- e.g. 'tailscale:<device_id>' or optional 'supabase:<project_ref>'
  last_pulled_hlc TEXT NOT NULL,
  last_pushed_hlc TEXT NOT NULL,
  last_success_at INTEGER,
  last_error TEXT
);
--> statement-breakpoint


CREATE TABLE local_media_state (
  sha256 TEXT PRIMARY KEY REFERENCES media_assets(sha256),
  local_path TEXT,
  uploaded_to_relay INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER
);
