import { useCallback, useEffect, useMemo, useState } from "react";
import { PiggyBank, Plus, RotateCcw, Trash2 } from "lucide-react";
import { computeBudgetEnvelope, type BudgetEnvelopeSummary } from "@pita/shared-schema/finance";
import {
  deleteBudget,
  listBudgets,
  type BudgetAllocationView,
  type BudgetView,
  type CategoryView,
} from "../api";
import { BudgetEditor } from "../components/budget-editor";
import { plainError } from "@pita/ui-tokens";
import { useTheme } from "../theme";
import { Button, EmptyState, ErrorBanner, Pill } from "../components/primitives";
import {
  budgetPeriodTitle,
  budgetPeriodWindow,
  convertCurrencyAmountsTo,
  formatMinor,
} from "../format";

const STATUS_TONE = {
  healthy: "positive",
  warning: "warning",
  over: "negative",
} as const;

const STATUS_LABEL = {
  healthy: "On track",
  warning: "Near limit",
  over: "Over budget",
} as const;

function EnvelopeRow({
  allocation,
  budget,
  periodLabel,
}: {
  allocation: BudgetAllocationView;
  budget: BudgetView;
  periodLabel: string;
}) {
  const { palette } = useTheme();
  const convertedSpent = convertCurrencyAmountsTo(
    allocation.spentByCurrency,
    budget.currencyCode,
  );
  const convertedPrevious = convertCurrencyAmountsTo(
    allocation.previousSpentByCurrency,
    budget.currencyCode,
  );
  const rolloverEnabled = budget.rolloverEnabled === 1;
  const previousRollover = rolloverEnabled
    ? Math.max(allocation.limitMinor - convertedPrevious.totalMinor, 0)
    : 0;
  const summary: BudgetEnvelopeSummary = computeBudgetEnvelope({
    limitMinor: allocation.limitMinor,
    spentMinor: convertedSpent.totalMinor,
    rolloverEnabled,
    previousRolloverMinor: previousRollover,
    alertThresholdPct: allocation.alertThresholdPct,
  });
  const barWidth =
    summary.availableMinor > 0
      ? Math.min(Math.round((summary.spentMinor * 100) / summary.availableMinor), 100)
      : summary.spentMinor > 0
        ? 100
        : 0;
  const hasOtherCurrency = convertedSpent.missingCurrency || convertedPrevious.missingCurrency;
  const barColor = {
    healthy: palette.positive,
    warning: palette.warning,
    over: palette.negative,
  }[summary.status];

  return (
    <li className="flex flex-col gap-2 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium text-ink">
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: allocation.categoryColor }}
          />
          {allocation.categoryName}
        </span>
        <span className="flex items-center gap-2">
          <span className="amount-value text-sm font-semibold text-ink">
            {formatMinor(summary.spentMinor, budget.currencyCode)}
          </span>
          <span className="text-xs text-muted">
            of {formatMinor(summary.availableMinor, budget.currencyCode)}
          </span>
          <Pill tone={STATUS_TONE[summary.status]}>{STATUS_LABEL[summary.status]}</Pill>
        </span>
      </div>

      <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
        <div
          className="h-full rounded-full transition-[width] duration-500"
          style={{ width: `${barWidth}%`, backgroundColor: barColor }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
        <span>
          Limit <span className="amount-value text-ink">{formatMinor(allocation.limitMinor, budget.currencyCode)}</span>
        </span>
        {rolloverEnabled ? (
          <span>
            Rolled over{" "}
            <span className="amount-value text-ink">
              {formatMinor(summary.rolloverInMinor, budget.currencyCode)}
            </span>
          </span>
        ) : null}
        {summary.remainingMinor >= 0 ? (
          <span>
            Remaining{" "}
            <span className="amount-value text-positive">
              {formatMinor(summary.remainingMinor, budget.currencyCode)}
            </span>
          </span>
        ) : (
          <span>
            Over by{" "}
            <span className="amount-value font-semibold text-negative">
              {formatMinor(summary.overBudgetMinor, budget.currencyCode)}
            </span>
          </span>
        )}
        {rolloverEnabled ? (
          <span>
            Moves to next period{" "}
            <span className="amount-value text-ink">
              {formatMinor(summary.rolloverTargetMinor, budget.currencyCode)}
            </span>
          </span>
        ) : null}
        <span>Alert at {allocation.alertThresholdPct}%</span>
        {hasOtherCurrency ? (
          <span className="text-warning">Some spending uses a currency with no exchange rate</span>
        ) : null}
      </div>
      <div className="sr-only">
        {periodLabel} spending for {allocation.categoryName}
      </div>
    </li>
  );
}

export function BudgetsView({
  categories,
  notify,
  syncRevision = 0,
}: {
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  syncRevision?: number;
}) {
  const { palette } = useTheme();
  const windows = useMemo(
    () => ({
      monthly: budgetPeriodWindow("monthly"),
      quarterly: budgetPeriodWindow("quarterly"),
      annual: budgetPeriodWindow("annual"),
    }),
    [],
  );
  const [budgets, setBudgets] = useState<BudgetView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [monthlyRows, quarterlyRows, annualRows] = await Promise.all([
        listBudgets(
          windows.monthly.startMs,
          windows.monthly.endMs,
          windows.monthly.previousStartMs,
          windows.monthly.previousEndMs,
        ),
        listBudgets(
          windows.quarterly.startMs,
          windows.quarterly.endMs,
          windows.quarterly.previousStartMs,
          windows.quarterly.previousEndMs,
        ),
        listBudgets(
          windows.annual.startMs,
          windows.annual.endMs,
          windows.annual.previousStartMs,
          windows.annual.previousEndMs,
        ),
      ]);
      const byPeriod = new Map<string, Map<string, BudgetView>>([
        ["monthly", new Map(monthlyRows.map((budget) => [budget.id, budget]))],
        ["quarterly", new Map(quarterlyRows.map((budget) => [budget.id, budget]))],
        ["annual", new Map(annualRows.map((budget) => [budget.id, budget]))],
      ]);
      setBudgets(
        monthlyRows.map(
          (budget) => byPeriod.get(budget.periodType)?.get(budget.id) ?? budget,
        ),
      );
    } catch (loadError) {
      setError(plainError(loadError, "Could not load your budgets. Try again."));
    } finally {
      setLoading(false);
    }
  }, [windows]);

  useEffect(() => {
    void load();
  }, [load, syncRevision]);

  const summary = useMemo(() => {
    let envelopes = 0;
    let over = 0;
    let warning = 0;
    let rollover = 0;
    for (const budget of budgets) {
      if (budget.rolloverEnabled === 1) rollover += 1;
      for (const allocation of budget.allocations) {
        envelopes += 1;
        const spent = convertCurrencyAmountsTo(
          allocation.spentByCurrency,
          budget.currencyCode,
        ).totalMinor;
        const previous = convertCurrencyAmountsTo(
          allocation.previousSpentByCurrency,
          budget.currencyCode,
        ).totalMinor;
        const previousRollover =
          budget.rolloverEnabled === 1 ? Math.max(allocation.limitMinor - previous, 0) : 0;
        const envelope = computeBudgetEnvelope({
          limitMinor: allocation.limitMinor,
          spentMinor: spent,
          rolloverEnabled: budget.rolloverEnabled === 1,
          previousRolloverMinor: previousRollover,
          alertThresholdPct: allocation.alertThresholdPct,
        });
        if (envelope.status === "over") over += 1;
        else if (envelope.status === "warning") warning += 1;
      }
    }
    return { envelopes, over, warning, rollover };
  }, [budgets]);

  const handleDelete = async (budget: BudgetView) => {
    if (deletingId) return;
    if (
      !window.confirm(
        `Delete "${budget.name}"? This removes the budget and its ${budget.allocations.length} ${budget.allocations.length === 1 ? "category limit" : "category limits"} on all synced devices.`,
      )
    ) {
      return;
    }
    setDeletingId(budget.id);
    setError(null);
    try {
      await deleteBudget(budget.id);
      notify("ok", "Budget deleted. The change will sync to your other devices.");
      await load();
    } catch (deleteError) {
      notify(
        "error",
        plainError(deleteError, "Could not delete the budget. Try again."),
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Budgets</h1>
            <Pill tone="neutral">Monthly · Quarterly · Yearly</Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Set spending limits for your categories. Unused money can roll over to the next period.
          </p>
        </div>
        <Button variant="primary" onClick={() => setEditorOpen(true)}>
          <Plus size={14} />
          New budget
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        <div className="mb-4 grid grid-cols-4 divide-x divide-line rounded-xl border border-line bg-surface">
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Active budgets
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {budgets.length}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Category limits
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {summary.envelopes}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Near or over limit
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {summary.warning + summary.over}
            </div>
            <div className="mt-1 text-[11px] text-muted">
              {summary.over} over · {summary.warning} near
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Rollover on
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {summary.rollover}
            </div>
            <div className="mt-1 text-[11px] text-muted">carry unspent into the next period</div>
          </div>
        </div>

        {loading && budgets.length === 0 ? (
          <div className="h-60 animate-pulse rounded-xl border border-line bg-surface" />
        ) : budgets.length === 0 ? (
          <EmptyState
            icon={<PiggyBank size={22} />}
            title="No budgets yet"
            body="Create a monthly, quarterly or yearly budget, choose category limits, and track how much you have left. Unused money can roll over."
            action={
              <Button variant="primary" onClick={() => setEditorOpen(true)}>
                <Plus size={14} />
                New budget
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-4">
            {budgets.map((budget) => {
              const periodWindow = budgetPeriodWindow(budget.periodType);
              const periodUnit = periodWindow.unitLabel;
              let budgetSpent = 0;
              let budgetAvailable = 0;
              const rows = budget.allocations.map((allocation) => {
                const spent = convertCurrencyAmountsTo(
                  allocation.spentByCurrency,
                  budget.currencyCode,
                ).totalMinor;
                const previous = convertCurrencyAmountsTo(
                  allocation.previousSpentByCurrency,
                  budget.currencyCode,
                ).totalMinor;
                const previousRollover =
                  budget.rolloverEnabled === 1
                    ? Math.max(allocation.limitMinor - previous, 0)
                    : 0;
                const envelope = computeBudgetEnvelope({
                  limitMinor: allocation.limitMinor,
                  spentMinor: spent,
                  rolloverEnabled: budget.rolloverEnabled === 1,
                  previousRolloverMinor: previousRollover,
                  alertThresholdPct: allocation.alertThresholdPct,
                });
                budgetSpent += envelope.spentMinor;
                budgetAvailable += envelope.availableMinor;
                return envelope;
              });
              const totalLimit = budget.totalLimitMinor;
              const totalPct =
                totalLimit && totalLimit > 0
                  ? Math.min(Math.round((budgetSpent * 100) / totalLimit), 100)
                  : null;
              return (
                <section
                  key={budget.id}
                  className="overflow-hidden rounded-xl border border-line bg-surface"
                >
                  <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold tracking-tight text-ink">
                          {budget.name}
                        </h2>
                        <Pill tone="neutral" className="capitalize">
                          {budget.periodType} · starts on day {budget.startDay}
                        </Pill>
                        {budget.rolloverEnabled === 1 ? (
                          <Pill tone="accent">
                            <RotateCcw size={10} />
                            Rollover
                          </Pill>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] text-muted">
                        {budget.allocations.length}{" "}
                        {budget.allocations.length === 1 ? "category limit" : "category limits"} ·{" "}
                        {budget.currencyCode} · budget total{" "}
                        {formatMinor(budgetAvailable, budget.currencyCode)} this {periodUnit}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                          Spent this {periodUnit}
                        </div>
                        <div className="amount-value text-lg font-semibold leading-tight text-ink">
                          {formatMinor(budgetSpent, budget.currencyCode)}
                        </div>
                        {totalLimit !== null ? (
                          <div className="text-[11px] text-muted">
                            of {formatMinor(totalLimit, budget.currencyCode)} total
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDelete(budget)}
                        disabled={deletingId === budget.id}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-negative-soft hover:text-negative disabled:opacity-50"
                        aria-label={`Delete budget ${budget.name}`}
                        title="Delete budget"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </header>
                  {totalLimit !== null && totalPct !== null ? (
                    <div className="border-b border-line px-4 py-3">
                      <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted">
                        <span>Budget used</span>
                        <span className="amount-value font-semibold text-ink">{totalPct}%</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
                        <div
                          className="h-full rounded-full transition-[width] duration-500"
                          style={{
                            width: `${Math.max(totalPct, budgetSpent > 0 ? 2 : 0)}%`,
                            backgroundColor:
                              budgetSpent > totalLimit
                                ? palette.negative
                                : totalPct >= 80
                                  ? palette.warning
                                  : palette.positive,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                  <ul className="divide-y divide-line">
                    {budget.allocations.map((allocation) => (
                      <EnvelopeRow
                        key={allocation.id}
                        allocation={allocation}
                        budget={budget}
                        periodLabel={`${budgetPeriodTitle(budget.periodType)} · ${periodWindow.label}`}
                      />
                    ))}
                  </ul>
                  {rows.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-muted">
                      This budget has no category limits.
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
      </div>

      <BudgetEditor
        open={editorOpen}
        categories={categories}
        onClose={() => setEditorOpen(false)}
        onSaved={(message) => {
          setEditorOpen(false);
          notify("ok", message);
          void load();
        }}
      />
    </div>
  );
}
