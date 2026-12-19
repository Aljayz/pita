import type { SQLiteDatabase } from "expo-sqlite";
import { HlcClock, parseHlc, type HlcState } from "@pita/sync-core";

/**
 * One HLC clock per booted database + device id. Seeded from the highest HLC
 * already stored in hlc_changes so restarts and local edits stay monotonic and
 * never collide with earlier mutations.
 */
let active: { database: SQLiteDatabase; deviceId: string; clock: HlcClock } | null = null;

export function getMobileHlcClock(database: SQLiteDatabase, deviceId: string): HlcClock {
  if (active && active.database === database && active.deviceId === deviceId) {
    return active.clock;
  }
  let initial: HlcState | undefined;
  try {
    const row = database.getFirstSync<{ max_hlc: string | null }>(
      "SELECT MAX(hlc) AS max_hlc FROM hlc_changes",
    );
    if (row?.max_hlc) {
      const parsed = parseHlc(row.max_hlc);
      initial = { wallMs: parsed.wallMs, counter: parsed.counter };
    }
  } catch {
    // Fresh database without hlc_changes rows yet.
  }
  const clock = new HlcClock({ deviceId, now: () => Date.now(), initial });
  active = { database, deviceId, clock };
  return clock;
}

export function resetMobileHlcClock(): void {
  active = null;
}
