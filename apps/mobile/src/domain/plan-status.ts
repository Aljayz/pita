import { listRecurringBills } from "./bills";
import { hasDueSoonOrOverdueBill } from "./plan";
import { localYmd } from "./queries";

/** True when any active bill is overdue or due within a few days. */
export function hasDueSoonOrOverdueBills(todayYmd: string = localYmd()): boolean {
  try {
    return hasDueSoonOrOverdueBill(listRecurringBills(), todayYmd);
  } catch {
    return false;
  }
}
