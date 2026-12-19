import { compareHlc } from "./hlc";
import { applyLwwBatch } from "./lww";
import type { SyncCursor, SyncEngineStore } from "./sync-store";
import { DEFAULT_PULL_LIMIT, type PullSyncRequest, type PullSyncResponse, type PushSyncRequest, type PushSyncResponse } from "./wire";

/**
 * Field-level delta sync engine.
 *
 * A cycle pulls batches from one peer (applying them through the LWW merge
 * engine inside a single SQLite transaction with the cursor update), then
 * pushes locally produced outbox batches. Cursors in sync_cursors hold the
 * high-water mark for both directions, so an interrupted cycle resumes from
 * the last committed batch without missing or duplicating deltas.
 */

export interface SyncTransport {
  pullChanges(request: PullSyncRequest): Promise<PullSyncResponse>;
  pushChanges(request: PushSyncRequest): Promise<PushSyncResponse>;
}

export interface SyncEngineOptions {
  deviceId: string;
  store: SyncEngineStore;
  /** Optional HLC clock advanced with the newest pulled HLC after each merged batch. */
  clock?: { merge(remote: string): string };
  /** Local UTC now in ms; defaults to Date.now(). */
  now?: () => number;
  maxFutureDriftMs?: number;
  pullLimit?: number;
  pushLimit?: number;
  /** Safety bound for paging loops; defaults to 10_000 pages. */
  maxPages?: number;
}

export interface PullSyncResult {
  peerKey: string;
  received: number;
  insertedChanges: number;
  appliedColumns: number;
  newRows: number;
  skippedOlder: number;
  lastPulledHlc: string | null;
  maxHlc: string | null;
}

export interface PushSyncResult {
  peerKey: string;
  pushedChanges: number;
  lastPushedHlc: string | null;
  serverMaxHlc: string | null;
}

export interface SyncCycleResult {
  peerKey: string;
  pull: PullSyncResult;
  push: PushSyncResult;
  lastPulledHlc: string | null;
  lastPushedHlc: string | null;
}

function maxHlcOf(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return compareHlc(a, b) >= 0 ? a : b;
}

function emptyCursor(peerKey: string): SyncCursor {
  return {
    peerKey,
    lastPulledHlc: null,
    lastPushedHlc: null,
    lastSuccessAt: null,
    lastError: null,
  };
}

export class SyncEngine {
  readonly deviceId: string;
  private readonly store: SyncEngineStore;
  private readonly clock?: { merge(remote: string): string };
  private readonly now: () => number;
  private readonly maxFutureDriftMs?: number;
  private readonly pullLimit: number;
  private readonly pushLimit: number;
  private readonly maxPages: number;

  constructor(options: SyncEngineOptions) {
    if (!options.deviceId) throw new Error("SyncEngine requires a deviceId");
    this.deviceId = options.deviceId;
    this.store = options.store;
    this.clock = options.clock;
    this.now = options.now ?? (() => Date.now());
    this.maxFutureDriftMs = options.maxFutureDriftMs;
    this.pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
    this.pushLimit = options.pushLimit ?? DEFAULT_PULL_LIMIT;
    this.maxPages = options.maxPages ?? 10_000;
    if (!Number.isInteger(this.pullLimit) || this.pullLimit < 1) {
      throw new RangeError("pullLimit must be a positive integer");
    }
    if (!Number.isInteger(this.pushLimit) || this.pushLimit < 1) {
      throw new RangeError("pushLimit must be a positive integer");
    }
  }

  private recordError(peerKey: string, error: unknown): void {
    try {
      const existing = this.store.getCursor(peerKey) ?? emptyCursor(peerKey);
      this.store.transaction(() => {
        this.store.saveCursor({
          ...existing,
          lastError: error instanceof Error ? error.message : String(error),
        });
      });
    } catch {
      // Never hide the original sync failure with a cursor write failure.
    }
  }

  /**
   * Pull all new remote deltas since the persisted pull cursor, page by page.
   * Each page is applied and its cursor high-water mark committed atomically.
   */
  async pullFromPeer(peerKey: string, transport: Pick<SyncTransport, "pullChanges">): Promise<PullSyncResult> {
    let cursor = this.store.getCursor(peerKey) ?? emptyCursor(peerKey);
    const totals = { received: 0, insertedChanges: 0, appliedColumns: 0, newRows: 0, skippedOlder: 0 };
    let maxHlcSeen: string | null = null;

    try {
      for (let page = 0; page < this.maxPages; page += 1) {
        const sinceHlc = cursor.lastPulledHlc;
        const response = await transport.pullChanges({ since_hlc: sinceHlc, limit: this.pullLimit });
        if (!response || !Array.isArray(response.changes)) {
          throw new Error("Invalid pull response: changes must be an array");
        }
        if (response.changes.length === 0) break;

        // Received deltas are always recorded as remote-origin (never re-pushed).
        const incoming = response.changes.map((change) => ({ ...change, applied_locally: 0 }));
        const nowMs = this.now();
        const pageResult = this.store.transaction(() => {
          const summary = applyLwwBatch(this.store, incoming, {
            nowMs,
            maxDriftMs: this.maxFutureDriftMs,
          });
          let nextPulled = cursor.lastPulledHlc;
          const advance = (candidate: string | null): void => {
            nextPulled = maxHlcOf(nextPulled, candidate);
          };
          advance(summary.maxHlc);
          for (const change of incoming) advance(change.hlc);

          this.store.saveCursor({
            ...cursor,
            lastPulledHlc: nextPulled,
            lastSuccessAt: nowMs,
            lastError: null,
          });
          if (summary.maxHlc && this.clock) {
            this.clock.merge(summary.maxHlc);
          }
          return { summary, nextPulled };
        });

        cursor = this.store.getCursor(peerKey) ?? {
          ...cursor,
          lastPulledHlc: pageResult.nextPulled,
        };
        totals.received += pageResult.summary.received;
        totals.insertedChanges += pageResult.summary.insertedChanges;
        totals.appliedColumns += pageResult.summary.appliedColumns;
        totals.newRows += pageResult.summary.newRows;
        totals.skippedOlder += pageResult.summary.skippedOlder;
        maxHlcSeen = maxHlcOf(maxHlcSeen, pageResult.summary.maxHlc);

        if (!response.has_more) break;
        if (pageResult.nextPulled === sinceHlc) {
          throw new Error("Pull transport returned has_more without advancing the HLC cursor");
        }
      }

      return {
        peerKey,
        ...totals,
        lastPulledHlc: cursor.lastPulledHlc,
        maxHlc: maxHlcSeen,
      };
    } catch (error) {
      this.recordError(peerKey, error);
      throw error;
    }
  }

  /**
   * Push locally produced outbox batches since the persisted push cursor.
   * The push cursor advances only after the peer accepts a batch.
   */
  async pushToPeer(peerKey: string, transport: Pick<SyncTransport, "pushChanges">): Promise<PushSyncResult> {
    let cursor = this.store.getCursor(peerKey) ?? emptyCursor(peerKey);
    let pushedChanges = 0;
    let serverMaxHlc: string | null = null;

    try {
      for (let page = 0; page < this.maxPages; page += 1) {
        const changes = this.store.listOutboxChanges(cursor.lastPushedHlc, this.pushLimit);
        if (changes.length === 0) break;
        if (changes.some((change) => change.origin_device_id !== this.deviceId)) {
          throw new Error("Outbox contains changes that originated from another device");
        }

        const response = await transport.pushChanges({
          changes,
          origin_device_id: this.deviceId,
        });
        if (!response || typeof response.accepted_count !== "number") {
          throw new Error("Invalid push response: accepted_count must be a number");
        }

        let batchMax: string | null = null;
        for (const change of changes) batchMax = maxHlcOf(batchMax, change.hlc);
        const nextPushed = maxHlcOf(cursor.lastPushedHlc, batchMax);
        const nowMs = this.now();
        this.store.transaction(() => {
          this.store.saveCursor({
            ...cursor,
            lastPushedHlc: nextPushed,
            lastSuccessAt: nowMs,
            lastError: null,
          });
        });
        cursor = this.store.getCursor(peerKey) ?? { ...cursor, lastPushedHlc: nextPushed };
        pushedChanges += changes.length;
        serverMaxHlc = maxHlcOf(serverMaxHlc, response.server_max_hlc ?? null);

        if (changes.length < this.pushLimit) break;
      }

      return {
        peerKey,
        pushedChanges,
        lastPushedHlc: cursor.lastPushedHlc,
        serverMaxHlc,
      };
    } catch (error) {
      this.recordError(peerKey, error);
      throw error;
    }
  }

  /** One full pull-then-push cycle with a peer or cloud relay. */
  async syncWithPeer(peerKey: string, transport: SyncTransport): Promise<SyncCycleResult> {
    const pull = await this.pullFromPeer(peerKey, transport);
    const push = await this.pushToPeer(peerKey, transport);
    return {
      peerKey,
      pull,
      push,
      lastPulledHlc: pull.lastPulledHlc,
      lastPushedHlc: push.lastPushedHlc,
    };
  }

  /** Alias for syncWithPeer. */
  sync(peerKey: string, transport: SyncTransport): Promise<SyncCycleResult> {
    return this.syncWithPeer(peerKey, transport);
  }
}
