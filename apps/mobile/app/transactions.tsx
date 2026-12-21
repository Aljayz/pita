import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import {
  Camera,
  Check,
  ChevronDown,
  CircleAlert,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { formatMinor } from "@pita/shared-schema/currency";
import { plainError } from "@pita/ui-tokens";
import Animated, { FadeIn } from "react-native-reanimated";
import { BottomNav } from "../src/components/bottom-nav";
import {
  listAccounts,
  listCategories,
  listTransactionsPage,
} from "../src/domain/queries";
import { softDeleteTransaction } from "../src/domain/writes";
import type {
  AccountSummary,
  CategoryOption,
  TransactionDirectionFilter,
  TransactionListItem,
  TransactionPage,
} from "../src/domain/types";
import { formatShortDate } from "../src/lib/format";
import { useTheme } from "../src/theme/theme";

const PAGE_SIZE = 25;
const ROW_HEIGHT = 82;

const EMPTY_PAGE: TransactionPage = { rows: [], hasMore: false };

function LedgerRow({
  item,
  onEdit,
  onDelete,
}: {
  item: TransactionListItem;
  onEdit: (item: TransactionListItem) => void;
  onDelete: (item: TransactionListItem) => void;
}) {
  const { palette } = useTheme();
  const expense = item.kind === "expense" || item.kind === "transfer_out";
  const accentColor = item.categoryColor ?? palette.muted;
  return (
    <View style={{ height: ROW_HEIGHT }} className="flex-row items-center border-b border-line bg-surface pr-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${item.title}`}
        onPress={() => onEdit(item)}
        className="flex-1 flex-row items-center gap-3 px-4 py-2 active:bg-surface-muted"
        style={{ height: ROW_HEIGHT }}
      >
        <View
          className="h-9 w-9 items-center justify-center rounded-lg"
          style={{ backgroundColor: `${accentColor}1F` }}
        >
          <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: accentColor }} />
        </View>
        <View className="flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {item.title}
          </Text>
          <Text className="mt-0.5 text-xs text-muted" numberOfLines={1}>
            {formatShortDate(item.occurredAt)} · {item.categoryName ?? "Uncategorized"} ·{" "}
            {item.accountName}
          </Text>
          <View className="mt-0.5 flex-row items-center gap-1.5">
            {item.receiptSha256 ? (
              <View className="flex-row items-center gap-1 rounded bg-info-soft px-1.5 py-0.5">
                <Camera size={10} color={palette.info} />
                <Text className="text-[10px] font-medium text-info">Receipt</Text>
              </View>
            ) : null}
            {item.tags
              ? item.tags.split(",").slice(0, 2).map((tag) => (
                  <Text key={tag} className="text-[11px] text-muted" numberOfLines={1}>
                    #{tag.trim()}
                  </Text>
                ))
              : null}
            {item.merchant ? (
              <Text className="text-[11px] text-muted" numberOfLines={1}>
                {item.merchant}
              </Text>
            ) : null}
          </View>
        </View>
        <Text
          selectable
          className={`text-sm font-semibold ${expense ? "text-ink" : "text-positive"}`}
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {expense ? "−" : "+"}
          {formatMinor(item.amountMinor, item.currencyCode)}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${item.title}`}
        hitSlop={8}
        onPress={() => onDelete(item)}
        className="h-9 w-9 items-center justify-center rounded-lg active:bg-negative-soft"
      >
        <Trash2 size={16} color={palette.negative} strokeWidth={1.9} />
      </Pressable>
    </View>
  );
}

export default function TransactionsScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [direction, setDirection] = useState<TransactionDirectionFilter>("all");
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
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
  const activeCategory = useMemo(
    () => categories.find((category) => category.id === categoryFilter) ?? null,
    [categories, categoryFilter],
  );
  const initialPage = useMemo<TransactionPage>(() => {
    try {
      return listTransactionsPage({ limit: PAGE_SIZE, offset: 0 });
    } catch {
      return EMPTY_PAGE;
    }
  }, []);
  const [page, setPage] = useState<TransactionPage>(initialPage);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const loadFirstPage = useCallback(() => {
    const current = ++requestId.current;
    try {
      const next = listTransactionsPage({
        search: deferredSearch,
        direction,
        accountId: accountFilter,
        categoryId: categoryFilter,
        limit: PAGE_SIZE,
        offset: 0,
      });
      if (current === requestId.current) {
        setPage(next);
        setError(null);
      }
    } catch (loadError) {
      if (current === requestId.current) {
        setError(plainError(loadError, "Could not load transactions. Try again."));
      }
    }
  }, [accountFilter, categoryFilter, deferredSearch, direction]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);

  useEffect(() => {
    if (!categoryMenuOpen) return;
    const host = globalThis as unknown as {
      addEventListener?: (
        type: string,
        listener: (event: { key: string; preventDefault?: () => void }) => void,
      ) => void;
      removeEventListener?: (
        type: string,
        listener: (event: { key: string; preventDefault?: () => void }) => void,
      ) => void;
    };
    if (!host.addEventListener || !host.removeEventListener) return;
    const handleKeyDown = (event: { key: string; preventDefault?: () => void }) => {
      if (event.key === "Escape") {
        event.preventDefault?.();
        setCategoryMenuOpen(false);
      }
    };
    host.addEventListener("keydown", handleKeyDown);
    return () => host.removeEventListener?.("keydown", handleKeyDown);
  }, [categoryMenuOpen]);

  useFocusEffect(
    useCallback(() => {
      try {
        setAccounts(listAccounts());
        setCategories(listCategories());
      } catch {
        // The list error state below carries the visible message.
      }
      loadFirstPage();
    }, [loadFirstPage]),
  );

  const loadMore = useCallback(() => {
    if (loadingMore || !page.hasMore) return;
    setLoadingMore(true);
    try {
      const next = listTransactionsPage({
        search: deferredSearch,
        direction,
        accountId: accountFilter,
        categoryId: categoryFilter,
        limit: PAGE_SIZE,
        offset: page.rows.length,
      });
      setPage((previous) => ({
        rows: [...previous.rows, ...next.rows],
        hasMore: next.hasMore,
      }));
    } catch (loadError) {
      setError(plainError(loadError, "Could not load more transactions. Try again."));
    } finally {
      setLoadingMore(false);
    }
  }, [
    accountFilter,
    categoryFilter,
    deferredSearch,
    direction,
    loadingMore,
    page.hasMore,
    page.rows.length,
  ]);

  const handleEdit = useCallback(
    (item: TransactionListItem) => {
      router.push(`/transaction-form?id=${item.id}` as Href);
    },
    [router],
  );

  const openNewTransaction = useCallback(() => {
    const query = categoryFilter ? `?categoryId=${encodeURIComponent(categoryFilter)}` : "";
    router.push(`/transaction-form${query}` as Href);
  }, [categoryFilter, router]);

  const handleDelete = useCallback(
    (item: TransactionListItem) => {
      Alert.alert(
        "Delete transaction?",
        `"${item.title}" will be removed. The change syncs to your other devices.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              void softDeleteTransaction(item.id)
                .then(() => {
                  loadFirstPage();
                })
                .catch((deleteError: unknown) => {
                  Alert.alert(
                    "Could not delete",
                    deleteError instanceof Error ? deleteError.message : String(deleteError),
                  );
                });
            },
          },
        ],
      );
    },
    [loadFirstPage],
  );

  const hasFilters =
    search.trim().length > 0 ||
    accountFilter !== null ||
    categoryFilter !== null ||
    direction !== "all";

  const clearFilters = useCallback(() => {
    setSearch("");
    setDirection("all");
    setAccountFilter(null);
    setCategoryFilter(null);
  }, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<TransactionListItem> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  return (
    <View className="flex-1 bg-canvas">
      <View className="gap-3 border-b border-line bg-canvas px-4 pb-3 pt-3">
        <View className="flex-row items-center gap-2">
          <View className="flex-1 flex-row items-center gap-2 rounded-xl border border-line bg-surface px-3">
            <Search size={17} color={palette.muted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search title, merchant, tag or note"
              placeholderTextColor={palette.muted}
              returnKeyType="search"
              className="flex-1 py-2.5 text-sm text-ink"
              accessibilityLabel="Search transactions"
            />
            {search.length > 0 ? (
              <Pressable
                accessibilityLabel="Clear search"
                hitSlop={8}
                onPress={() => setSearch("")}
              >
                <X size={16} color={palette.muted} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="New transaction"
            onPress={openNewTransaction}
            className="flex-row items-center gap-1 rounded-xl bg-accent px-3 py-2.5 active:opacity-85"
          >
            <Plus size={17} color={palette.onAccent} strokeWidth={2.4} />
            <Text className="text-sm font-semibold text-accent-foreground">New</Text>
          </Pressable>
        </View>

        <View className="flex-row items-center gap-2">
          {(["all", "expense", "income"] as const).map((option) => {
            const active = direction === option;
            return (
              <Pressable
                key={option}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setDirection(option)}
                className={`rounded-lg px-3 py-1.5 ${
                  active ? "bg-ink" : "border border-line bg-surface"
                }`}
              >
                <Text
                  className={`text-xs font-semibold ${
                    active ? "text-canvas" : "text-muted"
                  }`}
                >
                  {option === "all" ? "All" : option === "expense" ? "Expense" : "Income"}
                </Text>
              </Pressable>
            );
          })}
          {hasFilters ? (
            <Pressable
              onPress={clearFilters}
              className="ml-auto flex-row items-center gap-1 py-1 active:opacity-70"
            >
              <X size={13} color={palette.accent} />
              <Text className="text-xs font-semibold text-accent">Clear filters</Text>
            </Pressable>
          ) : (
            <Text className="ml-auto text-xs text-muted">
              {page.rows.length}
              {page.hasMore ? "+" : ""} shown
            </Text>
          )}
        </View>

        {accounts.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8 }}
            keyboardShouldPersistTaps="handled"
          >
            <FilterChip
              label="All accounts"
              active={accountFilter === null}
              onPress={() => setAccountFilter(null)}
            />
            {accounts.map((account) => (
              <FilterChip
                key={account.id}
                label={account.name}
                active={accountFilter === account.id}
                onPress={() =>
                  setAccountFilter((current) => (current === account.id ? null : account.id))
                }
              />
            ))}
          </ScrollView>
        ) : null}

        {categories.length > 0 ? (
          <View className="flex-row items-center gap-2">
            <Text className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">
              Category
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Category filter: ${
                activeCategory ? activeCategory.name : "All categories"
              }`}
              accessibilityState={{ expanded: categoryMenuOpen }}
              onPress={() => setCategoryMenuOpen(true)}
              className={`min-w-0 flex-1 flex-row items-center justify-between gap-2 rounded-xl border px-3 py-2.5 active:opacity-80 ${
                activeCategory ? "border-accent bg-accent-soft" : "border-line bg-surface"
              }`}
            >
              <View className="min-w-0 flex-1 flex-row items-center gap-2">
                <SlidersHorizontal
                  size={15}
                  color={activeCategory ? palette.accent : palette.muted}
                />
                {activeCategory ? (
                  <View
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: activeCategory.colorHex }}
                  />
                ) : null}
                <Text
                  className={`flex-1 text-sm font-semibold ${
                    activeCategory ? "text-accent" : "text-ink"
                  }`}
                  numberOfLines={1}
                >
                  {activeCategory ? activeCategory.name : "All categories"}
                </Text>
              </View>
              <ChevronDown size={16} color={activeCategory ? palette.accent : palette.muted} />
            </Pressable>
          </View>
        ) : null}
      </View>

      {error ? (
        <View className="mx-4 mt-3 flex-row items-center gap-2 rounded-lg bg-negative-soft px-3 py-2">
          <CircleAlert size={15} color={palette.negative} />
          <Text selectable className="flex-1 text-xs text-negative">
            {error}
          </Text>
        </View>
      ) : null}

      <Animated.View entering={FadeIn.duration(180)} className="flex-1">
        <FlatList
          data={page.rows}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <LedgerRow item={item} onEdit={handleEdit} onDelete={handleDelete} />
          )}
          getItemLayout={getItemLayout}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          className="flex-1"
          initialNumToRender={12}
          windowSize={8}
          maxToRenderPerBatch={12}
          removeClippedSubviews
          ListFooterComponent={
            loadingMore ? (
              <View className="items-center py-4">
                <ActivityIndicator color={palette.accent} />
              </View>
            ) : page.rows.length > 0 && !page.hasMore ? (
              <Text className="py-4 text-center text-xs text-muted">End of ledger</Text>
            ) : undefined
          }
          ListEmptyComponent={
            <View className="items-center gap-2 px-6 py-14">
              <View className="h-12 w-12 items-center justify-center rounded-xl bg-surface-muted">
                <Search size={22} color={palette.muted} />
              </View>
              <Text className="text-base font-semibold text-ink">
                {hasFilters ? "No matching transactions" : "No transactions yet"}
              </Text>
              <Text className="text-center text-sm leading-5 text-muted">
                {hasFilters
                  ? "Change or clear the filters to see more of your ledger."
                  : "Add an expense or income entry. Pita saves it offline and syncs it when you connect."}
              </Text>
              {hasFilters ? (
                <Pressable
                  onPress={clearFilters}
                  className="mt-2 rounded-lg border border-line bg-surface px-3 py-2 active:bg-surface-muted"
                >
                  <Text className="text-sm font-semibold text-ink">Clear filters</Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={openNewTransaction}
                  className="mt-2 flex-row items-center gap-1.5 rounded-lg bg-accent px-4 py-2 active:opacity-85"
                >
                  <Plus size={16} color={palette.onAccent} />
                  <Text className="text-sm font-semibold text-accent-foreground">
                    New transaction
                  </Text>
                </Pressable>
              )}
            </View>
          }
        />
      </Animated.View>
      <CategoryFilterModal
        open={categoryMenuOpen}
        categories={categories}
        selectedId={categoryFilter}
        onClose={() => setCategoryMenuOpen(false)}
        onSelect={(categoryId) => {
          setCategoryFilter((current) =>
            categoryId !== null && current === categoryId ? null : categoryId,
          );
          setCategoryMenuOpen(false);
        }}
      />
      <BottomNav />
    </View>
  );
}

function CategoryFilterModal({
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
  onSelect: (categoryId: string | null) => void;
}) {
  const { palette } = useTheme();
  const selectedCategory = categories.find((category) => category.id === selectedId);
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
          accessibilityLabel="Close category filter"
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
            <View className="min-w-0 flex-1 pr-3">
              <Text className="text-base font-semibold text-ink">Filter by category</Text>
              <Text className="mt-0.5 text-xs text-muted" numberOfLines={1}>
                {selectedCategory ? selectedCategory.name : "Showing every category"}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close category filter"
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
            <CategoryMenuRow
              label="All categories"
              active={selectedId === null}
              onPress={() => onSelect(null)}
            />
            {categories.map((category) => (
              <CategoryMenuRow
                key={category.id}
                label={category.name}
                color={category.colorHex}
                active={selectedId === category.id}
                onPress={() => onSelect(category.id)}
              />
            ))}
          </ScrollView>

          <View className="flex-row items-center justify-between gap-2 border-t border-line bg-surface-muted/40 px-4 py-3">
            <Text className="flex-1 text-xs text-muted" numberOfLines={1}>
              {categories.length} {categories.length === 1 ? "category" : "categories"}
            </Text>
            {selectedId !== null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear category filter"
                onPress={() => onSelect(null)}
                className="rounded-lg px-2.5 py-1.5 active:bg-surface-muted"
              >
                <Text className="text-sm font-semibold text-accent">Clear</Text>
              </Pressable>
            ) : (
              <Text className="rounded-lg bg-accent-soft px-2.5 py-1.5 text-xs font-semibold text-accent">
                All
              </Text>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

function CategoryMenuRow({
  label,
  color,
  active,
  onPress,
}: {
  label: string;
  color?: string;
  active: boolean;
  onPress: () => void;
}) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={`flex-row items-center gap-2.5 px-4 py-3 active:bg-surface-muted ${
        active ? "bg-accent-soft" : ""
      }`}
    >
      {color ? (
        <View className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      ) : (
        <View className="h-2.5 w-2.5 shrink-0 rounded-full border border-line bg-surface-muted" />
      )}
      <Text
        className={`flex-1 text-sm ${
          active ? "font-semibold text-accent" : "font-medium text-ink"
        }`}
        numberOfLines={1}
      >
        {label}
      </Text>
      {active ? <Check size={16} color={palette.accent} strokeWidth={2.4} /> : null}
    </Pressable>
  );
}

function FilterChip({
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
      className={`flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-75 ${
        active ? "border-accent bg-accent-soft" : "border-line bg-surface"
      }`}
    >
      {color ? (
        <View className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
      ) : null}
      <Text
        className={`text-xs font-medium ${active ? "text-accent" : "text-muted"}`}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
