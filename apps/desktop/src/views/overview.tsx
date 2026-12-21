import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarClock,
  Plus,
  ReceiptText,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { contrastTextFor, logoFallbackFor } from "@pita/ui-tokens";
import {
  BASELINE_CURRENCY,
  convertToBaseOrNull,
  formatApproxBase,
  formatCompactDate,
  formatDate,
  formatDueLabel,
  formatMinor,
  formatYmdLabel,
  monthWindow,
  sumToBaseMinor,
  todayYmd,
} from "../format";
import { projectUpcomingBills } from "@pita/shared-schema/finance";
import {
  listRecurringBills,
  workbenchOverview,
  type AccountView,
  type CategoryView,
  type OverviewPayload,
  type RecurringBillView,
} from "../api";
import { AccountEditor } from "../components/account-editor";
import { BillEditor } from "../components/bill-editor";
import { TransactionEditor } from "../components/transaction-editor";
import { TransferEditor } from "../components/transfer-editor";
import { Button, EmptyState, ErrorBanner, Pill } from "../components/primitives";
import { SyncStatusLabel } from "../components/sync-status-label";
import type { SyncUiStatus } from "../sync-ui";
import { useTheme } from "../theme";
import type { ViewKey } from "../App";

function Panel({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex min-w-0 flex-col rounded-xl border border-line bg-surface ${className ?? ""}`}>
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold tracking-tight text-ink">{title}</h2>
        {action}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

export function OverviewView({
  accounts: editorAccounts,
  categories,
  notify,
  onNavigate,
  onDataChanged,
  syncRevision = 0,
  uiStatus,
}: {
  accounts: AccountView[];
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  onNavigate: (view: ViewKey) => void;
  onDataChanged: () => void;
  syncRevision?: number;
  uiStatus: SyncUiStatus;
}) {
  const { palette } = useTheme();
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [bills, setBills] = useState<RecurringBillView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [billEditorOpen, setBillEditorOpen] = useState(false);
  const [txEditorOpen, setTxEditorOpen] = useState(false);
  const [accountEditorOpen, setAccountEditorOpen] = useState(false);
  const [transferEditorOpen, setTransferEditorOpen] = useState(false);

  const month = useMemo(() => monthWindow(), []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [overview, recurring] = await Promise.all([
        workbenchOverview(),
        listRecurringBills(),
      ]);
      setData(overview);
      setBills(recurring);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, syncRevision]);

  const stats = useMemo(() => {
    if (!data) {
      return {
        netWorthBase: 0,
        missingNetWorth: false,
        includedCount: 0,
        spentBase: 0,
        missingSpend: false,
        incomeBase: 0,
        missingIncome: false,
      };
    }
    let netWorthBase = 0;
    let missingNetWorth = false;
    let includedCount = 0;
    for (const account of data.accounts) {
      if (account.includeInNetWorth !== 1) continue;
      includedCount += 1;
      const converted = convertToBaseOrNull(account.balanceMinor, account.currencyCode);
      if (converted === null) {
        missingNetWorth = true;
      } else {
        netWorthBase += converted;
      }
    }
    const spent = sumToBaseMinor(
      data.categorySpend.map((row) => ({
        currencyCode: row.currencyCode,
        amountMinor: row.totalMinor,
      })),
    );
    const income = sumToBaseMinor(data.monthIncomeByCurrency);
    return {
      netWorthBase,
      missingNetWorth,
      includedCount,
      spentBase: spent.totalMinor,
      missingSpend: spent.missingCurrency,
      incomeBase: income.totalMinor,
      missingIncome: income.missingCurrency,
    };
  }, [data]);

  const categoryRows = useMemo(() => {
    if (!data) return [];
    const grouped = new Map<string, { name: string; color: string; baseMinor: number }>();
    for (const row of data.categorySpend) {
      const base = convertToBaseOrNull(row.totalMinor, row.currencyCode);
      if (base === null) continue;
      const key = row.categoryId ?? `name:${row.categoryName}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.baseMinor += base;
      } else {
        grouped.set(key, {
          name: row.categoryName,
          color: row.categoryColor,
          baseMinor: base,
        });
      }
    }
    const rows = Array.from(grouped.values()).sort((left, right) => right.baseMinor - left.baseMinor);
    const total = rows.reduce((sum, row) => sum + row.baseMinor, 0);
    const max = rows[0]?.baseMinor ?? 0;
    return rows.slice(0, 5).map((row) => ({
      ...row,
      sharePct: total > 0 ? Math.round((row.baseMinor * 100) / total) : 0,
      barPct: max > 0 ? Math.max(Math.round((row.baseMinor * 100) / max), 4) : 0,
    }));
  }, [data]);

  const upcoming = useMemo(() => {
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
        todayYmd(),
        30,
      ).slice(0, 6);
    } catch {
      return [];
    }
  }, [bills]);

  const netFlow = stats.incomeBase - stats.spentBase;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Overview</h1>
            <Pill tone="neutral">{month.label}</Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            A live summary of your accounts, spending and bills.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={() => setTxEditorOpen(true)}>
            <Plus size={14} />
            New transaction
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
        {loading && !data ? (
          <div className="grid grid-cols-12 gap-4">
            <div className="col-span-12 h-36 animate-pulse rounded-xl border border-line bg-surface" />
            <div className="col-span-7 h-72 animate-pulse rounded-xl border border-line bg-surface" />
            <div className="col-span-5 h-72 animate-pulse rounded-xl border border-line bg-surface" />
          </div>
        ) : data ? (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-12 gap-4">
              <section className="col-span-12 rounded-xl border border-line bg-surface lg:col-span-5">
                <div className="flex h-full flex-col justify-between gap-6 p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                      Net worth
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
                      <Wallet size={16} />
                    </span>
                  </div>
                  <div>
                    <div className="amount-value text-[34px] font-semibold leading-none tracking-tight text-ink">
                      {formatApproxBase(stats.netWorthBase)}
                    </div>
                    <p className="mt-2 max-w-md text-xs leading-5 text-muted">
                      Estimated total in {BASELINE_CURRENCY} across {stats.includedCount} included{" "}
                      {stats.includedCount === 1 ? "account" : "accounts"}. Each account keeps its
                      own currency.
                      {stats.missingNetWorth ? " Some currencies have no exchange rate and are not included." : ""}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setTransferEditorOpen(true)}
                      className="flex h-12 items-center justify-center gap-2 rounded-2xl border border-line bg-surface-muted/60 text-sm font-semibold text-ink transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
                    >
                      <ArrowLeftRight size={15} className="text-accent" />
                      Transfer
                    </button>
                    <button
                      type="button"
                      onClick={() => setAccountEditorOpen(true)}
                      className="flex h-12 items-center justify-center gap-2 rounded-2xl border border-line bg-surface-muted/60 text-sm font-semibold text-ink transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
                    >
                      <Wallet size={15} className="text-accent" />
                      + Account
                    </button>
                  </div>
                  <div className="flex items-center gap-4 border-t border-line pt-3 text-xs text-muted">
                    <SyncStatusLabel status={uiStatus} variant="hero" />
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-muted/50" />
                      {data.accounts.length} {data.accounts.length === 1 ? "account" : "accounts"} total
                    </span>
                  </div>
                </div>
              </section>

              <section className="col-span-12 rounded-xl border border-line bg-surface lg:col-span-7">
                <div className="grid h-full grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                  <FlowStat
                    label="Spent this month"
                    value={formatApproxBase(stats.spentBase)}
                    hint={
                      stats.missingSpend
                        ? "Some expenses use currencies with no exchange rate."
                        : "Expense transactions in the current month."
                    }
                    icon={<TrendingDown size={15} />}
                    tone="negative"
                  />
                  <FlowStat
                    label="Income this month"
                    value={formatApproxBase(stats.incomeBase)}
                    hint={
                      stats.missingIncome
                        ? "Some income uses currencies with no exchange rate."
                        : "Income transactions in the current month."
                    }
                    icon={<TrendingUp size={15} />}
                    tone="positive"
                  />
                  <FlowStat
                    label="Net flow"
                    value={formatApproxBase(netFlow)}
                    hint="Income minus spending for the current month."
                    icon={
                      netFlow >= 0 ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />
                    }
                    tone={netFlow >= 0 ? "positive" : "negative"}
                  />
                </div>
              </section>
            </div>

            <div className="grid grid-cols-12 gap-4">
              <Panel
                title="Spending by category"
                className="col-span-12 lg:col-span-7"
                action={
                  <span className="text-[11px] text-muted">Converted to {BASELINE_CURRENCY} for display</span>
                }
              >
                {categoryRows.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-muted">
                    No expenses recorded this month yet.
                  </div>
                ) : (
                  <div className="flex flex-col gap-4 p-4">
                    {categoryRows.map((row) => (
                      <div key={row.name} className="flex flex-col gap-1.5">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: row.color }}
                            />
                            <span className="truncate">{row.name}</span>
                          </span>
                          <span className="flex items-baseline gap-2">
                            <span className="text-[11px] text-muted">{row.sharePct}%</span>
                            <span className="amount-value text-sm font-semibold text-ink">
                              {formatMinor(row.baseMinor, BASELINE_CURRENCY)}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                          <div
                            className="h-full rounded-full transition-[width] duration-500"
                            style={{ width: `${row.barPct}%`, backgroundColor: row.color }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>

              <Panel
                title="Upcoming bills"
                className="col-span-12 lg:col-span-5"
                action={
                  <span className="text-[11px] text-muted">
                    Next 30 days · {bills.filter((bill) => bill.isPaused === 0).length} active
                  </span>
                }
              >
                {upcoming.length === 0 ? (
                  <div className="px-4 py-6">
                    <EmptyState
                      icon={<CalendarClock size={20} />}
                      title="No bills due in the next 30 days"
                      body={
                        bills.length === 0
                          ? "Add recurring bills to get automatic upcoming payment prompts."
                          : "Every active bill is paused or falls outside the 30 day horizon."
                      }
                      action={
                        <Button size="sm" variant="secondary" onClick={() => setBillEditorOpen(true)}>
                          <Plus size={13} />
                          Add bill
                        </Button>
                      }
                    />
                  </div>
                ) : (
                  <ul className="divide-y divide-line">
                    {upcoming.map((occurrence) => {
                      const base = convertToBaseOrNull(
                        occurrence.amountMinor,
                        occurrence.currencyCode,
                      );
                      const account = data.accounts.find(
                        (item) => item.id === occurrence.accountId,
                      );
                      return (
                        <li
                          key={`${occurrence.billId}-${occurrence.dueYmd}`}
                          className="flex items-center gap-3 px-4 py-2.5"
                        >
                          <div className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-lg border border-line bg-surface-muted">
                            <span className="text-[10px] font-semibold uppercase leading-none text-muted">
                              {formatCompactDate(
                                new Date(
                                  Number(occurrence.dueYmd.slice(0, 4)),
                                  Number(occurrence.dueYmd.slice(5, 7)) - 1,
                                  Number(occurrence.dueYmd.slice(8, 10)),
                                ).getTime(),
                              ).split(" ")[0]}
                            </span>
                            <span className="amount-value text-sm font-semibold leading-tight text-ink">
                              {Number(occurrence.dueYmd.slice(8, 10))}
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-ink">
                              {occurrence.name}
                            </div>
                            <div className="truncate text-[11px] text-muted">
                              {formatYmdLabel(occurrence.dueYmd)}
                              {account ? ` · ${account.name}` : ""}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="amount-value text-sm font-semibold text-ink">
                              {formatMinor(occurrence.amountMinor, occurrence.currencyCode)}
                            </div>
                            <div className="mt-0.5 flex items-center justify-end gap-1.5">
                              <span
                                className={`text-[11px] ${
                                  occurrence.isDueSoon ? "font-semibold text-warning" : "text-muted"
                                }`}
                              >
                                {formatDueLabel(occurrence.daysUntil)}
                              </span>
                              {occurrence.currencyCode !== BASELINE_CURRENCY && base !== null ? (
                                <span className="text-[11px] text-muted">
                                  · {formatApproxBase(base)}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            </div>

            <div className="grid grid-cols-12 gap-4">
              <Panel
                title="Recent transactions"
                className="col-span-12 lg:col-span-8"
                action={
                  <button
                    type="button"
                    onClick={() => onNavigate("ledger")}
                    className="text-xs font-semibold text-accent hover:underline"
                  >
                    Open ledger
                  </button>
                }
              >
                {data.recentTransactions.length === 0 ? (
                  <div className="px-4 py-8">
                    <EmptyState
                      icon={<ReceiptText size={20} />}
                      title="The ledger is empty"
                      body="Add your first transaction to see balances and spending update."
                      action={
                        <Button size="sm" variant="primary" onClick={() => setTxEditorOpen(true)}>
                          <Plus size={13} />
                          New transaction
                        </Button>
                      }
                    />
                  </div>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.recentTransactions.map((transaction) => (
                      <li key={transaction.id} className="flex items-center gap-3 px-4 py-2.5">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                            transaction.kind === "income"
                              ? "bg-positive-soft text-positive"
                              : "bg-negative-soft text-negative"
                          }`}
                        >
                          {transaction.kind === "income" ? (
                            <ArrowDownLeft size={15} />
                          ) : (
                            <ArrowUpRight size={15} />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-ink">
                            {transaction.title}
                          </div>
                          <div className="flex items-center gap-1.5 truncate text-[11px] text-muted">
                            <span>{formatDate(transaction.occurredAt)}</span>
                            <span>·</span>
                            <span className="truncate">{transaction.accountName}</span>
                            {transaction.categoryName ? (
                              <>
                                <span>·</span>
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: transaction.categoryColor ?? palette.muted,
                                  }}
                                />
                                <span className="truncate">{transaction.categoryName}</span>
                              </>
                            ) : null}
                          </div>
                        </div>
                        <span
                          className={`amount-value shrink-0 text-sm font-semibold ${
                            transaction.kind === "income" ? "text-positive" : "text-ink"
                          }`}
                        >
                          {transaction.kind === "income" ? "+" : "−"}
                          {formatMinor(transaction.amountMinor, transaction.currencyCode)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title="Accounts"
                className="col-span-12 lg:col-span-4"
                action={
                  <button
                    type="button"
                    onClick={() => onNavigate("accounts")}
                    className="text-xs font-semibold text-accent hover:underline"
                  >
                    Manage ›
                  </button>
                }
              >
                {data.accounts.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-muted">
                    No accounts yet. Add one from the Accounts view.
                  </div>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.accounts.map((account) => {
                      const fallback = logoFallbackFor(
                        account.brandColor ?? account.institutionId,
                        account.institutionName,
                      );
                      return (
                        <li key={account.id}>
                          <button
                            type="button"
                            onClick={() => onNavigate("accounts")}
                            className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/35"
                          >
                            <span
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold"
                              style={{
                                backgroundColor: account.brandColor ?? fallback.backgroundColor,
                                color: contrastTextFor(
                                  account.brandColor ?? fallback.backgroundColor,
                                ),
                              }}
                            >
                              {fallback.initials}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-ink">
                                {account.name}
                              </span>
                              <span className="block truncate text-[11px] text-muted">
                                {account.institutionName}
                                {account.includeInNetWorth !== 1 ? " · tracking only" : ""}
                              </span>
                            </span>
                            <span
                              className={`amount-value shrink-0 text-sm font-semibold ${
                                account.balanceMinor < 0 ? "text-negative" : "text-ink"
                              }`}
                            >
                              {formatMinor(account.balanceMinor, account.currencyCode)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            </div>
          </div>
        ) : null}
      </div>

      <TransactionEditor
        open={txEditorOpen}
        transactionId={null}
        accounts={editorAccounts}
        categories={categories}
        onClose={() => setTxEditorOpen(false)}
        onSaved={(message) => {
          setTxEditorOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
        notify={notify}
      />
      <BillEditor
        open={billEditorOpen}
        accounts={editorAccounts}
        categories={categories}
        onClose={() => setBillEditorOpen(false)}
        onSaved={(message) => {
          setBillEditorOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
      <AccountEditor
        open={accountEditorOpen}
        onClose={() => setAccountEditorOpen(false)}
        onSaved={(message) => {
          setAccountEditorOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
      <TransferEditor
        open={transferEditorOpen}
        accounts={editorAccounts}
        onClose={() => setTransferEditorOpen(false)}
        onSaved={(message) => {
          setTransferEditorOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
    </div>
  );
}

function FlowStat({
  label,
  value,
  hint,
  icon,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  icon: React.ReactNode;
  tone: "positive" | "negative";
}) {
  return (
    <div className="flex flex-col justify-between gap-5 p-5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
          {label}
        </span>
        <span
          className={`flex h-7 w-7 items-center justify-center rounded-lg ${
            tone === "positive"
              ? "bg-positive-soft text-positive"
              : "bg-negative-soft text-negative"
          }`}
        >
          {icon}
        </span>
      </div>
      <div>
        <div
          className={`amount-value text-xl font-semibold tracking-tight ${
            tone === "positive" ? "text-positive" : "text-ink"
          }`}
        >
          {value}
        </div>
        <p className="mt-1.5 text-[11px] leading-4 text-muted">{hint}</p>
      </div>
    </div>
  );
}
