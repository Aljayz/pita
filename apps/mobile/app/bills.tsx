import { useCallback, useState } from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import {
  CalendarClock,
  CircleAlert,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react-native";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { formatMinor } from "@pita/shared-schema/currency";
import { daysBetweenYmd, type ProjectedBillOccurrence } from "@pita/shared-schema/finance";
import { plainError } from "@pita/ui-tokens";
import { BottomNav } from "../src/components/bottom-nav";
import {
  deleteRecurringBill,
  findDuplicateBillPayments,
  listRecurringBills,
  listUpcomingBillOccurrences,
  markBillPaid,
  setRecurringBillPaused,
} from "../src/domain/bills";
import { localYmd } from "../src/domain/queries";
import type { DuplicateBillPayment, RecurringBillView } from "../src/domain/types";
import { formatDueLabel } from "../src/lib/format";
import { useTheme } from "../src/theme/theme";

function cadenceText(bill: RecurringBillView): string {
  const unit =
    bill.cadenceInterval === 1
      ? bill.cadenceUnit
      : `${bill.cadenceUnit === "day" ? "days" : `${bill.cadenceUnit}s`}`;
  return bill.cadenceInterval === 1
    ? `Every ${unit}`
    : `Every ${bill.cadenceInterval} ${unit}`;
}

function nextDueText(bill: RecurringBillView, todayYmd: string): string {
  const days = daysBetweenYmd(todayYmd, bill.nextDueYmd);
  if (days < 0) return `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"} overdue`;
  return formatDueLabel(days);
}

function BillCard({
  bill,
  todayYmd,
  busy,
  onEdit,
  onMarkPaid,
  onTogglePause,
  onDelete,
}: {
  bill: RecurringBillView;
  todayYmd: string;
  busy: boolean;
  onEdit: () => void;
  onMarkPaid: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
}) {
  const { palette } = useTheme();
  const paused = bill.isPaused === 1;
  const canPay = !paused && Boolean(bill.accountId) && Boolean(bill.categoryId);
  return (
    <View className="gap-3 rounded-xl border border-line bg-surface p-4">
      <View className="flex-row items-start justify-between gap-3">
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-2">
            <Text className="min-w-0 flex-1 text-base font-semibold text-ink" numberOfLines={1}>
              {bill.name}
            </Text>
            {paused ? (
              <View className="rounded-full bg-surface-muted px-2 py-0.5">
                <Text className="text-[10px] font-semibold text-muted">Paused</Text>
              </View>
            ) : null}
          </View>
          <Text className="mt-0.5 text-xs text-muted" numberOfLines={1}>
            {cadenceText(bill)}
            {bill.accountName ? ` · ${bill.accountName}` : " · No account"}
            {bill.categoryName ? ` · ${bill.categoryName}` : " · No category"}
          </Text>
        </View>
        <Text
          className="text-base font-semibold text-ink"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {formatMinor(bill.amountMinor, bill.currencyCode)}
        </Text>
      </View>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-muted/60 px-3 py-2">
        <CalendarClock size={14} color={paused ? palette.muted : palette.accent} />
        <Text className={`text-xs font-semibold ${paused ? "text-muted" : "text-ink"}`}>
          {paused ? "Paused · no upcoming due date" : `Next due ${bill.nextDueYmd}`}
        </Text>
        {!paused ? (
          <Text
            className={`text-xs ${
              daysBetweenYmd(todayYmd, bill.nextDueYmd) <= 3 ? "font-semibold text-warning" : "text-muted"
            }`}
          >
            {nextDueText(bill, todayYmd)}
          </Text>
        ) : null}
      </View>

      {bill.notes ? (
        <Text className="text-xs leading-4 text-muted" numberOfLines={2}>
          {bill.notes}
        </Text>
      ) : null}

      {!canPay ? (
        <Text className="text-[11px] leading-4 text-warning">
          {paused
            ? "Resume this bill before marking it paid."
            : "Choose an account and category in Edit before marking this bill paid."}
        </Text>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Mark ${bill.name} paid`}
          disabled={!canPay || busy}
          onPress={onMarkPaid}
          className="flex-row items-center gap-1.5 rounded-lg bg-accent px-3 py-2 active:opacity-85 disabled:opacity-45"
        >
          <Text className="text-xs font-semibold text-accent-foreground">
            {busy ? "Working…" : "Mark paid"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={paused ? `Resume ${bill.name}` : `Pause ${bill.name}`}
          disabled={busy}
          onPress={onTogglePause}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          {paused ? (
            <Play size={13} color={palette.accent} />
          ) : (
            <Pause size={13} color={palette.muted} />
          )}
          <Text className="text-xs font-semibold text-ink">{paused ? "Resume" : "Pause"}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${bill.name}`}
          disabled={busy}
          onPress={onEdit}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          <Pencil size={13} color={palette.muted} />
          <Text className="text-xs font-semibold text-ink">Edit</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete ${bill.name}`}
          disabled={busy}
          onPress={onDelete}
          className="h-8 w-8 items-center justify-center rounded-lg active:bg-negative-soft disabled:opacity-50"
        >
          <Trash2 size={15} color={palette.negative} />
        </Pressable>
      </View>
    </View>
  );
}

export default function BillsScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [bills, setBills] = useState<RecurringBillView[]>(() => {
    try {
      return listRecurringBills();
    } catch {
      return [];
    }
  });
  const [upcoming, setUpcoming] = useState<ProjectedBillOccurrence[]>(() => {
    try {
      return listUpcomingBillOccurrences(90);
    } catch {
      return [];
    }
  });
  const [duplicates, setDuplicates] = useState<DuplicateBillPayment[]>(() => {
    try {
      return findDuplicateBillPayments();
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const todayYmd = localYmd();

  const load = useCallback(() => {
    try {
      setBills(listRecurringBills());
      setUpcoming(listUpcomingBillOccurrences(90));
      setDuplicates(findDuplicateBillPayments());
      setError(null);
    } catch (loadError) {
      setError(plainError(loadError, "Could not load recurring bills. Try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const handleMarkPaid = useCallback(
    (bill: RecurringBillView) => {
      Alert.alert(
        "Mark bill paid?",
        `This adds an expense for "${bill.name}", marks ${bill.nextDueYmd} as paid, and moves the next due date forward.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Mark paid",
            onPress: () => {
              setBusyId(bill.id);
              setError(null);
              void markBillPaid(bill.id)
                .then(() => load())
                .catch((payError: unknown) => {
                  setError(plainError(payError, "Could not mark the bill paid. Try again."));
                })
                .finally(() => setBusyId(null));
            },
          },
        ],
      );
    },
    [load],
  );

  const handleTogglePause = useCallback(
    (bill: RecurringBillView) => {
      setBusyId(bill.id);
      setError(null);
      void setRecurringBillPaused(bill.id, bill.isPaused !== 1)
        .then(() => load())
        .catch((pauseError: unknown) => {
          setError(plainError(pauseError, "Could not update the bill. Try again."));
        })
        .finally(() => setBusyId(null));
    },
    [load],
  );

  const handleDelete = useCallback(
    (bill: RecurringBillView) => {
      Alert.alert(
        "Delete recurring bill?",
        `"${bill.name}" and its bill history rows will be removed. The change syncs to your other devices.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              setBusyId(bill.id);
              setError(null);
              void deleteRecurringBill(bill.id)
                .then(() => load())
                .catch((deleteError: unknown) => {
                  setError(plainError(deleteError, "Could not delete the bill. Try again."));
                })
                .finally(() => setBusyId(null));
            },
          },
        ],
      );
    },
    [load],
  );

  return (
    <View className="flex-1 bg-canvas">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 20, paddingBottom: 28, gap: 16 }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <View className="flex-row items-start justify-between gap-3">
          <View className="min-w-0 flex-1">
            <Text className="text-xl font-semibold tracking-tight text-ink">Bills</Text>
            <Text className="mt-0.5 text-xs leading-4 text-muted">
              Track recurring bills, pause them, or mark the next due date paid.
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/bill-form" as Href)}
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

        {duplicates.length > 0 ? (
          <View className="gap-2 rounded-xl border border-warning/30 bg-warning-soft p-4">
            <Text className="text-sm font-semibold text-warning">Duplicate Bill Payment Detected</Text>
            {duplicates.map((duplicate) => (
              <Text
                key={`${duplicate.billId}-${duplicate.periodDueYmd}`}
                className="text-xs leading-4 text-warning"
              >
                {duplicate.billName} · period due {duplicate.periodDueYmd}:{" "}
                {duplicate.transactions.length} active transactions match this bill and period.
              </Text>
            ))}
            <Pressable
              onPress={() => router.push("/transactions" as Href)}
              className="mt-1 self-start rounded-lg border border-warning/30 bg-surface px-3 py-1.5 active:opacity-80"
            >
              <Text className="text-xs font-semibold text-warning">Review ledger</Text>
            </Pressable>
          </View>
        ) : null}

        {bills.length === 0 ? (
          <View className="items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-12">
            <View className="h-12 w-12 items-center justify-center rounded-xl bg-surface-muted">
              <Repeat size={22} color={palette.muted} />
            </View>
            <Text className="text-base font-semibold text-ink">No recurring bills yet</Text>
            <Text className="text-center text-sm leading-5 text-muted">
              Add rent, utilities, subscriptions, or any bill that repeats on a schedule.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/bill-form" as Href)}
              className="mt-2 flex-row items-center gap-1.5 rounded-lg bg-accent px-4 py-2 active:opacity-85"
            >
              <Plus size={16} color={palette.onAccent} />
              <Text className="text-sm font-semibold text-accent-foreground">Add bill</Text>
            </Pressable>
          </View>
        ) : (
          <View className="gap-3">
            {bills.map((bill) => (
              <BillCard
                key={bill.id}
                bill={bill}
                todayYmd={todayYmd}
                busy={busyId === bill.id}
                onEdit={() => router.push(`/bill-form?id=${bill.id}` as Href)}
                onMarkPaid={() => handleMarkPaid(bill)}
                onTogglePause={() => handleTogglePause(bill)}
                onDelete={() => handleDelete(bill)}
              />
            ))}
          </View>
        )}

        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <CalendarClock size={16} color={palette.muted} />
            <Text className="text-base font-semibold text-ink">Upcoming · next 90 days</Text>
          </View>
          <Text className="text-xs text-muted">
            {upcoming.length} projected {upcoming.length === 1 ? "occurrence" : "occurrences"} from
            active bills. Paused bills are excluded.
          </Text>
          {upcoming.length === 0 ? (
            <View className="rounded-xl border border-line bg-surface px-4 py-5">
              <Text className="text-center text-sm text-muted">
                No bill occurrences are due in the next 90 days.
              </Text>
            </View>
          ) : (
            <View className="overflow-hidden rounded-xl border border-line bg-surface">
              {upcoming.map((occurrence) => (
                <View
                  key={`${occurrence.billId}-${occurrence.dueYmd}`}
                  className="flex-row items-center justify-between gap-3 border-b border-line px-4 py-3 last:border-b-0"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm font-medium text-ink" numberOfLines={1}>
                      {occurrence.name}
                    </Text>
                    <Text className="text-xs text-muted">
                      {occurrence.dueYmd} · {formatDueLabel(occurrence.daysUntil)}
                    </Text>
                  </View>
                  <Text
                    className={`text-sm font-semibold ${
                      occurrence.isDueSoon ? "text-warning" : "text-ink"
                    }`}
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {formatMinor(occurrence.amountMinor, occurrence.currencyCode)}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
      <BottomNav />
    </View>
  );
}
