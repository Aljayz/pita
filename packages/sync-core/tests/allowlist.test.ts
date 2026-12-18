import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { schemaTables } from "@pita/shared-schema";
import {
  NON_SYNCABLE_TABLES,
  SYNC_TABLE_COLUMNS,
  assertSyncableField,
  getSyncableColumns,
  getTablePrimaryKey,
  isSyncableColumn,
  isSyncableTable,
} from "../src/sync-allowlist";

describe("sync allowlist", () => {
  it("matches the Drizzle schema columns minus primary key and updated_hlc", () => {
    const syncableTables = Object.keys(SYNC_TABLE_COLUMNS).sort();
    const expectedTables = Object.keys(schemaTables)
      .filter((name) => !(NON_SYNCABLE_TABLES as readonly string[]).includes(name))
      .sort();
    expect(syncableTables).toEqual(expectedTables);

    for (const tableName of syncableTables) {
      const table = schemaTables[tableName as keyof typeof schemaTables];
      const pk = getTablePrimaryKey(tableName as keyof typeof SYNC_TABLE_COLUMNS);
      const drizzleColumns = Object.values(getTableColumns(table as Parameters<typeof getTableColumns>[0]))
        .map((column) => (column as { name: string }).name)
        .filter((name) => name !== pk && name !== "updated_hlc")
        .sort();
      expect([...getSyncableColumns(tableName as keyof typeof SYNC_TABLE_COLUMNS)].sort(), tableName).toEqual(
        drizzleColumns,
      );
      expect(drizzleColumns, `${tableName} primary key must be excluded`).not.toContain(pk);
      expect(drizzleColumns, `${tableName} updated_hlc must be excluded`).not.toContain("updated_hlc");
    }
  });

  it("never allows primary keys or updated_hlc as LWW fields", () => {
    for (const [tableName, columns] of Object.entries(SYNC_TABLE_COLUMNS)) {
      const pk = getTablePrimaryKey(tableName as keyof typeof SYNC_TABLE_COLUMNS);
      expect(columns as readonly string[]).not.toContain(pk);
      expect(columns as readonly string[]).not.toContain("updated_hlc");
    }
  });

  it("keeps local-only tables and the mutation log out of sync", () => {
    for (const table of [...NON_SYNCABLE_TABLES, "sqlite_master", "unknown_table", "transactions; --"]) {
      expect(isSyncableTable(table)).toBe(false);
      expect(isSyncableColumn(table, "id")).toBe(false);
      expect(() => assertSyncableField(table, "title")).toThrow();
    }
  });

  it("validates syncable table/column pairs", () => {
    expect(isSyncableTable("transactions")).toBe(true);
    expect(isSyncableColumn("transactions", "title")).toBe(true);
    expect(isSyncableColumn("transactions", "cadence_unit")).toBe(false);
    expect(isSyncableColumn("transactions", "id")).toBe(false);
    expect(isSyncableColumn("transactions", "updated_hlc")).toBe(false);
    expect(() => assertSyncableField("transactions", "title")).not.toThrow();
    expect(() => assertSyncableField("transactions", "nope")).toThrow();
    expect(getTablePrimaryKey("media_assets")).toBe("sha256");
    expect(getTablePrimaryKey("transactions")).toBe("id");
  });
});
