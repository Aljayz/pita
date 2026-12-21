import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import { Image } from "expo-image";
import {
  Camera,
  Check,
  ChevronDown,
  CircleAlert,
  Plus,
  Trash2,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { formatMinor, minorToMajorString } from "@pita/shared-schema/currency";
import { copy, darkColors, plainError } from "@pita/ui-tokens";
import { parseUserAmountToMinor } from "@pita/shared-schema/finance";
import {
  formatLocalDateInput,
  getTransactionDetail,
  listAccounts,
  listCategories,
  parseLocalDateInput,
} from "../src/domain/queries";
import { prepareReceiptFromBase64, type PreparedReceipt } from "../src/domain/receipts";
import { createTransaction, updateTransaction } from "../src/domain/writes";
import type {
  AccountSummary,
  CategoryOption,
  TransactionDraftKind,
  TransactionSplitInput,
} from "../src/domain/types";
import { useTheme } from "../src/theme/theme";

interface SplitDraft {
  key: string;
  name: string;
  amountText: string;
  categoryId: string | null;
}

let splitKeyCounter = 0;
function nextSplitKey(): string {
  splitKeyCounter += 1;
  return `split-${Date.now()}-${splitKeyCounter}`;
}

function SectionTitle({ children }: { children: string }) {
  return <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>;
}

function ChoiceChip({
  label,
  active,
  onPress,
  color,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  color?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={`flex-row items-center gap-1.5 rounded-lg border px-3 py-2 active:opacity-75 ${
        active ? "border-accent bg-accent-soft" : "border-line bg-surface"
      }`}
    >
      {color ? <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} /> : null}
      <Text className={`text-sm font-medium ${active ? "text-accent" : "text-ink"}`}>{label}</Text>
    </Pressable>
  );
}

export default function TransactionFormScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ id?: string; categoryId?: string }>();
  const editingId = typeof params.id === "string" && params.id.length > 0 ? params.id : undefined;
  const requestedCategoryId =
    !editingId && typeof params.categoryId === "string" && params.categoryId.length > 0
      ? params.categoryId
      : null;

  const initialDetail = useMemo(() => {
    if (!editingId) return null;
    try {
      return getTransactionDetail(editingId);
    } catch {
      return null;
    }
  }, [editingId]);

  const [accounts, setAccounts] = useState<AccountSummary[]>(() => {
    try {
      return listAccounts();
    } catch {
      return [];
    }
  });
  const [categories, setCategories] = useState<CategoryOption[]>(() => {
    try {
      return listCategories();
    } catch {
      return [];
    }
  });

  const initialTx = initialDetail?.transaction ?? null;
  const initialCategory = requestedCategoryId
    ? (categories.find((category) => category.id === requestedCategoryId) ?? null)
    : null;
  const [kind, setKind] = useState<TransactionDraftKind>(
    initialTx?.kind === "income"
      ? "income"
      : initialCategory?.direction === "income"
        ? "income"
        : "expense",
  );
  const [accountId, setAccountId] = useState<string>(initialTx?.accountId ?? accounts[0]?.id ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(
    initialTx?.categoryId ?? initialCategory?.id ?? null,
  );
  const [title, setTitle] = useState(initialTx?.title ?? "");
  const [amountText, setAmountText] = useState(
    initialTx ? minorToMajorString(initialTx.amountMinor, initialTx.currencyCode) : "",
  );
  const [merchant, setMerchant] = useState(initialTx?.merchant ?? "");
  const [tags, setTags] = useState(initialTx?.tags ?? "");
  const [notes, setNotes] = useState(initialTx?.notes ?? "");
  const [dateText, setDateText] = useState(
    initialTx ? formatLocalDateInput(initialTx.occurredAt) : formatLocalDateInput(Date.now()),
  );

  const [splitsEnabled, setSplitsEnabled] = useState(false);
  const [splits, setSplits] = useState<SplitDraft[]>([]);
  const [receipt, setReceipt] = useState<PreparedReceipt | null>(null);
  const [existingReceiptSha, setExistingReceiptSha] = useState<string | null>(
    initialDetail?.receiptSha256 ?? null,
  );

  const [categorySelectOpen, setCategorySelectOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const [capturing, setCapturing] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      try {
        const nextAccounts = listAccounts();
        const nextCategories = listCategories();
        setAccounts(nextAccounts);
        setCategories(nextCategories);
        setAccountId((current) => current || nextAccounts[0]?.id || "");
      } catch (focusError) {
        setError(plainError(focusError, "Could not load accounts and categories. Try again."));
      }
    }, []),
  );

  const selectedAccount = accounts.find((account) => account.id === accountId) ?? null;
  const currencyCode = selectedAccount?.currencyCode ?? initialTx?.currencyCode ?? "PHP";
  const eligibleCategories = useMemo(
    () =>
      categories.filter((category) =>
        kind === "income"
          ? category.direction === "income" || category.direction === "both"
          : category.direction === "expense" || category.direction === "both",
      ),
    [categories, kind],
  );
  const selectedCategory =
    eligibleCategories.find((category) => category.id === categoryId) ?? null;

  useEffect(() => {
    if (eligibleCategories.length === 0) {
      if (categoryId !== null) setCategoryId(null);
      return;
    }
    if (!categoryId || !eligibleCategories.some((category) => category.id === categoryId)) {
      setCategoryId(eligibleCategories[0]?.id ?? null);
    }
  }, [categoryId, eligibleCategories]);

  let parsedAmountMinor: number | null = null;
  let amountPreview = "Enter an amount";
  try {
    if (amountText.trim().length > 0) {
      parsedAmountMinor = parseUserAmountToMinor(amountText, currencyCode);
      amountPreview = formatMinor(parsedAmountMinor, currencyCode);
    }
  } catch {
    parsedAmountMinor = null;
    amountPreview = "Enter an amount like 1250.50";
  }

  let splitParsedTotal = 0;
  let splitError: string | null = null;
  if (splitsEnabled && splits.length > 0) {
    for (const split of splits) {
      try {
        splitParsedTotal += parseUserAmountToMinor(split.amountText.trim() || "0", currencyCode);
      } catch {
        splitError = "One split amount is invalid.";
        break;
      }
    }
  }
  const splitDifference =
    parsedAmountMinor !== null && splitError === null ? parsedAmountMinor - splitParsedTotal : null;

  const addSplit = () => {
    setSplits((current) => [
      ...current,
      {
        key: nextSplitKey(),
        name: "",
        amountText: "",
        categoryId: categoryId ?? eligibleCategories[0]?.id ?? null,
      },
    ]);
  };

  const updateSplit = (key: string, patch: Partial<SplitDraft>) => {
    setSplits((current) =>
      current.map((split) => (split.key === key ? { ...split, ...patch } : split)),
    );
  };

  const openCamera = async () => {
    setError(null);
    if (!cameraPermission?.granted) {
      const result = await requestCameraPermission();
      if (!result.granted) {
        Alert.alert(
          "Camera permission needed",
          "Allow camera access to scan a receipt photo. You can change this later in system settings.",
        );
        return;
      }
    }
    setCameraOpen(true);
  };

  const captureReceipt = async () => {
    if (!cameraRef.current || capturing) return;
    setCapturing(true);
    setError(null);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.65, base64: true });
      if (!photo) throw new Error("The camera did not return a photo.");
      let base64 = photo.base64;
      if (!base64) {
        base64 = await FileSystem.readAsStringAsync(photo.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
      }
      const prepared = await prepareReceiptFromBase64(base64, "image/jpeg", {
        width: photo.width ?? null,
        height: photo.height ?? null,
      });
      setReceipt(prepared);
      setCameraOpen(false);
    } catch (captureError) {
      setError(plainError(captureError, "Could not save the receipt photo. Try again."));
    } finally {
      setCapturing(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (!selectedAccount) {
        throw new Error("Add an account before saving a transaction.");
      }
      if (!categoryId) {
        throw new Error("Choose a category.");
      }
      const trimmedTitle = title.trim();
      if (trimmedTitle.length === 0) {
        throw new Error("Enter a title.");
      }
      const amountMinor = parseUserAmountToMinor(amountText, currencyCode);
      if (amountMinor <= 0) {
        throw new Error("Amount must be greater than zero.");
      }
      const occurredAt = parseLocalDateInput(dateText);

      let items: TransactionSplitInput[] = [];
      if (!editingId && splitsEnabled) {
        if (splits.length === 0) {
          throw new Error("Add at least one split item or turn splits off.");
        }
        items = splits.map((split, index) => {
          const name = split.name.trim();
          if (name.length === 0) {
            throw new Error(`Split ${index + 1} needs a name.`);
          }
          const splitMinor = parseUserAmountToMinor(split.amountText.trim() || "0", currencyCode);
          if (splitMinor < 0) {
            throw new Error(`Split ${index + 1} cannot be negative.`);
          }
          return { name, amountMinor: splitMinor, categoryId: split.categoryId ?? categoryId };
        });
        if (items.reduce((sum, item) => sum + item.amountMinor, 0) !== amountMinor) {
          throw new Error("Split totals must equal the transaction amount.");
        }
      }

      if (editingId) {
        await updateTransaction(editingId, {
          accountId,
          categoryId,
          kind,
          amountMinor,
          occurredAt,
          title: trimmedTitle,
          merchant,
          tags,
          notes,
          receipt,
        });
      } else {
        await createTransaction({
          accountId,
          categoryId,
          kind,
          amountMinor,
          occurredAt,
          title: trimmedTitle,
          merchant,
          tags,
          notes,
          items,
          receipt,
        });
      }
      router.back();
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the transaction. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  if (editingId && !initialDetail) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-canvas px-6">
        <CircleAlert size={24} color={palette.negative} />
        <Text className="text-base font-semibold text-ink">Transaction not found</Text>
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
      <Stack.Screen
        options={{ title: editingId ? "Edit transaction" : "New transaction" }}
      />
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
            {accounts.length === 0 ? (
              <View className="rounded-xl border border-dashed border-line bg-surface p-4">
                <Text className="text-sm font-semibold text-ink">No accounts yet</Text>
                <Text className="mt-1 text-sm leading-5 text-muted">
                  Add an account first so the transaction has a currency and balance.
                </Text>
                <Pressable
                  onPress={() => router.push("/account-form" as Href)}
                  className="mt-3 self-start rounded-lg bg-accent px-3 py-2 active:opacity-85"
                >
                  <Text className="text-sm font-semibold text-accent-foreground">Add account</Text>
                </Pressable>
              </View>
            ) : null}

            <View className="gap-2">
              <SectionTitle>Type</SectionTitle>
              <View className="flex-row gap-2">
                {(["expense", "income"] as const).map((option) => {
                  const active = kind === option;
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setKind(option)}
                      className={`flex-1 items-center rounded-xl border py-3 active:opacity-80 ${
                        active ? "border-accent bg-accent-soft" : "border-line bg-surface"
                      }`}
                    >
                      <Text
                        className={`text-sm font-semibold ${
                          active ? "text-accent" : "text-muted"
                        }`}
                      >
                        {option === "expense" ? "Expense" : "Income"}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View className="gap-2">
              <SectionTitle>Amount</SectionTitle>
              <View className="flex-row items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                <Text className="text-lg font-semibold text-muted">{currencyCode}</Text>
                <TextInput
                  value={amountText}
                  onChangeText={setAmountText}
                  placeholder="0.00"
                  placeholderTextColor={palette.muted}
                  keyboardType="decimal-pad"
                  className="flex-1 py-1 text-2xl font-semibold text-ink"
                  style={{ fontVariant: ["tabular-nums"] }}
                  accessibilityLabel="Amount"
                />
              </View>
              <Text
                selectable
                className={`text-xs ${
                  parsedAmountMinor === null && amountText.length > 0
                    ? "text-negative"
                    : "text-muted"
                }`}
              >
                {amountText.length === 0
                  ? "Enter an amount, for example 42.50."
                  : amountPreview}
              </Text>
            </View>

            <View className="gap-2">
              <SectionTitle>Title</SectionTitle>
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder="Weekly groceries"
                placeholderTextColor={palette.muted}
                maxLength={160}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Title"
              />
            </View>

            <View className="gap-2">
              <SectionTitle>Account</SectionTitle>
              {accounts.length > 0 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                  keyboardShouldPersistTaps="handled"
                >
                  {accounts.map((account) => (
                    <ChoiceChip
                      key={account.id}
                      label={`${account.name} · ${account.currencyCode}`}
                      active={accountId === account.id}
                      onPress={() => setAccountId(account.id)}
                    />
                  ))}
                </ScrollView>
              ) : (
                <Text className="text-sm text-muted">Add an account to continue.</Text>
              )}
            </View>

            <View className="gap-2">
              <SectionTitle>Category</SectionTitle>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Category: ${selectedCategory ? selectedCategory.name : "Select category"}`}
                accessibilityState={{ expanded: categorySelectOpen }}
                disabled={eligibleCategories.length === 0}
                onPress={() => setCategorySelectOpen(true)}
                className="flex-row items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 active:opacity-80 disabled:opacity-60"
              >
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
                  {selectedCategory ? (
                    <View
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: selectedCategory.colorHex }}
                    />
                  ) : null}
                  <Text
                    className={`flex-1 text-sm font-semibold ${
                      selectedCategory ? "text-ink" : "text-muted"
                    }`}
                    numberOfLines={1}
                  >
                    {selectedCategory
                      ? selectedCategory.name
                      : eligibleCategories.length === 0
                        ? "No categories"
                        : "Select category"}
                  </Text>
                </View>
                <ChevronDown size={16} color={palette.muted} />
              </Pressable>
            </View>

            <View className="gap-2">
              <SectionTitle>Date</SectionTitle>
              <View className="flex-row items-center gap-2">
                <TextInput
                  value={dateText}
                  onChangeText={setDateText}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor={palette.muted}
                  keyboardType="numbers-and-punctuation"
                  className="flex-1 rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                  accessibilityLabel="Date"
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
              <SectionTitle>Merchant and tags</SectionTitle>
              <TextInput
                value={merchant}
                onChangeText={setMerchant}
                placeholder="Merchant (optional)"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Merchant"
              />
              <TextInput
                value={tags}
                onChangeText={setTags}
                placeholder="Tags, comma separated (optional)"
                placeholderTextColor={palette.muted}
                autoCapitalize="none"
                maxLength={500}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Tags"
              />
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
                accessibilityLabel="Notes"
              />
            </View>

            {editingId ? (
              initialDetail && initialDetail.items.length > 0 ? (
                <View className="rounded-xl border border-line bg-surface-muted p-4">
                  <Text className="text-sm font-semibold text-ink">
                    {initialDetail.items.length} split{" "}
                    {initialDetail.items.length === 1 ? "item" : "items"} recorded
                  </Text>
                  <Text className="mt-1 text-xs text-muted">
                    Splits stay as recorded. Editing the amount or category saves only those
                    changes.
                  </Text>
                </View>
              ) : null
            ) : (
              <View className="gap-2">
                <View className="flex-row items-center justify-between">
                  <SectionTitle>Split into items</SectionTitle>
                  <Pressable
                    onPress={() => {
                      setSplitsEnabled((current) => !current);
                      if (!splitsEnabled && splits.length === 0) addSplit();
                    }}
                    className={`rounded-full border px-3 py-1 active:opacity-75 ${
                      splitsEnabled ? "border-accent bg-accent-soft" : "border-line bg-surface"
                    }`}
                  >
                    <Text className="text-xs font-semibold text-accent">
                      {splitsEnabled ? "On" : "Off"}
                    </Text>
                  </Pressable>
                </View>
                {splitsEnabled ? (
                  <View className="gap-3 rounded-xl border border-line bg-surface p-3">
                    {splits.map((split, index) => (
                      <View key={split.key} className="gap-2 border-b border-line pb-3 last:border-b-0 last:pb-0">
                        <View className="flex-row items-center gap-2">
                          <TextInput
                            value={split.name}
                            onChangeText={(value) => updateSplit(split.key, { name: value })}
                            placeholder={`Item ${index + 1} name`}
                            placeholderTextColor={palette.muted}
                            className="flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink"
                            accessibilityLabel={`Split ${index + 1} name`}
                          />
                          <Pressable
                            accessibilityLabel={`Remove split ${index + 1}`}
                            onPress={() =>
                              setSplits((current) =>
                                current.filter((item) => item.key !== split.key),
                              )
                            }
                            className="h-9 w-9 items-center justify-center rounded-lg active:bg-negative-soft"
                          >
                            <Trash2 size={15} color={palette.negative} />
                          </Pressable>
                        </View>
                        <TextInput
                          value={split.amountText}
                          onChangeText={(value) => updateSplit(split.key, { amountText: value })}
                          placeholder="Amount"
                          placeholderTextColor={palette.muted}
                          keyboardType="decimal-pad"
                          className="rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink"
                          style={{ fontVariant: ["tabular-nums"] }}
                          accessibilityLabel={`Split ${index + 1} amount`}
                        />
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={{ gap: 6 }}
                          keyboardShouldPersistTaps="handled"
                        >
                          {eligibleCategories.map((category) => (
                            <ChoiceChip
                              key={category.id}
                              label={category.name}
                              color={category.colorHex}
                              active={split.categoryId === category.id}
                              onPress={() => updateSplit(split.key, { categoryId: category.id })}
                            />
                          ))}
                        </ScrollView>
                      </View>
                    ))}
                    <Pressable
                      onPress={addSplit}
                      className="flex-row items-center justify-center gap-1.5 rounded-lg border border-dashed border-line py-2 active:bg-surface-muted"
                    >
                      <Plus size={15} color={palette.accent} />
                      <Text className="text-sm font-semibold text-accent">Add split item</Text>
                    </Pressable>
                    <Text
                      className={`text-xs ${
                        splitError
                          ? "text-negative"
                          : splitDifference === 0
                            ? "text-positive"
                            : "text-muted"
                      }`}
                    >
                      {splitError
                        ? splitError
                        : splitDifference === 0
                          ? "Split total matches the transaction amount."
                          : splitDifference === null
                            ? "Enter a transaction amount to compare splits."
                            : `Difference: ${minorToMajorString(splitDifference, currencyCode)} ${currencyCode}`}
                    </Text>
                  </View>
                ) : (
                  <Text className="text-xs text-muted">
                    Optional itemized breakdown. Line totals must sum to the transaction amount.
                  </Text>
                )}
              </View>
            )}

            <View className="gap-2">
              <SectionTitle>Receipt photo</SectionTitle>
              <View className="gap-3 rounded-xl border border-line bg-surface p-4">
                {existingReceiptSha ? (
                  <View className="flex-row items-center gap-2 rounded-lg bg-info-soft px-3 py-2">
                    <Camera size={14} color={palette.info} />
                    <Text selectable className="flex-1 text-xs text-info">
                      Receipt attached
                    </Text>
                  </View>
                ) : null}

                {receipt ? (
                  <View className="gap-2">
                    <Image
                      source={{ uri: receipt.localPath }}
                      style={{ width: "100%", height: 150, borderRadius: 10 }}
                      contentFit="cover"
                      transition={120}
                    />
                    <View className="flex-row items-center justify-between gap-2">
                      <Text selectable className="flex-1 text-xs text-muted">
                        Photo ready · {Math.max(1, Math.round(receipt.byteSize / 1024))} KB
                      </Text>
                      <Pressable
                        accessibilityLabel="Remove pending receipt"
                        onPress={() => setReceipt(null)}
                        className="h-8 w-8 items-center justify-center rounded-lg active:bg-negative-soft"
                      >
                        <X size={16} color={palette.negative} />
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {cameraOpen ? (
                  <View className="gap-3">
                    <View
                      className="h-60 overflow-hidden rounded-xl"
                      style={{ backgroundColor: darkColors.canvas }}
                    >
                      <CameraView ref={cameraRef} style={{ flex: 1 }} facing="back" />
                    </View>
                    <View className="flex-row gap-2">
                      <Pressable
                        accessibilityRole="button"
                        disabled={capturing}
                        onPress={() => void captureReceipt()}
                        className="flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 active:opacity-85 disabled:opacity-60"
                      >
                        {capturing ? (
                          <ActivityIndicator size="small" color={palette.onAccent} />
                        ) : (
                          <Check size={16} color={palette.onAccent} />
                        )}
                        <Text className="text-sm font-semibold text-accent-foreground">
                          {capturing ? "Saving photo…" : "Capture receipt"}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setCameraOpen(false)}
                        className="rounded-lg border border-line px-4 py-2.5 active:bg-surface-muted"
                      >
                        <Text className="text-sm font-semibold text-ink">Cancel</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void openCamera()}
                    className="flex-row items-center justify-center gap-2 rounded-lg border border-dashed border-line py-3 active:bg-surface-muted"
                  >
                    <Camera size={17} color={palette.accent} />
                    <Text className="text-sm font-semibold text-accent">
                      {receipt || existingReceiptSha ? "Scan another receipt" : "Scan receipt photo"}
                    </Text>
                  </Pressable>
                )}
                <Text className="text-xs leading-4 text-muted">
                  Pita stores receipt photos on this device and attaches them to the
                  transaction. Photos sync to your desktop when you sync.
                </Text>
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
                disabled={saving || accounts.length === 0}
                onPress={() => void handleSave()}
                className="flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85 disabled:opacity-50"
              >
                {saving ? <ActivityIndicator size="small" color={palette.onAccent} /> : null}
                <Text className="text-sm font-semibold text-accent-foreground">
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save transaction"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
      <CategorySelectModal
        open={categorySelectOpen}
        categories={eligibleCategories}
        selectedId={categoryId}
        onClose={() => setCategorySelectOpen(false)}
        onSelect={(nextCategoryId) => {
          setCategoryId(nextCategoryId);
          setCategorySelectOpen(false);
        }}
      />
    </>
  );
}

function CategorySelectModal({
  open,
  categories,
  selectedId,
  onClose,
  onSelect,
}: {
  open: boolean;
  categories: CategoryOption[];
  selectedId: string | null;
  onClose: () => void;
  onSelect: (categoryId: string) => void;
}) {
  const { palette } = useTheme();
  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-center bg-black/40 px-4 py-8">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close category dropdown"
          onPress={onClose}
          className="absolute inset-0"
        />
        <View
          accessibilityViewIsModal
          onStartShouldSetResponder={() => true}
          className="w-full max-w-sm self-center overflow-hidden rounded-2xl border border-line bg-surface"
          style={{ maxHeight: "80%" }}
        >
          <View className="flex-row items-center justify-between border-b border-line px-4 py-3.5">
            <Text className="text-base font-semibold text-ink">Select category</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close category dropdown"
              hitSlop={8}
              onPress={onClose}
              className="h-9 w-9 items-center justify-center rounded-full active:bg-surface-muted"
            >
              <X size={18} color={palette.muted} />
            </Pressable>
          </View>

          <ScrollView
            style={{ flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={{ paddingVertical: 4 }}
            keyboardShouldPersistTaps="handled"
            bounces={false}
          >
            {categories.map((category) => {
              const active = selectedId === category.id;
              return (
                <Pressable
                  key={category.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelect(category.id)}
                  className={`flex-row items-center gap-2.5 px-4 py-3 active:bg-surface-muted ${
                    active ? "bg-accent-soft" : ""
                  }`}
                >
                  <View
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: category.colorHex }}
                  />
                  <Text
                    className={`flex-1 text-sm ${
                      active ? "font-semibold text-accent" : "font-medium text-ink"
                    }`}
                    numberOfLines={1}
                  >
                    {category.name}
                  </Text>
                  {active ? <Check size={16} color={palette.accent} strokeWidth={2.4} /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
