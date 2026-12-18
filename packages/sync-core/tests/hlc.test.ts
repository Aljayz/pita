import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  HlcClock,
  HlcDriftError,
  HlcError,
  MAX_FUTURE_DRIFT_MS,
  compareHlc,
  formatHlc,
  maxHlc,
  mergeHlc,
  parseHlc,
  tickHlc,
} from "../src/hlc";

const DEV = "0193c9f2a1b4";
const NOW = 1_766_148_000_000;

describe("HLC format", () => {
  it("matches the fixed-width wire format example", () => {
    expect(formatHlc(1766148000000, 10, DEV)).toBe("001766148000000-000a-0193c9f2a1b4");
    expect(parseHlc("001766148000000-000a-0193c9f2a1b4")).toEqual({
      wallMs: 1766148000000,
      counter: 10,
      deviceId: DEV,
    });
  });

  it("has fixed-width sortable strings", () => {
    const earlier = formatHlc(NOW, 1, "zzz");
    const later = formatHlc(NOW + 1, 0, "aaa");
    expect(earlier < later).toBe(true);
    expect(compareHlc(earlier, later)).toBe(-1);
    expect(compareHlc(later, earlier)).toBe(1);
    expect(compareHlc(earlier, earlier)).toBe(0);
    expect(compareHlc(formatHlc(NOW, 1, "aaa"), formatHlc(NOW, 1, "bbb"))).toBe(-1);
  });

  it("rejects malformed HLC strings and invalid fields", () => {
    for (const bad of [
      "",
      "0017661480000-000a-0193c9f2a1b4", // 13-digit wall
      "001766148000000-000A-0193c9f2a1b4", // uppercase counter
      "001766148000000-12345-0193c9f2a1b4", // 5-digit counter
      "001766148000000-000a-",
      "001766148000000-000a-ABC",
      "x01766148000000-000a-0193c9f2a1b4",
      "001766148000000-000a-0193c9f2a1b4-extra-",
    ]) {
      expect(() => parseHlc(bad), bad).toThrow(HlcError);
    }
    expect(() => formatHlc(NOW, 0x10000, DEV)).toThrow(HlcError);
    expect(() => formatHlc(-1, 0, DEV)).toThrow(HlcError);
    expect(() => formatHlc(NOW, 0, "Bad Device")).toThrow(HlcError);
  });

  it("round-trips generated HLCs through parse/format", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 ** 46 }),
        fc.integer({ min: 0, max: 0xffff }),
        fc.stringMatching(/^[0-9a-z](?:[0-9a-z-]{0,14}[0-9a-z])?$/),
        (wall, counter, deviceId) => {
          const hlc = formatHlc(wall, counter, deviceId);
          expect(parseHlc(hlc)).toEqual({ wallMs: wall, counter, deviceId });
          expect(compareHlc(hlc, hlc)).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("HLC tick", () => {
  it("resets the counter when wall time advances and increments otherwise", () => {
    const first = tickHlc({ wallMs: 0, counter: 0 }, NOW, DEV);
    expect(first.hlc).toBe(formatHlc(NOW, 0, DEV));
    const second = tickHlc(first.state, NOW, DEV);
    expect(second.state).toEqual({ wallMs: NOW, counter: 1 });
    // Clock moved backwards: counter still increments.
    const third = tickHlc(second.state, NOW - 5000, DEV);
    expect(third.state).toEqual({ wallMs: NOW, counter: 2 });
    // Clock catches up past the logical wall: counter resets.
    const fourth = tickHlc(third.state, NOW + 1, DEV);
    expect(fourth.state).toEqual({ wallMs: NOW + 1, counter: 0 });
  });

  it("carries into wall_ms when the 16-bit counter overflows", () => {
    const result = tickHlc({ wallMs: NOW, counter: 0xffff }, NOW, DEV);
    expect(result.state).toEqual({ wallMs: NOW + 1, counter: 0 });
    expect(result.hlc).toBe(formatHlc(NOW + 1, 0, DEV));
  });

  it("produces strictly increasing HLCs for any sequence of clocks", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: NOW - 10_000, max: NOW + 10_000 }), { maxLength: 50 }), (clockReadings) => {
        let state = { wallMs: 0, counter: 0 };
        let previous: string | null = null;
        for (const reading of clockReadings) {
          const next = tickHlc(state, reading, DEV);
          if (previous !== null) expect(compareHlc(next.hlc, previous)).toBe(1);
          previous = next.hlc;
          state = next.state;
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe("HLC merge and drift", () => {
  it("moves the clock past a remote HLC that is ahead", () => {
    const remote = formatHlc(NOW + 500, 7, "dev-b");
    const merged = mergeHlc({ wallMs: NOW, counter: 3 }, remote, NOW, DEV);
    expect(merged.state).toEqual({ wallMs: NOW + 500, counter: 8 });
    expect(compareHlc(merged.hlc, remote)).toBe(1);
    const nextTick = tickHlc(merged.state, NOW, DEV);
    expect(compareHlc(nextTick.hlc, merged.hlc)).toBe(1);
  });

  it("takes the max counter + 1 when local and remote share the wall", () => {
    const remote = formatHlc(NOW, 5, "dev-b");
    const merged = mergeHlc({ wallMs: NOW, counter: 9 }, remote, NOW, DEV);
    expect(merged.state).toEqual({ wallMs: NOW, counter: 10 });
    const mergedLocalAhead = mergeHlc({ wallMs: NOW, counter: 9 }, formatHlc(NOW, 2, "dev-b"), NOW, DEV);
    expect(mergedLocalAhead.state).toEqual({ wallMs: NOW, counter: 10 });
  });

  it("resets the counter when local time is ahead of both clocks", () => {
    const merged = mergeHlc({ wallMs: NOW, counter: 4 }, formatHlc(NOW - 10, 2, "dev-b"), NOW + 100, DEV);
    expect(merged.state).toEqual({ wallMs: NOW + 100, counter: 0 });
  });

  it("rejects remote timestamps more than +24h ahead without mutating state", () => {
    const remoteTooFar = formatHlc(NOW + MAX_FUTURE_DRIFT_MS + 1, 0, "dev-b");
    const merges = () => mergeHlc({ wallMs: NOW, counter: 4 }, remoteTooFar, NOW, DEV);
    expect(merges).toThrow(HlcDriftError);
    try {
      merges();
    } catch (error) {
      expect(error).toBeInstanceOf(HlcDriftError);
      expect((error as HlcDriftError).driftMs).toBe(MAX_FUTURE_DRIFT_MS + 1);
    }
    // Exactly +24h is accepted.
    const atLimit = mergeHlc({ wallMs: NOW, counter: 0 }, formatHlc(NOW + MAX_FUTURE_DRIFT_MS, 0, "dev-b"), NOW, DEV);
    expect(atLimit.state.wallMs).toBe(NOW + MAX_FUTURE_DRIFT_MS);

    const clock = new HlcClock({ deviceId: DEV, now: () => NOW });
    clock.tick();
    const before = clock.getState();
    expect(() => clock.merge(remoteTooFar)).toThrow(HlcDriftError);
    expect(clock.getState()).toEqual(before);
    expect(() => clock.tick()).not.toThrow();
  });

  it("merge output always dominates both clocks (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 0xffff }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 0xffff }),
        fc.integer({ min: 0, max: 0xfff0 }),
        (localWall, localCounter, remoteWall, remoteCounter, clockOffset) => {
          const remote = formatHlc(remoteWall, remoteCounter, "dev-b");
          const now = localWall + clockOffset;
          const merged = mergeHlc({ wallMs: localWall, counter: localCounter }, remote, now, DEV);
          const localRef = formatHlc(localWall, localCounter, "dev-a");
          expect(compareHlc(merged.hlc, remote)).toBe(1);
          expect(compareHlc(merged.hlc, localRef)).toBe(1);
          expect(merged.state.wallMs).toBeGreaterThanOrEqual(Math.max(localWall, remoteWall, now));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("HlcClock and maxHlc", () => {
  it("ticks and merges through a stateful clock", () => {
    let now = NOW;
    const clock = new HlcClock({ deviceId: DEV, now: () => now });
    const first = clock.tick();
    const second = clock.tick();
    expect(compareHlc(second, first)).toBe(1);
    const merged = clock.merge(formatHlc(NOW + 2000, 1, "dev-b"));
    expect(compareHlc(merged, second)).toBe(1);
    now = NOW + 5000;
    const third = clock.tick();
    expect(parseHlc(third).wallMs).toBe(NOW + 5000);
  });

  it("finds the maximum and rejects invalid input", () => {
    const a = formatHlc(NOW, 0, "a");
    const b = formatHlc(NOW, 1, "a");
    const c = formatHlc(NOW - 1, 9, "z");
    expect(maxHlc([a, b, c])).toBe(b);
    expect(maxHlc([])).toBeNull();
    expect(() => maxHlc(["bogus"])).toThrow(HlcError);
  });
});
