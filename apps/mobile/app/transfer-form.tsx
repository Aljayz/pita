import { useMemo, useState } from "react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeftRight, CircleAlert } from "lucide-react-native";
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
import { DropdownSelect } from "../src/components/dropdown-select";
import {
  formatLocalDateInput,
  listAccounts,
  parseLocalDateInput,
} from "../src/domain/queries";
import { createTransfer, getTransferGroup, updateTransfer } from "../src/domain/transfers";
import { useTheme } from "../src/theme/theme";

function SectionTitle({ children }: { children: string }) {
  return (
    <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>
  );
}

export default function TransferFormScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ id?: string; fromAccountId?: string }>();
  const editingId = typeof params.id === "string" && params.id.length > 0 ? params.id : undefined;

  const initialTransfer = useMemo(() => {
    if (!editingId) return null;
    try {
      return getTransferGroup(editingId);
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

  const requestedFrom = accounts.find((account) => account.id === params.fromAccountId);
  const defaultFromId = initialTransfer?.fromAccountId ?? requestedFrom?.id ?? accounts[0]?.id ?? "";
  const defaultToId =
    initialTransfer?.toAccountId ??
    accounts.find((account) => account.id !== defaultFromId)?.id ??
    "";
  const fromAccount = accounts.find((account) => account.id === defaultFromId) ?? null;
  const initialCurrency =
    initialTransfer?.currencyCode ?? fromAccount?.currencyCode ?? "PHP";

  const [fromAccountId, setFromAccountId] = useState(defaultFromId);
  const [toAccountId, setToAccountId] = useState(defaultToId);
  const [amountText, setAmountText] = useState(
    initialTransfer
      ? minorToMajorString(initialTransfer.amountMinor, initialCurrency)
      : "",
  );
  const [dateText, setDateText] = useState(
    initialTransfer ? formatLocalDateInput(initialTransfer.occurredAt) : formatLocalDateInput(Date.now()),
  );
  const [notes, setNotes] = useState(initialTransfer?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedFrom = accounts.find((account) => account.id === fromAccountId) ?? null;
  const selectedTo = accounts.find((account) => account.id === toAccountId) ?? null;
  const currency = selectedFrom?.currencyCode ?? "PHP";
  const mismatch =
    selectedFrom && selectedTo && selectedFrom.currencyCode !== selectedTo.currencyCode;
  const amountPreview = (() => {
    if (amountText.trim().length === 0) return "Enter the transfer amount.";
    try {
      return formatMinor(parseUserAmountToMinor(amountText, currency), currency);
    } catch {
      return "Enter an amount like 1250.50.";
    }
  })();

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (!selectedFrom || !selectedTo) {
        throw new Error("Choose both accounts for the transfer.");
      }
      if (selectedFrom.id === selectedTo.id) {
        throw new Error("Choose two different accounts for the transfer.");
      }
      if (selectedFrom.currencyCode !== selectedTo.currencyCode) {
        throw new Error("Choose two accounts with the same currency for a transfer.");
      }
      if (amountText.trim().length === 0) throw new Error("Enter the transfer amount.");
      const amountMinor = parseUserAmountToMinor(amountText, selectedFrom.currencyCode);
      if (amountMinor <= 0) throw new Error("Transfer amount must be greater than zero.");
      let occurredAt: number;
      try {
        occurredAt = parseLocalDateInput(dateText);
      } catch (dateError) {
        throw new Error(
          dateError instanceof Error ? dateError.message : "Use a date in YYYY-MM-DD format.",
        );
      }
      const input = {
        fromAccountId: selectedFrom.id,
        toAccountId: selectedTo.id,
        amountMinor,
        occurredAt,
        notes: notes.trim() || null,
      };
      if (editingId) {
        await updateTransfer(editingId, input);
      } else {
        await createTransfer(input);
      }
      router.back();
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the transfer. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  if (editingId && !initialTransfer) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-canvas px-6">
        <CircleAlert size={24} color={palette.negative} />
        <Text className="text-base font-semibold text-ink">Transfer not found</Text>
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
      <Stack.Screen options={{ title: editingId ? "Edit transfer" : "New transfer" }} />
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
            {accounts.length < 2 ? (
              <View className="rounded-xl border border-dashed border-line bg-surface p-4">
                <Text className="text-sm font-semibold text-ink">Two accounts needed</Text>
                <Text className="mt-1 text-sm leading-5 text-muted">
                  Add at least two accounts before making a transfer.
                </Text>
              </View>
            ) : null}

            <View className="gap-2">
              <SectionTitle>From account</SectionTitle>
              <DropdownSelect
                title="From account"
                value={fromAccountId || null}
                options={accounts.map((account) => ({
                  value: account.id,
                  label: `${account.name} · ${account.currencyCode}`,
                }))}
                onChange={(next) => {
                  const nextId = next ?? "";
                  setFromAccountId(nextId);
                  if (nextId === toAccountId) {
                    const alternate = accounts.find((account) => account.id !== nextId);
                    setToAccountId(alternate?.id ?? "");
                  }
                }}
                placeholder="Select account"
                searchable={accounts.length > 6}
              />
            </View>

            <View className="gap-2">
              <SectionTitle>To account</SectionTitle>
              <DropdownSelect
                title="To account"
                value={toAccountId || null}
                options={accounts
                  .filter((account) => account.id !== fromAccountId)
                  .map((account) => ({
                    value: account.id,
                    label: `${account.name} · ${account.currencyCode}`,
                  }))}
                onChange={(next) => setToAccountId(next ?? "")}
                placeholder="Select account"
                searchable={accounts.length > 6}
              />
            </View>

            <Pressable
              accessibilityRole="button"
              disabled={!fromAccountId || !toAccountId}
              onPress={() => {
                setFromAccountId(toAccountId);
                setToAccountId(fromAccountId);
              }}
              className="flex-row items-center justify-center gap-2 self-center rounded-lg border border-line bg-surface px-3 py-2 active:bg-surface-muted disabled:opacity-50"
            >
              <ArrowLeftRight size={14} color={palette.accent} />
              <Text className="text-xs font-semibold text-accent">Swap accounts</Text>
            </Pressable>

            {mismatch ? (
              <View className="rounded-xl border border-warning/30 bg-warning-soft px-3 py-3">
                <Text className="text-xs leading-4 text-warning">
                  These accounts use different currencies. Choose two accounts with the same
                  currency to keep both balances correct.
                </Text>
              </View>
            ) : null}

            <View className="gap-2">
              <SectionTitle>Amount</SectionTitle>
              <View className="flex-row items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                <Text className="text-base font-semibold text-muted">{currency}</Text>
                <TextInput
                  value={amountText}
                  onChangeText={setAmountText}
                  placeholder="0.00"
                  placeholderTextColor={palette.muted}
                  keyboardType="decimal-pad"
                  className="flex-1 py-1 text-xl font-semibold text-ink"
                  style={{ fontVariant: ["tabular-nums"] }}
                  accessibilityLabel="Transfer amount"
                />
              </View>
              <Text className="text-xs text-muted">{amountPreview}</Text>
            </View>

            <View className="gap-2">
              <SectionTitle>Date</SectionTitle>
              <View className="flex-row items-center gap-2">
                <TextInput
                  value={dateText}
                  onChangeText={setDateText}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor={palette.muted}
                  className="flex-1 rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                  accessibilityLabel="Transfer date"
                />
                <Pressable
                  onPress={() => setDateText(formatLocalDateInput(Date.now()))}
                  className="rounded-xl border border-line bg-surface px-3 py-3 active:bg-surface-muted"
                >
                  <Text className="text-sm font-semibold text-accent">Today</Text>
                </Pressable>
              </View>
            </View>

            <View className="gap-2">
              <SectionTitle>Notes</SectionTitle>
              <TextInput
                value={notes}
                onChangeText={setNotes}
                placeholder="Optional note"
                placeholderTextColor={palette.muted}
                multiline
                maxLength={4000}
                className="min-h-[80px] rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                textAlignVertical="top"
                accessibilityLabel="Transfer notes"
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
                disabled={saving || accounts.length < 2}
                onPress={() => void handleSave()}
                className="flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85 disabled:opacity-50"
              >
                {saving ? <ActivityIndicator size="small" color={palette.onAccent} /> : null}
                <Text className="text-sm font-semibold text-accent-foreground">
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save transfer"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
