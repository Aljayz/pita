import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { plainError } from "@pita/ui-tokens";
import { createTransfer, type AccountView } from "../api";
import { msFromDateInput, todayInput, tryParseAmount } from "../format";
import { Button, ErrorBanner, Field, Input, Modal, Select, Textarea } from "./primitives";

export function TransferEditor({
  open,
  accounts,
  initialFromAccountId = null,
  onClose,
  onSaved,
}: {
  open: boolean;
  accounts: AccountView[];
  initialFromAccountId?: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [dateText, setDateText] = useState(todayInput());
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const requested = accounts.find((account) => account.id === initialFromAccountId);
    const fromId = requested?.id ?? accounts[0]?.id ?? "";
    const toId = accounts.find((account) => account.id !== fromId)?.id ?? "";
    setFromAccountId(fromId);
    setToAccountId(toId);
    setAmountText("");
    setDateText(todayInput());
    setNotes("");
    setError(null);
  }, [open, accounts, initialFromAccountId]);

  const fromAccount = useMemo(
    () => accounts.find((account) => account.id === fromAccountId) ?? null,
    [accounts, fromAccountId],
  );
  const toAccount = useMemo(
    () => accounts.find((account) => account.id === toAccountId) ?? null,
    [accounts, toAccountId],
  );
  const currency = fromAccount?.currencyCode ?? "PHP";
  const mismatch = Boolean(
    fromAccount && toAccount && fromAccount.currencyCode !== toAccount.currencyCode,
  );
  const parsed = amountText.trim().length > 0 ? tryParseAmount(amountText, currency) : null;
  const canSave =
    accounts.length >= 2 &&
    Boolean(fromAccount) &&
    Boolean(toAccount) &&
    fromAccount?.id !== toAccount?.id &&
    !mismatch &&
    parsed?.ok === true;

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (!fromAccount || !toAccount) {
      setError("Choose both accounts for the transfer.");
      return;
    }
    if (fromAccount.id === toAccount.id) {
      setError("Choose two different accounts for the transfer.");
      return;
    }
    if (fromAccount.currencyCode !== toAccount.currencyCode) {
      setError("Choose two accounts with the same currency for a transfer.");
      return;
    }
    if (!parsed || !parsed.ok) {
      setError(parsed && !parsed.ok ? parsed.error : "Enter the transfer amount.");
      return;
    }
    if (parsed.minor <= 0) {
      setError("Transfer amount must be greater than zero.");
      return;
    }
    const occurredAt = msFromDateInput(dateText);
    if (occurredAt === null) {
      setError("Use a date in YYYY-MM-DD format.");
      return;
    }
    setSaving(true);
    try {
      await createTransfer({
        fromAccountId: fromAccount.id,
        toAccountId: toAccount.id,
        amountMinor: parsed.minor,
        occurredAt,
        notes: notes.trim() || null,
      });
      onSaved("Transfer saved. Both account balances are updated.");
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the transfer. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="New transfer"
      subtitle="Move money between two accounts with the same currency."
      onClose={() => {
        if (!saving) onClose();
      }}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            loading={saving}
            disabled={!canSave}
          >
            Save transfer
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        {accounts.length < 2 ? (
          <div className="rounded-lg border border-dashed border-line bg-surface-muted/50 px-3 py-2.5 text-xs leading-5 text-muted">
            Add at least two accounts before making a transfer.
          </div>
        ) : null}

        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
          <Field label="From account">
            <Select
              value={fromAccountId}
              onChange={(event) => {
                const nextId = event.target.value;
                setFromAccountId(nextId);
                if (nextId === toAccountId) {
                  setToAccountId(accounts.find((account) => account.id !== nextId)?.id ?? "");
                }
              }}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.currencyCode}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            size="sm"
            className="mb-[2px] h-9 w-9 px-0"
            aria-label="Swap accounts"
            title="Swap accounts"
            onClick={() => {
              setFromAccountId(toAccountId);
              setToAccountId(fromAccountId);
            }}
            disabled={!fromAccountId || !toAccountId}
          >
            <ArrowLeftRight size={14} />
          </Button>
          <Field label="To account">
            <Select
              value={toAccountId}
              onChange={(event) => setToAccountId(event.target.value)}
            >
              {accounts
                .filter((account) => account.id !== fromAccountId)
                .map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currencyCode}
                  </option>
                ))}
            </Select>
          </Field>
        </div>

        {mismatch ? (
          <div className="rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning">
            These accounts use different currencies. Choose two accounts with the same currency
            to keep both balances correct.
          </div>
        ) : null}

        <div className="grid grid-cols-[1fr_170px] gap-4">
          <Field
            label={`Amount (${currency})`}
            error={parsed && !parsed.ok ? parsed.error : null}
            hint={parsed && parsed.ok ? parsed.preview : "Enter the transfer amount"}
          >
            <Input
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
              placeholder="0.00"
              inputMode="decimal"
              className="amount-input"
              autoFocus
            />
          </Field>
          <Field label="Date">
            <Input
              value={dateText}
              onChange={(event) => setDateText(event.target.value)}
              placeholder="YYYY-MM-DD"
            />
          </Field>
        </div>

        <Field label="Notes">
          <Textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional note"
            maxLength={4000}
          />
        </Field>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      </form>
    </Modal>
  );
}
