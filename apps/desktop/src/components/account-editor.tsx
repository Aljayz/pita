import { useEffect, useState } from "react";
import { createAccount } from "../api";
import { tryParseAmount } from "../format";
import { Button, ErrorBanner, Field, Input, Modal, Select } from "./primitives";

const INSTITUTION_KINDS = ["bank", "ewallet", "cash", "credit", "investment", "other"] as const;
const ACCOUNT_TYPES = ["checking", "savings", "ewallet", "cash", "credit_card", "loan"] as const;

export function AccountEditor({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [institutionName, setInstitutionName] = useState("");
  const [institutionKind, setInstitutionKind] = useState<string>("bank");
  const [accountName, setAccountName] = useState("");
  const [accountType, setAccountType] = useState<string>("checking");
  const [currencyCode, setCurrencyCode] = useState("PHP");
  const [openingText, setOpeningText] = useState("0");
  const [includeInNetWorth, setIncludeInNetWorth] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setInstitutionName("");
    setInstitutionKind("bank");
    setAccountName("");
    setAccountType("checking");
    setCurrencyCode("PHP");
    setOpeningText("0");
    setIncludeInNetWorth(true);
    setError(null);
  }, [open]);

  const currency = currencyCode.trim().toUpperCase();
  const parsed =
    openingText.trim().length > 0 && /^[A-Z]{3}$/.test(currency)
      ? tryParseAmount(openingText, currency)
      : null;

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (!institutionName.trim()) {
      setError("Enter the bank, e-wallet or cash source name.");
      return;
    }
    if (!accountName.trim()) {
      setError("Enter an account name.");
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      setError("Currency must be a 3-letter ISO-4217 code, e.g. PHP or USD.");
      return;
    }
    if (!parsed || !parsed.ok) {
      setError(parsed && !parsed.ok ? parsed.error : "Enter an opening balance.");
      return;
    }
    setSaving(true);
    try {
      await createAccount({
        institutionName: institutionName.trim(),
        institutionKind,
        accountName: accountName.trim(),
        accountType,
        currencyCode: currency,
        openingBalanceMinor: parsed.minor,
        includeInNetWorth,
      });
      onSaved("Account added.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Add account"
      subtitle="Institution and account rows are written together with local HLC deltas."
      onClose={() => {
        if (!saving) onClose();
      }}
      widthClass="max-w-xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} loading={saving}>
            Save account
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
        <div className="grid grid-cols-2 gap-4">
          <Field label="Institution or source">
            <Input
              value={institutionName}
              onChange={(event) => setInstitutionName(event.target.value)}
              placeholder="BPI, GCash, Cash wallet"
              maxLength={120}
              autoFocus
            />
          </Field>
          <Field label="Institution kind">
            <Select
              value={institutionKind}
              onChange={(event) => setInstitutionKind(event.target.value)}
            >
              {INSTITUTION_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Account name">
            <Input
              value={accountName}
              onChange={(event) => setAccountName(event.target.value)}
              placeholder="Everyday checking"
              maxLength={120}
            />
          </Field>
          <Field label="Account type">
            <Select
              value={accountType}
              onChange={(event) => setAccountType(event.target.value)}
            >
              {ACCOUNT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type.replace("_", " ")}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-[120px_1fr] gap-4">
          <Field label="Currency">
            <Input
              value={currencyCode}
              onChange={(event) =>
                setCurrencyCode(event.target.value.toUpperCase().slice(0, 3))
              }
              placeholder="PHP"
              maxLength={3}
              className="font-mono"
            />
          </Field>
          <Field
            label={`Opening balance (${currency || "—"})`}
            error={parsed && !parsed.ok ? parsed.error : null}
            hint={
              parsed && parsed.ok
                ? `${parsed.minor} minor units · ${parsed.preview}`
                : "Stored as integer minor units"
            }
          >
            <Input
              value={openingText}
              onChange={(event) => setOpeningText(event.target.value)}
              placeholder="0.00"
              inputMode="decimal"
              className="amount-input"
            />
          </Field>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5">
          <input
            type="checkbox"
            checked={includeInNetWorth}
            onChange={(event) => setIncludeInNetWorth(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#0E6B4E]"
          />
          <span>
            <span className="block text-sm font-semibold text-ink">Include in net worth</span>
            <span className="block text-xs text-muted">
              Turn off for tracking-only or borrowed-money accounts.
            </span>
          </span>
        </label>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      </form>
    </Modal>
  );
}
