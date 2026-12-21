import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  CircleAlert,
  Pause,
  Play,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react";
import {
  addCadenceYmd,
  daysBetweenYmd,
  projectUpcomingBills,
  type ProjectedBillOccurrence,
} from "@pita/shared-schema/finance";
import { formatMinor } from "@pita/shared-schema/currency";
import { plainError } from "@pita/ui-tokens";
import {
  deleteRecurringBill,
  listBillPaymentTransactions,
  listRecurringBills,
  markBillPaid,
  setRecurringBillPaused,
  type AccountView,
  type BillPaymentTransactionView,
  type CategoryView,
  type RecurringBillView,
} from "../api";
import { BillEditor } from "../components/bill-editor";
import { Button, EmptyState, ErrorBanner, Pill } from "../components/primitives";
import {
  dateInputFromMs,
  formatDueLabel,
  formatYmdLabel,
  msFromDateInput,
  todayYmd,
} from "../format";

interface DuplicateGroup {
  billId: string;
  billName: string;
  periodDueYmd: string;
  transactions: BillPaymentTransactionView[];
}

function cadenceText(bill: RecurringBillView): string {
  const unit =
    bill.cadenceInterval === 1
      ? bill.cadenceUnit
      : `${bill.cadenceUnit === "day" ? "days" : `${bill.cadenceUnit}s`}`;
  return bill.cadenceInterval === 1
    ? `Every ${unit}`
    : `Every ${bill.cadenceInterval} ${unit}`;
}

function nextDueText(bill: RecurringBillView, today: string): string {
  const days = daysBetweenYmd(today, bill.nextDueYmd);
  if (days < 0) {
    return `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"} overdue`;
  }
  return formatDueLabel(days);
}

function billCycleDueForDate(bill: RecurringBillView, ymd: string): string {
  let due = bill.anchorDateYmd;
  if (ymd <= due) return due;
  let guard = 0;
  while (guard < 20_000) {
    const next = addCadenceYmd(due, bill.cadenceUnit, bill.cadenceInterval);
    if (next > ymd) return due;
    due = next;
    guard += 1;
  }
  return due;
}

export function BillsView({
  accounts,
  categories,
  notify,
  syncRevision = 0,
  onDataChanged,
}: {
  accounts: AccountView[];
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  syncRevision?: number;
  onDataChanged: () => void;
}) {
  const [bills, setBills] = useState<RecurringBillView[]>([]);
  const [payments, setPayments] = useState<BillPaymentTransactionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const today = todayYmd();

  const load = useCallback(async () => {
    setError(null);
    try {
      const [nextBills, nextPayments] = await Promise.all([
        listRecurringBills(),
        listBillPaymentTransactions(),
      ]);
      setBills(nextBills);
      setPayments(nextPayments);
    } catch (loadError) {
      setError(plainError(loadError, "Could not load recurring bills. Try again."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, syncRevision]);

  const duplicates = useMemo<DuplicateGroup[]>(() => {
    const billById = new Map(bills.map((bill) => [bill.id, bill] as const));
    const groups = new Map<string, DuplicateGroup>();
    for (const payment of payments) {
      const bill = billById.get(payment.recurringBillId);
      if (!bill) continue;
      const periodDueYmd = billCycleDueForDate(bill, dateInputFromMs(payment.occurredAt));
      const key = `${bill.id}|${periodDueYmd}`;
      const existing = groups.get(key);
      if (existing) {
        existing.transactions.push(payment);
      } else {
        groups.set(key, {
          billId: bill.id,
          billName: bill.name,
          periodDueYmd,
          transactions: [payment],
        });
      }
    }
    return [...groups.values()].filter((group) => group.transactions.length >= 2);
  }, [bills, payments]);

  const upcoming = useMemo<ProjectedBillOccurrence[]>(() => {
    try {
      return projectUpcomingBills(
        bills.map((bill) => ({
          id: bill.id,
          name: bill.name,
          amountMinor: bill.amountMinor,
          currencyCode: bill.currencyCode,
          cadenceUnit: bill.cadenceUnit,
          cadenceInterval: bill.cadenceInterval,
          nextDueYmd: bill.nextDueYmd,
          isPaused: bill.isPaused,
          accountId: bill.accountId,
          categoryId: bill.categoryId,
          merchant: bill.merchant,
        })),
        today,
        90,
      );
    } catch {
      return [];
    }
  }, [bills, today]);

  const handleMarkPaid = async (bill: RecurringBillView) => {
    if (busyId) return;
    if (
      !window.confirm(
        `Mark "${bill.name}" paid? This adds an expense for ${formatMinor(bill.amountMinor, bill.currencyCode)}, marks ${bill.nextDueYmd} as paid, and moves the next due date forward.`,
      )
    ) {
      return;
    }
    setBusyId(bill.id);
    setError(null);
    try {
      const occurredAt = msFromDateInput(bill.nextDueYmd) ?? Date.now();
      const result = await markBillPaid(bill.id, Date.now(), occurredAt);
      notify("ok", `Bill marked paid. Next due ${result.nextDueYmd}.`);
      await load();
      onDataChanged();
    } catch (payError) {
      setError(plainError(payError, "Could not mark the bill paid. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePause = async (bill: RecurringBillView) => {
    if (busyId) return;
    setBusyId(bill.id);
    setError(null);
    try {
      await setRecurringBillPaused(bill.id, bill.isPaused !== 1);
      await load();
      onDataChanged();
    } catch (pauseError) {
      setError(plainError(pauseError, "Could not update the bill. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (bill: RecurringBillView) => {
    if (busyId) return;
    if (
      !window.confirm(
        `Delete "${bill.name}"? Its bill history rows will also be removed. The change syncs to your other devices.`,
      )
    ) {
      return;
    }
    setBusyId(bill.id);
    setError(null);
    try {
      await deleteRecurringBill(bill.id);
      notify("ok", "Recurring bill deleted.");
      await load();
      onDataChanged();
    } catch (deleteError) {
      setError(plainError(deleteError, "Could not delete the bill. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-1">
        <p className="max-w-2xl text-xs leading-5 text-muted">
          Track recurring bills, pause them, or mark the next due date paid. Marking a bill paid
          adds an expense and moves the next due date forward.
        </p>
        <Button variant="primary" onClick={() => setEditorOpen(true)}>
          <Plus size={14} />
          New bill
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {duplicates.length > 0 ? (
          <div className="mb-4 flex flex-col gap-2 rounded-xl border border-warning/25 bg-warning-soft p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-warning">
              <CircleAlert size={15} />
              Duplicate bill payment detected
            </div>
            {duplicates.map((duplicate) => (
              <div key={`${duplicate.billId}-${duplicate.periodDueYmd}`} className="flex items-center gap-2 text-xs text-warning">
                <span>
                  {duplicate.billName} · period due {duplicate.periodDueYmd}:{" "}
                  {duplicate.transactions.length} active transactions match this bill and period.
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {loading && bills.length === 0 ? (
          <div className="h-60 animate-pulse rounded-xl border border-line bg-surface" />
        ) : bills.length === 0 ? (
          <EmptyState
            icon={<Repeat size={22} />}
            title="No recurring bills yet"
            body="Add rent, utilities, subscriptions, or any bill that repeats on a schedule."
            action={
              <Button variant="primary" onClick={() => setEditorOpen(true)}>
                <Plus size={14} />
                Add bill
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            {bills.map((bill) => {
              const paused = bill.isPaused === 1;
              const canPay = !paused && Boolean(bill.accountId) && Boolean(bill.categoryId);
              const days = daysBetweenYmd(today, bill.nextDueYmd);
              const busy = busyId === bill.id;
              return (
                <section key={bill.id} className="rounded-xl border border-line bg-surface p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-base font-semibold tracking-tight text-ink">
                          {bill.name}
                        </h2>
                        {paused ? <Pill tone="neutral">Paused</Pill> : null}
                      </div>
                      <p className="mt-1 truncate text-xs text-muted">
                        {cadenceText(bill)}
                        {bill.accountName ? ` · ${bill.accountName}` : " · No account"}
                        {bill.categoryName ? ` · ${bill.categoryName}` : " · No category"}
                      </p>
                    </div>
                    <span className="amount-value text-base font-semibold text-ink">
                      {formatMinor(bill.amountMinor, bill.currencyCode)}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-muted/60 px-3 py-2">
                    <CalendarClock
                      size={14}
                      className={paused ? "text-muted" : "text-accent"}
                    />
                    <span className={`text-xs font-semibold ${paused ? "text-muted" : "text-ink"}`}>
                      {paused ? "Paused · no upcoming due date" : `Next due ${bill.nextDueYmd}`}
                    </span>
                    {!paused ? (
                      <span
                        className={`text-xs ${
                          days <= 3 ? "font-semibold text-warning" : "text-muted"
                        }`}
                      >
                        {nextDueText(bill, today)}
                      </span>
                    ) : null}
                  </div>

                  {bill.notes ? (
                    <p className="mt-2 text-xs leading-4 text-muted">{bill.notes}</p>
                  ) : null}

                  {!canPay ? (
                    <p className="mt-2 text-[11px] leading-4 text-warning">
                      {paused
                        ? "Resume this bill before marking it paid."
                        : "Choose an account and category when adding the bill to mark it paid."}
                    </p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busy}
                      disabled={!canPay || busy}
                      onClick={() => void handleMarkPaid(bill)}
                    >
                      Mark paid
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void handleTogglePause(bill)}
                    >
                      {paused ? <Play size={13} /> : <Pause size={13} />}
                      {paused ? "Resume" : "Pause"}
                    </Button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(bill)}
                      disabled={busy}
                      aria-label={`Delete ${bill.name}`}
                      title="Delete bill"
                      className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-negative-soft hover:text-negative disabled:opacity-50"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </section>
              );
            })}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock size={16} className="text-muted" />
            <h2 className="text-base font-semibold tracking-tight text-ink">
              Upcoming · next 90 days
            </h2>
          </div>
          <p className="text-xs text-muted">
            {upcoming.length} projected {upcoming.length === 1 ? "occurrence" : "occurrences"} from
            active bills. Paused bills are excluded.
          </p>
          {upcoming.length === 0 ? (
            <div className="rounded-xl border border-line bg-surface px-4 py-5 text-center text-sm text-muted">
              No bill occurrences are due in the next 90 days.
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              <ul className="divide-y divide-line">
                {upcoming.map((occurrence) => (
                  <li
                    key={`${occurrence.billId}-${occurrence.dueYmd}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-ink">
                        {occurrence.name}
                      </div>
                      <div className="truncate text-[11px] text-muted">
                        {formatYmdLabel(occurrence.dueYmd)} · {formatDueLabel(occurrence.daysUntil)}
                      </div>
                    </div>
                    <span
                      className={`amount-value shrink-0 text-sm font-semibold ${
                        occurrence.isDueSoon ? "text-warning" : "text-ink"
                      }`}
                    >
                      {formatMinor(occurrence.amountMinor, occurrence.currencyCode)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      <BillEditor
        open={editorOpen}
        accounts={accounts}
        categories={categories}
        onClose={() => setEditorOpen(false)}
        onSaved={(message) => {
          setEditorOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
    </div>
  );
}
