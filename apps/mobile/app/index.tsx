import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Calendar,
  Plus,
  ReceiptText,
  Wallet,
} from "lucide-react-native";
import { Pressable, ScrollView, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { formatMinor } from "@pita/shared-schema/currency";
import {
  BASELINE_CURRENCY,
  canConvertCurrency,
  convertMinor,
} from "@pita/shared-schema/finance";
import { copy, logoFallbackFor, plainError } from "@pita/ui-tokens";
import { BottomNav } from "../src/components/bottom-nav";
import { getDashboardData } from "../src/domain/queries";
import type { AccountSummary, DashboardData, TransactionListItem } from "../src/domain/types";
import { formatDueLabel, formatShortDate, formatSyncTime } from "../src/lib/format";
import { useTheme } from "../src/theme/theme";
import {
  getLiveSyncSnapshot,
  subscribeLiveSync,
  type LiveSyncSnapshot,
} from "../src/sync/live-sync";

function approximateBase(amountMinor: number, currencyCode: string): string | null {
  if (currencyCode === BASELINE_CURRENCY) return null;
  if (!canConvertCurrency(currencyCode, BASELINE_CURRENCY)) return null;
  try {
    return `≈ ${formatMinor(convertMinor(amountMinor, currencyCode, BASELINE_CURRENCY), BASELINE_CURRENCY)}`;
  } catch {
    return null;
  }
}

function AccountCard({ account }: { account: AccountSummary }) {
  const fallback = logoFallbackFor(account.institutionId, account.institutionName);
  const approx = approximateBase(account.balanceMinor, account.currencyCode);
  return (
    <View className="flex-row items-center gap-3 border-b border-line px-4 py-3 last:border-b-0">
      <View
        className="h-10 w-10 items-center justify-center rounded-lg"
        style={{ backgroundColor: account.brandColor ?? fallback.backgroundColor }}
      >
        <Text className="text-sm font-semibold" style={{ color: fallback.textColor }}>
          {fallback.initials}
        </Text>
      </View>
      <View className="flex-1">
        <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
          {account.name}
        </Text>
        <Text className="text-xs text-muted" numberOfLines={1}>
          {account.institutionName} · {account.accountType.replace("_", " ")}
          {account.includeInNetWorth === 1 ? "" : " · excluded from net worth"}
        </Text>
      </View>
      <View className="items-end">
        <Text
          selectable
          className="text-sm font-semibold text-ink"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {formatMinor(account.balanceMinor, account.currencyCode)}
        </Text>
        {approx ? (
          <Text className="text-[11px] text-muted" style={{ fontVariant: ["tabular-nums"] }}>
            {approx} est.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function MiniTransactionRow({ transaction }: { transaction: TransactionListItem }) {
  const router = useRouter();
  const { palette } = useTheme();
  const expense = transaction.kind === "expense" || transaction.kind === "transfer_out";
  const isTransfer =
    transaction.kind === "transfer_out" ||
    transaction.kind === "transfer_in" ||
    Boolean(transaction.transferGroupId);
  const accentColor = transaction.categoryColor ?? palette.muted;
  const target = isTransfer && transaction.transferGroupId
    ? (`/transfer-form?id=${transaction.transferGroupId}` as Href)
    : (`/transaction-form?id=${transaction.id}` as Href);
  return (
    <Pressable
      onPress={() => router.push(target)}
      className="flex-row items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 active:bg-surface-muted"
    >
      <View
        className="h-8 w-8 items-center justify-center rounded-md"
        style={{ backgroundColor: `${accentColor}1F` }}
      >
        {expense ? (
          <ArrowUpRight size={16} color={accentColor} />
        ) : (
          <ArrowDownLeft size={16} color={transaction.categoryColor ?? palette.positive} />
        )}
      </View>
      <View className="flex-1">
        <Text className="text-sm font-medium text-ink" numberOfLines={1}>
          {transaction.title}
        </Text>
        <Text className="text-xs text-muted" numberOfLines={1}>
          {isTransfer ? "Transfer" : transaction.categoryName ?? "Uncategorized"} ·{" "}
          {formatShortDate(transaction.occurredAt)}
          {transaction.receiptSha256 ? " · receipt" : ""}
        </Text>
      </View>
      <Text
        className={`text-sm font-semibold ${expense ? "text-ink" : "text-positive"}`}
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {expense ? "−" : "+"}
        {formatMinor(transaction.amountMinor, transaction.currencyCode)}
      </Text>
    </Pressable>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [data, setData] = useState<DashboardData | null>(() => {
    try {
      return getDashboardData();
    } catch {
      return null;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const liveSync = useSyncExternalStore(subscribeLiveSync, getLiveSyncSnapshot);

  const load = useCallback(() => {
    try {
      setData(getDashboardData());
      setError(null);
    } catch (loadError) {
      setError(plainError(loadError, "Could not read your balances. Try again."));
    }
  }, []);

  const lastSyncedAt = liveSync.lastSyncedAt;
  const pulledChanges = liveSync.lastResult?.desktop.pullInsertedChanges ?? 0;
  useEffect(() => {
    if (lastSyncedAt && pulledChanges > 0) load();
  }, [lastSyncedAt, pulledChanges, load]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!data) {
    return (
      <View className="flex-1 bg-canvas">
        <View className="flex-1 items-center justify-center gap-3 px-6">
          <Text className="text-base font-semibold text-ink">Overview is unavailable</Text>
          <Text selectable className="text-center text-sm text-muted">
            {error ?? "Could not read local balances."}
          </Text>
          <Pressable
            onPress={load}
            className="rounded-lg bg-accent px-4 py-2 active:opacity-80"
          >
            <Text className="text-sm font-semibold text-accent-foreground">Try again</Text>
          </Pressable>
        </View>
        <BottomNav />
      </View>
    );
  }

  const maxCategorySpend = data.topCategories[0]?.amountBaseMinor ?? 1;

  return (
    <View className="flex-1 bg-canvas">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 20, paddingBottom: 28, gap: 20 }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <Animated.View entering={FadeIn.duration(220)}>
          <View className="overflow-hidden rounded-2xl bg-accent p-5">
            <Text className="text-xs font-medium text-accent-foreground">
              Net worth · estimated in {data.baseCurrency}
            </Text>
            <Text
              selectable
              className="mt-1 text-3xl font-semibold tracking-tight text-accent-foreground"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {formatMinor(data.netWorthBaseMinor, data.baseCurrency)}
            </Text>
            <View className="mt-4 flex-row gap-3">
              <View className="flex-1 rounded-xl bg-accent-foreground/10 p-3">
                <Text className="text-[11px] font-medium text-accent-foreground">
                  Spent this month
                </Text>
                <Text
                  selectable
                  className="mt-1 text-base font-semibold text-accent-foreground"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {formatMinor(data.monthSpentBaseMinor, data.baseCurrency)}
                </Text>
              </View>
              <View className="flex-1 rounded-xl bg-accent-foreground/10 p-3">
                <Text className="text-[11px] font-medium text-accent-foreground">
                  Income this month
                </Text>
                <Text
                  selectable
                  className="mt-1 text-base font-semibold text-accent-foreground"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {formatMinor(data.monthIncomeBaseMinor, data.baseCurrency)}
                </Text>
              </View>
            </View>
            <View className="mt-4 flex-row items-center justify-between gap-2">
              <HeroSyncStatus sync={liveSync} />
              <LockedPill count={data.localChangeCount} />
            </View>
          </View>
        </Animated.View>

        <View className="flex-row flex-wrap gap-2">
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/transaction-form" as Href)}
            className="min-w-[140px] flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 active:opacity-85"
          >
            <Plus size={18} color={palette.onAccent} strokeWidth={2.4} />
            <Text className="text-sm font-semibold text-accent-foreground">Add transaction</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/transfers" as Href)}
            className="flex-row items-center justify-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
          >
            <ArrowLeftRight size={17} color={palette.accent} strokeWidth={2} />
            <Text className="text-sm font-semibold text-ink">Transfers</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/account-form" as Href)}
            className="flex-row items-center justify-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
          >
            <Wallet size={18} color={palette.accent} strokeWidth={2} />
            <Text className="text-sm font-semibold text-ink">Account</Text>
          </Pressable>
        </View>

        {data.accounts.length === 0 ? (
          <View className="rounded-xl border border-dashed border-line bg-surface p-5">
            <Text className="text-base font-semibold text-ink">Add your first account</Text>
            <Text className="mt-1 text-sm leading-5 text-muted">
              Create a bank, e-wallet or cash account. Balances start from the opening
              amount you enter, then follow every transaction you log.
            </Text>
            <Pressable
              onPress={() => router.push("/account-form" as Href)}
              className="mt-3 self-start rounded-lg bg-accent-soft px-3 py-2 active:opacity-80"
            >
              <Text className="text-sm font-semibold text-accent">Set up an account</Text>
            </Pressable>
          </View>
        ) : (
          <View className="gap-2">
            <View className="flex-row items-baseline justify-between">
              <Text className="text-base font-semibold text-ink">Accounts</Text>
              <Text className="text-xs text-muted">{data.accounts.length} active</Text>
            </View>
            <View className="overflow-hidden rounded-xl border border-line bg-surface">
              {data.accounts.map((account) => (
                <AccountCard key={account.id} account={account} />
              ))}
            </View>
          </View>
        )}

        {data.topCategories.length > 0 ? (
          <View className="gap-2">
            <Text className="text-base font-semibold text-ink">Top spending this month</Text>
            <View className="gap-3 rounded-xl border border-line bg-surface p-4">
              {data.topCategories.map((category) => (
                <View key={category.categoryId ?? "uncategorized"} className="gap-1.5">
                  <View className="flex-row items-center justify-between">
                    <View className="flex-1 flex-row items-center gap-2 pr-3">
                      <View
                        className="h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: category.categoryColor }}
                      />
                      <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
                        {category.categoryName}
                      </Text>
                    </View>
                    <Text
                      className="text-sm font-medium text-ink"
                      style={{ fontVariant: ["tabular-nums"] }}
                    >
                      {formatMinor(category.amountBaseMinor, data.baseCurrency)}
                    </Text>
                  </View>
                  <View className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                    <View
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(4, Math.round((category.amountBaseMinor / maxCategorySpend) * 100))}%`,
                        backgroundColor: category.categoryColor,
                      }}
                    />
                  </View>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {data.upcomingBills.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-center gap-2">
              <Calendar size={16} color={palette.muted} />
              <Text className="text-base font-semibold text-ink">Upcoming bills</Text>
            </View>
            <View className="overflow-hidden rounded-xl border border-line bg-surface">
              {data.upcomingBills.map((bill) => (
                <View
                  key={`${bill.billId}-${bill.dueYmd}`}
                  className="flex-row items-center justify-between border-b border-line px-4 py-3 last:border-b-0"
                >
                  <View className="flex-1 pr-3">
                    <Text className="text-sm font-medium text-ink" numberOfLines={1}>
                      {bill.name}
                    </Text>
                    <Text className="text-xs text-muted">
                      {bill.dueYmd} · {formatDueLabel(bill.daysUntil)}
                    </Text>
                  </View>
                  <Text
                    className={`text-sm font-semibold ${bill.isDueSoon ? "text-warning" : "text-ink"}`}
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {formatMinor(bill.amountMinor, bill.currencyCode)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        <View className="gap-2">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-2">
              <ReceiptText size={16} color={palette.muted} />
              <Text className="text-base font-semibold text-ink">Recent transactions</Text>
            </View>
            <Pressable
              onPress={() => router.push("/transactions" as Href)}
              className="py-1 active:opacity-70"
            >
              <Text className="text-sm font-semibold text-accent">See all</Text>
            </Pressable>
          </View>
          {data.recentTransactions.length === 0 ? (
            <View className="rounded-xl border border-line bg-surface px-4 py-6">
              <Text className="text-center text-sm text-muted">
                No transactions yet. Add one and your account balance updates immediately.
              </Text>
            </View>
          ) : (
            <View className="overflow-hidden rounded-xl border border-line bg-surface">
              {data.recentTransactions.map((transaction) => (
                <MiniTransactionRow key={transaction.id} transaction={transaction} />
              ))}
            </View>
          )}
        </View>
      </ScrollView>
      <BottomNav />
    </View>
  );
}

function HeroSyncStatus({ sync }: { sync: LiveSyncSnapshot }) {
  const { palette } = useTheme();
  let label: string = copy.protection.localOnly;
  let dotColor = palette.onAccent;
  if (sync.mode !== "local_only") {
    if (sync.status === "syncing") {
      label = copy.sync.syncingChanges;
      dotColor = palette.warningSoft;
    } else if (sync.status === "success") {
      const conflicts = sync.lastResult?.conflictsResolved ?? 0;
      label =
        conflicts > 0
          ? `Synced · ${copy.changes.mergedConflicts(conflicts)}`
          : copy.sync.syncedAt(formatSyncTime(sync.lastSyncedAt));
      dotColor = palette.positiveSoft;
    } else if (sync.status === "error") {
      label = copy.sync.needsAttention;
      dotColor = palette.negativeSoft;
    } else {
      label = copy.sync.waitingForDesktop;
      dotColor = palette.warningSoft;
    }
  }
  return (
    <View className="flex-1 flex-row items-center gap-1.5 pr-2">
      <View className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: dotColor }} />
      <Text
        className="flex-1 text-[11px] text-accent-foreground"
        numberOfLines={1}
        accessibilityLabel={`Sync status: ${label}`}
      >
        {label}
      </Text>
    </View>
  );
}

function LockedPill({ count }: { count: number }) {
  return (
    <View className="rounded-full bg-accent-foreground/15 px-2.5 py-1">
      <Text className="text-[11px] font-medium text-accent-foreground">
        {copy.changes.waitingToSync(count)}
      </Text>
    </View>
  );
}
