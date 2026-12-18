import { HlcDriftError, MAX_FUTURE_DRIFT_MS, compareHlc, parseHlc } from "./hlc";
import { assertSyncableField } from "./sync-allowlist";
import type { HlcChange } from "./wire";

/**
 * Field-level Last-Write-Wins (LWW) merge engine.
 *
 * The engine is storage-agnostic: callers provide an LwwMergeStore that runs
 * inside one SQLite transaction. The engine validates every payload, sorts
 * deterministically, records history with INSERT OR IGNORE semantics, applies
 * only strictly newer field values, and buffers columns of rows that are not
 * present locally yet so out-of-order parent/child rows converge.
 */

export interface LwwMergeStore {
  /** SELECT MAX(hlc) FROM hlc_changes WHERE table_name=? AND row_id=? AND column_name=? */
  getMaxFieldHlc(tableName: string, rowId: string, columnName: string): string | null;
  /** INSERT OR IGNORE INTO hlc_changes (...). Returns true when a row was inserted. */
  insertChangeIfAbsent(change: Required<HlcChange>): boolean;
  /** Current domain row updated_hlc, or null when the row does not exist. */
  getRowUpdatedHlc(tableName: string, rowId: string): string | null;
  /** UPDATE <table> SET <column> = ? WHERE <pk> = ? (identifiers already allowlisted). */
  updateColumn(
    tableName: string,
    rowId: string,
    columnName: string,
    valueJson: string | null,
    hlc: string,
  ): void;
  /** UPDATE <table> SET updated_hlc = ? WHERE <pk> = ? */
  setRowUpdatedHlc(tableName: string, rowId: string, updatedHlc: string): void;
  /** INSERT the buffered columns as a new domain row with updated_hlc. */
  insertRow(
    tableName: string,
    rowId: string,
    columns: Readonly<Record<string, string | null>>,
    updatedHlc: string,
  ): void;
  /** Optional: run PRAGMA defer_foreign_keys = ON (must be called inside a transaction). */
  deferForeignKeys?(): void;
}

export interface LwwMergeOptions {
  /** Local UTC now in ms; defaults to Date.now(). */
  nowMs?: number;
  /** Max future drift accepted for any incoming HLC; defaults to +24h. */
  maxDriftMs?: number;
}

export interface LwwMergeSummary {
  received: number;
  insertedChanges: number;
  appliedColumns: number;
  newRows: number;
  skippedOlder: number;
  maxHlc: string | null;
}

interface ValidatedChange {
  change: Required<HlcChange>;
  /** Canonical JSON encoding of value_json, or null for SQL NULL. */
  canonicalValueJson: string | null;
}

function canonicalizeValue(valueJson: string | null): string | null {
  if (valueJson === null) return null;
  if (typeof valueJson !== "string") {
    throw new Error("value_json must be a JSON string or null");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(valueJson);
  } catch {
    throw new Error(`value_json is not valid JSON: ${JSON.stringify(valueJson)}`);
  }
  if (parsed === null) return null;
  if (typeof parsed === "string") return JSON.stringify(parsed);
  if (typeof parsed === "number") {
    if (!Number.isFinite(parsed)) {
      throw new Error("value_json number must be finite");
    }
    return JSON.stringify(parsed);
  }
  throw new Error(
    `value_json must encode a string, number or null; got ${Array.isArray(parsed) ? "array" : typeof parsed}`,
  );
}

function validateChange(change: HlcChange, nowMs: number, maxDriftMs: number): ValidatedChange {
  if (!change || typeof change !== "object") {
    throw new Error("Change must be an object");
  }
  assertSyncableField(change.table_name, change.column_name);
  if (typeof change.row_id !== "string" || change.row_id.length === 0 || change.row_id.length > 128) {
    throw new Error("row_id must be a non-empty string (max 128 characters)");
  }
  if (typeof change.origin_device_id !== "string" || change.origin_device_id.length === 0) {
    throw new Error("origin_device_id must be a non-empty string");
  }
  if (typeof change.hlc !== "string") {
    throw new Error("hlc must be a string");
  }
  const parsed = parseHlc(change.hlc);
  const driftMs = parsed.wallMs - nowMs;
  if (driftMs > maxDriftMs) {
    throw new HlcDriftError(parsed.wallMs, nowMs, driftMs, maxDriftMs);
  }
  const canonicalValueJson = canonicalizeValue(change.value_json ?? null);
  return {
    change: {
      hlc: change.hlc,
      table_name: change.table_name,
      row_id: change.row_id,
      column_name: change.column_name,
      value_json: change.value_json ?? null,
      origin_device_id: change.origin_device_id,
      applied_locally: change.applied_locally ?? 0,
    },
    canonicalValueJson,
  };
}

function tieBreakCompare(a: ValidatedChange, b: ValidatedChange): number {
  const ca = a.change;
  const cb = b.change;
  return (
    compareHlc(ca.hlc, cb.hlc) ||
    compareStrings(ca.origin_device_id, cb.origin_device_id) ||
    compareStrings(ca.table_name, cb.table_name) ||
    compareStrings(ca.row_id, cb.row_id) ||
    compareStrings(ca.column_name, cb.column_name) ||
    compareStrings(ca.value_json ?? "", cb.value_json ?? "")
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validate, sort and apply a batch of remote changes.
 *
 * Validation is done up front for the whole batch: an invalid change, unknown
 * identifier or drifted HLC throws before the store is touched. Store methods
 * must be called inside an open transaction by the caller.
 */
export function applyLwwBatch(
  store: LwwMergeStore,
  incoming: readonly HlcChange[],
  options: LwwMergeOptions = {},
): LwwMergeSummary {
  const nowMs = options.nowMs ?? Date.now();
  const maxDriftMs = options.maxDriftMs ?? MAX_FUTURE_DRIFT_MS;

  const validated: ValidatedChange[] = new Array(incoming.length);
  for (let i = 0; i < incoming.length; i += 1) {
    validated[i] = validateChange(incoming[i]!, nowMs, maxDriftMs);
  }
  validated.sort(tieBreakCompare);

  store.deferForeignKeys?.();

  const bufferedRows = new Map<
    string,
    { tableName: string; rowId: string; columns: Record<string, string | null>; maxHlc: string }
  >();

  let insertedChanges = 0;
  let appliedColumns = 0;
  let newRows = 0;
  let skippedOlder = 0;
  let maxHlc: string | null = null;

  for (const item of validated) {
    const change = item.change;
    if (maxHlc === null || compareHlc(change.hlc, maxHlc) > 0) {
      maxHlc = change.hlc;
    }

    const existingMax = store.getMaxFieldHlc(change.table_name, change.row_id, change.column_name);
    const inserted = store.insertChangeIfAbsent(change);
    if (inserted) insertedChanges += 1;

    const isStrictlyNewer = existingMax === null || compareHlc(change.hlc, existingMax) > 0;
    if (!isStrictlyNewer) {
      skippedOlder += 1;
      continue;
    }

    const rowUpdatedHlc = store.getRowUpdatedHlc(change.table_name, change.row_id);
    if (rowUpdatedHlc === null) {
      // Row not present locally: buffer the columns and insert once at the end.
      const key = `${change.table_name}\u0000${change.row_id}`;
      let buffer = bufferedRows.get(key);
      if (!buffer) {
        buffer = {
          tableName: change.table_name,
          rowId: change.row_id,
          columns: {},
          maxHlc: change.hlc,
        };
        bufferedRows.set(key, buffer);
      }
      buffer.columns[change.column_name] = item.canonicalValueJson;
      if (compareHlc(change.hlc, buffer.maxHlc) > 0) buffer.maxHlc = change.hlc;
      appliedColumns += 1;
    } else {
      store.updateColumn(
        change.table_name,
        change.row_id,
        change.column_name,
        item.canonicalValueJson,
        change.hlc,
      );
      if (compareHlc(change.hlc, rowUpdatedHlc) > 0) {
        store.setRowUpdatedHlc(change.table_name, change.row_id, change.hlc);
      }
      appliedColumns += 1;
    }
  }

  for (const buffer of bufferedRows.values()) {
    store.insertRow(buffer.tableName, buffer.rowId, buffer.columns, buffer.maxHlc);
    newRows += 1;
  }

  return {
    received: incoming.length,
    insertedChanges,
    appliedColumns,
    newRows,
    skippedOlder,
    maxHlc,
  };
}
