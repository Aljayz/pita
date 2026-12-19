import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  LoaderCircle,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  bulkAssignCategory,
  deleteTransaction,
  listTransactions,
  updateTransaction,
  type AccountView,
  type CategoryView,
  type TransactionView,
} from "../api";
import { TransactionEditor } from "../components/transaction-editor";
import {
  Button,
  ErrorBanner,
  Input,
  Kbd,
  Pill,
  Select,
  cx,
} from "../components/primitives";
import {
  formatCompactDate,
  formatMinor,
  minorToInput,
  tryParseAmount,
} from "../format";

const PAGE_SIZE = 200;
const MAX_FETCH = 500;
const ROW_HEIGHT = 46;
const OVERSCAN = 8;
const GRID_COLUMNS =
  "28px 82px minmax(0,2fr) minmax(0,1.05fr) minmax(0,1.2fr) 126px minmax(0,0.85fr) 72px";

function AmountCell({
  row,
  notify,
  onChanged,
}: {
  row: TransactionView;
  notify: (kind: "ok" | "error", message: string) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const cancelledRef = useRef(false);
  const finishingRef = useRef(false);

  const startEditing = () => {
    if (saving) return;
    setValue(minorToInput(row.amountMinor, row.currencyCode));
    cancelledRef.current = false;
    finishingRef.current = false;
    setEditing(true);
  };

  const finishEditing = async () => {
    if (finishingRef.current) return;
    if (cancelledRef.current) {
      cancelledRef.current = false;
      finishingRef.current = false;
      setEditing(false);
      return;
    }
    finishingRef.current = true;
    setEditing(false);
    const parsed = tryParseAmount(value, row.currencyCode);
    if (!parsed.ok) {
      notify("error", parsed.error);
      finishingRef.current = false;
      return;
    }
    if (parsed.minor === row.amountMinor) {
      finishingRef.current = false;
      return;
    }
    setSaving(true);
    try {
      const result = await updateTransaction(row.id, { amountMinor: parsed.minor });
      if (result.changedColumns.length > 0) {
        notify(
          "ok",
          `Amount updated · field delta: ${result.changedColumns.join(", ")}`,
        );
        onChanged();
      }
    } catch (saveError) {
      notify("error", saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
      finishingRef.current = false;
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelledRef.current = true;
      event.currentTarget.blur();
    }
  };

  const isIncome = row.kind === "income";
  if (editing) {
    return (
      <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
        <input
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={() => void finishEditing()}
          onKeyDown={handleKeyDown}
          aria-label={`Edit amount for ${row.title}`}
          className="amount-input w-[104px] rounded-md border border-accent bg-surface px-1.5 py-1 text-right text-xs font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/20"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        if (!saving) startEditing();
      }}
      title="Click to edit amount inline"
      aria-label={`Amount ${formatMinor(row.amountMinor, row.currencyCode)}. Click to edit inline.`}
      className={cx(
        "amount-value flex items-center justify-end gap-1 rounded-md px-1.5 py-1 text-right text-xs font-semibold transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35",
        isIncome ? "text-positive" : "text-ink",
      )}
    >
      {saving ? <LoaderCircle size={11} className="animate-spin text-muted" /> : null}
      <span>
        {isIncome ? "+" : "−"}
        {formatMinor(row.amountMinor, row.currencyCode)}
      </span>
    </button>
  );
}

function CategoryCell({
  row,
  categories,
  notify,
  onChanged,
}: {
  row: TransactionView;
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const known = row.categoryId
    ? categories.some((category) => category.id === row.categoryId)
    : true;

  const handleChange = async (nextCategoryId: string) => {
    if (saving || !nextCategoryId || nextCategoryId === (row.categoryId ?? "")) return;
    setSaving(true);
    try {
      const result = await updateTransaction(row.id, { categoryId: nextCategoryId });
      if (result.changedColumns.length > 0) {
        notify("ok", `Category updated · field delta: ${result.changedColumns.join(", ")}`);
        onChanged();
      }
    } catch (saveError) {
      notify("error", saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="flex min-w-0 items-center gap-1.5"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: row.categoryColor ?? "#5B6B63" }}
      />
      <select
        value={row.categoryId ?? ""}
        disabled={saving}
        onChange={(event) => void handleChange(event.target.value)}
        aria-label={`Category for ${row.title}`}
        title="Assign category inline"
        className="min-w-0 flex-1 cursor-pointer truncate rounded-md border border-transparent bg-transparent px-1 py-1 text-xs text-ink transition-colors hover:border-line hover:bg-surface-muted focus:border-accent focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-60"
      >
        {!row.categoryId ? <option value="">Uncategorized</option> : null}
        {!known ? (
          <option value={row.categoryId ?? ""}>{row.categoryName ?? "Unknown category"}</option>
        ) : null}
        {categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
      {saving ? <LoaderCircle size={11} className="shrink-0 animate-spin text-muted" /> : null}
    </div>
  );
}

export function TransactionsView({
  accounts,
  categories,
  notify,
  syncRevision = 0,
}: {
  accounts: AccountView[];
  categories: CategoryView[];
  notify: (kind: "ok" | "error", message: string) => void;
  syncRevision?: number;
}) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");

  const [rows, setRows] = useState<TransactionView[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategoryId, setBulkCategoryId] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const [editor, setEditor] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });

  const searchRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowsLengthRef = useRef(0);
  const rowsRef = useRef<TransactionView[]>([]);
  const activeIndexRef = useRef(-1);
  const seqRef = useRef(0);
  const loadingMoreRef = useRef(false);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(420);

  useEffect(() => {
    rowsLengthRef.current = rows.length;
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const buildFilter = useCallback(
    (limit: number, offset: number) => ({
      search: debouncedSearch || undefined,
      accountId: accountFilter || null,
      categoryId: categoryFilter || null,
      limit,
      offset,
    }),
    [debouncedSearch, accountFilter, categoryFilter],
  );

  const loadFirstPage = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    setSelectedIds(new Set());
    setActiveIndex(-1);
    try {
      const page = await listTransactions(buildFilter(PAGE_SIZE, 0));
      if (seq !== seqRef.current) return;
      setRows(page.rows);
      setTotal(page.total);
      setHasMore(page.hasMore);
      setScrollTop(0);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    } catch (loadError) {
      if (seq !== seqRef.current) return;
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [buildFilter]);

  const reloadPreserving = useCallback(async () => {
    const seq = ++seqRef.current;
    const limit = Math.min(MAX_FETCH, Math.max(PAGE_SIZE, rowsLengthRef.current));
    setError(null);
    try {
      const page = await listTransactions(buildFilter(limit, 0));
      if (seq !== seqRef.current) return;
      setRows(page.rows);
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (loadError) {
      if (seq !== seqRef.current) return;
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }, [buildFilter]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const lastSyncRevisionRef = useRef(syncRevision);
  useEffect(() => {
    if (syncRevision === lastSyncRevisionRef.current) return;
    lastSyncRevisionRef.current = syncRevision;
    void reloadPreserving();
  }, [syncRevision, reloadPreserving]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const updateHeight = () => setViewportHeight(node.clientHeight);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loading || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const seq = seqRef.current;
    try {
      const page = await listTransactions(buildFilter(PAGE_SIZE, rowsLengthRef.current));
      if (seq !== seqRef.current) return;
      setRows((current) => {
        const existing = new Set(current.map((row) => row.id));
        const appended = page.rows.filter((row) => !existing.has(row.id));
        const next = [...current, ...appended];
        rowsLengthRef.current = next.length;
        rowsRef.current = next;
        return next;
      });
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (loadError) {
      if (seq !== seqRef.current) return;
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [buildFilter, hasMore, loading]);

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllLoaded = () => {
    setSelectedIds((current) => {
      if (current.size === rows.length) return new Set();
      return new Set(rows.map((row) => row.id));
    });
  };

  const openEditor = (id: string | null) => {
    setEditor({ open: true, id });
  };

  const handleDelete = useCallback(
    async (row: TransactionView) => {
      if (
        !window.confirm(
          `Delete "${row.title}"? The transaction is soft deleted and a tombstone delta is appended to hlc_changes.`,
        )
      ) {
        return;
      }
      try {
        await deleteTransaction(row.id);
        notify("ok", `Soft deleted "${row.title}" · delta: deleted_at`);
        setSelectedIds((current) => {
          if (!current.has(row.id)) return current;
          const next = new Set(current);
          next.delete(row.id);
          return next;
        });
        const index = rowsRef.current.findIndex((item) => item.id === row.id);
        if (index >= 0) {
          setActiveIndex((current) => (current >= index ? Math.max(current - 1, -1) : current));
        }
        await reloadPreserving();
      } catch (deleteError) {
        notify("error", deleteError instanceof Error ? deleteError.message : String(deleteError));
      }
    },
    [notify, reloadPreserving],
  );

  const handleBulkAssign = async () => {
    if (!bulkCategoryId || selectedIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const result = await bulkAssignCategory(Array.from(selectedIds), bulkCategoryId);
      const categoryName = categories.find((category) => category.id === bulkCategoryId)?.name;
      notify(
        "ok",
        `Assigned ${categoryName ?? "category"} · ${result.updatedCount} ${
          result.updatedCount === 1 ? "transaction" : "transactions"
        } updated with a category_id delta each.`,
      );
      setSelectedIds(new Set());
      setBulkCategoryId("");
      await reloadPreserving();
    } catch (bulkError) {
      notify("error", bulkError instanceof Error ? bulkError.message : String(bulkError));
    } finally {
      setBulkBusy(false);
    }
  };

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (editor.open) return;
      if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (typing) return;
      const currentRows = rowsRef.current;
      if (event.key === "n" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        openEditor(null);
        return;
      }
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((current) => {
          if (currentRows.length === 0) return -1;
          const next = Math.min(current < 0 ? 0 : current + 1, currentRows.length - 1);
          return next;
        });
        return;
      }
      if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((current) => {
          if (currentRows.length === 0) return -1;
          return Math.max((current < 0 ? currentRows.length : current) - 1, 0);
        });
        return;
      }
      const activeRow = activeIndexRef.current >= 0 ? currentRows[activeIndexRef.current] : undefined;
      if (!activeRow) return;
      if (event.key === "e" || event.key === "Enter") {
        event.preventDefault();
        openEditor(activeRow.id);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        void handleDelete(activeRow);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [editor.open, handleDelete]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || activeIndex < 0) return;
    const rowTop = activeIndex * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    if (rowTop < node.scrollTop) {
      node.scrollTop = rowTop;
    } else if (rowBottom > node.scrollTop + node.clientHeight) {
      node.scrollTop = rowBottom - node.clientHeight;
    }
  }, [activeIndex]);

  const virtualRange = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
    return { start, end: Math.min(rows.length, start + visibleCount) };
  }, [rows.length, scrollTop, viewportHeight]);

  const visibleRows = rows.slice(virtualRange.start, virtualRange.end);
  const filtersActive = Boolean(searchInput.trim() || accountFilter || categoryFilter);
  const clearFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setAccountFilter("");
    setCategoryFilter("");
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 px-7 pb-3 pt-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Transactions</h1>
            <Pill tone="neutral">Virtualized ledger</Pill>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Inline edit amount or category. Every edit writes only the changed column delta.
          </p>
        </div>
        <Button variant="primary" onClick={() => openEditor(null)}>
          <Plus size={14} />
          New transaction
          <Kbd>n</Kbd>
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-7 pb-3">
        <div className="relative min-w-[200px] flex-1">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <Input
            ref={searchRef}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search title, merchant, notes, tags…"
            className="pl-8 pr-14"
            aria-label="Search transactions"
          />
          <span className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 sm:inline-flex">
            <Kbd>/</Kbd>
          </span>
        </div>
        <Select
          value={accountFilter}
          onChange={(event) => setAccountFilter(event.target.value)}
          aria-label="Filter by account"
          className="w-[164px]"
        >
          <option value="">All accounts</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </Select>
        <Select
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value)}
          aria-label="Filter by category"
          className="w-[164px]"
        >
          <option value="">All categories</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </Select>
        {filtersActive ? (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            <X size={13} />
            Clear
          </Button>
        ) : null}
      </div>

      {error ? (
        <div className="px-7 pb-3">
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        </div>
      ) : null}

      {selectedIds.size > 0 ? (
        <div className="mx-7 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/20 bg-accent-soft px-3 py-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-accent">
            <span>{selectedIds.size} selected</span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-[11px] font-medium text-accent/80 underline-offset-2 hover:underline"
            >
              Clear selection
            </button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={bulkCategoryId}
              onChange={(event) => setBulkCategoryId(event.target.value)}
              aria-label="Bulk category"
              className="h-8 w-[168px] py-1 text-xs"
            >
              <option value="">Choose category…</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              variant="primary"
              loading={bulkBusy}
              disabled={!bulkCategoryId}
              onClick={() => void handleBulkAssign()}
            >
              Assign category
            </Button>
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 px-7 pb-4">
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
          <div
            className="grid shrink-0 items-center gap-3 border-b border-line bg-surface-muted/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted"
            style={{ gridTemplateColumns: GRID_COLUMNS, minWidth: 780 }}
          >
            <input
              type="checkbox"
              aria-label="Select all loaded transactions"
              checked={rows.length > 0 && selectedIds.size === rows.length}
              onChange={selectAllLoaded}
              disabled={rows.length === 0}
              className="h-3.5 w-3.5 accent-[#0E6B4E]"
            />
            <span>Date</span>
            <span>Transaction</span>
            <span>Account</span>
            <span>Category</span>
            <span className="text-right">Amount</span>
            <span>Tags</span>
            <span className="text-right">Actions</span>
          </div>

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-auto"
            onScroll={(event) => {
              const node = event.currentTarget;
              setScrollTop(node.scrollTop);
              if (
                hasMore &&
                !loadingMoreRef.current &&
                node.scrollHeight - node.scrollTop - node.clientHeight < 420
              ) {
                void loadMore();
              }
            }}
          >
            {loading && rows.length === 0 ? (
              <div className="flex flex-col gap-2 p-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <div
                    key={index}
                    className="h-9 animate-pulse rounded-lg bg-surface-muted"
                    style={{ opacity: 1 - index * 0.08 }}
                  />
                ))}
              </div>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <div className="text-sm font-semibold text-ink">
                  {filtersActive ? "No transactions match these filters" : "The ledger is empty"}
                </div>
                <p className="max-w-sm text-xs leading-5 text-muted">
                  {filtersActive
                    ? "Clear the search or filters to see more of your ledger."
                    : "Add a transaction to start tracking balances and spending."}
                </p>
                <div className="mt-2">
                  {filtersActive ? (
                    <Button variant="secondary" size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  ) : (
                    <Button variant="primary" size="sm" onClick={() => openEditor(null)}>
                      <Plus size={13} />
                      New transaction
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="relative"
                style={{ height: rows.length * ROW_HEIGHT, minWidth: 780 }}
                role="rowgroup"
                aria-label="Transaction ledger rows"
              >
                {visibleRows.map((row, offset) => {
                  const index = virtualRange.start + offset;
                  const selected = selectedIds.has(row.id);
                  const active = index === activeIndex;
                  const tags = (row.tags ?? "")
                    .split(",")
                    .map((tag) => tag.trim())
                    .filter((tag) => tag.length > 0);
                  return (
                    <div
                      key={row.id}
                      role="row"
                      aria-selected={active}
                      onClick={() => setActiveIndex(index)}
                      onDoubleClick={() => openEditor(row.id)}
                      className={cx(
                        "absolute left-0 right-0 grid cursor-default items-center gap-3 border-b border-line px-4 transition-colors",
                        active ? "bg-accent-soft/60" : "hover:bg-surface-muted/45",
                      )}
                      style={{
                        top: index * ROW_HEIGHT,
                        height: ROW_HEIGHT,
                        gridTemplateColumns: GRID_COLUMNS,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        aria-label={`Select ${row.title}`}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => toggleSelected(row.id)}
                        className="h-3.5 w-3.5 accent-[#0E6B4E]"
                      />
                      <span className="truncate text-[11px] text-muted">
                        {formatCompactDate(row.occurredAt)}
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cx(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            row.kind === "income" ? "bg-positive" : "bg-negative/70",
                          )}
                        />
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-medium text-ink">
                            {row.title}
                          </span>
                          <span className="flex items-center gap-1 truncate text-[10px] text-muted">
                            {row.merchant ? <span className="truncate">{row.merchant}</span> : null}
                            {row.merchant && row.receiptSha256 ? <span>·</span> : null}
                            {row.receiptSha256 ? (
                              <span className="inline-flex items-center gap-0.5 text-info">
                                <Paperclip size={10} />
                                receipt
                              </span>
                            ) : null}
                            {!row.merchant && !row.receiptSha256 && row.notes ? (
                              <span className="truncate">{row.notes}</span>
                            ) : null}
                          </span>
                        </span>
                      </span>
                      <span className="truncate text-xs text-muted">{row.accountName}</span>
                      <CategoryCell
                        row={row}
                        categories={categories}
                        notify={notify}
                        onChanged={() => void reloadPreserving()}
                      />
                      <AmountCell
                        row={row}
                        notify={notify}
                        onChanged={() => void reloadPreserving()}
                      />
                      <span className="flex min-w-0 flex-wrap items-center gap-1 overflow-hidden">
                        {tags.length === 0 ? (
                          <span className="text-[11px] text-muted/60">—</span>
                        ) : (
                          <>
                            {tags.slice(0, 2).map((tag) => (
                              <span
                                key={tag}
                                className="max-w-[90px] truncate rounded-full border border-line bg-surface-muted px-1.5 py-0.5 text-[10px] text-muted"
                              >
                                {tag}
                              </span>
                            ))}
                            {tags.length > 2 ? (
                              <span className="text-[10px] text-muted">+{tags.length - 2}</span>
                            ) : null}
                          </>
                        )}
                      </span>
                      <span className="flex items-center justify-end gap-0.5">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            openEditor(row.id);
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
                          aria-label={`Edit ${row.title}`}
                          title="Edit transaction (e)"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleDelete(row);
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-negative-soft hover:text-negative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
                          aria-label={`Delete ${row.title}`}
                          title="Soft delete transaction (Delete)"
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-surface-muted/40 px-4 py-2 text-[11px] text-muted">
            <span className="amount-value">
              {loading
                ? "Loading ledger…"
                : `Loaded ${rows.length} of ${total} ${total === 1 ? "transaction" : "transactions"}`}
              {loadingMore ? " · loading more…" : ""}
              {hasMore && !loadingMore ? " · scroll for more" : ""}
            </span>
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Kbd>j</Kbd>
                <Kbd>k</Kbd> move
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>e</Kbd> edit
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>Del</Kbd> soft delete
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>/</Kbd> search
              </span>
            </span>
          </div>
        </div>
      </div>

      <TransactionEditor
        open={editor.open}
        transactionId={editor.id}
        accounts={accounts}
        categories={categories}
        onClose={() => setEditor({ open: false, id: null })}
        onSaved={(message) => {
          setEditor({ open: false, id: null });
          notify("ok", message);
          void reloadPreserving();
        }}
        notify={notify}
      />
    </div>
  );
}
