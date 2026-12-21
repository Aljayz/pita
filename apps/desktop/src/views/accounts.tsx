import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Landmark,
  Pencil,
  Plus,
  ReceiptText,
  Trash2,
  Wallet,
} from "lucide-react";
import { contrastTextFor, logoFallbackFor, plainError } from "@pita/ui-tokens";
import { deleteAccount, listAccounts, type AccountView } from "../api";
import { AccountEditor } from "../components/account-editor";
import { TransferEditor } from "../components/transfer-editor";
import { Button, EmptyState, ErrorBanner, Pill } from "../components/primitives";
import {
  BASELINE_CURRENCY,
  convertToBaseOrNull,
  formatApproxBase,
  formatMinor,
} from "../format";

const GRID_COLUMNS =
  "minmax(0,1.35fr) minmax(0,1.25fr) 92px 72px minmax(0,1fr) minmax(0,1fr) 96px 152px";

export function AccountsView({
  notify,
  onDataChanged,
  onViewLedger,
  syncRevision = 0,
}: {
  notify: (kind: "ok" | "error", message: string) => void;
  onDataChanged: () => void;
  onViewLedger: (accountId: string) => void;
  syncRevision?: number;
}) {
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountView | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferFromId, setTransferFromId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setAccounts(await listAccounts());
    } catch (loadError) {
      setError(plainError(loadError, "Could not load your accounts. Try again."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, syncRevision]);

  const summary = useMemo(() => {
    let baseTotal = 0;
    let missingRate = false;
    let included = 0;
    const institutions = new Set<string>();
    for (const account of accounts) {
      institutions.add(account.institutionId);
      if (account.includeInNetWorth !== 1) continue;
      included += 1;
      const base = convertToBaseOrNull(account.balanceMinor, account.currencyCode);
      if (base === null) missingRate = true;
      else baseTotal += base;
    }
    return { baseTotal, missingRate, included, institutions: institutions.size };
  }, [accounts]);

  const openAdd = () => {
    setEditingAccount(null);
    setEditorOpen(true);
  };

  const openEdit = (account: AccountView) => {
    setEditingAccount(account);
    setEditorOpen(true);
  };

  const openTransfer = (account: AccountView) => {
    setTransferFromId(account.id);
    setTransferOpen(true);
  };

  const handleRemove = async (account: AccountView) => {
    if (removingId) return;
    if (
      !window.confirm(
        `Remove "${account.name}"? Its transactions stay in your ledger. The change syncs to your other devices.`,
      )
    ) {
      return;
    }
    setRemovingId(account.id);
    setError(null);
    try {
      await deleteAccount(account.id);
      notify("ok", "Account removed. Its transactions stay in the ledger.");
      await load();
      onDataChanged();
    } catch (removeError) {
      setError(plainError(removeError, "Could not remove the account. Try again."));
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-4 pt-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Accounts</h1>
          <p className="mt-0.5 text-xs text-muted">
            Banks, e-wallets, cash and credit accounts in their own currencies.
          </p>
        </div>
        <Button variant="primary" onClick={openAdd}>
          <Plus size={14} />
          Add account
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8">
        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        <div className="mb-4 grid grid-cols-3 divide-x divide-line rounded-xl border border-line bg-surface">
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Accounts
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {accounts.length}
            </div>
            <div className="mt-1 text-[11px] text-muted">
              across {summary.institutions} {summary.institutions === 1 ? "institution" : "institutions"}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
              Included in net worth
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {summary.included}
            </div>
            <div className="mt-1 text-[11px] text-muted">tracking-only accounts stay excluded</div>
          </div>
          <div className="px-5 py-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                Net worth estimate
              </span>
              <Wallet size={15} className="text-accent" />
            </div>
            <div className="amount-value mt-1.5 text-2xl font-semibold text-ink">
              {formatApproxBase(summary.baseTotal)}
            </div>
            <div className="mt-1 text-[11px] text-muted">
              shown in {BASELINE_CURRENCY} for comparison
              {summary.missingRate ? " · some currencies not converted" : ""}
            </div>
          </div>
        </div>

        {loading && accounts.length === 0 ? (
          <div className="h-52 animate-pulse rounded-xl border border-line bg-surface" />
        ) : accounts.length === 0 ? (
          <EmptyState
            icon={<Landmark size={22} />}
            title="No accounts yet"
            body="Add a bank, e-wallet or cash account. Balances update immediately as transactions post."
            action={
              <Button variant="primary" onClick={openAdd}>
                <Plus size={14} />
                Add account
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <div className="min-w-[860px]">
              <div
                className="grid items-center gap-3 border-b border-line bg-surface-muted/60 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted"
                style={{ gridTemplateColumns: GRID_COLUMNS }}
              >
                <span>Institution</span>
                <span>Account</span>
                <span>Type</span>
                <span>Currency</span>
                <span className="text-right">Balance</span>
                <span className="text-right">{BASELINE_CURRENCY} estimate</span>
                <span>Net worth</span>
                <span className="text-right">Actions</span>
              </div>
              <ul className="divide-y divide-line">
                {accounts.map((account) => {
                  const fallback = logoFallbackFor(
                    account.brandColor ?? account.institutionId,
                    account.institutionName,
                  );
                  const base = convertToBaseOrNull(account.balanceMinor, account.currencyCode);
                  const busy = removingId === account.id;
                  return (
                    <li
                      key={account.id}
                      className="grid items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-muted/40"
                      style={{ gridTemplateColumns: GRID_COLUMNS }}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold"
                          style={{
                            backgroundColor: account.brandColor ?? fallback.backgroundColor,
                            color: contrastTextFor(account.brandColor ?? fallback.backgroundColor),
                          }}
                        >
                          {fallback.initials}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-ink">
                            {account.institutionName}
                          </span>
                          <span className="block truncate text-[11px] capitalize text-muted">
                            {account.institutionKind}
                          </span>
                        </span>
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink">
                          {account.name}
                        </span>
                        <span className="block truncate text-[11px] text-muted">
                          Opening {formatMinor(account.openingBalanceMinor, account.currencyCode)}
                        </span>
                      </span>
                      <span className="text-xs capitalize text-muted">
                        {account.accountType.replace("_", " ")}
                      </span>
                      <span className="font-mono text-xs font-semibold text-ink">
                        {account.currencyCode}
                      </span>
                      <span
                        className={`amount-value text-right text-sm font-semibold ${
                          account.balanceMinor < 0 ? "text-negative" : "text-ink"
                        }`}
                      >
                        {formatMinor(account.balanceMinor, account.currencyCode)}
                      </span>
                      <span className="amount-value truncate text-right text-xs text-muted">
                        {account.currencyCode === BASELINE_CURRENCY
                          ? "same currency"
                          : base !== null
                            ? formatMinor(base, BASELINE_CURRENCY)
                            : "no exchange rate"}
                      </span>
                      <span>
                        {account.includeInNetWorth === 1 ? (
                          <Pill tone="accent">Included</Pill>
                        ) : (
                          <Pill tone="neutral">Tracking</Pill>
                        )}
                      </span>
                      <span className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(account)}
                          disabled={busy}
                          aria-label={`Edit ${account.name}`}
                          title="Edit account"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:opacity-50"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openTransfer(account)}
                          disabled={busy}
                          aria-label={`Transfer from ${account.name}`}
                          title="Transfer"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:opacity-50"
                        >
                          <ArrowLeftRight size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onViewLedger(account.id)}
                          disabled={busy}
                          aria-label={`View ledger for ${account.name}`}
                          title="View ledger"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:opacity-50"
                        >
                          <ReceiptText size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemove(account)}
                          disabled={busy}
                          aria-label={`Remove ${account.name}`}
                          title="Remove account"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-negative-soft hover:text-negative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:opacity-50"
                        >
                          <Trash2 size={14} />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}
      </div>

      <AccountEditor
        open={editorOpen}
        account={editingAccount}
        onClose={() => {
          setEditorOpen(false);
          setEditingAccount(null);
        }}
        onSaved={(message) => {
          setEditorOpen(false);
          setEditingAccount(null);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
      <TransferEditor
        open={transferOpen}
        accounts={accounts}
        initialFromAccountId={transferFromId}
        onClose={() => setTransferOpen(false)}
        onSaved={(message) => {
          setTransferOpen(false);
          notify("ok", message);
          void load();
          onDataChanged();
        }}
      />
    </div>
  );
}
