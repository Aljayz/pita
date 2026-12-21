import { invoke } from "@tauri-apps/api/core";

export interface AccountView {
  id: string;
  institutionId: string;
  institutionName: string;
  institutionKind: string;
  brandColor: string | null;
  name: string;
  accountType: string;
  currencyCode: string;
  openingBalanceMinor: number;
  balanceMinor: number;
  includeInNetWorth: number;
  sortOrder: number;
}

export interface CategoryView {
  id: string;
  parentId: string | null;
  name: string;
  direction: "expense" | "income" | "both";
  iconName: string;
  colorHex: string;
  sortOrder: number;
}

export type TransactionStatus = "pending" | "cleared" | "reconciled";

export interface TransactionView {
  id: string;
  accountId: string;
  accountName: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  kind: "expense" | "income" | "transfer_out" | "transfer_in" | "adjustment";
  amountMinor: number;
  currencyCode: string;
  occurredAt: number;
  merchant: string | null;
  title: string;
  notes: string | null;
  tags: string | null;
  status: TransactionStatus;
  receiptSha256: string | null;
}

export interface TransactionItemView {
  id: string;
  transactionId: string;
  name: string;
  amountMinor: number;
  categoryId: string | null;
  sortOrder: number;
}

export interface TransactionDetail {
  transaction: TransactionView;
  items: TransactionItemView[];
  receiptSha256: string | null;
}

export interface TransactionPage {
  rows: TransactionView[];
  hasMore: boolean;
  total: number;
  limit: number;
  offset: number;
}

export interface TransactionFilter {
  search?: string;
  accountId?: string | null;
  categoryId?: string | null;
  limit?: number;
  offset?: number;
}

export interface SplitItemInput {
  name: string;
  amountMinor: number;
  categoryId?: string | null;
}

export interface TransactionInput {
  accountId: string;
  categoryId: string | null;
  kind: "expense" | "income";
  amountMinor: number;
  occurredAt: number;
  title: string;
  merchant?: string | null;
  notes?: string | null;
  tags?: string | null;
  status?: TransactionStatus;
  items?: SplitItemInput[];
}

export interface UpdateTransactionInput {
  accountId?: string;
  categoryId?: string;
  kind?: "expense" | "income";
  amountMinor?: number;
  occurredAt?: number;
  title?: string;
  merchant?: string | null;
  notes?: string | null;
  tags?: string | null;
  status?: TransactionStatus;
}

export interface UpdateResult {
  id: string;
  hlc: string;
  changedColumns: string[];
}

export interface BulkCategoryResult {
  updatedCount: number;
}

export interface CreateAccountInput {
  institutionName: string;
  institutionKind: string;
  accountName: string;
  accountType: string;
  currencyCode: string;
  openingBalanceMinor: number;
  includeInNetWorth: boolean;
}

export interface CurrencyAmount {
  currencyCode: string;
  amountMinor: number;
}

export interface CategorySpendRow {
  categoryId: string | null;
  categoryName: string;
  categoryColor: string;
  currencyCode: string;
  totalMinor: number;
}

export interface OverviewPayload {
  accounts: AccountView[];
  recentTransactions: TransactionView[];
  categorySpend: CategorySpendRow[];
  monthIncomeByCurrency: CurrencyAmount[];
}

export interface BudgetAllocationView {
  id: string;
  budgetId: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  limitMinor: number;
  alertThresholdPct: number;
  sortOrder: number;
  spentByCurrency: CurrencyAmount[];
  previousSpentByCurrency: CurrencyAmount[];
}

export interface BudgetView {
  id: string;
  name: string;
  periodType: string;
  startDay: number;
  currencyCode: string;
  rolloverEnabled: number;
  totalLimitMinor: number | null;
  allocations: BudgetAllocationView[];
}

export interface BudgetAllocationInput {
  categoryId: string;
  limitMinor: number;
  alertThresholdPct?: number;
}

export interface CreateBudgetInput {
  name: string;
  periodType: string;
  startDay?: number;
  currencyCode: string;
  rolloverEnabled?: boolean;
  totalLimitMinor?: number | null;
  allocations: BudgetAllocationInput[];
}

export interface SoftDeleteResult {
  id: string;
  hlc: string;
  deletedRows: number;
}

export interface RecurringBillView {
  id: string;
  name: string;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  merchant: string | null;
  amountMinor: number;
  currencyCode: string;
  cadenceUnit: "day" | "week" | "month" | "year";
  cadenceInterval: number;
  anchorDateYmd: string;
  nextDueYmd: string;
  remindDaysBefore: number;
  remindTimeHhmm: string;
  isAutoPay: number;
  isPaused: number;
  notes: string | null;
}

export interface CreateRecurringBillInput {
  name: string;
  accountId?: string | null;
  categoryId?: string | null;
  merchant?: string | null;
  amountMinor: number;
  currencyCode: string;
  cadenceUnit: "day" | "week" | "month" | "year";
  cadenceInterval?: number;
  anchorDateYmd: string;
  nextDueYmd: string;
  remindDaysBefore?: number;
  remindTimeHhmm?: string;
  isAutoPay?: boolean;
  isPaused?: boolean;
  notes?: string | null;
}

export interface ListenerStatus {
  running: boolean;
  bind: string;
  boundAddr: string | null;
  status: string;
  error: string | null;
}

export interface SyncEndpoint {
  label: string;
  url: string;
  kind: string;
}

export interface SyncStatus {
  deviceId: string;
  listener: ListenerStatus;
  peerCount: number;
  pairingSecretMasked: string | null;
  pairingSecretManagedByEnv: boolean;
  suggestedBind: string;
  endpoints: SyncEndpoint[];
}

export interface PeerActivityView {
  deviceId: string;
  lastSeenAt: number;
  lastEndpoint: string;
  requestCount: number;
}

export interface UpdateAccountInput {
  institutionName: string;
  institutionKind: string;
  accountName: string;
  accountType: string;
  currencyCode: string;
  openingBalanceMinor: number;
  includeInNetWorth: boolean;
}

export interface CreateTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  occurredAt: number;
  notes?: string | null;
}

export interface MarkBillPaidResult {
  transactionId: string;
  occurrenceId: string;
  nextDueYmd: string;
}

export interface BillPaymentTransactionView {
  id: string;
  recurringBillId: string;
  title: string;
  amountMinor: number;
  currencyCode: string;
  occurredAt: number;
}

export function workbenchOverview(): Promise<OverviewPayload> {
  return invoke("workbench_overview");
}

export function listAccounts(): Promise<AccountView[]> {
  return invoke("list_accounts");
}

export function createAccount(input: CreateAccountInput): Promise<string> {
  return invoke("create_account", { input });
}

export function listCategories(): Promise<CategoryView[]> {
  return invoke("list_categories");
}

export function listTransactions(filter: TransactionFilter): Promise<TransactionPage> {
  return invoke("list_transactions", { filter });
}

export function getTransactionDetail(id: string): Promise<TransactionDetail> {
  return invoke("get_transaction_detail", { id });
}

export function createTransaction(input: TransactionInput): Promise<string> {
  return invoke("create_transaction", { input });
}

export function updateTransaction(id: string, input: UpdateTransactionInput): Promise<UpdateResult> {
  return invoke("update_transaction", { id, input });
}

export function deleteTransaction(id: string): Promise<UpdateResult> {
  return invoke("delete_transaction", { id });
}

export function bulkAssignCategory(
  transactionIds: string[],
  categoryId: string,
): Promise<BulkCategoryResult> {
  return invoke("bulk_assign_category", { transactionIds, categoryId });
}

export function listBudgets(
  periodStartMs: number,
  periodEndMs: number,
  previousStartMs?: number,
  previousEndMs?: number,
): Promise<BudgetView[]> {
  return invoke("list_budgets", {
    periodStartMs,
    periodEndMs,
    previousStartMs: previousStartMs ?? null,
    previousEndMs: previousEndMs ?? null,
  });
}

export function createBudget(input: CreateBudgetInput): Promise<string> {
  return invoke("create_budget", { input });
}

export function deleteBudget(id: string): Promise<SoftDeleteResult> {
  return invoke("delete_budget", { id });
}

export function listRecurringBills(): Promise<RecurringBillView[]> {
  return invoke("list_recurring_bills");
}

export function createRecurringBill(input: CreateRecurringBillInput): Promise<string> {
  return invoke("create_recurring_bill", { input });
}

export function updateAccount(id: string, input: UpdateAccountInput): Promise<UpdateResult> {
  return invoke("update_account", { id, input });
}

export function deleteAccount(id: string): Promise<UpdateResult> {
  return invoke("delete_account", { id });
}

export function createTransfer(input: CreateTransferInput): Promise<string> {
  return invoke("create_transfer", { input });
}

export function markBillPaid(
  billId: string,
  paidAt: number,
  occurredAt: number,
): Promise<MarkBillPaidResult> {
  return invoke("mark_bill_paid", { billId, paidAt, occurredAt });
}

export function setRecurringBillPaused(id: string, paused: boolean): Promise<UpdateResult> {
  return invoke("set_recurring_bill_paused", { id, paused });
}

export function deleteRecurringBill(id: string): Promise<SoftDeleteResult> {
  return invoke("delete_recurring_bill", { id });
}

export function listBillPaymentTransactions(): Promise<BillPaymentTransactionView[]> {
  return invoke("list_bill_payment_transactions");
}

export function syncStatus(): Promise<SyncStatus> {
  return invoke("sync_status");
}

export function startSyncListener(bind: string): Promise<ListenerStatus> {
  return invoke("start_sync_listener", { bind });
}

export function stopSyncListener(): Promise<ListenerStatus> {
  return invoke("stop_sync_listener");
}

export function revealPairingSecret(): Promise<string> {
  return invoke("reveal_pairing_secret");
}

export function setPairingSecret(secret: string): Promise<string> {
  return invoke("set_pairing_secret", { secret });
}

export function rotatePairingSecret(): Promise<string> {
  return invoke("rotate_pairing_secret");
}

export function listSyncPeers(): Promise<PeerActivityView[]> {
  return invoke("list_sync_peers");
}

export interface MediaBlob {
  sha256: string;
  mimeType: string;
  byteSize: number;
  base64: string;
}

export function getMediaBlob(sha256: string): Promise<MediaBlob> {
  return invoke("get_media_blob", { sha256 });
}
