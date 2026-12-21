import { useCallback, useEffect, useState } from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import {
  ArrowLeftRight,
  CircleAlert,
  Pencil,
  Plus,
  ReceiptText,
  Trash2,
  Wallet,
} from "lucide-react-native";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { formatMinor } from "@pita/shared-schema/currency";
import {
  BASELINE_CURRENCY,
  canConvertCurrency,
  convertMinor,
} from "@pita/shared-schema/finance";
import { logoFallbackFor, plainError } from "@pita/ui-tokens";
import { BottomNav } from "../src/components/bottom-nav";
import { onLocalOutboxWrite } from "../src/db/mutations";
import { listAccounts } from "../src/domain/queries";
import type { AccountSummary } from "../src/domain/types";
import { removeAccount } from "../src/domain/writes";
import { useTheme } from "../src/theme/theme";

function approximateBase(amountMinor: number, currencyCode: string): string | null {
  if (currencyCode === BASELINE_CURRENCY) return null;
  if (!canConvertCurrency(currencyCode, BASELINE_CURRENCY)) return null;
  try {
    return `≈ ${formatMinor(convertMinor(amountMinor, currencyCode, BASELINE_CURRENCY), BASELINE_CURRENCY)}`;
  } catch {
    return null;
  }
}

function AccountCard({
  account,
  busy,
  onEdit,
  onTransfer,
  onViewLedger,
  onRemove,
}: {
  account: AccountSummary;
  busy: boolean;
  onEdit: () => void;
  onTransfer: () => void;
  onViewLedger: () => void;
  onRemove: () => void;
}) {
  const { palette } = useTheme();
  const fallback = logoFallbackFor(account.institutionId, account.institutionName);
  const approx = approximateBase(account.balanceMinor, account.currencyCode);
  return (
    <View className="gap-3 rounded-xl border border-line bg-surface p-4">
      <View className="flex-row items-center gap-3">
        <View
          className="h-10 w-10 items-center justify-center rounded-lg"
          style={{ backgroundColor: account.brandColor ?? fallback.backgroundColor }}
        >
          <Text className="text-sm font-semibold" style={{ color: fallback.textColor }}>
            {fallback.initials}
          </Text>
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {account.name}
          </Text>
          <Text className="text-xs text-muted" numberOfLines={1}>
            {account.institutionName} · {account.accountType.replace("_", " ")} ·{" "}
            {account.currencyCode}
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

      {account.includeInNetWorth !== 1 ? (
        <Text className="text-[11px] text-muted">Excluded from net worth estimates.</Text>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2 border-t border-line pt-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${account.name}`}
          disabled={busy}
          onPress={onEdit}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          <Pencil size={13} color={palette.accent} />
          <Text className="text-xs font-semibold text-ink">Edit</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Transfer from ${account.name}`}
          disabled={busy}
          onPress={onTransfer}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          <ArrowLeftRight size={13} color={palette.accent} />
          <Text className="text-xs font-semibold text-ink">Transfer</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`View ledger for ${account.name}`}
          disabled={busy}
          onPress={onViewLedger}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          <ReceiptText size={13} color={palette.accent} />
          <Text className="text-xs font-semibold text-ink">Ledger</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${account.name}`}
          disabled={busy}
          onPress={onRemove}
          className="ml-auto h-8 w-8 items-center justify-center rounded-lg active:bg-negative-soft disabled:opacity-50"
        >
          <Trash2 size={15} color={palette.negative} />
        </Pressable>
      </View>
    </View>
  );
}

export default function AccountsScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [accounts, setAccounts] = useState<AccountSummary[]>(() => {
    try {
      return listAccounts();
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const load = useCallback(() => {
    try {
      setAccounts(listAccounts());
      setError(null);
    } catch (loadError) {
      setError(plainError(loadError, "Could not load accounts. Try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useEffect(
    () =>
      onLocalOutboxWrite(() => {
        load();
      }),
    [load],
  );

  const handleRemove = useCallback(
    (account: AccountSummary) => {
      Alert.alert(
        "Remove account?",
        `"${account.name}" will be removed. Its transactions stay in your ledger. The change syncs to your other devices.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Remove",
            style: "destructive",
            onPress: () => {
              setRemovingId(account.id);
              setError(null);
              void removeAccount(account.id)
                .then(() => load())
                .catch((removeError: unknown) => {
                  setError(plainError(removeError, "Could not remove the account. Try again."));
                })
                .finally(() => setRemovingId(null));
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
        <View className="flex-row items-center justify-between gap-3">
          <View className="min-w-0 flex-1">
            <Text className="text-xs leading-4 text-muted">
              Add, edit, or remove the accounts that hold your money.
            </Text>
            <Text className="mt-1 text-xs text-muted">
              {accounts.length} active {accounts.length === 1 ? "account" : "accounts"}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/account-form" as Href)}
            className="flex-row items-center gap-1.5 rounded-xl bg-accent px-3 py-2.5 active:opacity-85"
          >
            <Plus size={16} color={palette.onAccent} strokeWidth={2.4} />
            <Text className="text-sm font-semibold text-accent-foreground">Add</Text>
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

        {accounts.length === 0 ? (
          <View className="items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-12">
            <View className="h-12 w-12 items-center justify-center rounded-xl bg-surface-muted">
              <Wallet size={23} color={palette.muted} />
            </View>
            <Text className="text-base font-semibold text-ink">No accounts yet</Text>
            <Text className="text-center text-sm leading-5 text-muted">
              Add a bank, e-wallet, card, or cash account. Balances follow every transaction
              you log.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/account-form" as Href)}
              className="mt-2 flex-row items-center gap-1.5 rounded-lg bg-accent px-4 py-2 active:opacity-85"
            >
              <Plus size={16} color={palette.onAccent} />
              <Text className="text-sm font-semibold text-accent-foreground">Add account</Text>
            </Pressable>
          </View>
        ) : (
          <View className="gap-3">
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                busy={removingId === account.id}
                onEdit={() => router.push(`/account-form?id=${account.id}` as Href)}
                onTransfer={() =>
                  router.push(`/transfer-form?fromAccountId=${account.id}` as Href)
                }
                onViewLedger={() =>
                  router.push(`/transactions?accountId=${account.id}` as Href)
                }
                onRemove={() => handleRemove(account)}
              />
            ))}
          </View>
        )}
      </ScrollView>
      <BottomNav />
    </View>
  );
}
