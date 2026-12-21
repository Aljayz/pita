import { useState } from "react";
import { PiggyBank, ReceiptText } from "lucide-react";
import type { AccountView, CategoryView } from "../api";
import { cx } from "../components/primitives";
import { BillsView } from "./bills";
import { BudgetsView } from "./budgets";

export type PlanSegment = "budgets" | "bills";

const STORAGE_KEY = "pita.plan.segment";

function readSegment(): PlanSegment {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "bills" ? "bills" : "budgets";
  } catch {
    return "budgets";
  }
}

function persistSegment(segment: PlanSegment): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, segment);
  } catch {
    // Storage can be unavailable in private windows; the in-memory segment still works.
  }
}

export function PlanView({
  accounts,
  categories,
  notify,
  syncRevision = 0,
  billsDueSoon = false,
  onDataChanged,
}: {
  accounts: AccountView[];
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  syncRevision?: number;
  billsDueSoon?: boolean;
  onDataChanged: () => void;
}) {
  const [segment, setSegment] = useState<PlanSegment>(readSegment);

  const select = (next: PlanSegment) => {
    setSegment(next);
    persistSegment(next);
  };

  const tabClass = (active: boolean) =>
    cx(
      "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35",
      active
        ? "bg-accent text-accent-foreground shadow-sm"
        : "text-muted hover:bg-surface-muted hover:text-ink",
    );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Plan</h1>
          <p className="mt-0.5 text-xs text-muted">
            Budgets set category limits. Bills track recurring payments and due dates.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Plan views"
          className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={segment === "budgets"}
            onClick={() => select("budgets")}
            className={tabClass(segment === "budgets")}
          >
            <PiggyBank size={14} />
            Budgets
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={segment === "bills"}
            onClick={() => select("bills")}
            className={tabClass(segment === "bills")}
          >
            <ReceiptText size={14} />
            Bills
            {billsDueSoon ? (
              <span
                aria-label="Bill due soon or overdue"
                title="Bill due soon or overdue"
                className="h-1.5 w-1.5 rounded-full bg-warning"
              />
            ) : null}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {segment === "budgets" ? (
          <BudgetsView
            categories={categories}
            notify={notify}
            syncRevision={syncRevision}
          />
        ) : (
          <BillsView
            accounts={accounts}
            categories={categories}
            notify={notify}
            syncRevision={syncRevision}
            onDataChanged={onDataChanged}
          />
        )}
      </div>
    </div>
  );
}
