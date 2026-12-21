import { describe, expect, it } from "vitest";
import {
  BILL_DUE_SOON_DAYS,
  hasDueSoonOrOverdueBill,
  isBillDueSoonOrOverdue,
  normalizePlanSegment,
} from "../src/domain/plan";

describe("plan segment policy", () => {
  it("defaults to Budgets and keeps only valid stored segments", () => {
    expect(normalizePlanSegment("budgets")).toBe("budgets");
    expect(normalizePlanSegment("bills")).toBe("bills");
    expect(normalizePlanSegment(undefined)).toBe("budgets");
    expect(normalizePlanSegment("")).toBe("budgets");
    expect(normalizePlanSegment("accounts")).toBe("budgets");
  });
});

describe("plan bill due indicator", () => {
  const today = "2026-12-21";

  it("marks bills due today, soon, or overdue as due", () => {
    expect(BILL_DUE_SOON_DAYS).toBe(3);
    expect(isBillDueSoonOrOverdue({ nextDueYmd: "2026-12-21", isPaused: 0 }, today)).toBe(true);
    expect(isBillDueSoonOrOverdue({ nextDueYmd: "2026-12-24", isPaused: 0 }, today)).toBe(true);
    expect(isBillDueSoonOrOverdue({ nextDueYmd: "2026-12-18", isPaused: 0 }, today)).toBe(true);
    expect(isBillDueSoonOrOverdue({ nextDueYmd: "2026-12-25", isPaused: 0 }, today)).toBe(false);
  });

  it("ignores paused bills", () => {
    expect(isBillDueSoonOrOverdue({ nextDueYmd: "2026-12-18", isPaused: 1 }, today)).toBe(false);
  });

  it("reports whether any bill in the list needs attention", () => {
    expect(hasDueSoonOrOverdueBill([], today)).toBe(false);
    expect(
      hasDueSoonOrOverdueBill(
        [
          { nextDueYmd: "2027-01-15", isPaused: 0 },
          { nextDueYmd: "2026-12-19", isPaused: 1 },
        ],
        today,
      ),
    ).toBe(false);
    expect(
      hasDueSoonOrOverdueBill(
        [
          { nextDueYmd: "2027-01-15", isPaused: 0 },
          { nextDueYmd: "2026-12-23", isPaused: 0 },
        ],
        today,
      ),
    ).toBe(true);
  });
});
