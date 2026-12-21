import type { ProjectedBillOccurrence } from "@pita/shared-schema/finance";

export type TransactionKind = "expense" | "income" | "transfer_out" | "transfer_in" | "adjustment";
export type TransactionDraftKind = "expense" | "income";
export type TransactionStatus = "pending" | "cleared" | "reconciled";
export type TransactionDirectionFilter = "all" | "expense" | "income";

export interface CategoryOption {
  id: string;
  parentId: string | null;
  name: string;
  direction: "expense" | "income" | "both";
  iconName: string;
  colorHex: string;
  sortOrder: number;
}

export interface AccountSummary {
  id: string;
  institutionId: string;
  institutionName: string;
  institutionKind: string;
  brandColor: string | null;
  name: string;
  accountType: "checking" | "savings" | "ewallet" | "cash" | "credit_card" | "loan";
  currencyCode: string;
  openingBalanceMinor: number;
  balanceMinor: number;
  includeInNetWorth: number;
  sortOrder: number;
}

export interface TransactionListItem {
  id: string;
  accountId: string;
  accountName: string;
  transferPeerAccountId: string | null;
  transferGroupId: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  kind: TransactionKind;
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

export interface TransactionItemRow {
  id: string;
  categoryId: string | null;
  name: string;
  quantityMilli: number;
  unitLabel: string | null;
  unitPriceMinor: number;
  lineTotalMinor: number;
  skuOrNote: string | null;
  sortOrder: number;
}

export interface TransactionDetail {
  transaction: TransactionListItem;
  items: TransactionItemRow[];
  receiptSha256: string | null;
}

export interface TransactionFilters {
  search?: string;
  accountId?: string | null;
  categoryId?: string | null;
  direction?: TransactionDirectionFilter;
  limit?: number;
  offset?: number;
}

export interface TransactionPage {
  rows: TransactionListItem[];
  hasMore: boolean;
}

export interface CategorySpendSummary {
  categoryId: string | null;
  categoryName: string;
  categoryColor: string;
  amountBaseMinor: number;
}

export interface SyncCursorView {
  peerKey: string;
  lastPulledHlc: string | null;
  lastPushedHlc: string | null;
  lastSuccessAt: number | null;
  lastError: string | null;
}

export interface DashboardData {
  baseCurrency: string;
  netWorthBaseMinor: number;
  monthSpentBaseMinor: number;
  monthIncomeBaseMinor: number;
  accounts: AccountSummary[];
  topCategories: CategorySpendSummary[];
  recentTransactions: TransactionListItem[];
  upcomingBills: ProjectedBillOccurrence[];
  localChangeCount: number;
  categories: CategoryOption[];
}

export interface NewAccountInput {
  institutionName: string;
  institutionKind: "bank" | "ewallet" | "cash" | "credit" | "investment" | "other";
  accountName: string;
  accountType: "checking" | "savings" | "ewallet" | "cash" | "credit_card" | "loan";
  currencyCode: string;
  openingBalanceMinor: number;
  includeInNetWorth?: boolean;
}

export interface TransactionSplitInput {
  name: string;
  amountMinor: number;
  categoryId: string | null;
}

/* Budgets */

export type BudgetPeriodType =
  | "monthly"
  | "biweekly"
  | "weekly"
  | "quarterly"
  | "annual"
  | "custom";

export interface BudgetAllocationView {
  id: string;
  budgetId: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  limitMinor: number;
  alertThresholdPct: number;
  sortOrder: number;
  spentMinor: number;
  previousSpentMinor: number;
  missingCurrency: boolean;
}

export interface BudgetView {
  id: string;
  name: string;
  periodType: BudgetPeriodType;
  startDay: number;
  currencyCode: string;
  rolloverEnabled: number;
  totalLimitMinor: number | null;
  periodLabel: string;
  periodStartMs: number;
  periodEndMs: number;
  allocations: BudgetAllocationView[];
}

export interface BudgetAllocationInput {
  categoryId: string;
  limitMinor: number;
  alertThresholdPct: number;
}

export interface BudgetInput {
  name: string;
  periodType: BudgetPeriodType;
  startDay: number;
  currencyCode: string;
  rolloverEnabled: boolean;
  totalLimitMinor: number | null;
  allocations: BudgetAllocationInput[];
}

/* Recurring bills */

export type BillCadenceUnit = "day" | "week" | "month" | "year";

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
  cadenceUnit: BillCadenceUnit;
  cadenceInterval: number;
  anchorDateYmd: string;
  nextDueYmd: string;
  remindDaysBefore: number;
  remindTimeHhmm: string;
  isAutoPay: number;
  isPaused: number;
  notes: string | null;
}

export interface RecurringBillInput {
  name: string;
  accountId: string | null;
  categoryId: string | null;
  merchant: string | null;
  amountMinor: number;
  currencyCode: string;
  cadenceUnit: BillCadenceUnit;
  cadenceInterval: number;
  anchorDateYmd: string;
  nextDueYmd: string;
  remindDaysBefore: number;
  remindTimeHhmm: string;
  isAutoPay: boolean;
  isPaused: boolean;
  notes: string | null;
}

export interface DuplicateBillPayment {
  billId: string;
  billName: string;
  periodDueYmd: string;
  transactions: Array<{
    id: string;
    title: string;
    amountMinor: number;
    currencyCode: string;
    occurredAt: number;
  }>;
}

/* Transfers */

export interface TransferGroupView {
  groupId: string;
  outTransactionId: string;
  inTransactionId: string;
  fromAccountId: string;
  fromAccountName: string;
  toAccountId: string;
  toAccountName: string;
  amountMinor: number;
  currencyCode: string;
  toAmountMinor: number;
  toCurrencyCode: string;
  occurredAt: number;
  title: string;
  notes: string | null;
}

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  occurredAt: number;
  notes: string | null;
}
