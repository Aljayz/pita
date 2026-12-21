import { useMemo, useState } from "react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { CircleAlert, Plus, Trash2 } from "lucide-react-native";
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
import { budgetPeriodTitle } from "../src/domain/budget-periods";
import { createBudget, getBudget, updateBudget } from "../src/domain/budgets";
import { listAccounts, listCategories } from "../src/domain/queries";
import type { BudgetPeriodType } from "../src/domain/types";
import { useTheme } from "../src/theme/theme";

interface AllocationDraft {
  key: string;
  categoryId: string | null;
  limitText: string;
  thresholdText: string;
}

let allocationKeyCounter = 0;
function nextAllocationKey(): string {
  allocationKeyCounter += 1;
  return `allocation-${Date.now()}-${allocationKeyCounter}`;
}

const PERIOD_OPTIONS: readonly DropdownOption<BudgetPeriodType>[] = [
  { value: "monthly", label: "Monthly" },
  { value: "biweekly", label: "Biweekly" },
  { value: "weekly", label: "Weekly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annual", label: "Annual" },
  { value: "custom", label: "Custom" },
];

function SectionTitle({ children }: { children: string }) {
  return (
    <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>
  );
}

function startDayMax(periodType: BudgetPeriodType): number {
  if (periodType === "weekly") return 7;
  if (periodType === "biweekly") return 14;
  return 31;
}

function startDayHint(periodType: BudgetPeriodType): string {
  if (periodType === "weekly") return "Weekday 1-7 (1 = Monday, 7 = Sunday).";
  if (periodType === "biweekly") return "Cycle day 1-14 for the 14-day period.";
  return "Day of the month from 1 to 31.";
}

export default function BudgetFormScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ id?: string }>();
  const editingId = typeof params.id === "string" && params.id.length > 0 ? params.id : undefined;

  const initialBudget = useMemo(() => {
    if (!editingId) return null;
    try {
      return getBudget(editingId);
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
  const expenseCategories = useMemo(() => {
    try {
      return listCategories().filter(
        (category) => category.direction === "expense" || category.direction === "both",
      );
    } catch {
      return [];
    }
  }, []);

  const defaultCurrency = initialBudget?.currencyCode ?? accounts[0]?.currencyCode ?? "PHP";
  const [name, setName] = useState(initialBudget?.name ?? "");
  const [periodType, setPeriodType] = useState<BudgetPeriodType>(
    initialBudget?.periodType ?? "monthly",
  );
  const [startDayText, setStartDayText] = useState(String(initialBudget?.startDay ?? 1));
  const [currencyCode, setCurrencyCode] = useState(defaultCurrency);
  const [rollover, setRollover] = useState((initialBudget?.rolloverEnabled ?? 0) === 1);
  const [totalLimitText, setTotalLimitText] = useState(
    initialBudget?.totalLimitMinor !== null && initialBudget?.totalLimitMinor !== undefined
      ? minorToMajorString(initialBudget.totalLimitMinor, initialBudget.currencyCode)
      : "",
  );
  const [allocations, setAllocations] = useState<AllocationDraft[]>(() => {
    if (initialBudget && initialBudget.allocations.length > 0) {
      return initialBudget.allocations.map((allocation) => ({
        key: nextAllocationKey(),
        categoryId: allocation.categoryId,
        limitText: minorToMajorString(allocation.limitMinor, initialBudget.currencyCode),
        thresholdText: String(allocation.alertThresholdPct),
      }));
    }
    return [
      {
        key: nextAllocationKey(),
        categoryId: expenseCategories[0]?.id ?? null,
        limitText: "",
        thresholdText: "80",
      },
    ];
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedCurrency = currencyCode.trim().toUpperCase();
  const allocationSum = useMemo(() => {
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) return null;
    let total = 0;
    for (const allocation of allocations) {
      if (allocation.limitText.trim().length === 0) continue;
      try {
        total += parseUserAmountToMinor(allocation.limitText, normalizedCurrency);
      } catch {
        return null;
      }
    }
    return total;
  }, [allocations, normalizedCurrency]);

  const addAllocation = () => {
    const used = new Set(allocations.map((allocation) => allocation.categoryId));
    const nextCategory = expenseCategories.find((category) => !used.has(category.id));
    setAllocations((current) => [
      ...current,
      {
        key: nextAllocationKey(),
        categoryId: nextCategory?.id ?? null,
        limitText: "",
        thresholdText: "80",
      },
    ]);
  };

  const updateAllocation = (key: string, patch: Partial<AllocationDraft>) => {
    setAllocations((current) =>
      current.map((allocation) =>
        allocation.key === key ? { ...allocation, ...patch } : allocation,
      ),
    );
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (name.trim().length === 0) throw new Error("Enter a budget name.");
      if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
        throw new Error("Enter a 3-letter currency code like PHP or USD.");
      }
      const startDay = Number(startDayText);
      const maxDay = startDayMax(periodType);
      if (!Number.isInteger(startDay) || startDay < 1 || startDay > maxDay) {
        throw new Error(`Start day must be a whole number from 1 to ${maxDay}.`);
      }

      let totalLimitMinor: number | null = null;
      if (totalLimitText.trim().length > 0) {
        totalLimitMinor = parseUserAmountToMinor(totalLimitText, normalizedCurrency);
        if (totalLimitMinor < 0) throw new Error("Total limit cannot be negative.");
      }
      if (allocations.length === 0) {
        throw new Error("Add at least one category limit.");
      }

      const seen = new Set<string>();
      const preparedAllocations = allocations.map((allocation, index) => {
        if (!allocation.categoryId) {
          throw new Error(`Category limit ${index + 1} needs a category.`);
        }
        if (seen.has(allocation.categoryId)) {
          throw new Error("Each category can appear only once per budget.");
        }
        seen.add(allocation.categoryId);
        if (allocation.limitText.trim().length === 0) {
          throw new Error(`Category limit ${index + 1} needs an amount.`);
        }
        const limitMinor = parseUserAmountToMinor(allocation.limitText, normalizedCurrency);
        if (limitMinor < 0) {
          throw new Error(`Category limit ${index + 1} cannot be negative.`);
        }
        const threshold = Number(allocation.thresholdText);
        if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
          throw new Error(`Category limit ${index + 1} alert percentage must be 1 to 100.`);
        }
        return {
          categoryId: allocation.categoryId,
          limitMinor,
          alertThresholdPct: threshold,
        };
      });

      const sum = preparedAllocations.reduce((total, item) => total + item.limitMinor, 0);
      if (totalLimitMinor !== null && sum > totalLimitMinor) {
        throw new Error("Category limits add up to more than the total limit.");
      }

      const input = {
        name: name.trim(),
        periodType,
        startDay,
        currencyCode: normalizedCurrency,
        rolloverEnabled: rollover,
        totalLimitMinor,
        allocations: preparedAllocations,
      };
      if (editingId) {
        await updateBudget(editingId, input);
      } else {
        await createBudget(input);
      }
      router.back();
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the budget. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  if (editingId && !initialBudget) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-canvas px-6">
        <CircleAlert size={24} color={palette.negative} />
        <Text className="text-base font-semibold text-ink">Budget not found</Text>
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
      <Stack.Screen options={{ title: editingId ? "Edit budget" : "New budget" }} />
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
              <SectionTitle>Budget name</SectionTitle>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Household budget"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Budget name"
              />
            </View>

            <View className="gap-2">
              <SectionTitle>Period</SectionTitle>
              <DropdownSelect
                title="Period"
                value={periodType}
                options={PERIOD_OPTIONS}
                onChange={(next) => {
                  if (!next) return;
                  setPeriodType(next);
                  const parsed = Number(startDayText);
                  if (!Number.isInteger(parsed) || parsed < 1 || parsed > startDayMax(next)) {
                    setStartDayText("1");
                  }
                }}
              />
              <Text className="text-xs text-muted">
                {budgetPeriodTitle(periodType)} budgets use local calendar dates.
              </Text>
            </View>

            <View className="gap-2">
              <SectionTitle>Start day</SectionTitle>
              <TextInput
                value={startDayText}
                onChangeText={setStartDayText}
                keyboardType="number-pad"
                className="w-28 rounded-xl border border-line bg-surface px-4 py-3 text-base font-semibold text-ink"
                accessibilityLabel="Start day"
              />
              <Text className="text-xs text-muted">{startDayHint(periodType)}</Text>
            </View>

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
                accessibilityLabel="Currency code"
              />
            </View>

            <View className="gap-2">
              <SectionTitle>Total limit (optional)</SectionTitle>
              <TextInput
                value={totalLimitText}
                onChangeText={setTotalLimitText}
                placeholder="Leave empty for the sum of limits"
                placeholderTextColor={palette.muted}
                keyboardType="decimal-pad"
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                style={{ fontVariant: ["tabular-nums"] }}
                accessibilityLabel="Total limit"
              />
              {allocationSum !== null && totalLimitText.trim().length > 0 ? (
                <Text className="text-xs text-muted">
                  Category limits total{" "}
                  {formatMinor(allocationSum, normalizedCurrency || "PHP")}.
                </Text>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: rollover }}
              onPress={() => setRollover((current) => !current)}
              className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
            >
              <View className="flex-1 pr-3">
                <Text className="text-sm font-semibold text-ink">Roll over unspent amounts</Text>
                <Text className="mt-0.5 text-xs leading-4 text-muted">
                  Unspent envelope balance from the previous period adds to this period.
                </Text>
              </View>
              <View
                className={`h-6 w-11 justify-center rounded-full px-0.5 ${
                  rollover ? "bg-accent" : "bg-line"
                }`}
              >
                <View
                  className={`h-5 w-5 rounded-full bg-accent-foreground ${
                    rollover ? "self-end" : "self-start"
                  }`}
                />
              </View>
            </Pressable>

            <View className="gap-2">
              <View className="flex-row items-center justify-between">
                <SectionTitle>Category limits</SectionTitle>
                <Pressable
                  onPress={addAllocation}
                  disabled={expenseCategories.length === 0}
                  className="flex-row items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 active:bg-surface-muted disabled:opacity-50"
                >
                  <Plus size={14} color={palette.accent} />
                  <Text className="text-xs font-semibold text-accent">Add limit</Text>
                </Pressable>
              </View>
              {expenseCategories.length === 0 ? (
                <Text className="text-xs leading-4 text-warning">
                  No expense categories are available yet. Restore the default categories or sync
                  them from another device.
                </Text>
              ) : null}
              <View className="gap-3">
                {allocations.map((allocation, index) => (
                  <View
                    key={allocation.key}
                    className="gap-3 rounded-xl border border-line bg-surface p-3"
                  >
                    <View className="flex-row items-center justify-between">
                      <Text className="text-xs font-semibold text-muted">
                        Category limit {index + 1}
                      </Text>
                      <Pressable
                        accessibilityLabel={`Remove category limit ${index + 1}`}
                        onPress={() =>
                          setAllocations((current) =>
                            current.filter((item) => item.key !== allocation.key),
                          )
                        }
                        className="h-8 w-8 items-center justify-center rounded-lg active:bg-negative-soft"
                      >
                        <Trash2 size={15} color={palette.negative} />
                      </Pressable>
                    </View>
                    <DropdownSelect
                      title="Category"
                      value={allocation.categoryId}
                      options={expenseCategories.map((category) => ({
                        value: category.id,
                        label: category.name,
                        color: category.colorHex,
                      }))}
                      onChange={(next) =>
                        updateAllocation(allocation.key, { categoryId: next })
                      }
                      placeholder="Select category"
                      searchable={expenseCategories.length > 6}
                    />
                    <View className="flex-row gap-2">
                      <TextInput
                        value={allocation.limitText}
                        onChangeText={(value) =>
                          updateAllocation(allocation.key, { limitText: value })
                        }
                        placeholder="Limit amount"
                        placeholderTextColor={palette.muted}
                        keyboardType="decimal-pad"
                        className="flex-1 rounded-xl border border-line bg-canvas px-3 py-2.5 text-sm text-ink"
                        style={{ fontVariant: ["tabular-nums"] }}
                        accessibilityLabel={`Category limit ${index + 1} amount`}
                      />
                      <TextInput
                        value={allocation.thresholdText}
                        onChangeText={(value) =>
                          updateAllocation(allocation.key, { thresholdText: value })
                        }
                        placeholder="80"
                        placeholderTextColor={palette.muted}
                        keyboardType="number-pad"
                        maxLength={3}
                        className="w-24 rounded-xl border border-line bg-canvas px-3 py-2.5 text-sm text-ink"
                        accessibilityLabel={`Category limit ${index + 1} alert percentage`}
                      />
                    </View>
                    <Text className="text-[11px] text-muted">
                      Alert percentage from 1 to 100.
                    </Text>
                  </View>
                ))}
              </View>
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
                disabled={saving || expenseCategories.length === 0}
                onPress={() => void handleSave()}
                className="flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85 disabled:opacity-50"
              >
                {saving ? <ActivityIndicator size="small" color={palette.onAccent} /> : null}
                <Text className="text-sm font-semibold text-accent-foreground">
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save budget"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
