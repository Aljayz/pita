import { useEffect, useMemo, useState } from "react";
import { LoaderCircle, Paperclip, Plus, Trash2 } from "lucide-react";
import {
  getTransactionDetail,
  getMediaBlob,
  createTransaction,
  updateTransaction,
  type AccountView,
  type CategoryView,
  type TransactionDetail,
  type TransactionInput,
  type UpdateTransactionInput,
} from "../api";
import { plainError } from "@pita/ui-tokens";
import {
  minorToInput,
  msFromDateInput,
  dateInputFromMs,
  todayInput,
  tryParseAmount,
} from "../format";
import {
  Button,
  ErrorBanner,
  Field,
  Input,
  Modal,
  Select,
  Textarea,
} from "./primitives";

interface SplitDraft {
  key: string;
  name: string;
  amountText: string;
  categoryId: string;
}

let splitCounter = 0;
function nextSplitKey(): string {
  splitCounter += 1;
  return `desktop-split-${Date.now()}-${splitCounter}`;
}

function normalizeTags(raw: string): string | null {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const deduped: string[] = [];
  for (const part of parts) {
    if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      deduped.push(part);
    }
  }
  return deduped.length > 0 ? deduped.join(",") : null;
}

function categoryAllowed(category: CategoryView, kind: "expense" | "income"): boolean {
  return category.direction === "both" || category.direction === kind;
}

export function TransactionEditor({
  open,
  transactionId,
  initialCategoryId = null,
  accounts,
  categories,
  onClose,
  onSaved,
  notify,
}: {
  open: boolean;
  transactionId: string | null;
  initialCategoryId?: string | null;
  accounts: AccountView[];
  categories: CategoryView[];
  onClose: () => void;
  onSaved: (message: string) => void;
  notify: (kind: "ok" | "error", message: string) => void;
}) {
  const editing = Boolean(transactionId);
  const [detail, setDetail] = useState<TransactionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [receiptImageUrl, setReceiptImageUrl] = useState<string | null>(null);
  const [receiptImageError, setReceiptImageError] = useState<string | null>(null);
  const [receiptImageLoading, setReceiptImageLoading] = useState(false);
  const [receiptReloadKey, setReceiptReloadKey] = useState(0);

  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [title, setTitle] = useState("");
  const [amountText, setAmountText] = useState("");
  const [dateText, setDateText] = useState(todayInput());
  const [merchant, setMerchant] = useState("");
  const [tags, setTags] = useState("");
  const [notes, setNotes] = useState("");

  const [splitsEnabled, setSplitsEnabled] = useState(false);
  const [splits, setSplits] = useState<SplitDraft[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLoadError(null);
    setSplitsEnabled(false);
    setSplits([]);
    if (!transactionId) {
      setDetail(null);
      setLoadingDetail(false);
      const firstAccount = accounts[0];
      const initialCategory = initialCategoryId
        ? (categories.find((category) => category.id === initialCategoryId) ?? null)
        : null;
      const nextKind: "expense" | "income" =
        initialCategory?.direction === "income" ? "income" : "expense";
      const firstCategory = categories.find((category) => categoryAllowed(category, nextKind));
      setKind(nextKind);
      setAccountId(firstAccount?.id ?? "");
      setCategoryId(initialCategory?.id ?? firstCategory?.id ?? "");
      setTitle("");
      setAmountText("");
      setDateText(todayInput());
      setMerchant("");
      setTags("");
      setNotes("");
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    setDetail(null);
    void getTransactionDetail(transactionId)
      .then((loaded) => {
        if (cancelled) return;
        const tx = loaded.transaction;
        setDetail(loaded);
        setKind(tx.kind === "income" ? "income" : "expense");
        setAccountId(tx.accountId);
        setCategoryId(tx.categoryId ?? "");
        setTitle(tx.title);
        setAmountText(minorToInput(tx.amountMinor, tx.currencyCode));
        setDateText(dateInputFromMs(tx.occurredAt));
        setMerchant(tx.merchant ?? "");
        setTags(tx.tags ?? "");
        setNotes(tx.notes ?? "");
      })
      .catch((loadFailure: unknown) => {
        if (cancelled) return;
        setLoadError(plainError(loadFailure, "Could not load this transaction. Close the window and try again."));
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, transactionId, initialCategoryId, accounts, categories]);

  const selectedAccount = accounts.find((account) => account.id === accountId);
  const currencyCode = selectedAccount?.currencyCode ?? detail?.transaction.currencyCode ?? "PHP";

  const eligibleCategories = useMemo(
    () => categories.filter((category) => categoryAllowed(category, kind)),
    [categories, kind],
  );

  useEffect(() => {
    if (!open) return;
    if (eligibleCategories.length === 0) {
      if (categoryId) setCategoryId("");
      return;
    }
    if (!categoryId || !eligibleCategories.some((category) => category.id === categoryId)) {
      setCategoryId(eligibleCategories[0]?.id ?? "");
    }
  }, [open, categoryId, eligibleCategories]);

  const parsedAmount = amountText.trim().length > 0 ? tryParseAmount(amountText, currencyCode) : null;

  let splitTotal = 0;
  let splitError: string | null = null;
  if (splitsEnabled && splits.length > 0) {
    for (const split of splits) {
      const parsed = tryParseAmount(split.amountText.trim() || "0", currencyCode);
      if (!parsed.ok) {
        splitError = `Split "${split.name || "item"}" has an invalid amount.`;
        break;
      }
      if (parsed.minor < 0) {
        splitError = "Split amounts cannot be negative.";
        break;
      }
      splitTotal += parsed.minor;
    }
  }
  const splitDifference =
    parsedAmount?.ok && !splitError ? parsedAmount.minor - splitTotal : null;

  const addSplit = () => {
    setSplits((current) => [
      ...current,
      {
        key: nextSplitKey(),
        name: "",
        amountText: "",
        categoryId: categoryId || eligibleCategories[0]?.id || "",
      },
    ]);
  };

  const updateSplit = (key: string, patch: Partial<SplitDraft>) => {
    setSplits((current) =>
      current.map((split) => (split.key === key ? { ...split, ...patch } : split)),
    );
  };

  const handleRequestClose = () => {
    if (saving) return;
    onClose();
  };

  const handleSave = async () => {
    if (saving || loadingDetail) return;
    setError(null);

    if (!selectedAccount) {
      setError("Add an account before saving a transaction.");
      return;
    }
    if (!categoryId) {
      setError("Choose a category.");
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Enter a title.");
      return;
    }
    if (!parsedAmount || !parsedAmount.ok) {
      setError(parsedAmount && !parsedAmount.ok ? parsedAmount.error : "Enter an amount.");
      return;
    }
    if (parsedAmount.minor <= 0) {
      setError("Amount must be greater than zero.");
      return;
    }
    const occurredAt = msFromDateInput(dateText);
    if (occurredAt === null) {
      setError("Enter the date as YYYY-MM-DD.");
      return;
    }

    let items: TransactionInput["items"];
    if (!editing && splitsEnabled && splits.length > 0) {
      if (splitError) {
        setError(splitError);
        return;
      }
      const prepared: NonNullable<TransactionInput["items"]> = [];
      for (const [index, split] of splits.entries()) {
        const name = split.name.trim();
        if (!name) {
          setError(`Split item ${index + 1} needs a name.`);
          return;
        }
        const parsedSplit = tryParseAmount(split.amountText.trim() || "0", currencyCode);
        if (!parsedSplit.ok) {
          setError(`Split item ${index + 1}: ${parsedSplit.error}`);
          return;
        }
        prepared.push({
          name,
          amountMinor: parsedSplit.minor,
          categoryId: split.categoryId || categoryId,
        });
      }
      if (prepared.reduce((sum, item) => sum + item.amountMinor, 0) !== parsedAmount.minor) {
        setError("Split totals must equal the transaction amount.");
        return;
      }
      items = prepared;
    }

    setSaving(true);
    try {
      if (transactionId && detail) {
        const initial = detail.transaction;
        const patch: UpdateTransactionInput = {};
        if (accountId !== initial.accountId) patch.accountId = accountId;
        if (categoryId !== (initial.categoryId ?? "")) patch.categoryId = categoryId;
        if (kind !== initial.kind && (kind === "expense" || kind === "income")) patch.kind = kind;
        if (parsedAmount.minor !== initial.amountMinor) patch.amountMinor = parsedAmount.minor;
        if (occurredAt !== initial.occurredAt) patch.occurredAt = occurredAt;
        if (trimmedTitle !== initial.title) patch.title = trimmedTitle;
        const trimmedMerchant = merchant.trim();
        if (trimmedMerchant !== (initial.merchant ?? "")) {
          patch.merchant = trimmedMerchant || null;
        }
        const normalizedTags = normalizeTags(tags);
        if (normalizedTags !== normalizeTags(initial.tags ?? "")) patch.tags = normalizedTags;
        const trimmedNotes = notes.trim();
        if (trimmedNotes !== (initial.notes ?? "")) patch.notes = trimmedNotes || null;

        if (Object.keys(patch).length === 0) {
          notify("ok", "No changes to save.");
          onClose();
          return;
        }
        const result = await updateTransaction(transactionId, patch);
        if (result.changedColumns.length > 0) {
          onSaved("Transaction updated.");
        } else {
          notify("ok", "No changes to save.");
          onClose();
        }
      } else {
        const input: TransactionInput = {
          accountId,
          categoryId,
          kind,
          amountMinor: parsedAmount.minor,
          occurredAt,
          title: trimmedTitle,
          merchant: merchant.trim() || null,
          tags: normalizeTags(tags),
          notes: notes.trim() || null,
          items,
        };
        await createTransaction(input);
        onSaved("Transaction added to the ledger.");
      }
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the transaction. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  const detailReceipt = detail?.receiptSha256 ?? null;

  useEffect(() => {
    if (!open || !detailReceipt) {
      setReceiptImageUrl(null);
      setReceiptImageError(null);
      setReceiptImageLoading(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setReceiptImageLoading(true);
    setReceiptImageError(null);
    setReceiptImageUrl(null);
    void getMediaBlob(detailReceipt)
      .then((blob) => {
        if (cancelled) return;
        const binary = atob(blob.base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
          bytes[index] = binary.charCodeAt(index);
        }
        objectUrl = URL.createObjectURL(
          new Blob([bytes], { type: blob.mimeType || "application/octet-stream" }),
        );
        setReceiptImageUrl(objectUrl);
      })
      .catch((mediaError: unknown) => {
        if (cancelled) return;
        setReceiptImageError(plainError(mediaError, "Could not load the receipt photo. Try again."));
      })
      .finally(() => {
        if (!cancelled) setReceiptImageLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, detailReceipt, receiptReloadKey]);

  return (
    <Modal
      open={open}
      title={editing ? "Edit transaction" : "New transaction"}
      subtitle={
        editing
          ? "Only the fields you change are saved and synced."
          : "Track an expense or income for one of your accounts."
      }
      onClose={handleRequestClose}
      widthClass="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={handleRequestClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            loading={saving}
            disabled={loadingDetail || accounts.length === 0}
          >
            {editing ? "Save changes" : "Save transaction"}
          </Button>
        </>
      }
    >
      {loadingDetail ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
          <LoaderCircle size={16} className="animate-spin" />
          Loading transaction…
        </div>
      ) : loadError ? (
        <ErrorBanner message={loadError} />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void handleSave();
            }
          }}
        >
          {accounts.length === 0 ? (
            <ErrorBanner message="Add an account first so the transaction has a currency and balance." />
          ) : null}

          <div className="grid grid-cols-[1fr_1fr] gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                Type
              </span>
              <div className="grid grid-cols-2 rounded-lg border border-line bg-surface-muted p-0.5">
                {(["expense", "income"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setKind(option)}
                    aria-pressed={kind === option}
                    className={`rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${
                      kind === option
                        ? "bg-surface text-accent shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {option === "expense" ? "Expense" : "Income"}
                  </button>
                ))}
              </div>
            </div>
            <Field
              label={`Amount (${currencyCode})`}
              error={
                parsedAmount && !parsedAmount.ok
                  ? parsedAmount.error
                  : amountText.trim().length > 0 && parsedAmount && parsedAmount.ok
                    ? parsedAmount.preview
                    : null
              }
              hint={amountText.trim().length === 0 ? "Try 42.50 or ₱1,250.50" : undefined}
            >
              <Input
                value={amountText}
                onChange={(event) => setAmountText(event.target.value)}
                placeholder="0.00"
                inputMode="decimal"
                autoFocus={!editing}
                className="amount-input text-lg font-semibold"
                aria-label="Amount"
              />
            </Field>
          </div>

          <Field label="Title">
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Weekly groceries"
              maxLength={160}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Account">
              <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                {accounts.length === 0 ? <option value="">No accounts</option> : null}
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currencyCode}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Category">
              <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                {eligibleCategories.length === 0 ? <option value="">No categories</option> : null}
                {eligibleCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Date">
              <Input
                value={dateText}
                onChange={(event) => setDateText(event.target.value)}
                placeholder="YYYY-MM-DD"
                inputMode="numeric"
              />
            </Field>
            <Field label="Merchant (optional)">
              <Input
                value={merchant}
                onChange={(event) => setMerchant(event.target.value)}
                placeholder="Shop or payee"
                maxLength={120}
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Tags (optional)" hint="Separate tags with commas">
              <Input
                value={tags}
                onChange={(event) => setTags(event.target.value)}
                placeholder="groceries, weekly"
                maxLength={500}
              />
            </Field>
            <Field label="Notes (optional)">
              <Input
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Optional note"
                maxLength={4000}
              />
            </Field>
          </div>

          {editing ? (
            <div className="rounded-lg border border-line bg-surface-muted/60 p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {detail && detail.items.length > 0 ? (
                  <CheckLine>
                    {detail.items.length} split {detail.items.length === 1 ? "item" : "items"}:{" "}
                    {detail.items.map((item) => item.name).join(", ")}
                  </CheckLine>
                ) : (
                  <span>No split items recorded.</span>
                )}
              </div>
              {detailReceipt ? (
                <div className="mt-3 rounded-lg border border-line bg-surface p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink">
                      <Paperclip size={12} className="text-info" />
                      Receipt
                    </span>
                  </div>
                  {receiptImageLoading ? (
                    <div className="flex h-40 items-center justify-center gap-2 text-xs text-muted">
                      <LoaderCircle size={14} className="animate-spin" />
                      Loading receipt image…
                    </div>
                  ) : receiptImageUrl ? (
                    <img
                      src={receiptImageUrl}
                      alt={`Receipt attached to ${title || "transaction"}`}
                      className="mx-auto max-h-72 rounded-lg border border-line bg-canvas object-contain"
                    />
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-canvas px-3 py-3 text-xs text-muted">
                      <span>
                        {receiptImageError ?? "Receipt image is not stored on this desktop yet."}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setReceiptReloadKey((value) => value + 1)}
                      >
                        Retry
                      </Button>
                    </div>
                  )}
                </div>
              ) : null}
              <p className="mt-2 text-[11px] leading-4 text-muted">
                Splits and receipts stay as recorded here. Your edits sync to your other devices.
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-line">
              <div className="flex items-center justify-between gap-3 border-b border-line bg-surface-muted/60 px-3 py-2">
                <div>
                  <div className="text-sm font-semibold text-ink">Split into items</div>
                  <div className="text-[11px] text-muted">Optional itemized lines; totals must match the amount.</div>
                </div>
                <Button
                  size="sm"
                  variant={splitsEnabled ? "secondary" : "ghost"}
                  onClick={() => {
                    const next = !splitsEnabled;
                    setSplitsEnabled(next);
                    if (next && splits.length === 0) addSplit();
                  }}
                >
                  {splitsEnabled ? "Turn off" : "Add splits"}
                </Button>
              </div>
              {splitsEnabled ? (
                <div className="flex flex-col gap-2 p-3">
                  {splits.map((split, index) => (
                    <div
                      key={split.key}
                      className="grid grid-cols-[minmax(0,1.4fr)_110px_minmax(0,1fr)_32px] items-center gap-2"
                    >
                      <Input
                        value={split.name}
                        onChange={(event) => updateSplit(split.key, { name: event.target.value })}
                        placeholder={`Item ${index + 1}`}
                        aria-label={`Split ${index + 1} name`}
                      />
                      <Input
                        value={split.amountText}
                        onChange={(event) =>
                          updateSplit(split.key, { amountText: event.target.value })
                        }
                        placeholder="0.00"
                        inputMode="decimal"
                        className="amount-input"
                        aria-label={`Split ${index + 1} amount`}
                      />
                      <Select
                        value={split.categoryId}
                        onChange={(event) =>
                          updateSplit(split.key, { categoryId: event.target.value })
                        }
                        aria-label={`Split ${index + 1} category`}
                      >
                        {eligibleCategories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.name}
                          </option>
                        ))}
                      </Select>
                      <button
                        type="button"
                        onClick={() =>
                          setSplits((current) => current.filter((item) => item.key !== split.key))
                        }
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-negative-soft hover:text-negative"
                        aria-label={`Remove split ${index + 1}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-3">
                    <Button size="sm" variant="ghost" onClick={addSplit}>
                      <Plus size={13} />
                      Add line
                    </Button>
                    <span
                      className={`text-xs ${
                        splitError
                          ? "text-negative"
                          : splitDifference === 0
                            ? "text-positive"
                            : "text-muted"
                      }`}
                    >
                      {splitError
                        ? splitError
                        : splitDifference === 0
                          ? "Split total matches the amount."
                          : splitDifference === null
                            ? "Enter an amount to compare splits."
                            : `Difference: ${minorToInput(splitDifference, currencyCode)} ${currencyCode}`}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
          <p className="text-[11px] text-muted">
            Tip: press <span className="font-mono">Ctrl/Cmd + Enter</span> to save.
          </p>
        </form>
      )}
    </Modal>
  );
}

function CheckLine({ children }: { children: React.ReactNode }) {
  return <span className="text-ink">{children}</span>;
}
