import type { HlcChange } from "../src/wire";
import type { LwwMergeStore } from "../src/lww";

export interface InMemoryRow {
  tableName: string;
  rowId: string;
  columns: Map<string, string | null>;
  updatedHlc: string;
}

/** Reference in-memory implementation of LwwMergeStore for tests and property checks. */
export class InMemoryLwwStore implements LwwMergeStore {
  readonly rows = new Map<string, InMemoryRow>();
  readonly history = new Map<string, Required<HlcChange>>();
  deferForeignKeysCalls = 0;

  private rowKey(tableName: string, rowId: string): string {
    return `${tableName}\u0000${rowId}`;
  }

  private historyKey(tableName: string, rowId: string, columnName: string, hlc: string): string {
    return `${tableName}\u0000${rowId}\u0000${columnName}\u0000${hlc}`;
  }

  getMaxFieldHlc(tableName: string, rowId: string, columnName: string): string | null {
    let best: string | null = null;
    for (const change of this.history.values()) {
      if (
        change.table_name === tableName &&
        change.row_id === rowId &&
        change.column_name === columnName
      ) {
        if (best === null || change.hlc > best) best = change.hlc;
      }
    }
    return best;
  }

  insertChangeIfAbsent(change: Required<HlcChange>): boolean {
    const key = this.historyKey(change.table_name, change.row_id, change.column_name, change.hlc);
    if (this.history.has(key)) return false;
    this.history.set(key, { ...change });
    return true;
  }

  getRowUpdatedHlc(tableName: string, rowId: string): string | null {
    return this.rows.get(this.rowKey(tableName, rowId))?.updatedHlc ?? null;
  }

  updateColumn(
    tableName: string,
    rowId: string,
    columnName: string,
    valueJson: string | null,
    _hlc: string,
  ): void {
    const row = this.rows.get(this.rowKey(tableName, rowId));
    if (!row) throw new Error(`Row missing in updateColumn: ${tableName}/${rowId}`);
    row.columns.set(columnName, valueJson);
  }

  setRowUpdatedHlc(tableName: string, rowId: string, updatedHlc: string): void {
    const row = this.rows.get(this.rowKey(tableName, rowId));
    if (!row) throw new Error(`Row missing in setRowUpdatedHlc: ${tableName}/${rowId}`);
    row.updatedHlc = updatedHlc;
  }

  insertRow(
    tableName: string,
    rowId: string,
    columns: Readonly<Record<string, string | null>>,
    updatedHlc: string,
  ): void {
    const key = this.rowKey(tableName, rowId);
    if (this.rows.has(key)) throw new Error(`Row already exists: ${tableName}/${rowId}`);
    this.rows.set(key, {
      tableName,
      rowId,
      columns: new Map(Object.entries(columns)),
      updatedHlc,
    });
  }

  deferForeignKeys(): void {
    this.deferForeignKeysCalls += 1;
  }

  /** Snapshot of all rows sorted for stable comparisons. */
  snapshot(): Array<{
    tableName: string;
    rowId: string;
    updatedHlc: string;
    columns: Array<[string, string | null]>;
  }> {
    return [...this.rows.values()]
      .map((row) => ({
        tableName: row.tableName,
        rowId: row.rowId,
        updatedHlc: row.updatedHlc,
        columns: [...row.columns.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      }))
      .sort((a, b) =>
        a.tableName !== b.tableName
          ? a.tableName < b.tableName
            ? -1
            : 1
          : a.rowId < b.rowId
            ? -1
            : a.rowId > b.rowId
              ? 1
              : 0,
      );
  }
}
