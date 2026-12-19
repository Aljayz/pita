import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { plainError } from "@pita/ui-tokens";
import { createBudget, type CategoryView } from "../api";
import { tryParseAmount } from "../format";
import { Button, ErrorBanner, Field, Input, Modal, Select } from "./primitives";

interface EnvelopeDraft {
  key: string;
  categoryId: string;
  limitText: string;
  thresholdText: string;
}

let envelopeCounter = 0;
function nextEnvelopeKey(): string {
  envelopeCounter += 1;
  return `env-${Date.now()}-${envelopeCounter}`;
}

export function BudgetEditor({
  open,
  categories,
  onClose,
  onSaved,
}: {
  open: boolean;
  categories: CategoryView[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const expenseCategories = useMemo(
    () =>
      categories.filter(
        (category) => category.direction === "expense" || category.direction === "both",
      ),
    [categories],
  );
  const [name, setName] = useState("");
  const [periodType, setPeriodType] = useState<"monthly" | "quarterly" | "annual">("monthly");
  const [currencyCode, setCurrencyCode] = useState("PHP");
  const [startDay, setStartDay] = useState("1");
  const [rollover, setRollover] = useState(true);
  const [totalLimitText, setTotalLimitText] = useState("");
  const [envelopes, setEnvelopes] = useState<EnvelopeDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setPeriodType("monthly");
    setCurrencyCode("PHP");
    setStartDay("1");
    setRollover(true);
    setTotalLimitText("");
    setEnvelopes([
      {
        key: nextEnvelopeKey(),
        categoryId: expenseCategories[0]?.id ?? "",
        limitText: "",
        thresholdText: "80",
      },
    ]);
    setError(null);
  }, [open, expenseCategories]);

  const currency = currencyCode.trim().toUpperCase();
  const currencyValid = /^[A-Z]{3}$/.test(currency);
  const parsedTotal =
    totalLimitText.trim().length > 0 && currencyValid
      ? tryParseAmount(totalLimitText, currency)
      : null;

  const addEnvelope = () => {
    const used = new Set(envelopes.map((envelope) => envelope.categoryId));
    const nextCategory = expenseCategories.find((category) => !used.has(category.id));
    setEnvelopes((current) => [
      ...current,
      {
        key: nextEnvelopeKey(),
        categoryId: nextCategory?.id ?? expenseCategories[0]?.id ?? "",
        limitText: "",
        thresholdText: "80",
      },
    ]);
  };

  const updateEnvelope = (key: string, patch: Partial<EnvelopeDraft>) => {
    setEnvelopes((current) =>
      current.map((envelope) => (envelope.key === key ? { ...envelope, ...patch } : envelope)),
    );
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (!name.trim()) {
      setError("Enter a budget name.");
      return;
    }
    if (!currencyValid) {
      setError("Enter a 3-letter currency code like PHP or USD.");
      return;
    }
    const parsedStartDay = periodType === "monthly" ? Number(startDay) : 1;
    if (!Number.isInteger(parsedStartDay) || parsedStartDay < 1 || parsedStartDay > 31) {
      setError("Start day must be a whole number from 1 to 31.");
      return;
    }
    if (parsedTotal && !parsedTotal.ok) {
      setError(`Total limit: ${parsedTotal.error}`);
      return;
    }
    if (parsedTotal && parsedTotal.ok && parsedTotal.minor < 0) {
      setError("Total limit cannot be negative.");
      return;
    }
    if (envelopes.length === 0) {
      setError("Add at least one category limit.");
      return;
    }

    const seenCategories = new Set<string>();
    const preparedAllocations = [];
    let envelopeSum = 0;
    for (const [index, envelope] of envelopes.entries()) {
      if (!envelope.categoryId) {
        setError(`Category limit ${index + 1} needs a category.`);
        return;
      }
      if (seenCategories.has(envelope.categoryId)) {
        setError("Each category can appear only once per budget.");
        return;
      }
      seenCategories.add(envelope.categoryId);
      const parsedLimit = tryParseAmount(envelope.limitText, currency);
      if (!parsedLimit.ok) {
        setError(`Category limit ${index + 1}: ${parsedLimit.error}`);
        return;
      }
      if (parsedLimit.minor < 0) {
        setError(`Category limit ${index + 1} cannot be negative.`);
        return;
      }
      const threshold = Number(envelope.thresholdText);
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
        setError(`Category limit ${index + 1} alert percentage must be between 1 and 100.`);
        return;
      }
      envelopeSum += parsedLimit.minor;
      preparedAllocations.push({
        categoryId: envelope.categoryId,
        limitMinor: parsedLimit.minor,
        alertThresholdPct: threshold,
      });
    }
    if (parsedTotal && parsedTotal.ok && envelopeSum > parsedTotal.minor) {
      setError("Category limits add up to more than the total limit.");
      return;
    }

    setSaving(true);
    try {
      await createBudget({
        name: name.trim(),
        periodType,
        startDay: parsedStartDay,
        currencyCode: currency,
        rolloverEnabled: rollover,
        totalLimitMinor: parsedTotal && parsedTotal.ok ? parsedTotal.minor : null,
        allocations: preparedAllocations,
      });
      onSaved("Budget created.");
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the budget. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="New budget"
      subtitle="Set spending limits for one or more categories. Unused money can roll over to the next period."
      onClose={() => {
        if (!saving) onClose();
      }}
      widthClass="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} loading={saving}>
            Save budget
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
        <div className="grid grid-cols-[minmax(0,1.5fr)_140px_90px_110px_140px] gap-4">
          <Field label="Budget name">
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Household budget"
              maxLength={120}
              autoFocus
            />
          </Field>
          <Field label="Period">
            <Select
              value={periodType}
              onChange={(event) =>
                setPeriodType(event.target.value as "monthly" | "quarterly" | "annual")
              }
              aria-label="Budget period"
            >
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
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
          <Field label="Start day">
            <Input
              value={periodType === "monthly" ? startDay : "1"}
              onChange={(event) => setStartDay(event.target.value)}
              inputMode="numeric"
              disabled={periodType !== "monthly"}
              className="amount-input"
            />
          </Field>
          <Field label="Total limit (optional)" error={parsedTotal && !parsedTotal.ok ? "Invalid" : null}>
            <Input
              value={totalLimitText}
              onChange={(event) => setTotalLimitText(event.target.value)}
              placeholder="Auto"
              inputMode="decimal"
              className="amount-input"
            />
          </Field>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5">
          <input
            type="checkbox"
            checked={rollover}
            onChange={(event) => setRollover(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#0E6B4E]"
          />
          <span>
            <span className="block text-sm font-semibold text-ink">Roll over unspent amounts</span>
            <span className="block text-xs text-muted">
              Unspent envelope balance from the previous period adds to this period's target.
            </span>
          </span>
        </label>

        <div className="rounded-lg border border-line">
          <div className="flex items-center justify-between border-b border-line bg-surface-muted/60 px-3 py-2">
            <div>
              <div className="text-sm font-semibold text-ink">Category limits</div>
              <div className="text-[11px] text-muted">
                Each limit applies to one expense category for the {periodType} period.
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={addEnvelope}>
              <Plus size={13} />
              Add limit
            </Button>
          </div>
          <div className="flex flex-col gap-2 p-3">
            {envelopes.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted">
                No limits yet. Add at least one category limit.
              </p>
            ) : null}
            {envelopes.map((envelope, index) => (
              <div
                key={envelope.key}
                className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_100px_32px] items-end gap-2"
              >
                <Field label={index === 0 ? "Category" : ""}>
                  <Select
                    value={envelope.categoryId}
                    onChange={(event) =>
                      updateEnvelope(envelope.key, { categoryId: event.target.value })
                    }
                    aria-label={`Category limit ${index + 1} category`}
                  >
                    {expenseCategories.length === 0 ? (
                      <option value="">No expense categories</option>
                    ) : null}
                    {expenseCategories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={
                    index === 0
                      ? `${periodType === "quarterly" ? "Quarterly" : periodType === "annual" ? "Annual" : "Monthly"} limit (${currency || "—"})`
                      : ""
                  }
                >
                  <Input
                    value={envelope.limitText}
                    onChange={(event) =>
                      updateEnvelope(envelope.key, { limitText: event.target.value })
                    }
                    placeholder="0.00"
                    inputMode="decimal"
                    className="amount-input"
                    aria-label={`Category limit ${index + 1} ${periodType} limit`}
                  />
                </Field>
                <Field label={index === 0 ? "Alert %" : ""}>
                  <Input
                    value={envelope.thresholdText}
                    onChange={(event) =>
                      updateEnvelope(envelope.key, { thresholdText: event.target.value })
                    }
                    inputMode="numeric"
                    className="amount-input"
                    aria-label={`Category limit ${index + 1} alert percentage`}
                  />
                </Field>
                <button
                  type="button"
                  onClick={() =>
                    setEnvelopes((current) =>
                      current.filter((item) => item.key !== envelope.key),
                    )
                  }
                  className="mb-1 flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-negative-soft hover:text-negative"
                  aria-label={`Remove category limit ${index + 1}`}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      </form>
    </Modal>
  );
}
