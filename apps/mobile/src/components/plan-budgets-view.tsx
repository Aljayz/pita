import { useCallback, useEffect, useState } from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { CircleAlert, Pencil, PiggyBank, Plus, Trash2 } from "lucide-react-native";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { computeBudgetEnvelope, type BudgetEnvelopeStatus } from "@pita/shared-schema/finance";
import { formatMinor } from "@pita/shared-schema/currency";
import { plainError } from "@pita/ui-tokens";
import { onLocalOutboxWrite } from "../db/mutations";
import { budgetPeriodTitle } from "../domain/budget-periods";
import { deleteBudget, listBudgets } from "../domain/budgets";
import type { BudgetAllocationView, BudgetView } from "../domain/types";
import { useTheme } from "../theme/theme";

const STATUS_LABEL: Record<BudgetEnvelopeStatus, string> = {
  healthy: "On track",
  warning: "Near limit",
  over: "Over budget",
};

function statusColors(palette: ReturnType<typeof useTheme>["palette"]): Record<BudgetEnvelopeStatus, string> {
  return {
    healthy: palette.positive,
    warning: palette.warning,
    over: palette.negative,
  };
}

function statusLabelClass(status: BudgetEnvelopeStatus): string {
  if (status === "over") return "bg-negative-soft text-negative";
  if (status === "warning") return "bg-warning-soft text-warning";
  return "bg-positive-soft text-positive";
}

function AllocationRow({
  allocation,
  budget,
}: {
  allocation: BudgetAllocationView;
  budget: BudgetView;
}) {
  const { palette } = useTheme();
  const rolloverEnabled = budget.rolloverEnabled === 1;
  const previousRollover = rolloverEnabled
    ? Math.max(allocation.limitMinor - allocation.previousSpentMinor, 0)
    : 0;
  const summary = computeBudgetEnvelope({
    limitMinor: allocation.limitMinor,
    spentMinor: allocation.spentMinor,
    rolloverEnabled,
    previousRolloverMinor: previousRollover,
    alertThresholdPct: allocation.alertThresholdPct,
  });
  const barWidth =
    summary.availableMinor > 0
      ? Math.min(Math.round((summary.spentMinor * 100) / summary.availableMinor), 100)
      : summary.spentMinor > 0
        ? 100
        : 0;
  const barColor = statusColors(palette)[summary.status];

  return (
    <View className="gap-2 border-t border-line px-4 py-3 first:border-t-0">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <View
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: allocation.categoryColor }}
          />
          <Text className="flex-1 text-sm font-semibold text-ink" numberOfLines={1}>
            {allocation.categoryName}
          </Text>
        </View>
        <View className={`rounded-full px-2 py-0.5 ${statusLabelClass(summary.status)}`}>
          <Text className="text-[10px] font-semibold">{STATUS_LABEL[summary.status]}</Text>
        </View>
      </View>

      <View className="flex-row items-baseline justify-between gap-2">
        <Text
          className="text-sm font-semibold text-ink"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {formatMinor(summary.spentMinor, budget.currencyCode)}
        </Text>
        <Text className="text-xs text-muted">
          of {formatMinor(summary.availableMinor, budget.currencyCode)}
        </Text>
      </View>

      <View className="h-2 overflow-hidden rounded-full bg-surface-muted">
        <View
          className="h-full rounded-full"
          style={{ width: `${barWidth}%`, backgroundColor: barColor }}
        />
      </View>

      <Text className="text-[11px] leading-4 text-muted">
        Limit {formatMinor(allocation.limitMinor, budget.currencyCode)}
        {rolloverEnabled
          ? ` · Rolled over ${formatMinor(summary.rolloverInMinor, budget.currencyCode)} · Next period ${formatMinor(summary.rolloverTargetMinor, budget.currencyCode)}`
          : ""}
      </Text>
      <Text
        className={`text-[11px] ${
          summary.remainingMinor < 0 ? "font-semibold text-negative" : "text-positive"
        }`}
      >
        {summary.remainingMinor < 0
          ? `Over by ${formatMinor(summary.overBudgetMinor, budget.currencyCode)}`
          : `Remaining ${formatMinor(summary.remainingMinor, budget.currencyCode)}`}
        {" · "}Alert at {allocation.alertThresholdPct}%
      </Text>
      {allocation.missingCurrency ? (
        <Text className="text-[11px] text-warning">
          Some spending uses a currency with no exchange rate.
        </Text>
      ) : null}
    </View>
  );
}

function BudgetCard({
  budget,
  onEdit,
  onDelete,
  deleting,
}: {
  budget: BudgetView;
  onEdit: () => void;
  onDelete: () => void;
  deleting: boolean;
}) {
  const { palette } = useTheme();
  const totalLimit =
    budget.totalLimitMinor ??
    budget.allocations.reduce((sum, allocation) => sum + allocation.limitMinor, 0);
  return (
    <View className="overflow-hidden rounded-xl border border-line bg-surface">
      <View className="gap-2 p-4">
        <View className="flex-row items-start justify-between gap-3">
          <View className="min-w-0 flex-1">
            <Text className="text-base font-semibold text-ink" numberOfLines={1}>
              {budget.name}
            </Text>
            <Text className="mt-0.5 text-xs text-muted">
              {budgetPeriodTitle(budget.periodType)} · {budget.periodLabel} · {budget.currencyCode}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Edit ${budget.name}`}
              onPress={onEdit}
              className="h-9 w-9 items-center justify-center rounded-lg active:bg-surface-muted"
            >
              <Pencil size={15} color={palette.accent} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Delete ${budget.name}`}
              disabled={deleting}
              onPress={onDelete}
              className="h-9 w-9 items-center justify-center rounded-lg active:bg-negative-soft disabled:opacity-50"
            >
              <Trash2 size={15} color={palette.negative} />
            </Pressable>
          </View>
        </View>
        <View className="flex-row flex-wrap items-center gap-2">
          <Text className="text-xs text-muted">
            {budget.allocations.length} {budget.allocations.length === 1 ? "envelope" : "envelopes"} ·{" "}
            Total limit {formatMinor(totalLimit, budget.currencyCode)}
          </Text>
          {budget.rolloverEnabled === 1 ? (
            <View className="rounded-full bg-accent-soft px-2 py-0.5">
              <Text className="text-[10px] font-semibold text-accent">Rollover on</Text>
            </View>
          ) : null}
        </View>
      </View>
      {budget.allocations.length === 0 ? (
        <Text className="border-t border-line px-4 py-4 text-xs text-muted">
          No category envelopes yet. Edit this budget to add limits.
        </Text>
      ) : (
        budget.allocations.map((allocation) => (
          <AllocationRow key={allocation.id} allocation={allocation} budget={budget} />
        ))
      )}
    </View>
  );
}

export function BudgetsView() {
  const router = useRouter();
  const { palette } = useTheme();
  const [budgets, setBudgets] = useState<BudgetView[]>(() => {
    try {
      return listBudgets();
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(() => {
    try {
      setBudgets(listBudgets());
      setError(null);
    } catch (loadError) {
      setError(plainError(loadError, "Could not load budgets. Try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Refresh when bills are marked paid or other local writes commit, so
  // spending in matching categories updates immediately.
  useEffect(
    () =>
      onLocalOutboxWrite(() => {
        load();
      }),
    [load],
  );

  const handleDelete = useCallback(
    (budget: BudgetView) => {
      Alert.alert(
        "Delete budget?",
        `"${budget.name}" and its ${budget.allocations.length} category ${
          budget.allocations.length === 1 ? "limit" : "limits"
        } will be removed. The change syncs to your other devices.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              setDeletingId(budget.id);
              setError(null);
              void deleteBudget(budget.id)
                .then(() => load())
                .catch((deleteError: unknown) => {
                  setError(plainError(deleteError, "Could not delete the budget. Try again."));
                })
                .finally(() => setDeletingId(null));
            },
          },
        ],
      );
    },
    [load],
  );

  return (
    <View className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 28, gap: 16 }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <View className="flex-row items-center justify-between gap-3">
          <Text className="flex-1 text-xs leading-4 text-muted">
            Set category limits and track spending for each period.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/budget-form" as Href)}
            className="flex-row items-center gap-1.5 rounded-xl bg-accent px-3 py-2.5 active:opacity-85"
          >
            <Plus size={16} color={palette.onAccent} strokeWidth={2.4} />
            <Text className="text-sm font-semibold text-accent-foreground">New</Text>
          </Pressable>
        </View>

        {error ? (
          <View className="flex-row items-start gap-2 rounded-xl bg-negative-soft px-3 py-3">
            <CircleAlert size={16} color={palette.negative} />
            <Text selectable className="flex-1 text-sm text-negative">
              {error}
            </Text>
          </View>
        ) : null}

        {budgets.length === 0 ? (
          <View className="items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-12">
            <View className="h-12 w-12 items-center justify-center rounded-xl bg-surface-muted">
              <PiggyBank size={23} color={palette.muted} />
            </View>
            <Text className="text-base font-semibold text-ink">No budgets yet</Text>
            <Text className="text-center text-sm leading-5 text-muted">
              Create a budget to set limits for one or more expense categories.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/budget-form" as Href)}
              className="mt-2 flex-row items-center gap-1.5 rounded-lg bg-accent px-4 py-2 active:opacity-85"
            >
              <Plus size={16} color={palette.onAccent} />
              <Text className="text-sm font-semibold text-accent-foreground">Create budget</Text>
            </Pressable>
          </View>
        ) : (
          <View className="gap-3">
            {budgets.map((budget) => (
              <BudgetCard
                key={budget.id}
                budget={budget}
                deleting={deletingId === budget.id}
                onEdit={() => router.push(`/budget-form?id=${budget.id}` as Href)}
                onDelete={() => handleDelete(budget)}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
