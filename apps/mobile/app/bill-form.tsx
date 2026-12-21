import { useMemo, useState } from "react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { CircleAlert } from "lucide-react-native";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { formatMinor, minorToMajorString } from "@pita/shared-schema/currency";
import { parseUserAmountToMinor } from "@pita/shared-schema/finance";
import { plainError } from "@pita/ui-tokens";
import { DropdownSelect, type DropdownOption } from "../src/components/dropdown-select";
import {
  createRecurringBill,
  getRecurringBill,
  updateRecurringBill,
} from "../src/domain/bills";
import {
  formatLocalDateInput,
  listAccounts,
  listCategories,
  parseLocalDateInput,
} from "../src/domain/queries";
import type { BillCadenceUnit } from "../src/domain/types";
import { useTheme } from "../src/theme/theme";

const CADENCE_OPTIONS: readonly DropdownOption<BillCadenceUnit>[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

function SectionTitle({ children }: { children: string }) {
  return (
    <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>
  );
}

function cleanYmd(value: string, label: string): string {
  const trimmed = value.trim();
  try {
    parseLocalDateInput(trimmed);
  } catch {
    throw new Error(`${label} must be a valid date in YYYY-MM-DD format.`);
  }
  return trimmed;
}

function ToggleRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
    >
      <View className="flex-1 pr-3">
        <Text className="text-sm font-semibold text-ink">{label}</Text>
        <Text className="mt-0.5 text-xs leading-4 text-muted">{hint}</Text>
      </View>
      <View className={`h-6 w-11 justify-center rounded-full px-0.5 ${value ? "bg-accent" : "bg-line"}`}>
        <View
          className={`h-5 w-5 rounded-full bg-accent-foreground ${value ? "self-end" : "self-start"}`}
        />
      </View>
    </Pressable>
  );
}

export default function BillFormScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ id?: string }>();
  const editingId = typeof params.id === "string" && params.id.length > 0 ? params.id : undefined;

  const initialBill = useMemo(() => {
    if (!editingId) return null;
    try {
      return getRecurringBill(editingId);
    } catch {
      return null;
    }
  }, [editingId]);

  const accounts = useMemo(() => {
    try {
      return listAccounts();
    } catch {
      return [];
    }
  }, []);
  const categories = useMemo(() => {
    try {
      return listCategories().filter(
        (category) => category.direction === "expense" || category.direction === "both",
      );
    } catch {
      return [];
    }
  }, []);

  const today = formatLocalDateInput(Date.now());
  const [name, setName] = useState(initialBill?.name ?? "");
  const [amountText, setAmountText] = useState(
    initialBill ? minorToMajorString(initialBill.amountMinor, initialBill.currencyCode) : "",
  );
  const [accountId, setAccountId] = useState<string | null>(initialBill?.accountId ?? null);
  const [categoryId, setCategoryId] = useState<string | null>(initialBill?.categoryId ?? null);
  const [currencyCode, setCurrencyCode] = useState(
    initialBill?.currencyCode ?? accounts[0]?.currencyCode ?? "PHP",
  );
  const [merchant, setMerchant] = useState(initialBill?.merchant ?? "");
  const [cadenceUnit, setCadenceUnit] = useState<BillCadenceUnit>(
    initialBill?.cadenceUnit ?? "month",
  );
  const [cadenceIntervalText, setCadenceIntervalText] = useState(
    String(initialBill?.cadenceInterval ?? 1),
  );
  const [anchorDateYmd, setAnchorDateYmd] = useState(initialBill?.anchorDateYmd ?? today);
  const [nextDueYmd, setNextDueYmd] = useState(initialBill?.nextDueYmd ?? today);
  const [remindDaysText, setRemindDaysText] = useState(
    String(initialBill?.remindDaysBefore ?? 3),
  );
  const [remindTimeHhmm, setRemindTimeHhmm] = useState(initialBill?.remindTimeHhmm ?? "09:00");
  const [isAutoPay, setIsAutoPay] = useState((initialBill?.isAutoPay ?? 0) === 1);
  const [isPaused, setIsPaused] = useState((initialBill?.isPaused ?? 0) === 1);
  const [notes, setNotes] = useState(initialBill?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedCurrency = currencyCode.trim().toUpperCase();
  const normalizedAmountPreview = (() => {
    if (amountText.trim().length === 0) return "Enter the bill amount.";
    try {
      return formatMinor(parseUserAmountToMinor(amountText, normalizedCurrency), normalizedCurrency);
    } catch {
      return "Enter an amount like 1250.50.";
    }
  })();

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (name.trim().length === 0) throw new Error("Enter a bill name.");
      if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
        throw new Error("Enter a 3-letter currency code like PHP or USD.");
      }
      if (amountText.trim().length === 0) throw new Error("Enter the bill amount.");
      const amountMinor = parseUserAmountToMinor(amountText, normalizedCurrency);
      if (amountMinor < 0) throw new Error("Bill amount cannot be negative.");
      const cadenceInterval = Number(cadenceIntervalText);
      if (!Number.isInteger(cadenceInterval) || cadenceInterval < 1 || cadenceInterval > 365) {
        throw new Error("Repeat interval must be a whole number from 1 to 365.");
      }
      const anchor = cleanYmd(anchorDateYmd, "Start date");
      const nextDue = cleanYmd(nextDueYmd, "Next due date");
      const remindDaysBefore = Number(remindDaysText);
      if (!Number.isInteger(remindDaysBefore) || remindDaysBefore < 0 || remindDaysBefore > 365) {
        throw new Error("Reminder days must be a whole number from 0 to 365.");
      }
      const remindTime = remindTimeHhmm.trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(remindTime)) {
        throw new Error("Reminder time must use 24-hour HH:MM, for example 09:00.");
      }

      const input = {
        name: name.trim(),
        accountId,
        categoryId,
        merchant: merchant.trim() || null,
        amountMinor,
        currencyCode: normalizedCurrency,
        cadenceUnit,
        cadenceInterval,
        anchorDateYmd: anchor,
        nextDueYmd: nextDue,
        remindDaysBefore,
        remindTimeHhmm: remindTime,
        isAutoPay,
        isPaused,
        notes: notes.trim() || null,
      };
      if (editingId) {
        await updateRecurringBill(editingId, input);
      } else {
        await createRecurringBill(input);
      }
      router.back();
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the bill. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  if (editingId && !initialBill) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-canvas px-6">
        <CircleAlert size={24} color={palette.negative} />
        <Text className="text-base font-semibold text-ink">Bill not found</Text>
        <Text className="text-center text-sm text-muted">
          It may have been deleted on this device or on your other device.
        </Text>
        <Pressable
          onPress={() => router.back()}
          className="rounded-lg bg-accent px-4 py-2 active:opacity-85"
        >
          <Text className="text-sm font-semibold text-accent-foreground">Go back</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: editingId ? "Edit bill" : "New bill" }} />
      <View className="flex-1 bg-canvas">
        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            className="flex-1"
            contentContainerStyle={{ padding: 20, paddingBottom: 36, gap: 20 }}
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
          >
            <View className="gap-2">
              <SectionTitle>Bill name</SectionTitle>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Electricity bill"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Bill name"
              />
            </View>

            <View className="gap-2">
              <SectionTitle>Amount</SectionTitle>
              <View className="flex-row items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                <Text className="text-base font-semibold text-muted">{normalizedCurrency}</Text>
                <TextInput
                  value={amountText}
                  onChangeText={setAmountText}
                  placeholder="0.00"
                  placeholderTextColor={palette.muted}
                  keyboardType="decimal-pad"
                  className="flex-1 py-1 text-xl font-semibold text-ink"
                  style={{ fontVariant: ["tabular-nums"] }}
                  accessibilityLabel="Bill amount"
                />
              </View>
              <Text className="text-xs text-muted">{normalizedAmountPreview}</Text>
            </View>

            <View className="gap-2">
              <SectionTitle>Account and category</SectionTitle>
              <DropdownSelect
                title="Account"
                value={accountId}
                options={accounts.map((account) => ({
                  value: account.id,
                  label: `${account.name} · ${account.currencyCode}`,
                }))}
                onChange={(next) => {
                  setAccountId(next);
                  const selected = accounts.find((account) => account.id === next);
                  if (selected) setCurrencyCode(selected.currencyCode);
                }}
                placeholder="Select account"
                allOptionLabel="No account"
                searchable={accounts.length > 6}
              />
              <DropdownSelect
                title="Category"
                value={categoryId}
                options={categories.map((category) => ({
                  value: category.id,
                  label: category.name,
                  color: category.colorHex,
                }))}
                onChange={setCategoryId}
                placeholder="Select category"
                allOptionLabel="No category"
                searchable={categories.length > 6}
              />
              {!accountId || !categoryId ? (
                <Text className="text-xs leading-4 text-warning">
                  Choose an account and category now so Mark Paid can create the linked expense.
                </Text>
              ) : null}
            </View>

            {!accountId ? (
              <View className="gap-2">
                <SectionTitle>Currency</SectionTitle>
                <TextInput
                  value={currencyCode}
                  onChangeText={(value) => setCurrencyCode(value.toUpperCase().slice(0, 3))}
                  placeholder="PHP"
                  placeholderTextColor={palette.muted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={3}
                  className="w-28 rounded-xl border border-line bg-surface px-4 py-3 text-base font-semibold text-ink"
                  accessibilityLabel="Bill currency"
                />
              </View>
            ) : null}

            <View className="gap-2">
              <SectionTitle>Repeat schedule</SectionTitle>
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <DropdownSelect
                    title="Repeat unit"
                    value={cadenceUnit}
                    options={CADENCE_OPTIONS}
                    onChange={(next) => {
                      if (next) setCadenceUnit(next);
                    }}
                  />
                </View>
                <TextInput
                  value={cadenceIntervalText}
                  onChangeText={setCadenceIntervalText}
                  keyboardType="number-pad"
                  placeholder="1"
                  placeholderTextColor={palette.muted}
                  className="w-24 rounded-xl border border-line bg-surface px-3 py-2.5 text-sm font-semibold text-ink"
                  accessibilityLabel="Repeat interval"
                />
              </View>
              <View className="flex-row gap-2">
                <View className="flex-1 gap-1.5">
                  <Text className="text-xs text-muted">Start date</Text>
                  <TextInput
                    value={anchorDateYmd}
                    onChangeText={setAnchorDateYmd}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={palette.muted}
                    className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink"
                    accessibilityLabel="Bill start date"
                  />
                </View>
                <View className="flex-1 gap-1.5">
                  <Text className="text-xs text-muted">Next due date</Text>
                  <TextInput
                    value={nextDueYmd}
                    onChangeText={setNextDueYmd}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={palette.muted}
                    className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink"
                    accessibilityLabel="Next due date"
                  />
                </View>
              </View>
              <Pressable
                onPress={() => {
                  setAnchorDateYmd(today);
                  setNextDueYmd(today);
                }}
                className="self-start rounded-lg border border-line bg-surface px-3 py-1.5 active:bg-surface-muted"
              >
                <Text className="text-xs font-semibold text-accent">Use today for both dates</Text>
              </Pressable>
            </View>

            <View className="gap-2">
              <SectionTitle>Reminder</SectionTitle>
              <View className="flex-row gap-2">
                <View className="flex-1 gap-1.5">
                  <Text className="text-xs text-muted">Days before</Text>
                  <TextInput
                    value={remindDaysText}
                    onChangeText={setRemindDaysText}
                    keyboardType="number-pad"
                    className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink"
                    accessibilityLabel="Reminder days before"
                  />
                </View>
                <View className="flex-1 gap-1.5">
                  <Text className="text-xs text-muted">Time (HH:MM)</Text>
                  <TextInput
                    value={remindTimeHhmm}
                    onChangeText={setRemindTimeHhmm}
                    placeholder="09:00"
                    placeholderTextColor={palette.muted}
                    className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink"
                    accessibilityLabel="Reminder time"
                  />
                </View>
              </View>
            </View>

            <View className="gap-2">
              <SectionTitle>Details</SectionTitle>
              <TextInput
                value={merchant}
                onChangeText={setMerchant}
                placeholder="Merchant (optional)"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Bill merchant"
              />
              <TextInput
                value={notes}
                onChangeText={setNotes}
                placeholder="Notes (optional)"
                placeholderTextColor={palette.muted}
                multiline
                maxLength={2000}
                className="min-h-[80px] rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                textAlignVertical="top"
                accessibilityLabel="Bill notes"
              />
            </View>

            <View className="gap-2">
              <ToggleRow
                label="Auto-pay"
                hint="Mark this bill as paid automatically by its merchant."
                value={isAutoPay}
                onChange={setIsAutoPay}
              />
              <ToggleRow
                label="Paused"
                hint="Paused bills are hidden from upcoming occurrences and cannot be marked paid."
                value={isPaused}
                onChange={setIsPaused}
              />
            </View>

            {error ? (
              <View className="flex-row items-start gap-2 rounded-xl bg-negative-soft px-3 py-3">
                <CircleAlert size={17} color={palette.negative} />
                <Text selectable className="flex-1 text-sm text-negative">
                  {error}
                </Text>
              </View>
            ) : null}

            <View className="flex-row gap-3">
              <Pressable
                accessibilityRole="button"
                onPress={() => router.back()}
                disabled={saving}
                className="flex-1 items-center rounded-xl border border-line bg-surface py-3 active:bg-surface-muted disabled:opacity-60"
              >
                <Text className="text-sm font-semibold text-ink">Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => void handleSave()}
                className="flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85 disabled:opacity-50"
              >
                {saving ? <ActivityIndicator size="small" color={palette.onAccent} /> : null}
                <Text className="text-sm font-semibold text-accent-foreground">
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save bill"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
