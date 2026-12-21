import type { BudgetPeriodType } from "./types";

export type { BudgetPeriodType };

export interface BudgetPeriodWindow {
  startMs: number;
  endMs: number;
  previousStartMs: number;
  previousEndMs: number;
  label: string;
}

const dayFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function localMidnight(year: number, monthIndex: number, day: number): number {
  return new Date(year, monthIndex, day, 0, 0, 0, 0).getTime();
}

function clampedMonthStart(year: number, monthIndex: number, startDay: number): number {
  return localMidnight(year, monthIndex, Math.min(startDay, daysInMonth(year, monthIndex)));
}

function shiftMonth(year: number, monthIndex: number, delta: number): { year: number; monthIndex: number } {
  const total = year * 12 + monthIndex + delta;
  return { year: Math.floor(total / 12), monthIndex: ((total % 12) + 12) % 12 };
}

function dateParts(ms: number): { year: number; monthIndex: number; day: number } {
  const date = new Date(ms);
  return { year: date.getFullYear(), monthIndex: date.getMonth(), day: date.getDate() };
}

function formatWindowLabel(prefix: string, startMs: number): string {
  const label = dayFormatter.format(new Date(startMs));
  return prefix ? `${prefix} · ${label}` : label;
}

/**
 * Current and previous period windows for a budget, using local calendar dates.
 * startDay means: day of month (monthly/quarterly/annual/custom), weekday
 * 1-7 (weekly, 1 = Monday), or cycle day 1-14 (biweekly).
 */
export function budgetPeriodWindow(
  periodType: BudgetPeriodType,
  startDay: number,
  nowMs: number = Date.now(),
): BudgetPeriodWindow {
  const { year, monthIndex, day } = dateParts(nowMs);
  const safeStartDay = Number.isFinite(startDay) ? Math.max(1, Math.trunc(startDay)) : 1;

  if (periodType === "weekly") {
    const weekday = safeStartDay <= 7 ? safeStartDay : 1;
    const isoDay = new Date(year, monthIndex, day).getDay() || 7;
    const offset = (isoDay - weekday + 7) % 7;
    const start = localMidnight(year, monthIndex, day - offset);
    const previousStart = localMidnight(year, monthIndex, day - offset - 7);
    return {
      startMs: start,
      endMs: localMidnight(year, monthIndex, day - offset + 7),
      previousStartMs: previousStart,
      previousEndMs: start,
      label: formatWindowLabel("Week of", start),
    };
  }

  if (periodType === "biweekly") {
    const cycleDay = safeStartDay <= 14 ? safeStartDay : 1;
    const dayIndex = Math.floor(Date.UTC(year, monthIndex, day) / 86_400_000);
    const offsetInCycle = ((dayIndex - (cycleDay - 1)) % 14 + 14) % 14;
    const start = localMidnight(year, monthIndex, day - offsetInCycle);
    const previousStart = localMidnight(year, monthIndex, day - offsetInCycle - 14);
    return {
      startMs: start,
      endMs: localMidnight(year, monthIndex, day - offsetInCycle + 14),
      previousStartMs: previousStart,
      previousEndMs: start,
      label: formatWindowLabel("Cycle", start),
    };
  }

  if (periodType === "quarterly") {
    let quarterStartMonth = Math.floor(monthIndex / 3) * 3;
    let start = clampedMonthStart(year, quarterStartMonth, safeStartDay);
    if (nowMs < start) {
      quarterStartMonth -= 3;
      start = clampedMonthStart(year, quarterStartMonth, safeStartDay);
    }
    const endMonth = shiftMonth(year, quarterStartMonth, 3);
    const previousMonth = shiftMonth(year, quarterStartMonth, -3);
    const end = clampedMonthStart(endMonth.year, endMonth.monthIndex, safeStartDay);
    const previousStart = clampedMonthStart(previousMonth.year, previousMonth.monthIndex, safeStartDay);
    const normalizedStart = shiftMonth(year, quarterStartMonth, 0);
    const quarter = Math.floor(normalizedStart.monthIndex / 3) + 1;
    const normalizedYear = normalizedStart.year;
    return {
      startMs: start,
      endMs: end,
      previousStartMs: previousStart,
      previousEndMs: start,
      label: `Q${quarter} ${normalizedYear}`,
    };
  }

  if (periodType === "annual") {
    let startYear = year;
    let start = clampedMonthStart(startYear, 0, safeStartDay);
    if (nowMs < start) {
      startYear -= 1;
      start = clampedMonthStart(startYear, 0, safeStartDay);
    }
    const end = clampedMonthStart(startYear + 1, 0, safeStartDay);
    const previousStart = clampedMonthStart(startYear - 1, 0, safeStartDay);
    return {
      startMs: start,
      endMs: end,
      previousStartMs: previousStart,
      previousEndMs: start,
      label: String(startYear),
    };
  }

  // Monthly and custom periods both use a month-length cycle with a start day.
  let startMonth = monthIndex;
  let startYear = year;
  let start = clampedMonthStart(startYear, startMonth, safeStartDay);
  if (nowMs < start) {
    const previous = shiftMonth(startYear, startMonth, -1);
    startYear = previous.year;
    startMonth = previous.monthIndex;
    start = clampedMonthStart(startYear, startMonth, safeStartDay);
  }
  const next = shiftMonth(startYear, startMonth, 1);
  const previous = shiftMonth(startYear, startMonth, -1);
  return {
    startMs: start,
    endMs: clampedMonthStart(next.year, next.monthIndex, safeStartDay),
    previousStartMs: clampedMonthStart(previous.year, previous.monthIndex, safeStartDay),
    previousEndMs: start,
    label: formatWindowLabel(periodType === "custom" ? "Custom" : "", start),
  };
}

export function budgetPeriodTitle(periodType: BudgetPeriodType): string {
  switch (periodType) {
    case "weekly":
      return "Weekly";
    case "biweekly":
      return "Biweekly";
    case "quarterly":
      return "Quarterly";
    case "annual":
      return "Annual";
    case "custom":
      return "Custom";
    default:
      return "Monthly";
  }
}
