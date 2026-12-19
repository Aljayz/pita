import type { HlcClock } from "./hlc";
import {
  getSyncableColumns,
  getTablePrimaryKey,
  isSyncableColumn,
  isSyncableTable,
  type SyncableTable,
} from "./sync-allowlist";

/**
 * Atomic local mutation writer.
 *
 * Every local INSERT, UPDATE and soft DELETE runs in a single SQLite
 * transaction that updates the domain row + updated_hlc and appends one
 * column-level hlc_changes outbox row per changed non-HLC column. The caller
 * supplies a session (transaction + run/get) so mobile expo-sqlite and tests
 * can share the exact same SQL rules.
 */

export type SqlScalar = string | number | null;

export interface LocalMutationSession {
  run(sql: string, params?: readonly SqlScalar[]): Promise<void>;
  get<T>(sql: string, params?: readonly SqlScalar[]): Promise<T | null>;
  transaction<T>(task: () => Promise<T>): Promise<T>;
}

export interface LocalMutationRecord {
  hlc: string;
  tableName: SyncableTable;
  rowId: string;
  /** Non-HLC columns recorded in hlc_changes, in table order. */
  columns: readonly string[];
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function assertTable(tableName: string): asserts tableName is SyncableTable {
  if (!isSyncableTable(tableName)) {
    throw new Error(`Unknown or non-syncable table: ${JSON.stringify(tableName)}`);
  }
}

function assertColumn(tableName: SyncableTable, columnName: string): void {
  if (!isSyncableColumn(tableName, columnName)) {
    throw new Error(`Unknown or non-syncable column ${JSON.stringify(columnName)} on table ${tableName}`);
  }
}

function encodeValueJson(value: SqlScalar): string | null {
  if (value === null) return null;
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("SQL value must be a finite number");
    return JSON.stringify(value);
  }
  throw new Error(`Unsupported SQL value: ${String(value)}`);
}

async function appendChange(
  session: LocalMutationSession,
  hlc: string,
  tableName: SyncableTable,
  rowId: string,
  columnName: string,
  value: SqlScalar,
  originDeviceId: string,
): Promise<void> {
  await session.run(
    `INSERT INTO hlc_changes
       (hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [hlc, tableName, rowId, columnName, encodeValueJson(value), originDeviceId],
  );
}

/**
 * Insert a local domain row and advance its HLC. After the INSERT the stored
 * row is read back so defaults are included and hlc_changes receives one
 * entry for every non-HLC column of the table.
 */
export async function insertLocalRow(
  session: LocalMutationSession,
  clock: HlcClock,
  tableName: string,
  row: Record<string, SqlScalar>,
): Promise<LocalMutationRecord> {
  assertTable(tableName);
  const pk = getTablePrimaryKey(tableName);
  const syncColumns = getSyncableColumns(tableName);
  const rowId = row[pk];
  if (typeof rowId !== "string" || rowId.length === 0) {
    throw new Error(`Row is missing primary key ${pk}`);
  }
  for (const key of Object.keys(row)) {
    if (key === pk) continue;
    if (key === "updated_hlc") {
      throw new Error("updated_hlc is managed by insertLocalRow");
    }
    assertColumn(tableName, key);
  }

  const hlc = clock.tick();
  const suppliedColumns = syncColumns.filter((column) => row[column] !== undefined);
  const insertColumns = [pk, ...suppliedColumns, "updated_hlc"];
  const insertParams = [
    rowId,
    ...suppliedColumns.map((column) => row[column] as SqlScalar),
    hlc,
  ];
  const placeholders = insertColumns.map(() => "?").join(", ");
  const selectColumns = syncColumns.map(quoteIdent).join(", ");

  await session.transaction(async () => {
    await session.run(
      `INSERT INTO ${quoteIdent(tableName)} (${insertColumns.map(quoteIdent).join(", ")})
       VALUES (${placeholders})`,
      insertParams,
    );
    const stored = await session.get<Record<string, SqlScalar>>(
      `SELECT ${selectColumns} FROM ${quoteIdent(tableName)} WHERE ${quoteIdent(pk)} = ?`,
      [rowId],
    );
    if (!stored) {
      throw new Error(`Inserted row not found: ${tableName}/${rowId}`);
    }
    for (const column of syncColumns) {
      await appendChange(session, hlc, tableName, rowId, column, stored[column] ?? null, clock.deviceId);
    }
  });

  return { hlc, tableName, rowId, columns: syncColumns };
}

/**
 * Update the given non-HLC columns, advance updated_hlc and append one
 * hlc_changes entry per changed column — all in one transaction.
 */
export async function updateLocalRow(
  session: LocalMutationSession,
  clock: HlcClock,
  tableName: string,
  rowId: string,
  changes: Record<string, SqlScalar>,
): Promise<LocalMutationRecord> {
  assertTable(tableName);
  if (typeof rowId !== "string" || rowId.length === 0) {
    throw new Error("rowId must be a non-empty string");
  }
  const entries = Object.entries(changes);
  if (entries.length === 0) {
    throw new Error("updateLocalRow requires at least one column change");
  }
  for (const [column] of entries) {
    assertColumn(tableName, column);
  }

  const pk = getTablePrimaryKey(tableName);
  const hlc = clock.tick();
  const assignments = [...entries.map(([column]) => `${quoteIdent(column)} = ?`), `"updated_hlc" = ?`];
  const params: SqlScalar[] = [...entries.map(([, value]) => value), hlc, rowId];

  await session.transaction(async () => {
    const existing = await session.get<Record<string, SqlScalar>>(
      `SELECT ${quoteIdent(pk)} FROM ${quoteIdent(tableName)} WHERE ${quoteIdent(pk)} = ?`,
      [rowId],
    );
    if (!existing) {
      throw new Error(`Row not found: ${tableName}/${rowId}`);
    }
    await session.run(
      `UPDATE ${quoteIdent(tableName)} SET ${assignments.join(", ")} WHERE ${quoteIdent(pk)} = ?`,
      params,
    );
    for (const [column, value] of entries) {
      await appendChange(session, hlc, tableName, rowId, column, value, clock.deviceId);
    }
  });

  return { hlc, tableName, rowId, columns: entries.map(([column]) => column) };
}

/**
 * Delete a local domain row as a syncable tombstone: sets deleted_at to the
 * given timestamp (default now), advances updated_hlc and records the
 * deleted_at column in hlc_changes in the same transaction.
 */
export async function deleteLocalRow(
  session: LocalMutationSession,
  clock: HlcClock,
  tableName: string,
  rowId: string,
  deletedAtMs: number = Date.now(),
): Promise<LocalMutationRecord> {
  if (!Number.isSafeInteger(deletedAtMs) || deletedAtMs < 0) {
    throw new Error("deletedAtMs must be a non-negative safe integer");
  }
  return updateLocalRow(session, clock, tableName, rowId, { deleted_at: deletedAtMs });
}
