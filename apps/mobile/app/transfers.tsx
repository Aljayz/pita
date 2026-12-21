import { useCallback, useState } from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { ArrowLeftRight, CircleAlert, Pencil, Plus, Trash2 } from "lucide-react-native";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { formatMinor } from "@pita/shared-schema/currency";
import { plainError } from "@pita/ui-tokens";
import { BottomNav } from "../src/components/bottom-nav";
import { deleteTransfer, listTransferGroups } from "../src/domain/transfers";
import type { TransferGroupView } from "../src/domain/types";
import { formatShortDate } from "../src/lib/format";
import { useTheme } from "../src/theme/theme";

function TransferCard({
  transfer,
  busy,
  onEdit,
  onDelete,
}: {
  transfer: TransferGroupView;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { palette } = useTheme();
  return (
    <View className="gap-3 rounded-xl border border-line bg-surface p-4">
      <View className="flex-row items-start justify-between gap-3">
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {transfer.fromAccountName} → {transfer.toAccountName}
          </Text>
          <Text className="mt-0.5 text-xs text-muted">
            {formatShortDate(transfer.occurredAt)}
            {transfer.fromAccountId === transfer.toAccountId ? "" : " · transfer"}
          </Text>
        </View>
        <Text
          className="text-base font-semibold text-ink"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {formatMinor(transfer.amountMinor, transfer.currencyCode)}
        </Text>
      </View>
      {transfer.currencyCode !== transfer.toCurrencyCode ||
      transfer.amountMinor !== transfer.toAmountMinor ? (
        <Text className="text-[11px] text-muted">
          Destination receives {formatMinor(transfer.toAmountMinor, transfer.toCurrencyCode)}.
        </Text>
      ) : null}
      {transfer.notes ? (
        <Text className="text-xs leading-4 text-muted" numberOfLines={2}>
          {transfer.notes}
        </Text>
      ) : null}
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit transfer from ${transfer.fromAccountName} to ${transfer.toAccountName}`}
          disabled={busy}
          onPress={onEdit}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 active:bg-surface-muted disabled:opacity-50"
        >
          <Pencil size={13} color={palette.accent} />
          <Text className="text-xs font-semibold text-ink">Edit</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete transfer from ${transfer.fromAccountName} to ${transfer.toAccountName}`}
          disabled={busy}
          onPress={onDelete}
          className="flex-row items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 active:bg-negative-soft disabled:opacity-50"
        >
          <Trash2 size={13} color={palette.negative} />
          <Text className="text-xs font-semibold text-ink">Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function TransfersScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [transfers, setTransfers] = useState<TransferGroupView[]>(() => {
    try {
      return listTransferGroups();
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    try {
      setTransfers(listTransferGroups());
      setError(null);
    } catch (loadError) {
      setError(plainError(loadError, "Could not load transfers. Try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const handleDelete = useCallback(
    (transfer: TransferGroupView) => {
      Alert.alert(
        "Delete transfer?",
        `Both legs between ${transfer.fromAccountName} and ${transfer.toAccountName} will be removed. The change syncs to your other devices.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              setBusyId(transfer.groupId);
              setError(null);
              void deleteTransfer(transfer.groupId)
                .then(() => load())
                .catch((deleteError: unknown) => {
                  setError(plainError(deleteError, "Could not delete the transfer. Try again."));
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
            <Text className="text-xl font-semibold tracking-tight text-ink">Transfers</Text>
            <Text className="mt-0.5 text-xs leading-4 text-muted">
              Move money between your accounts. Both sides update together.
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/transfer-form" as Href)}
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

        {transfers.length === 0 ? (
          <View className="items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-12">
            <View className="h-12 w-12 items-center justify-center rounded-xl bg-surface-muted">
              <ArrowLeftRight size={22} color={palette.muted} />
            </View>
            <Text className="text-base font-semibold text-ink">No transfers yet</Text>
            <Text className="text-center text-sm leading-5 text-muted">
              Transfer money between two accounts with the same currency.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/transfer-form" as Href)}
              className="mt-2 flex-row items-center gap-1.5 rounded-lg bg-accent px-4 py-2 active:opacity-85"
            >
              <Plus size={16} color={palette.onAccent} />
              <Text className="text-sm font-semibold text-accent-foreground">New transfer</Text>
            </Pressable>
          </View>
        ) : (
          <View className="gap-3">
            {transfers.map((transfer) => (
              <TransferCard
                key={transfer.groupId}
                transfer={transfer}
                busy={busyId === transfer.groupId}
                onEdit={() =>
                  router.push(`/transfer-form?id=${transfer.groupId}` as Href)
                }
                onDelete={() => handleDelete(transfer)}
              />
            ))}
          </View>
        )}
      </ScrollView>
      <BottomNav />
    </View>
  );
}
