import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HlcDriftError, MAX_FUTURE_DRIFT_MS, formatHlc } from "../src/hlc";
import { applyLwwBatch } from "../src/lww";
import type { HlcChange } from "../src/wire";
import { InMemoryLwwStore } from "./in-memory-store";

const NOW = 1_766_148_000_000;
const OPTS = { nowMs: NOW };

function change(
  overrides: Partial<HlcChange> & Pick<HlcChange, "hlc" | "column_name" | "value_json">,
): HlcChange {
  return {
    table_name: "transactions",
    row_id: "tx-1",
    origin_device_id: "dev-a",
    ...overrides,
  };
}

function hlc(wallOffsetMs: number, counter: number, deviceId = "dev-a"): string {
  return formatHlc(NOW + wallOffsetMs, counter, deviceId);
}

function seedTxRow(store: InMemoryLwwStore, rowId = "tx-1", updatedHlc = hlc(-1000, 0)): void {
  store.insertRow(
    "transactions",
    rowId,
    { title: JSON.stringify("Seed"), amount_minor: JSON.stringify(1000) },
    updatedHlc,
  );
}

describe("applyLwwBatch: field-level LWW", () => {
  it("applies newer fields and keeps concurrent fields from different devices", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);

    const changes = [
      change({ hlc: hlc(0, 0, "dev-a"), column_name: "notes", value_json: JSON.stringify("from phone") }),
      change({ hlc: hlc(0, 1, "dev-b"), column_name: "category_id", value_json: JSON.stringify("cat-food"), origin_device_id: "dev-b" }),
    ];
    const summary = applyLwwBatch(store, changes, OPTS);

    expect(summary).toEqual({
      received: 2,
      insertedChanges: 2,
      appliedColumns: 2,
      newRows: 0,
      skippedOlder: 0,
      maxHlc: hlc(0, 1, "dev-b"),
    });
    const row = store.rows.get("transactions\u0000tx-1")!;
    expect(row.columns.get("title")).toBe(JSON.stringify("Seed"));
    expect(row.columns.get("notes")).toBe(JSON.stringify("from phone"));
    expect(row.columns.get("category_id")).toBe(JSON.stringify("cat-food"));
    expect(row.updatedHlc).toBe(hlc(0, 1, "dev-b"));
    expect(store.deferForeignKeysCalls).toBe(1);
  });

  it("sorts deterministically regardless of input order (same HLC tie-break)", () => {
    const a = change({ hlc: hlc(0, 0, "dev-a"), column_name: "title", value_json: JSON.stringify("A"), origin_device_id: "dev-a" });
    const b = change({ hlc: hlc(0, 0, "dev-b"), column_name: "title", value_json: JSON.stringify("B"), origin_device_id: "dev-b" });

    const first = new InMemoryLwwStore();
    seedTxRow(first);
    applyLwwBatch(first, [b, a], OPTS);

    const second = new InMemoryLwwStore();
    seedTxRow(second);
    applyLwwBatch(second, [a, b], OPTS);

    expect(first.snapshot()).toEqual(second.snapshot());
    // origin_device_id ascending is applied last, so dev-b wins the tie.
    expect(first.rows.get("transactions\u0000tx-1")!.columns.get("title")).toBe(JSON.stringify("B"));
  });

  it("is idempotent: re-applying the same batch changes nothing and records no new history", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);
    const batch = [
      change({ hlc: hlc(0, 0, "dev-a"), column_name: "title", value_json: JSON.stringify("New title") }),
      change({ hlc: hlc(0, 0, "dev-b"), column_name: "notes", value_json: null, origin_device_id: "dev-b" }),
    ];
    const firstRun = applyLwwBatch(store, batch, OPTS);
    const snapshotAfterFirst = store.snapshot();
    const historySize = store.history.size;
    expect(firstRun.insertedChanges).toBe(2);

    const secondRun = applyLwwBatch(store, [...batch].reverse(), OPTS);
    expect(secondRun).toEqual({
      received: 2,
      insertedChanges: 0,
      appliedColumns: 0,
      newRows: 0,
      skippedOlder: 2,
      maxHlc: hlc(0, 0, "dev-b"),
    });
    expect(store.snapshot()).toEqual(snapshotAfterFirst);
    expect(store.history.size).toBe(historySize);
  });

  it("skips older values while still appending them to history", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);

    const newer = change({ hlc: hlc(0, 0), column_name: "title", value_json: JSON.stringify("Newer") });
    const older = change({ hlc: hlc(-500, 3), column_name: "title", value_json: JSON.stringify("Older"), origin_device_id: "dev-b" });

    const first = applyLwwBatch(store, [newer], OPTS);
    expect(first.appliedColumns).toBe(1);
    expect(first.skippedOlder).toBe(0);

    const second = applyLwwBatch(store, [older], OPTS);
    expect(second.appliedColumns).toBe(0);
    expect(second.skippedOlder).toBe(1);
    expect(second.insertedChanges).toBe(1);
    expect(store.rows.get("transactions\u0000tx-1")!.columns.get("title")).toBe(JSON.stringify("Newer"));
    expect(store.history.size).toBe(2);
    expect(store.getMaxFieldHlc("transactions", "tx-1", "title")).toBe(hlc(0, 0));
    expect(store.rows.get("transactions\u0000tx-1")!.updatedHlc).toBe(hlc(0, 0));
  });

  it("does not lower updated_hlc when an older column on a different field is applied", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store, "tx-1", hlc(10, 0, "dev-b"));
    const summary = applyLwwBatch(
      store,
      [change({ hlc: hlc(-100, 0), column_name: "notes", value_json: JSON.stringify("late") })],
      OPTS,
    );
    expect(summary.appliedColumns).toBe(1);
    expect(summary.skippedOlder).toBe(0);
    expect(store.rows.get("transactions\u0000tx-1")!.columns.get("notes")).toBe(JSON.stringify("late"));
    expect(store.rows.get("transactions\u0000tx-1")!.updatedHlc).toBe(hlc(10, 0, "dev-b"));
  });

  it("buffers columns for missing rows and inserts each row once with the max HLC", () => {
    const store = new InMemoryLwwStore();
    const summary = applyLwwBatch(
      store,
      [
        change({ hlc: hlc(0, 2), column_name: "title", value_json: JSON.stringify("Coffee") }),
        change({ hlc: hlc(0, 0), column_name: "title", value_json: JSON.stringify("Old title") }),
        change({
          hlc: hlc(0, 1),
          column_name: "category_id",
          value_json: JSON.stringify("cat-food"),
          origin_device_id: "dev-b",
        }),
        change({
          table_name: "transaction_items",
          row_id: "item-1",
          hlc: hlc(0, 0),
          column_name: "transaction_id",
          value_json: JSON.stringify("tx-1"),
        }),
      ],
      OPTS,
    );

    expect(summary.received).toBe(4);
    expect(summary.newRows).toBe(2);
    expect(summary.appliedColumns).toBe(4);
    expect(summary.skippedOlder).toBe(0);
    const tx = store.rows.get("transactions\u0000tx-1")!;
    expect(tx.columns.get("title")).toBe(JSON.stringify("Coffee"));
    expect(tx.columns.get("category_id")).toBe(JSON.stringify("cat-food"));
    expect(tx.updatedHlc).toBe(hlc(0, 2));
    expect(store.rows.get("transaction_items\u0000item-1")!.updatedHlc).toBe(hlc(0, 0));
  });

  it("handles SQL NULL (value_json null and JSON 'null') as NULL", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);
    applyLwwBatch(
      store,
      [
        change({ hlc: hlc(0, 0), column_name: "notes", value_json: JSON.stringify("temp") }),
        change({ hlc: hlc(0, 1), column_name: "notes", value_json: null }),
        change({ hlc: hlc(0, 2), column_name: "merchant", value_json: JSON.stringify(null) }),
      ],
      OPTS,
    );
    const row = store.rows.get("transactions\u0000tx-1")!;
    expect(row.columns.get("notes")).toBeNull();
    expect(row.columns.get("merchant")).toBeNull();
  });

  it("is commutative across two devices' full histories (property)", () => {
    const columnArb = fc.constantFrom("title", "notes", "merchant", "category_id", "status");
    const scalarArb = fc.oneof(
      fc.string({ maxLength: 12 }).map((s) => JSON.stringify(s)),
      fc.integer({ min: -5000, max: 5000 }).map((n) => JSON.stringify(n)),
      fc.constant(null as string | null),
      fc.constant(JSON.stringify(null)),
    );
    const rowArb = fc.constantFrom("tx-1", "tx-2", "tx-3");
    const changeArb = fc
      .record({
        row_id: rowArb,
        column_name: columnArb,
        value_json: scalarArb,
        wall: fc.integer({ min: -10_000, max: 0 }),
        counter: fc.integer({ min: 0, max: 4 }),
        origin_device_id: fc.constantFrom("dev-a", "dev-b", "dev-c"),
      })
      .map(({ row_id, column_name, value_json, wall, counter, origin_device_id }) => ({
        hlc: formatHlc(NOW + wall, counter, origin_device_id),
        table_name: "transactions",
        row_id,
        column_name,
        value_json,
        origin_device_id,
      }));

    // Histories must not contain duplicate composite PKs (table, row, column, hlc).
    const uniqueHistoryArb = fc
      .array(changeArb, { maxLength: 24 })
      .map((items) => {
        const seen = new Set<string>();
        return items.filter((item) => {
          const key = `${item.table_name}\u0000${item.row_id}\u0000${item.column_name}\u0000${item.hlc}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      });

    fc.assert(
      fc.property(uniqueHistoryArb, uniqueHistoryArb, (historyA, historyB) => {
        const storeA = new InMemoryLwwStore();
        const storeB = new InMemoryLwwStore();
        seedTxRow(storeA, "tx-1", formatHlc(NOW - 20_000, 0, "seed"));
        seedTxRow(storeB, "tx-1", formatHlc(NOW - 20_000, 0, "seed"));
        seedTxRow(storeA, "tx-2", formatHlc(NOW - 20_000, 0, "seed"));
        seedTxRow(storeB, "tx-2", formatHlc(NOW - 20_000, 0, "seed"));

        applyLwwBatch(storeA, historyA, OPTS);
        applyLwwBatch(storeA, historyB, OPTS);
        applyLwwBatch(storeB, historyB, OPTS);
        applyLwwBatch(storeB, historyA, OPTS);

        expect(storeA.snapshot()).toEqual(storeB.snapshot());
      }),
      { numRuns: 150 },
    );
  });

  it("converges when duplicated and overlapping deliveries are interleaved (property)", () => {
    const itemsArb = fc.array(
      fc.record({
        row_id: fc.constantFrom("tx-1", "tx-2"),
        column_name: fc.constantFrom("title", "notes"),
        value_json: fc.string({ maxLength: 8 }).map((s) => JSON.stringify(s)),
        wall: fc.integer({ min: -1000, max: 0 }),
        counter: fc.integer({ min: 0, max: 2 }),
        origin_device_id: fc.constantFrom("dev-a", "dev-b"),
      }),
      { maxLength: 16 },
    );

    fc.assert(
      fc.property(itemsArb, (items) => {
        const changes: HlcChange[] = items.map((item) => ({
          hlc: formatHlc(NOW + item.wall, item.counter, item.origin_device_id),
          table_name: "transactions",
          row_id: item.row_id,
          column_name: item.column_name,
          value_json: item.value_json,
          origin_device_id: item.origin_device_id,
        }));
        // Duplicate deliveries within the same batch are allowed: LWW must be idempotent.
        const once = new InMemoryLwwStore();
        seedTxRow(once, "tx-1", formatHlc(NOW - 5000, 0, "seed"));
        applyLwwBatch(once, changes, OPTS);

        const twice = new InMemoryLwwStore();
        seedTxRow(twice, "tx-1", formatHlc(NOW - 5000, 0, "seed"));
        applyLwwBatch(twice, changes, OPTS);
        applyLwwBatch(twice, [...changes].reverse(), OPTS);

        expect(twice.snapshot()).toEqual(once.snapshot());
      }),
      { numRuns: 150 },
    );
  });
});

describe("applyLwwBatch: validation and injection defense", () => {
  function expectRejectedWithoutSideEffects(changes: HlcChange[], options = OPTS): void {
    const store = new InMemoryLwwStore();
    seedTxRow(store);
    const before = store.snapshot();
    expect(() => applyLwwBatch(store, changes, options)).toThrow();
    expect(store.snapshot()).toEqual(before);
    expect(store.history.size).toBe(0);
    expect(store.deferForeignKeysCalls).toBe(0);
  }

  const valid = change({ hlc: hlc(0, 0), column_name: "title", value_json: JSON.stringify("ok") });

  it("rejects unknown tables, local-only tables and injection attempts in table_name", () => {
    for (const table of [
      "transactions; DROP TABLE transactions;--",
      "transactions UNION SELECT 1",
      "hlc_changes",
      "sync_cursors",
      "local_media_state",
      "sqlite_master",
      "",
    ]) {
      expectRejectedWithoutSideEffects([{ ...valid, table_name: table }]);
    }
    // A later invalid change rejects the whole batch before anything is applied.
    expectRejectedWithoutSideEffects([valid, { ...valid, table_name: "nope" }]);
  });

  it("rejects primary keys, updated_hlc, unknown columns and injection attempts in column_name", () => {
    for (const column of [
      "id",
      "updated_hlc",
      "title = 'x'",
      "title; DROP TABLE transactions",
      "value_json",
      "account_id) VALUES ('x'); --",
      "",
      "TITLE",
    ]) {
      expectRejectedWithoutSideEffects([{ ...valid, column_name: column }]);
    }
    // Column from another table is not valid here.
    expectRejectedWithoutSideEffects([{ ...valid, column_name: "cadence_unit" }]);
  });

  it("rejects malformed HLCs, drift beyond +24h and malformed identifiers", () => {
    expectRejectedWithoutSideEffects([{ ...valid, hlc: "not-an-hlc" }]);
    expectRejectedWithoutSideEffects([{ ...valid, hlc: hlc(MAX_FUTURE_DRIFT_MS + 1, 0) }]);
    expectRejectedWithoutSideEffects([{ ...valid, row_id: "" }]);
    expectRejectedWithoutSideEffects([{ ...valid, row_id: "x".repeat(129) }]);
    expectRejectedWithoutSideEffects([{ ...valid, origin_device_id: "" }]);

    const store = new InMemoryLwwStore();
    seedTxRow(store);
    expect(() =>
      applyLwwBatch(store, [{ ...valid, hlc: hlc(MAX_FUTURE_DRIFT_MS + 60_000, 0) }], OPTS),
    ).toThrow(HlcDriftError);
    expect(store.history.size).toBe(0);
    expect(store.deferForeignKeysCalls).toBe(0);
  });

  it("accepts a change exactly at the +24h drift limit", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);
    const summary = applyLwwBatch(
      store,
      [{ ...valid, hlc: formatHlc(NOW + MAX_FUTURE_DRIFT_MS, 0, "dev-a") }],
      OPTS,
    );
    expect(summary.appliedColumns).toBe(1);
  });

  it("rejects non-scalar or malformed value_json", () => {
    for (const value of [
      JSON.stringify({ nested: true }),
      JSON.stringify([1, 2]),
      JSON.stringify(true),
      "{not json",
      "123abc",
    ]) {
      expectRejectedWithoutSideEffects([{ ...valid, value_json: value }]);
    }
  });

  it("accepts legitimate scalar value_json encodings", () => {
    const store = new InMemoryLwwStore();
    seedTxRow(store);
    applyLwwBatch(
      store,
      [
        change({ hlc: hlc(0, 0), column_name: "title", value_json: JSON.stringify("Groceries") }),
        change({ hlc: hlc(0, 1), column_name: "amount_minor", value_json: JSON.stringify(125050) }),
        change({ hlc: hlc(0, 2), column_name: "notes", value_json: JSON.stringify(null) }),
        change({ hlc: hlc(0, 3), column_name: "merchant", value_json: null }),
      ],
      OPTS,
    );
    const row = store.rows.get("transactions\u0000tx-1")!;
    expect(JSON.parse(row.columns.get("title")!)).toBe("Groceries");
    expect(JSON.parse(row.columns.get("amount_minor")!)).toBe(125050);
    expect(row.columns.get("notes")).toBeNull();
    expect(row.columns.get("merchant")).toBeNull();
  });

  it("handles an empty batch", () => {
    const store = new InMemoryLwwStore();
    expect(applyLwwBatch(store, [], OPTS)).toEqual({
      received: 0,
      insertedChanges: 0,
      appliedColumns: 0,
      newRows: 0,
      skippedOlder: 0,
      maxHlc: null,
    });
    expect(store.deferForeignKeysCalls).toBe(1);
  });
});
