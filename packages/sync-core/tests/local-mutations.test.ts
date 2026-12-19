import { readFileSync } from "node:fs";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HlcClock, formatHlc } from "../src/hlc";
import {
  deleteLocalRow,
  insertLocalRow,
  updateLocalRow,
  type LocalMutationSession,
  type SqlScalar,
} from "../src/local-mutations";

const DDL = readFileSync(
  new URL("../../shared-schema/migrations/0000_initial.sql", import.meta.url),
  "utf8",
);
const DDL_V2 = readFileSync(
  new URL("../../shared-schema/migrations/0001_transaction_tags.sql", import.meta.url),
  "utf8",
);

const NOW = 1_766_148_000_000;

function createSession(db: Database): LocalMutationSession {
  return {
    async run(sql: string, params: readonly SqlScalar[] = []): Promise<void> {
      db.run(sql, params as SqlScalar[]);
    },
    async get<T>(sql: string, params: readonly SqlScalar[] = []): Promise<T | null> {
      const statement = db.prepare(sql);
      try {
        statement.bind(params as SqlScalar[]);
        if (!statement.step()) return null;
        return statement.getAsObject() as T;
      } finally {
        statement.free();
      }
    },
    async transaction<T>(task: () => Promise<T>): Promise<T> {
      db.run("BEGIN");
      try {
        const result = await task();
        db.run("COMMIT");
        return result;
      } catch (error) {
        db.run("ROLLBACK");
        throw error;
      }
    },
  };
}

function allRows(db: Database, sql: string, params: SqlScalar[] = []): Record<string, unknown>[] {
  const statement = db.prepare(sql);
  const rows: Record<string, unknown>[] = [];
  try {
    statement.bind(params as SqlScalar[]);
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}

const INSTITUTION_COLUMNS = [
  "brand_color",
  "deleted_at",
  "is_archived",
  "kind",
  "logo_media_sha256",
  "logo_mode",
  "logo_url",
  "name",
  "short_name",
];

describe("atomic local mutations + hlc_changes outbox", () => {
  let SQL: SqlJsStatic;
  let db: Database;
  let session: LocalMutationSession;
  let clock: HlcClock;

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  afterAll(() => {
    db?.close();
  });

  function freshDatabase(): void {
    if (db) db.close();
    db = new SQL.Database();
    db.run("PRAGMA foreign_keys = ON;");
    db.run(DDL);
    db.run(DDL_V2);
    session = createSession(db);
    clock = new HlcClock({ deviceId: "dev-phone", now: () => NOW });
  }

  function mockInstitution(id = "0193c9f2-a1b4-7000-8000-000000000001") {
    return {
      id,
      name: "BPI",
      short_name: "BPI",
      kind: "bank" as const,
      brand_color: "#8B0000",
      logo_mode: "none" as const,
      logo_url: null,
      logo_media_sha256: null,
      is_archived: 0,
      deleted_at: null,
    };
  }

  it("inserts a mock institution and records one hlc_changes row per non-HLC column in the same transaction", async () => {
    freshDatabase();
    const row = mockInstitution();
    const record = await insertLocalRow(session, clock, "institutions", row);

    expect(record.hlc).toBe(formatHlc(NOW, 0, "dev-phone"));
    const domain = allRows(db, "SELECT * FROM institutions WHERE id = ?", [row.id]);
    expect(domain).toHaveLength(1);
    expect(domain[0]?.updated_hlc).toBe(record.hlc);
    expect(domain[0]?.name).toBe("BPI");

    const changes = allRows(db, "SELECT * FROM hlc_changes ORDER BY column_name");
    expect(changes.map((change) => change.column_name)).toEqual(INSTITUTION_COLUMNS);
    expect(changes.every((change) => change.hlc === record.hlc)).toBe(true);
    expect(changes.every((change) => change.table_name === "institutions")).toBe(true);
    expect(changes.every((change) => change.row_id === row.id)).toBe(true);
    expect(changes.every((change) => change.origin_device_id === "dev-phone")).toBe(true);
    expect(changes.every((change) => change.applied_locally === 1)).toBe(true);
    const byColumn = new Map(changes.map((change) => [String(change.column_name), change.value_json]));
    expect(byColumn.get("name")).toBe('"BPI"');
    expect(byColumn.get("kind")).toBe('"bank"');
    expect(byColumn.get("is_archived")).toBe("0");
    expect(byColumn.get("logo_url")).toBeNull();
    expect(byColumn.get("deleted_at")).toBeNull();
  });

  it("rolls back the domain row when the outbox write cannot complete", async () => {
    freshDatabase();
    const failingSession: LocalMutationSession = {
      ...session,
      async run(sql, params) {
        if (sql.includes("INSERT INTO hlc_changes")) {
          throw new Error("simulated outbox failure");
        }
        return session.run(sql, params);
      },
      transaction: (task) => session.transaction(task),
    };

    await expect(insertLocalRow(failingSession, clock, "institutions", mockInstitution())).rejects.toThrow(
      /simulated outbox failure/,
    );
    expect(allRows(db, "SELECT * FROM institutions")).toHaveLength(0);
    expect(allRows(db, "SELECT * FROM hlc_changes")).toHaveLength(0);
  });

  it("rolls back when SQLite rejects the domain row", async () => {
    freshDatabase();
    await expect(
      insertLocalRow(session, clock, "institutions", { ...mockInstitution(), kind: "crypto" }),
    ).rejects.toThrow();
    expect(allRows(db, "SELECT * FROM institutions")).toHaveLength(0);
    expect(allRows(db, "SELECT * FROM hlc_changes")).toHaveLength(0);
  });

  it("updates columns, advances updated_hlc and appends only changed columns", async () => {
    freshDatabase();
    const row = mockInstitution();
    await insertLocalRow(session, clock, "institutions", row);

    const updateRecord = await updateLocalRow(session, clock, "institutions", row.id, {
      name: "BPI Savings",
      is_archived: 1,
    });
    expect(updateRecord.hlc).toBe(formatHlc(NOW, 1, "dev-phone"));
    expect(updateRecord.columns).toEqual(["name", "is_archived"]);

    const domain = allRows(db, "SELECT name, is_archived, updated_hlc FROM institutions WHERE id = ?", [row.id]);
    expect(domain[0]).toEqual({ name: "BPI Savings", is_archived: 1, updated_hlc: updateRecord.hlc });

    const outbox = allRows(
      db,
      "SELECT column_name, value_json, hlc FROM hlc_changes WHERE hlc = ? ORDER BY column_name",
      [updateRecord.hlc],
    );
    expect(outbox).toEqual([
      { column_name: "is_archived", value_json: "1", hlc: updateRecord.hlc },
      { column_name: "name", value_json: '"BPI Savings"', hlc: updateRecord.hlc },
    ]);
  });

  it("soft deletes by writing deleted_at and its outbox row atomically", async () => {
    freshDatabase();
    const row = mockInstitution();
    await insertLocalRow(session, clock, "institutions", row);
    const deleteRecord = await deleteLocalRow(session, clock, "institutions", row.id, NOW + 500);

    const domain = allRows(db, "SELECT deleted_at, updated_hlc FROM institutions WHERE id = ?", [row.id]);
    expect(domain[0]).toEqual({ deleted_at: NOW + 500, updated_hlc: deleteRecord.hlc });
    const outbox = allRows(
      db,
      "SELECT column_name, value_json FROM hlc_changes WHERE hlc = ?",
      [deleteRecord.hlc],
    );
    expect(outbox).toEqual([{ column_name: "deleted_at", value_json: String(NOW + 500) }]);
  });

  it("editing a transaction amount or category emits only those field-level deltas", async () => {
    freshDatabase();
    const instId = "0193c9f2-a1b4-7000-8000-000000000011";
    const accId = "0193c9f2-a1b4-7000-8000-000000000012";
    const catA = "0193c9f2-a1b4-7000-8000-000000000013";
    const catB = "0193c9f2-a1b4-7000-8000-000000000014";
    const txId = "0193c9f2-a1b4-7000-8000-000000000015";
    await insertLocalRow(session, clock, "institutions", {
      ...mockInstitution(instId),
    });
    await insertLocalRow(session, clock, "accounts", {
      id: accId,
      institution_id: instId,
      name: "Everyday",
      account_type: "checking",
      currency_code: "USD",
      opening_balance_minor: 0,
      opening_balance_date: NOW,
      include_in_net_worth: 1,
      sort_order: 0,
      deleted_at: null,
    });
    await insertLocalRow(session, clock, "categories", {
      id: catA,
      parent_id: null,
      name: "Dining",
      direction: "expense",
      icon_name: "utensils",
      color_hex: "#B4692B",
      sort_order: 10,
      deleted_at: null,
    });
    await insertLocalRow(session, clock, "categories", {
      id: catB,
      parent_id: null,
      name: "Groceries",
      direction: "expense",
      icon_name: "shopping-cart",
      color_hex: "#0E6B4E",
      sort_order: 20,
      deleted_at: null,
    });
    const insertedTx = await insertLocalRow(session, clock, "transactions", {
      id: txId,
      account_id: accId,
      category_id: catA,
      kind: "expense",
      amount_minor: 1299,
      currency_code: "USD",
      occurred_at: NOW,
      merchant: "Cafe",
      title: "Lunch",
      tags: "work,lunch",
      notes: null,
      status: "cleared",
      deleted_at: null,
    });
    const txChangeCount = allRows(
      db,
      "SELECT column_name, value_json FROM hlc_changes WHERE table_name = 'transactions' AND row_id = ? AND hlc = ?",
      [txId, insertedTx.hlc],
    );
    expect(txChangeCount.map((row) => row.column_name)).toContain("tags");

    const edit = await updateLocalRow(session, clock, "transactions", txId, {
      amount_minor: 1599,
      category_id: catB,
    });
    const deltas = allRows(
      db,
      "SELECT column_name, value_json FROM hlc_changes WHERE table_name = 'transactions' AND row_id = ? AND hlc = ? ORDER BY column_name",
      [txId, edit.hlc],
    );
    expect(deltas).toEqual([
      { column_name: "amount_minor", value_json: "1599" },
      { column_name: "category_id", value_json: JSON.stringify(catB) },
    ]);
    const stored = allRows(db, "SELECT amount_minor, category_id, updated_hlc FROM transactions WHERE id = ?", [txId]);
    expect(stored[0]).toEqual({ amount_minor: 1599, category_id: catB, updated_hlc: edit.hlc });
  });

  it("rejects unknown tables, unknown columns and updated_hlc writes", async () => {
    freshDatabase();
    await expect(
      insertLocalRow(session, clock, "hlc_changes", { id: "x" }),
    ).rejects.toThrow(/non-syncable table/);
    await expect(
      insertLocalRow(session, clock, "institutions", { ...mockInstitution(), updated_hlc: "x" }),
    ).rejects.toThrow(/updated_hlc/);
    await expect(
      updateLocalRow(session, clock, "institutions", "missing", { updated_hlc: "x" }),
    ).rejects.toThrow(/non-syncable column/);
    await expect(
      insertLocalRow(session, clock, "institutions", { ...mockInstitution(), name: null }),
    ).rejects.toThrow();
    expect(allRows(db, "SELECT * FROM institutions")).toHaveLength(0);
  });
});
