-- Migration 3: allow quarterly and annual budget periods (PRAGMA user_version = 3).
-- SQLite cannot alter a CHECK constraint in place, so rebuild the budgets
-- table. Callers must disable foreign-key enforcement around this migration
-- (PRAGMA foreign_keys = OFF) and verify with PRAGMA foreign_key_check after.

CREATE TABLE budgets_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  period_type TEXT NOT NULL CHECK (period_type IN ('monthly', 'biweekly', 'weekly', 'quarterly', 'annual', 'custom')),
  start_day INTEGER NOT NULL DEFAULT 1,
  currency_code TEXT NOT NULL,
  rollover_enabled INTEGER NOT NULL DEFAULT 0,
  total_limit_minor INTEGER,
  updated_hlc TEXT NOT NULL,
  deleted_at INTEGER
);
--> statement-breakpoint

INSERT INTO budgets_new (
  id,
  name,
  period_type,
  start_day,
  currency_code,
  rollover_enabled,
  total_limit_minor,
  updated_hlc,
  deleted_at
)
SELECT
  id,
  name,
  period_type,
  start_day,
  currency_code,
  rollover_enabled,
  total_limit_minor,
  updated_hlc,
  deleted_at
FROM budgets;
--> statement-breakpoint

DROP TABLE budgets;
--> statement-breakpoint

ALTER TABLE budgets_new RENAME TO budgets;
