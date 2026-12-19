import { readFileSync } from "node:fs";
import initSqlJs, { type Database } from "sql.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DDL = readFileSync(new URL("../migrations/0000_initial.sql", import.meta.url), "utf8");
const DDL_V2 = readFileSync(new URL("../migrations/0001_transaction_tags.sql", import.meta.url), "utf8");
const DDL_V3 = readFileSync(new URL("../migrations/0002_budget_periods.sql", import.meta.url), "utf8");

const EXPECTED_TABLES = [
  "accounts",
  "bill_occurrences",
  "budget_allocations",
  "budgets",
  "categories",
  "devices",
  "hlc_changes",
  "institutions",
  "local_media_state",
  "media_assets",
  "recurring_bills",
  "sync_cursors",
  "transaction_items",
  "transaction_receipts",
  "transactions",
];

const EXPECTED_INDEXES = [
  "idx_bill_occ_unique",
  "idx_budget_alloc_unique",
  "idx_hlc_changes_seq",
  "idx_tx_account_date",
  "idx_tx_category_date",
  "idx_tx_items_tx",
  "idx_tx_receipts_tx",
  "idx_tx_transfer_group",
];

function all(db: Database, sql: string): Record<string, unknown>[] {
  const result = db.exec(sql);
  if (result.length === 0) return [];
  const { columns, values } = result[0]!;
  return values.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]])));
}

describe("canonical SQLite DDL (0000_initial.sql)", () => {
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;
  let db: Database;

  beforeAll(async () => {
    SQL = await initSqlJs();
    db = new SQL.Database();
    db.run("PRAGMA foreign_keys = ON;");
    db.run(DDL);
    db.run(DDL_V2);
    db.run(DDL_V3);
  });

  afterAll(() => {
    db.close();
  });

  it("creates every canonical table", () => {
    const names = all(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map(
      (row) => String(row.name),
    );
    expect(names).toEqual(EXPECTED_TABLES);
  });

  it("creates every canonical index including partial indexes", () => {
    const sqlByName = new Map(
      all(db, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").map((row) => [
        String(row.name),
        String(row.sql),
      ]),
    );
    for (const indexName of EXPECTED_INDEXES) {
      expect(sqlByName.has(indexName), `missing index ${indexName}`).toBe(true);
    }
    expect(sqlByName.get("idx_tx_account_date")).toContain("WHERE deleted_at IS NULL");
    expect(sqlByName.get("idx_tx_transfer_group")).toContain("WHERE transfer_group_id IS NOT NULL");
    expect(sqlByName.get("idx_budget_alloc_unique")).toContain("CREATE UNIQUE INDEX");
    expect(sqlByName.get("idx_bill_occ_unique")).toContain("CREATE UNIQUE INDEX");
  });

  it("uses the composite primary key on hlc_changes and no updated_hlc on local-only tables", () => {
    const hlcPk = all(db, "PRAGMA table_info(hlc_changes)")
      .filter((col) => Number(col.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((col) => String(col.name));
    expect(hlcPk).toEqual(["table_name", "row_id", "column_name", "hlc"]);

    for (const table of ["hlc_changes", "sync_cursors", "local_media_state"]) {
      const columns = all(db, `PRAGMA table_info(${table})`).map((col) => String(col.name));
      expect(columns, `${table} must not carry updated_hlc`).not.toContain("updated_hlc");
    }
    const cursorColumns = all(db, "PRAGMA table_info(sync_cursors)").map((col) => String(col.name));
    expect(cursorColumns).toEqual([
      "peer_key",
      "last_pulled_hlc",
      "last_pushed_hlc",
      "last_success_at",
      "last_error",
    ]);
  });

  it("adds the Phase 4 transaction tags column through migration 0001", () => {
    const txColumns = all(db, "PRAGMA table_info(transactions)").map((col) => String(col.name));
    expect(txColumns).toContain("tags");
  });

  it("allows quarterly and annual budgets while preserving existing budget rows", () => {
    db.run(
      "INSERT INTO budgets (id, name, period_type, start_day, currency_code, rollover_enabled, total_limit_minor, updated_hlc) VALUES ('bud-legacy', 'Monthly', 'monthly', 5, 'PHP', 1, 100000, 'h-legacy')",
    );
    db.run(
      "INSERT INTO budgets (id, name, period_type, currency_code, updated_hlc) VALUES ('bud-q', 'Quarterly', 'quarterly', 'PHP', 'h-q')",
    );
    db.run(
      "INSERT INTO budgets (id, name, period_type, currency_code, updated_hlc) VALUES ('bud-a', 'Annual', 'annual', 'PHP', 'h-a')",
    );
    const rows = all(db, "SELECT id, name, period_type FROM budgets ORDER BY id");
    expect(rows).toEqual([
      { id: "bud-a", name: "Annual", period_type: "annual" },
      { id: "bud-legacy", name: "Monthly", period_type: "monthly" },
      { id: "bud-q", name: "Quarterly", period_type: "quarterly" },
    ]);
    expect(() =>
      db.run(
        "INSERT INTO budgets (id, name, period_type, currency_code, updated_hlc) VALUES ('bud-bad', 'Bad', 'yearly', 'PHP', 'h-bad')",
      ),
    ).toThrow();
  });

  it("stores money as INTEGER minor units", () => {
    const expectedIntegerColumns: Array<[string, string]> = [
      ["accounts", "opening_balance_minor"],
      ["accounts", "credit_limit_minor"],
      ["recurring_bills", "amount_minor"],
      ["transactions", "amount_minor"],
      ["transaction_items", "unit_price_minor"],
      ["transaction_items", "line_total_minor"],
      ["budgets", "total_limit_minor"],
      ["budget_allocations", "limit_minor"],
      ["bill_occurrences", "expected_amount_minor"],
    ];
    for (const [table, column] of expectedIntegerColumns) {
      const info = all(db, `PRAGMA table_info(${table})`).find((col) => col.name === column);
      expect(info?.type, `${table}.${column}`).toBe("INTEGER");
    }
  });

  it("enforces CHECK constraints, foreign keys and unique partial indexes", () => {
    db.run("BEGIN");
    db.run(
      "INSERT INTO institutions (id, name, kind, logo_mode, updated_hlc) VALUES ('inst-1', 'BPI', 'bank', 'none', 'hlc-1')",
    );
    db.run(
      "INSERT INTO accounts (id, institution_id, name, account_type, currency_code, opening_balance_date, updated_hlc) VALUES ('acc-1', 'inst-1', 'Everyday', 'checking', 'PHP', 1, 'hlc-1')",
    );
    db.run(
      "INSERT INTO transactions (id, account_id, kind, amount_minor, currency_code, occurred_at, title, updated_hlc) VALUES ('tx-1', 'acc-1', 'expense', 125050, 'PHP', 1766148000000, 'Groceries', 'hlc-1')",
    );
    db.run("COMMIT");

    const amount = all(db, "SELECT amount_minor, typeof(amount_minor) AS t FROM transactions WHERE id = 'tx-1'")[0];
    expect(amount).toEqual({ amount_minor: 125050, t: "integer" });

    expect(() =>
      db.run(
        "INSERT INTO transactions (id, account_id, kind, amount_minor, currency_code, occurred_at, title, updated_hlc) VALUES ('tx-bad', 'acc-1', 'bogus', 100, 'PHP', 1, 'Bad', 'hlc-1')",
      ),
    ).toThrow();
    expect(() =>
      db.run(
        "INSERT INTO transactions (id, account_id, kind, amount_minor, currency_code, occurred_at, title, updated_hlc) VALUES ('tx-neg', 'acc-1', 'expense', -1, 'PHP', 1, 'Neg', 'hlc-1')",
      ),
    ).toThrow();
    expect(() =>
      db.run(
        "INSERT INTO transactions (id, account_id, kind, amount_minor, currency_code, occurred_at, title, updated_hlc) VALUES ('tx-fk', 'missing-acc', 'expense', 1, 'PHP', 1, 'FK', 'hlc-1')",
      ),
    ).toThrow();

    // Same (table, row, column, hlc) is rejected by the composite primary key.
    db.run("INSERT INTO hlc_changes (hlc, table_name, row_id, column_name, value_json, origin_device_id) VALUES ('h1', 'transactions', 'tx-1', 'title', '\"A\"', 'dev-a')");
    expect(() =>
      db.run("INSERT INTO hlc_changes (hlc, table_name, row_id, column_name, value_json, origin_device_id) VALUES ('h1', 'transactions', 'tx-1', 'title', '\"B\"', 'dev-b')"),
    ).toThrow();
    // Same column at a different HLC is appended.
    db.run("INSERT INTO hlc_changes (hlc, table_name, row_id, column_name, value_json, origin_device_id) VALUES ('h2', 'transactions', 'tx-1', 'title', '\"B\"', 'dev-b')");

    // Budget allocation uniqueness applies only to non-deleted rows.
    db.run("INSERT INTO categories (id, name, direction, icon_name, color_hex, updated_hlc) VALUES ('cat-1', 'Dining', 'expense', 'utensils', '#B4692B', 'h')");
    db.run("INSERT INTO budgets (id, name, period_type, currency_code, updated_hlc) VALUES ('bud-1', 'Monthly', 'monthly', 'PHP', 'h')");
    db.run("INSERT INTO budget_allocations (id, budget_id, category_id, limit_minor, updated_hlc) VALUES ('ba-1', 'bud-1', 'cat-1', 50000, 'h')");
    expect(() =>
      db.run("INSERT INTO budget_allocations (id, budget_id, category_id, limit_minor, updated_hlc) VALUES ('ba-2', 'bud-1', 'cat-1', 60000, 'h')"),
    ).toThrow();
    db.run("UPDATE budget_allocations SET deleted_at = 1 WHERE id = 'ba-1'");
    db.run("INSERT INTO budget_allocations (id, budget_id, category_id, limit_minor, updated_hlc) VALUES ('ba-2', 'bud-1', 'cat-1', 60000, 'h')");
  });
});
