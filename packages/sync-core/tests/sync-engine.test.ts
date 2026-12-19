import { readFileSync } from "node:fs";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HlcClock, compareHlc } from "../src/hlc";
import { applyLwwBatch } from "../src/lww";
import {
  insertLocalRow,
  updateLocalRow,
  type LocalMutationSession,
  type SqlScalar,
} from "../src/local-mutations";
import { SyncEngine, type SyncTransport } from "../src/sync-engine";
import { createSyncEngineStore, type SyncEngineStore, type SyncSqlSession } from "../src/sync-store";
import type { PullSyncRequest, PullSyncResponse, PushSyncRequest, PushSyncResponse } from "../src/wire";

const DDL = readFileSync(
  new URL("../../shared-schema/migrations/0000_initial.sql", import.meta.url),
  "utf8",
);
const DDL_V2 = readFileSync(
  new URL("../../shared-schema/migrations/0001_transaction_tags.sql", import.meta.url),
  "utf8",
);

const NOW = 1_766_148_000_000;

function createLocalSession(db: Database): LocalMutationSession {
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

function createSqlSession(db: Database): SyncSqlSession {
  return {
    run(sql: string, params: readonly SqlScalar[] = []): number {
      db.run(sql, params as SqlScalar[]);
      return db.getRowsModified();
    },
    get<T>(sql: string, params: readonly SqlScalar[] = []): T | null {
      const statement = db.prepare(sql);
      try {
        statement.bind(params as SqlScalar[]);
        if (!statement.step()) return null;
        return statement.getAsObject() as T;
      } finally {
        statement.free();
      }
    },
    all<T>(sql: string, params: readonly SqlScalar[] = []): T[] {
      const statement = db.prepare(sql);
      const rows: T[] = [];
      try {
        statement.bind(params as SqlScalar[]);
        while (statement.step()) rows.push(statement.getAsObject() as T);
        return rows;
      } finally {
        statement.free();
      }
    },
    transaction<T>(task: () => T): T {
      db.run("BEGIN");
      try {
        const result = task();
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

interface DeviceHarness {
  db: Database;
  store: SyncEngineStore;
  local: LocalMutationSession;
  clock: HlcClock;
  engine: SyncEngine;
  setNow(ms: number): void;
  now(): number;
}

function createDevice(
  SQL: SqlJsStatic,
  deviceId: string,
  options: { startNow?: number; pullLimit?: number; pushLimit?: number } = {},
): DeviceHarness {
  const db = new SQL.Database();
  db.run("PRAGMA foreign_keys = ON;");
  db.run(DDL);
  db.run(DDL_V2);
  let currentNow = options.startNow ?? NOW;
  const clock = new HlcClock({ deviceId, now: () => currentNow });
  const store = createSyncEngineStore(createSqlSession(db));
  const engine = new SyncEngine({
    deviceId,
    store,
    clock,
    now: () => currentNow,
    pullLimit: options.pullLimit ?? 500,
    pushLimit: options.pushLimit ?? 500,
  });
  return {
    db,
    store,
    local: createLocalSession(db),
    clock,
    engine,
    setNow: (ms) => {
      currentNow = ms;
    },
    now: () => currentNow,
  };
}

function institution(id: string, name: string) {
  return {
    id,
    name,
    short_name: name.slice(0, 12),
    kind: "bank" as const,
    brand_color: "#8B0000",
    logo_mode: "none" as const,
    logo_url: null,
    logo_media_sha256: null,
    is_archived: 0,
    deleted_at: null,
  };
}

/** A loopback peer: pull reads the peer's outbox, push applies LWW into the peer DB. */
function createLoopbackTransport(peer: DeviceHarness): SyncTransport {
  return {
    async pullChanges(request: PullSyncRequest): Promise<PullSyncResponse> {
      // Align page boundaries with complete HLC groups so a strict `hlc > since`
      // cursor can never skip sibling changes that share the boundary HLC.
      const all = peer.store.listOutboxChanges(request.since_hlc, 1_000_000);
      let count = Math.min(request.limit, all.length);
      if (count < all.length) {
        const boundaryHlc = all[count - 1]!.hlc;
        while (count < all.length && all[count]!.hlc === boundaryHlc) count += 1;
      }
      return { changes: all.slice(0, count), has_more: count < all.length };
    },
    async pushChanges(request: PushSyncRequest): Promise<PushSyncResponse> {
      if (request.changes.some((change) => change.origin_device_id !== request.origin_device_id)) {
        throw new Error("origin_device_id mismatch");
      }
      let accepted = 0;
      peer.store.transaction(() => {
        const summary = applyLwwBatch(
          peer.store,
          request.changes.map((change) => ({ ...change, applied_locally: 0 })),
          { nowMs: peer.now() },
        );
        accepted = summary.insertedChanges;
      });
      return { accepted_count: accepted, server_max_hlc: peer.store.maxHlc() };
    },
  };
}

describe("SyncEngine field-level delta sync", () => {
  let SQL: SqlJsStatic;
  const open: Database[] = [];

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  afterAll(() => {
    for (const db of open) db.close();
  });

  function device(
    deviceId: string,
    options?: { startNow?: number; pullLimit?: number; pushLimit?: number },
  ): DeviceHarness {
    const harness = createDevice(SQL, deviceId, options);
    open.push(harness.db);
    return harness;
  }

  it("pushes a mobile insert to desktop, persists cursors, and does not duplicate on re-sync", async () => {
    const phone = device("dev-phone");
    const desktop = device("dev-desktop");
    const rowId = "0193c9f2-a1b4-7000-8000-000000000101";
    const inserted = await insertLocalRow(phone.local, phone.clock, "institutions", institution(rowId, "BPI"));

    const first = await phone.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));
    expect(first.pull.received).toBe(0);
    expect(first.push.pushedChanges).toBe(9);
    expect(first.lastPushedHlc).toBe(inserted.hlc);

    const desktopRows = allRows(desktop.db, "SELECT id, name, updated_hlc FROM institutions WHERE id = ?", [rowId]);
    expect(desktopRows).toEqual([{ id: rowId, name: "BPI", updated_hlc: inserted.hlc }]);
    const desktopHistory = allRows(
      desktop.db,
      "SELECT COUNT(*) AS count, MIN(applied_locally) AS min_applied FROM hlc_changes WHERE row_id = ?",
      [rowId],
    );
    expect(desktopHistory[0]).toEqual({ count: 9, min_applied: 0 });

    const cursor = phone.store.getCursor("tailscale:desktop");
    expect(cursor?.lastPushedHlc).toBe(inserted.hlc);
    expect(cursor?.lastError).toBeNull();

    const second = await phone.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));
    expect(second.push.pushedChanges).toBe(0);
    expect(allRows(desktop.db, "SELECT COUNT(*) AS count FROM hlc_changes")[0]).toEqual({ count: 9 });
    expect(allRows(phone.db, "SELECT COUNT(*) AS count FROM hlc_changes")[0]).toEqual({ count: 9 });
  });

  it("pulls remote deltas, records them as remote-origin, advances the clock, and never echoes them back", async () => {
    const phone = device("dev-phone");
    const desktop = device("dev-desktop");
    const rowId = "0193c9f2-a1b4-7000-8000-000000000102";
    const inserted = await insertLocalRow(desktop.local, desktop.clock, "institutions", institution(rowId, "Desktop Bank"));

    const cycle = await phone.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));
    expect(cycle.pull.received).toBe(9);
    expect(cycle.pull.newRows).toBe(1);
    expect(cycle.pull.insertedChanges).toBe(9);
    expect(cycle.push.pushedChanges).toBe(0);
    expect(cycle.lastPulledHlc).toBe(inserted.hlc);

    const phoneRows = allRows(phone.db, "SELECT id, name, updated_hlc FROM institutions WHERE id = ?", [rowId]);
    expect(phoneRows).toEqual([{ id: rowId, name: "Desktop Bank", updated_hlc: inserted.hlc }]);
    const phoneHistory = allRows(
      phone.db,
      "SELECT applied_locally, origin_device_id FROM hlc_changes WHERE row_id = ?",
      [rowId],
    );
    expect(phoneHistory).toHaveLength(9);
    expect(phoneHistory.every((row) => row.applied_locally === 0)).toBe(true);
    expect(phoneHistory.every((row) => row.origin_device_id === "dev-desktop")).toBe(true);
    expect(phone.store.listOutboxChanges(null, 100)).toHaveLength(0);

    // The mobile clock merged the remote HLC, so its next local mutation sorts after it.
    const localRecord = await updateLocalRow(phone.local, phone.clock, "institutions", rowId, { name: "Renamed" });
    expect(compareHlc(localRecord.hlc, inserted.hlc)).toBeGreaterThan(0);

    // Echo test on a fresh phone that only pulled and synced again.
    const phone2 = device("dev-phone-2");
    await phone2.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));
    await phone2.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));
    expect(allRows(desktop.db, "SELECT COUNT(*) AS count FROM hlc_changes WHERE origin_device_id = 'dev-phone-2'")[0]).toEqual({
      count: 0,
    });
  });

  it("resolves concurrent edits on the same field by highest HLC on both databases", async () => {
    const phone = device("dev-phone");
    const desktop = device("dev-desktop");
    const rowId = "0193c9f2-a1b4-7000-8000-000000000103";
    await insertLocalRow(phone.local, phone.clock, "institutions", institution(rowId, "Shared Bank"));
    await phone.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));

    // Both devices edit offline; desktop's edit has the higher HLC wall time.
    phone.setNow(NOW + 1_000);
    await updateLocalRow(phone.local, phone.clock, "institutions", rowId, { name: "Phone Edit" });
    desktop.setNow(NOW + 2_000);
    const desktopEdit = await updateLocalRow(desktop.local, desktop.clock, "institutions", rowId, {
      name: "Desktop Edit",
    });

    await phone.engine.syncWithPeer("tailscale:desktop", createLoopbackTransport(desktop));

    const phoneRow = allRows(phone.db, "SELECT name, updated_hlc FROM institutions WHERE id = ?", [rowId]);
    const desktopRow = allRows(desktop.db, "SELECT name, updated_hlc FROM institutions WHERE id = ?", [rowId]);
    expect(phoneRow[0]).toEqual({ name: "Desktop Edit", updated_hlc: desktopEdit.hlc });
    expect(desktopRow[0]).toEqual({ name: "Desktop Edit", updated_hlc: desktopEdit.hlc });

    // Desktop received the older edit into history but did not overwrite the newer value.
    const desktopNames = allRows(
      desktop.db,
      "SELECT hlc, origin_device_id FROM hlc_changes WHERE row_id = ? AND column_name = 'name' ORDER BY hlc",
      [rowId],
    );
    expect(desktopNames.map((row) => row.origin_device_id)).toEqual(["dev-phone", "dev-phone", "dev-desktop"]);

    // A later sync from desktop to phone converges in the other direction too.
    await desktop.engine.syncWithPeer("tailscale:phone", createLoopbackTransport(phone));
    expect(allRows(phone.db, "SELECT name FROM institutions WHERE id = ?", [rowId])[0]).toEqual({ name: "Desktop Edit" });
  });

  it("resumes an interrupted pull from sync_cursors without missing or duplicating deltas", async () => {
    const phone = device("dev-phone", { pullLimit: 2 });
    const desktop = device("dev-desktop");
    const rowId = "0193c9f2-a1b4-7000-8000-000000000104";
    await insertLocalRow(desktop.local, desktop.clock, "institutions", institution(rowId, "Paged Bank"));
    await updateLocalRow(desktop.local, desktop.clock, "institutions", rowId, { name: "Paged Bank 2" });
    await updateLocalRow(desktop.local, desktop.clock, "institutions", rowId, { short_name: "PB3" });
    const totalChanges = 11;

    const loopback = createLoopbackTransport(desktop);
    let pullCalls = 0;
    const flaky: SyncTransport = {
      async pullChanges(request) {
        pullCalls += 1;
        if (pullCalls === 2) throw new Error("network dropped");
        return loopback.pullChanges(request);
      },
      pushChanges: (request) => loopback.pushChanges(request),
    };

    await expect(phone.engine.pullFromPeer("tailscale:desktop", flaky)).rejects.toThrow(/network dropped/);
    const mid = phone.store.getCursor("tailscale:desktop");
    expect(mid?.lastError).toMatch(/network dropped/);
    expect(mid?.lastPulledHlc).not.toBeNull();
    // Page 1 holds all 9 columns of the insert because they share one HLC group.
    expect(allRows(phone.db, "SELECT COUNT(*) AS count FROM hlc_changes")[0]).toEqual({ count: 9 });

    const firstSince = mid?.lastPulledHlc ?? null;
    const seenSince: Array<string | null> = [];
    const recording: SyncTransport = {
      async pullChanges(request) {
        seenSince.push(request.since_hlc);
        return loopback.pullChanges(request);
      },
      pushChanges: (request) => loopback.pushChanges(request),
    };
    const result = await phone.engine.pullFromPeer("tailscale:desktop", recording);
    expect(seenSince[0]).toBe(firstSince);
    expect(result.received).toBe(totalChanges - 9);
    expect(allRows(phone.db, "SELECT COUNT(*) AS count FROM hlc_changes")[0]).toEqual({ count: totalChanges });
    expect(
      allRows(phone.db, "SELECT COUNT(*) AS count FROM hlc_changes WHERE row_id = ?", [rowId])[0],
    ).toEqual({ count: totalChanges });
    expect(allRows(phone.db, "SELECT name, short_name FROM institutions WHERE id = ?", [rowId])[0]).toEqual({
      name: "Paged Bank 2",
      short_name: "PB3",
    });
    const done = phone.store.getCursor("tailscale:desktop");
    expect(done?.lastError).toBeNull();
    expect(done?.lastPulledHlc).toBe(desktop.store.maxHlc());
  });

  it("merges out-of-order pull responses deterministically", async () => {
    const phone = device("dev-phone");
    const desktop = device("dev-desktop");
    const rowId = "0193c9f2-a1b4-7000-8000-000000000105";
    await insertLocalRow(desktop.local, desktop.clock, "institutions", institution(rowId, "Original"));
    await updateLocalRow(desktop.local, desktop.clock, "institutions", rowId, { name: "Newer" });
    const changes = desktop.store.listOutboxChanges(null, 100);
    const reversed = [...changes].reverse();

    const transport: SyncTransport = {
      async pullChanges() {
        return { changes: reversed, has_more: false };
      },
      async pushChanges() {
        return { accepted_count: 0, server_max_hlc: desktop.store.maxHlc() };
      },
    };
    await phone.engine.syncWithPeer("tailscale:desktop", transport);
    expect(allRows(phone.db, "SELECT name FROM institutions WHERE id = ?", [rowId])[0]).toEqual({ name: "Newer" });
    expect(allRows(phone.db, "SELECT COUNT(*) AS count FROM hlc_changes")[0]).toEqual({ count: 10 });
  });
});
