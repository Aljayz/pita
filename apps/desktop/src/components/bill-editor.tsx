import { useEffect, useState } from "react";
import { plainError } from "@pita/ui-tokens";
import { createRecurringBill, type AccountView, type CategoryView } from "../api";
import { todayYmd, tryParseAmount } from "../format";
import { Button, ErrorBanner, Field, Input, Modal, Select, Textarea } from "./primitives";

const CADENCE_UNITS = ["day", "week", "month", "year"] as const;

export function BillEditor({
  open,
  accounts,
  categories,
  onClose,
  onSaved,
}: {
  open: boolean;
  accounts: AccountView[];
  categories: CategoryView[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [amountText, setAmountText] = useState("");
  const [currencyCode, setCurrencyCode] = useState("PHP");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [merchant, setMerchant] = useState("");
  const [cadenceUnit, setCadenceUnit] = useState<(typeof CADENCE_UNITS)[number]>("month");
  const [cadenceInterval, setCadenceInterval] = useState("1");
  const [anchorDate, setAnchorDate] = useState(todayYmd());
  const [nextDueDate, setNextDueDate] = useState(todayYmd());
  const [remindDays, setRemindDays] = useState("3");
  const [remindTime, setRemindTime] = useState("09:00");
  const [autoPay, setAutoPay] = useState(false);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const today = todayYmd();
    setName("");
    setAmountText("");
    setCurrencyCode("PHP");
    setAccountId(accounts[0]?.id ?? "");
    const expenseCategory = categories.find(
      (category) => category.direction === "expense" || category.direction === "both",
    );
    setCategoryId(expenseCategory?.id ?? "");
    setMerchant("");
    setCadenceUnit("month");
    setCadenceInterval("1");
    setAnchorDate(today);
    setNextDueDate(today);
    setRemindDays("3");
    setRemindTime("09:00");
    setAutoPay(false);
    setNotes("");
    setError(null);
  }, [open, accounts, categories]);

  const currency = currencyCode.trim().toUpperCase();
  const parsed =
    amountText.trim().length > 0 && /^[A-Z]{3}$/.test(currency)
      ? tryParseAmount(amountText, currency)
      : null;

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (!name.trim()) {
      setError("Enter a bill name.");
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      setError("Enter a 3-letter currency code like PHP or USD.");
      return;
    }
    if (!parsed || !parsed.ok) {
      setError(parsed && !parsed.ok ? parsed.error : "Enter an amount.");
      return;
    }
    const interval = Number(cadenceInterval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
      setError("Repeat interval must be a whole number from 1 to 365.");
      return;
    }
    const days = Number(remindDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      setError("Remind days must be a whole number from 0 to 365.");
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(remindTime)) {
      setError("Enter the reminder time as HH:MM, for example 09:00.");
      return;
    }
    setSaving(true);
    try {
      await createRecurringBill({
        name: name.trim(),
        accountId: accountId || null,
        categoryId: categoryId || null,
        merchant: merchant.trim() || null,
        amountMinor: parsed.minor,
        currencyCode: currency,
        cadenceUnit,
        cadenceInterval: interval,
        anchorDateYmd: anchorDate.trim(),
        nextDueYmd: nextDueDate.trim(),
        remindDaysBefore: days,
        remindTimeHhmm: remindTime.trim(),
        isAutoPay: autoPay,
        isPaused: false,
        notes: notes.trim() || null,
      });
      onSaved("Recurring bill added.");
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the bill. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Add recurring bill"
      subtitle="Set up a repeating bill and when Pita should remind you."
      onClose={() => {
        if (!saving) onClose();
      }}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} loading={saving}>
            Save bill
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
        <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_100px] gap-4">
          <Field label="Bill name">
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Electricity bill"
              maxLength={120}
              autoFocus
            />
          </Field>
          <Field
            label={`Amount (${currency || "—"})`}
            error={parsed && !parsed.ok ? parsed.error : null}
            hint={parsed && parsed.ok ? parsed.preview : undefined}
          >
            <Input
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
              placeholder="0.00"
              inputMode="decimal"
              className="amount-input"
            />
          </Field>
          <Field label="Currency">
            <Input
              value={currencyCode}
              onChange={(event) =>
                setCurrencyCode(event.target.value.toUpperCase().slice(0, 3))
              }
              maxLength={3}
              className="font-mono"
            />
          </Field>
        </div>

        <div className="grid grid-cols-3 gap-4">
          <Field label="Account (optional)">
            <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">No linked account</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Category (optional)">
            <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">No linked category</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Merchant (optional)">
            <Input
              value={merchant}
              onChange={(event) => setMerchant(event.target.value)}
              placeholder="Meralco"
              maxLength={120}
            />
          </Field>
        </div>

        <div className="grid grid-cols-4 gap-4">
          <Field label="Repeats every">
            <Input
              value={cadenceInterval}
              onChange={(event) => setCadenceInterval(event.target.value)}
              inputMode="numeric"
              className="amount-input"
            />
          </Field>
          <Field label="Unit">
            <Select
              value={cadenceUnit}
              onChange={(event) =>
                setCadenceUnit(event.target.value as (typeof CADENCE_UNITS)[number])
              }
            >
              {CADENCE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                  {Number(cadenceInterval) === 1 ? "" : "s"}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Start date">
            <Input
              value={anchorDate}
              onChange={(event) => setAnchorDate(event.target.value)}
              placeholder="YYYY-MM-DD"
            />
          </Field>
          <Field label="Next due date">
            <Input
              value={nextDueDate}
              onChange={(event) => setNextDueDate(event.target.value)}
              placeholder="YYYY-MM-DD"
            />
          </Field>
        </div>

        <div className="grid grid-cols-3 gap-4">
          <Field label="Remind days before">
            <Input
              value={remindDays}
              onChange={(event) => setRemindDays(event.target.value)}
              inputMode="numeric"
              className="amount-input"
            />
          </Field>
          <Field label="Reminder time">
            <Input
              value={remindTime}
              onChange={(event) => setRemindTime(event.target.value)}
              placeholder="09:00"
              className="font-mono"
            />
          </Field>
          <label className="flex cursor-pointer items-center gap-2 self-end rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5">
            <input
              type="checkbox"
              checked={autoPay}
              onChange={(event) => setAutoPay(event.target.checked)}
              className="h-4 w-4 accent-[#0E6B4E]"
            />
            <span className="text-sm font-medium text-ink">Auto-pay</span>
          </label>
        </div>

        <Field label="Notes (optional)">
          <Textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Account number, plan details…"
            maxLength={4000}
          />
        </Field>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      </form>
    </Modal>
  );
}
