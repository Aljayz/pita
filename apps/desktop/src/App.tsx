import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeftRight,
  Check,
  CircleAlert,
  Landmark,
  LayoutDashboard,
  Lock,
  PiggyBank,
  Wifi,
  X,
  type LucideIcon,
} from "lucide-react";
import { copy, plainError } from "@pita/ui-tokens";
import { listAccounts, listCategories, type AccountView, type CategoryView } from "./api";
import { AccountsView } from "./views/accounts";
import { BudgetsView } from "./views/budgets";
import { OverviewView } from "./views/overview";
import { SyncView } from "./views/sync";
import { TransactionsView } from "./views/transactions";
import { cx } from "./components/primitives";
import { ThemeSwitcher } from "./components/theme-switcher";
import { formatTime } from "./format";

export interface SyncActivity {
  acceptedChanges: number;
  appliedColumns: number;
  newRows: number;
  conflictsResolved: number;
  receivedAt: number;
}

export type ViewKey = "overview" | "accounts" | "budgets" | "transactions" | "sync";

const NAV_ITEMS: Array<{ key: ViewKey; label: string; icon: LucideIcon }> = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "accounts", label: "Accounts", icon: Landmark },
  { key: "budgets", label: "Budgets", icon: PiggyBank },
  { key: "transactions", label: "Transactions", icon: ArrowLeftRight },
  { key: "sync", label: "Sync", icon: Wifi },
];

type Toast = { id: number; kind: "ok" | "error"; text: string };

export default function App() {
  const [view, setView] = useState<ViewKey>("overview");
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [categories, setCategories] = useState<CategoryView[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [syncRevision, setSyncRevision] = useState(0);
  const [syncActivity, setSyncActivity] = useState<SyncActivity | null>(null);

  const notify = useCallback((kind: "ok" | "error", text: string) => {
    setToast({ id: Date.now(), kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadCatalog = useCallback(async () => {
    try {
      const [nextAccounts, nextCategories] = await Promise.all([
        listAccounts(),
        listCategories(),
      ]);
      setAccounts(nextAccounts);
      setCategories(nextCategories);
    } catch (error) {
      notify(
        "error",
        `Could not load accounts and categories. ${plainError(error, "Try again in a moment.")}`,
      );
    }
  }, [notify]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{
      acceptedChanges?: number;
      appliedColumns?: number;
      newRows?: number;
      conflictsResolved?: number;
    }>("pita-sync-applied", (event) => {
      if (disposed) return;
      const accepted = Number(event.payload?.acceptedChanges ?? 0);
      const conflicts = Number(event.payload?.conflictsResolved ?? 0);
      setSyncActivity({
        acceptedChanges: accepted,
        appliedColumns: Number(event.payload?.appliedColumns ?? 0),
        newRows: Number(event.payload?.newRows ?? 0),
        conflictsResolved: conflicts,
        receivedAt: Date.now(),
      });
      setSyncRevision((value) => value + 1);
      void loadCatalog();
      if (conflicts > 0) {
        notify(
          "ok",
          accepted > 0
            ? `Synced ${accepted} new ${accepted === 1 ? "change" : "changes"} · ${copy.changes.mergedConflicts(conflicts)}.`
            : `Last sync: ${copy.changes.mergedConflicts(conflicts)}.`,
        );
      } else {
        notify(
          "ok",
          accepted > 0
            ? `Synced ${accepted} new ${accepted === 1 ? "change" : "changes"} from a paired phone.`
            : "Synced with a paired phone. Everything is up to date.",
        );
      }
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {
        // Running outside Tauri (for example Vite preview) has no event bridge.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadCatalog, notify]);

  const activeLabel = NAV_ITEMS.find((item) => item.key === view)?.label ?? "Overview";

  return (
    <div className="flex h-screen overflow-hidden bg-canvas text-ink">
      <aside className="flex w-[220px] shrink-0 flex-col border-r border-line bg-surface text-ink">
        <div className="flex items-center gap-3 px-5 pb-6 pt-6">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-accent/20 bg-accent text-[15px] font-bold tracking-tight text-accent-foreground">
            P
          </div>
          <div>
            <div className="text-base font-semibold leading-tight tracking-tight text-ink">
              Pita
            </div>
            <div className="text-[11px] leading-tight text-muted">Ledger desk</div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-0.5 px-3" aria-label="Workspace views">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setView(item.key)}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35",
                  active
                    ? "bg-accent-soft text-accent"
                    : "text-muted hover:bg-surface-muted hover:text-ink",
                )}
              >
                <Icon
                  size={15}
                  strokeWidth={active ? 2.2 : 1.9}
                  className={active ? "text-accent" : "text-muted"}
                />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="p-4">
          <div className="rounded-lg border border-line bg-surface-muted/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
              <Lock size={12} className="text-accent" />
              {copy.protection.protectedOnDevice}
            </div>
            <p className="mt-1.5 text-[10px] leading-4 text-muted">
              {copy.protection.desktopStorage}
            </p>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-surface/70 px-7 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-xs text-muted">
            <span>Workspace</span>
            <span className="text-line">/</span>
            <span className="font-medium text-ink">{activeLabel}</span>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-muted">
            <ThemeSwitcher />
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-positive" />
              Saved on this device
            </span>
            {syncActivity ? (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                Last sync {formatTime(syncActivity.receivedAt)}
              </span>
            ) : (
              <span className="hidden sm:inline">Works offline</span>
            )}
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-hidden">
          {view === "overview" ? (
            <OverviewView
              accounts={accounts}
              categories={categories}
              notify={notify}
              onNavigate={setView}
              syncRevision={syncRevision}
            />
          ) : null}
          {view === "accounts" ? (
            <AccountsView
              notify={notify}
              onAccountsChanged={() => void loadCatalog()}
              syncRevision={syncRevision}
            />
          ) : null}
          {view === "budgets" ? (
            <BudgetsView
              categories={categories}
              notify={notify}
              syncRevision={syncRevision}
            />
          ) : null}
          {view === "transactions" ? (
            <TransactionsView
              accounts={accounts}
              categories={categories}
              notify={notify}
              syncRevision={syncRevision}
            />
          ) : null}
          {view === "sync" ? (
            <SyncView
              notify={notify}
              lastActivity={syncActivity}
              syncRevision={syncRevision}
            />
          ) : null}
        </main>
      </div>

      {toast ? (
        <div
          role="status"
          className={cx(
            "toast-panel fixed bottom-5 right-5 z-[60] flex max-w-md items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs",
            toast.kind === "ok"
              ? "border-positive/25 bg-surface text-ink"
              : "border-negative/25 bg-surface text-ink",
          )}
        >
          {toast.kind === "ok" ? (
            <Check size={14} className="mt-0.5 shrink-0 text-positive" />
          ) : (
            <CircleAlert size={14} className="mt-0.5 shrink-0 text-negative" />
          )}
          <span className="selectable leading-5">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 rounded p-0.5 text-muted hover:bg-surface-muted hover:text-ink"
            aria-label="Dismiss notification"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
