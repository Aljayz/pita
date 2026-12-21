import { daysBetweenYmd } from "@pita/shared-schema/finance";

/** Budgets and Bills stay separate views inside the Plan tab. */
export type PlanSegment = "budgets" | "bills";

export const PLAN_SEGMENTS: readonly PlanSegment[] = ["budgets", "bills"];

export function normalizePlanSegment(value: unknown): PlanSegment {
  return value === "bills" ? "bills" : "budgets";
}

/** Bills due today or within this many days (or overdue) count as "due soon". */
export const BILL_DUE_SOON_DAYS = 3;

export interface PlanBillInput {
  nextDueYmd: string;
  isPaused: number;
}

export function isBillDueSoonOrOverdue(
  bill: PlanBillInput,
  todayYmd: string,
  withinDays: number = BILL_DUE_SOON_DAYS,
): boolean {
  if (bill.isPaused === 1) return false;
  return daysBetweenYmd(todayYmd, bill.nextDueYmd) <= withinDays;
}

export function hasDueSoonOrOverdueBill(
  bills: readonly PlanBillInput[],
  todayYmd: string,
  withinDays: number = BILL_DUE_SOON_DAYS,
): boolean {
  return bills.some((bill) => isBillDueSoonOrOverdue(bill, todayYmd, withinDays));
}
