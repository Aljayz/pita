import type { LwwMergeStore } from "./lww";
import {
  assertSyncableField,
  getSyncableColumns,
  getTablePrimaryKey,
  isSyncableTable,
  type SyncableTable,
} from "./sync-allowlist";
import type { HlcChange } from "./wire";

/**
 * SQLite-backed store for the SyncEngine (outbox queries, LWW ingest, cursors).
 * Uses a synchronous SQL session so it can sit inside one SQLite transaction:
 * mobile wraps expo-sqlite's runSync/getFirstSync/withTransactionSync, tests
 * wrap sql.js.
 */

export type SyncSqlScalar = string | number | null;

export interface SyncSqlSession {
  /** Execute a statement and return the number of changed rows. */
  run(sql: string, params?: readonly SyncSqlScalar[]): number;
  get<T>(sql: string, params?: readonly SyncSqlScalar[]): T | null;
  all<T>(sql: string, params?: readonly SyncSqlScalar[]): T[];
  transaction<T>(task: () => T): T;
}

export interface SyncCursor {
  peerKey: string;
  lastPulledHlc: string | null;
  lastPushedHlc: string | null;
  lastSuccessAt: number | null;
  lastError: string | null;
}

export interface SyncEngineStore extends LwwMergeStore {
  getCursor(peerKey: string): SyncCursor | null;
  saveCursor(cursor: SyncCursor): void;
  /** Locally produced changes from hlc_changes strictly after sinceHlc, ordered by hlc. */
  listOutboxChanges(sinceHlc: string | null, limit: number): HlcChange[];
  /** Highest HLC in the local hlc_changes log, or null when empty. */
  maxHlc(): string | null;
  transaction<T>(task: () => T): T;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Decode a wire value_json string into the scalar stored in SQLite. */
export function decodeSyncValueJson(valueJson: string | null): SyncSqlScalar {
  if (valueJson === null) return null;
  const parsed: unknown = JSON.parse(valueJson);
  if (parsed === null) return null;
  if (typeof parsed === "string") return parsed;
  if (typeof parsed === "number") {
    if (!Number.isFinite(parsed)) throw new Error("value_json number must be finite");
    return parsed;
  }
  if (typeof parsed === "boolean") return parsed ? 1 : 0;
  throw new Error("value_json must encode a string, number, boolean or null");
}

function assertTable(tableName: string): asserts tableName is SyncableTable {
  if (!isSyncableTable(tableName)) {
    throw new Error(`Unknown or non-syncable table: ${JSON.stringify(tableName)}`);
  }
}

export function createSyncEngineStore(session: SyncSqlSession): SyncEngineStore {
  return {
    getMaxFieldHlc(tableName, rowId, columnName) {
      const row = session.get<{ max_hlc: string | null }>(
        `SELECT MAX(hlc) AS max_hlc FROM hlc_changes
         WHERE table_name = ? AND row_id = ? AND column_name = ?`,
        [tableName, rowId, columnName],
      );
      return row?.max_hlc ?? null;
    },

    insertChangeIfAbsent(change) {
      assertSyncableField(change.table_name, change.column_name);
      const changes = session.run(
        `INSERT OR IGNORE INTO hlc_changes
           (hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          change.hlc,
          change.table_name,
          change.row_id,
          change.column_name,
          change.value_json,
          change.origin_device_id,
          change.applied_locally ?? 0,
        ],
      );
      return changes > 0;
    },

    getRowUpdatedHlc(tableName, rowId) {
      assertTable(tableName);
      const pk = getTablePrimaryKey(tableName);
      const row = session.get<{ updated_hlc: string }>(
        `SELECT updated_hlc FROM ${quoteIdent(tableName)} WHERE ${quoteIdent(pk)} = ?`,
        [rowId],
      );
      return row?.updated_hlc ?? null;
    },

    updateColumn(tableName, rowId, columnName, valueJson, _hlc) {
      assertSyncableField(tableName, columnName);
      const pk = getTablePrimaryKey(tableName);
      session.run(
        `UPDATE ${quoteIdent(tableName)} SET ${quoteIdent(columnName)} = ? WHERE ${quoteIdent(pk)} = ?`,
        [decodeSyncValueJson(valueJson), rowId],
      );
    },

    setRowUpdatedHlc(tableName, rowId, updatedHlc) {
      assertTable(tableName);
      const pk = getTablePrimaryKey(tableName);
      session.run(
        `UPDATE ${quoteIdent(tableName)} SET updated_hlc = ? WHERE ${quoteIdent(pk)} = ?`,
        [updatedHlc, rowId],
      );
    },

    insertRow(tableName, rowId, columns, updatedHlc) {
      assertTable(tableName);
      const pk = getTablePrimaryKey(tableName);
      const syncColumns = getSyncableColumns(tableName);
      for (const [column] of Object.entries(columns)) {
        assertSyncableField(tableName, column);
      }

      // Merge this batch's buffered values with any columns that arrived in an
      // earlier page/batch (for example when a page limit splits a new row).
      const stored: Record<string, string | null> = {};
      for (const column of syncColumns) {
        if (Object.prototype.hasOwnProperty.call(columns, column)) {
          stored[column] = columns[column] ?? null;
        } else {
          const latest = session.get<{ value_json: string | null }>(
            `SELECT value_json FROM hlc_changes
             WHERE table_name = ? AND row_id = ? AND column_name = ?
             ORDER BY hlc DESC LIMIT 1`,
            [tableName, rowId, column],
          );
          if (latest) stored[column] = latest.value_json;
        }
      }

      // Wait for every required column before inserting; otherwise the row
      // stays buffered in hlc_changes and a later page completes it.
      const tableInfo = session.all<{
        name: string;
        notnull: number;
        dflt_value: string | null;
      }>(`PRAGMA table_info(${quoteIdent(tableName)})`);
      const required = tableInfo
        .filter(
          (info) =>
            info.name !== pk &&
            info.name !== "updated_hlc" &&
            info.notnull === 1 &&
            info.dflt_value === null,
        )
        .map((info) => info.name)
        .filter((name) => (syncColumns as readonly string[]).includes(name));
      if (required.some((column) => !(column in stored))) {
        return;
      }

      const history = session.get<{ max_hlc: string | null }>(
        `SELECT MAX(hlc) AS max_hlc FROM hlc_changes WHERE table_name = ? AND row_id = ?`,
        [tableName, rowId],
      );
      const finalUpdatedHlc =
        history?.max_hlc && history.max_hlc > updatedHlc ? history.max_hlc : updatedHlc;

      const entries = syncColumns
        .filter((column) => column in stored)
        .map((column) => [column, stored[column] ?? null] as const);
      const insertColumns = [pk, ...entries.map(([column]) => column), "updated_hlc"];
      const placeholders = insertColumns.map(() => "?").join(", ");
      const params: SyncSqlScalar[] = [
        rowId,
        ...entries.map(([, valueJson]) => decodeSyncValueJson(valueJson)),
        finalUpdatedHlc,
      ];
      session.run(
        `INSERT INTO ${quoteIdent(tableName)} (${insertColumns.map(quoteIdent).join(", ")})
         VALUES (${placeholders})`,
        params,
      );
    },

    deferForeignKeys() {
      session.run("PRAGMA defer_foreign_keys = ON");
    },

    getCursor(peerKey) {
      const row = session.get<{
        peer_key: string;
        last_pulled_hlc: string;
        last_pushed_hlc: string;
        last_success_at: number | null;
        last_error: string | null;
      }>(
        `SELECT peer_key, last_pulled_hlc, last_pushed_hlc, last_success_at, last_error
         FROM sync_cursors WHERE peer_key = ?`,
        [peerKey],
      );
      if (!row) return null;
      return {
        peerKey: row.peer_key,
        lastPulledHlc: row.last_pulled_hlc === "" ? null : row.last_pulled_hlc,
        lastPushedHlc: row.last_pushed_hlc === "" ? null : row.last_pushed_hlc,
        lastSuccessAt: row.last_success_at,
        lastError: row.last_error,
      };
    },

    saveCursor(cursor) {
      session.run(
        `INSERT INTO sync_cursors
           (peer_key, last_pulled_hlc, last_pushed_hlc, last_success_at, last_error)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(peer_key) DO UPDATE SET
           last_pulled_hlc = excluded.last_pulled_hlc,
           last_pushed_hlc = excluded.last_pushed_hlc,
           last_success_at = excluded.last_success_at,
           last_error = excluded.last_error`,
        [
          cursor.peerKey,
          cursor.lastPulledHlc ?? "",
          cursor.lastPushedHlc ?? "",
          cursor.lastSuccessAt,
          cursor.lastError,
        ],
      );
    },

    listOutboxChanges(sinceHlc, limit) {
      const rows = session.get<{ changes_json: string | null }>(
        `SELECT json_group_array(json_object(
           'hlc', hlc,
           'table_name', table_name,
           'row_id', row_id,
           'column_name', column_name,
           'value_json', value_json,
           'origin_device_id', origin_device_id,
           'applied_locally', applied_locally
         )) AS changes_json
         FROM (
           SELECT hlc, table_name, row_id, column_name, value_json, origin_device_id, applied_locally
           FROM hlc_changes
           WHERE applied_locally = 1
             AND (?1 IS NULL OR hlc > ?1)
           ORDER BY hlc ASC
           LIMIT ?2
         )`,
        [sinceHlc, limit],
      );
      if (!rows?.changes_json) return [];
      const parsed: unknown = JSON.parse(rows.changes_json);
      if (!Array.isArray(parsed)) return [];
      return parsed as HlcChange[];
    },

    maxHlc() {
      const row = session.get<{ max_hlc: string | null }>(
        "SELECT MAX(hlc) AS max_hlc FROM hlc_changes",
      );
      return row?.max_hlc ?? null;
    },

    transaction(task) {
      return session.transaction(task);
    },
  };
}
