import { describe, expect, it } from "vitest";
import { budgetPeriodWindow } from "../src/domain/budget-periods";

function localYmd(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

describe("budgetPeriodWindow", () => {
  it("uses a monthly start day and keeps the previous window adjacent", () => {
    const now = new Date(2026, 11, 21, 12).getTime();
    const window = budgetPeriodWindow("monthly", 15, now);
    expect(localYmd(window.startMs)).toBe("2026-12-15");
    expect(localYmd(window.endMs)).toBe("2027-01-15");
    expect(localYmd(window.previousStartMs)).toBe("2026-11-15");
    expect(localYmd(window.previousEndMs)).toBe("2026-12-15");
  });

  it("handles a start day that falls before the current date", () => {
    const now = new Date(2026, 11, 21, 12).getTime();
    const window = budgetPeriodWindow("monthly", 5, now);
    expect(localYmd(window.startMs)).toBe("2026-12-05");
    expect(localYmd(window.endMs)).toBe("2027-01-05");
  });

  it("aligns weekly periods to the selected weekday", () => {
    const now = new Date(2026, 11, 21, 12).getTime(); // Monday
    const window = budgetPeriodWindow("weekly", 1, now);
    expect(localYmd(window.startMs)).toBe("2026-12-21");
    expect(localYmd(window.endMs)).toBe("2026-12-28");
    expect(localYmd(window.previousStartMs)).toBe("2026-12-14");
    expect(localYmd(window.previousEndMs)).toBe("2026-12-21");
  });

  it("builds 14-day biweekly cycles and quarterly and annual windows", () => {
    const now = new Date(2026, 11, 21, 12).getTime();
    const biweekly = budgetPeriodWindow("biweekly", 1, now);
    expect(Math.round((biweekly.endMs - biweekly.startMs) / 86_400_000)).toBe(14);
    expect(biweekly.previousEndMs).toBe(biweekly.startMs);

    const quarterly = budgetPeriodWindow("quarterly", 1, now);
    expect(localYmd(quarterly.startMs)).toBe("2026-10-01");
    expect(localYmd(quarterly.endMs)).toBe("2027-01-01");
    expect(quarterly.label).toBe("Q4 2026");

    const annual = budgetPeriodWindow("annual", 1, now);
    expect(localYmd(annual.startMs)).toBe("2026-01-01");
    expect(localYmd(annual.endMs)).toBe("2027-01-01");
    expect(annual.label).toBe("2026");
  });
});
