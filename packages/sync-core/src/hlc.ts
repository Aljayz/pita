/**
 * Hybrid Logical Clock (HLC) for Project Pita.
 *
 * Wire format (fixed width, lexicographically sortable):
 *   <15-digit zero-padded wall_ms>-<4-digit lowercase hex counter>-<device_id>
 * Example: 001766148000000-000a-0193c9f2a1b4
 */

export const HLC_WALL_DIGITS = 15;
export const HLC_COUNTER_MAX = 0xffff;
export const MAX_FUTURE_DRIFT_MS = 24 * 60 * 60 * 1000;
export const MAX_WALL_MS = 10 ** HLC_WALL_DIGITS - 1;

const HLC_RE = /^(\d{15})-([0-9a-f]{4})-([0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?)$/;
const DEVICE_ID_RE = /^[0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?$/;

export interface ParsedHlc {
  wallMs: number;
  counter: number;
  deviceId: string;
}

export interface HlcState {
  /** Last physical/logical wall component in Unix epoch milliseconds. */
  wallMs: number;
  /** Logical counter for the current wall millisecond (0..65535). */
  counter: number;
}

export class HlcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HlcError";
  }
}

/** Thrown when a remote HLC drifts more than the allowed amount ahead of local UTC. */
export class HlcDriftError extends HlcError {
  readonly remoteWallMs: number;
  readonly localWallMs: number;
  readonly driftMs: number;

  constructor(remoteWallMs: number, localWallMs: number, driftMs: number, maxDriftMs: number) {
    super(
      `Remote HLC is ${driftMs} ms ahead of local clock (max allowed ${maxDriftMs} ms). Check the sending device clock.`,
    );
    this.name = "HlcDriftError";
    this.remoteWallMs = remoteWallMs;
    this.localWallMs = localWallMs;
    this.driftMs = driftMs;
  }
}

export function isValidDeviceId(deviceId: string): boolean {
  return DEVICE_ID_RE.test(deviceId);
}

function assertValidDeviceId(deviceId: string): void {
  if (!isValidDeviceId(deviceId)) {
    throw new HlcError(
      `Invalid device id ${JSON.stringify(deviceId)}: use 1-64 lowercase alphanumeric or dash characters`,
    );
  }
}

function assertWallMs(wallMs: number): void {
  if (!Number.isSafeInteger(wallMs) || wallMs < 0 || wallMs > MAX_WALL_MS) {
    throw new HlcError(`HLC wall_ms out of range: ${String(wallMs)}`);
  }
}

export function formatHlc(wallMs: number, counter: number, deviceId: string): string {
  assertWallMs(wallMs);
  if (!Number.isSafeInteger(counter) || counter < 0 || counter > HLC_COUNTER_MAX) {
    throw new HlcError(`HLC counter out of range: ${String(counter)}`);
  }
  assertValidDeviceId(deviceId);
  return `${String(wallMs).padStart(HLC_WALL_DIGITS, "0")}-${counter.toString(16).padStart(4, "0")}-${deviceId}`;
}

export function parseHlc(value: string): ParsedHlc {
  const match = HLC_RE.exec(value);
  if (!match) {
    throw new HlcError(`Malformed HLC: ${JSON.stringify(value)}`);
  }
  return {
    wallMs: Number.parseInt(match[1]!, 10),
    counter: Number.parseInt(match[2]!, 16),
    deviceId: match[3]!,
  };
}

export function isParsedHlcValid(value: string): boolean {
  return HLC_RE.test(value);
}

/** Deterministic total order: wall_ms, then counter, then device_id. */
export function compareHlc(a: string, b: string): number {
  if (a === b) return 0;
  const left = parseHlc(a);
  const right = parseHlc(b);
  if (left.wallMs !== right.wallMs) return left.wallMs < right.wallMs ? -1 : 1;
  if (left.counter !== right.counter) return left.counter < right.counter ? -1 : 1;
  if (left.deviceId !== right.deviceId) return left.deviceId < right.deviceId ? -1 : 1;
  return 0;
}

function bumpWithOverflow(wallMs: number, counter: number): HlcState {
  if (counter > HLC_COUNTER_MAX) {
    assertWallMs(wallMs + 1);
    return { wallMs: wallMs + 1, counter: 0 };
  }
  return { wallMs, counter };
}

/**
 * Advance the clock for a local write.
 * If `nowMs > last.wallMs`, take `nowMs` and reset the counter; otherwise
 * increment the counter (carrying into wall_ms on 16-bit overflow).
 */
export function tickHlc(
  state: HlcState,
  nowMs: number,
  deviceId: string,
): { hlc: string; state: HlcState } {
  assertWallMs(nowMs);
  assertWallMs(state.wallMs);
  assertValidDeviceId(deviceId);

  const next: HlcState =
    nowMs > state.wallMs
      ? { wallMs: nowMs, counter: 0 }
      : bumpWithOverflow(state.wallMs, state.counter + 1);
  return { hlc: formatHlc(next.wallMs, next.counter, deviceId), state: next };
}

/**
 * Merge a remote HLC into the local clock.
 *
 * Rejects remote timestamps more than `maxDriftMs` (default +24h) ahead of
 * local UTC with HlcDriftError. Pure: state is never mutated on rejection.
 */
export function mergeHlc(
  state: HlcState,
  remote: string,
  nowMs: number,
  deviceId: string,
  maxDriftMs: number = MAX_FUTURE_DRIFT_MS,
): { hlc: string; state: HlcState } {
  assertWallMs(nowMs);
  assertWallMs(state.wallMs);
  assertValidDeviceId(deviceId);

  const parsed = parseHlc(remote);
  const driftMs = parsed.wallMs - nowMs;
  if (driftMs > maxDriftMs) {
    throw new HlcDriftError(parsed.wallMs, nowMs, driftMs, maxDriftMs);
  }

  const newWall = Math.max(nowMs, state.wallMs, parsed.wallMs);
  let next: HlcState;
  if (newWall > state.wallMs && newWall > parsed.wallMs) {
    next = { wallMs: newWall, counter: 0 };
  } else if (newWall === state.wallMs && newWall === parsed.wallMs) {
    next = bumpWithOverflow(newWall, Math.max(state.counter, parsed.counter) + 1);
  } else if (newWall === state.wallMs) {
    next = bumpWithOverflow(newWall, state.counter + 1);
  } else {
    next = bumpWithOverflow(newWall, parsed.counter + 1);
  }

  return { hlc: formatHlc(next.wallMs, next.counter, deviceId), state: next };
}

/** Maximum HLC among strings (returns null for an empty list). */
export function maxHlc(values: readonly string[]): string | null {
  let best: string | null = null;
  for (const value of values) {
    parseHlc(value);
    if (best === null || compareHlc(value, best) > 0) best = value;
  }
  return best;
}

/**
 * Stateful HLC clock bound to one device id. Not thread-safe: one clock per
 * device/database writer.
 */
export class HlcClock {
  readonly deviceId: string;
  private readonly now: () => number;
  private readonly maxDriftMs: number;
  private state: HlcState = { wallMs: 0, counter: 0 };

  constructor(options: {
    deviceId: string;
    now?: () => number;
    maxDriftMs?: number;
    initial?: HlcState;
  }) {
    assertValidDeviceId(options.deviceId);
    this.deviceId = options.deviceId;
    this.now = options.now ?? (() => Date.now());
    this.maxDriftMs = options.maxDriftMs ?? MAX_FUTURE_DRIFT_MS;
    if (options.initial) {
      assertWallMs(options.initial.wallMs);
      if (
        !Number.isSafeInteger(options.initial.counter) ||
        options.initial.counter < 0 ||
        options.initial.counter > HLC_COUNTER_MAX
      ) {
        throw new HlcError("Invalid initial HLC counter");
      }
      this.state = { ...options.initial };
    }
  }

  /** Current clock state (copy). */
  getState(): HlcState {
    return { ...this.state };
  }

  /** Generate the next HLC for a local write. */
  tick(): string {
    const result = tickHlc(this.state, this.now(), this.deviceId);
    this.state = result.state;
    return result.hlc;
  }

  /**
   * Merge a remote HLC after receiving/applying a batch.
   * Throws HlcDriftError without mutating state when the remote is too far ahead.
   */
  merge(remote: string): string {
    const result = mergeHlc(this.state, remote, this.now(), this.deviceId, this.maxDriftMs);
    this.state = result.state;
    return result.hlc;
  }
}
