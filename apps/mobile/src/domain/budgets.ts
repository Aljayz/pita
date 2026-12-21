import { generateUuidV7 } from "@pita/shared-schema";
import {
  canConvertCurrency,
  convertMinor,
} from "@pita/shared-schema/finance";
import { budgetWithAllocationsSchema } from "@pita/validation";
import {
  deleteLocalRow,
  formatHlc,
  insertLocalRow,
  updateLocalRow,
  type SqlScalar,
} from "@pita/sync-core";
import { getPitaDatabase } from "../db/startup";
import { triggerLiveSync } from "../sync/live-sync";
import { budgetPeriodWindow } from "./budget-periods";
import type {
  BudgetAllocationView,
  BudgetInput,
  BudgetPeriodType,
  BudgetView,
} from "./types";
import { getLocalWriteContext } from "./writes";

/** Placeholder HLC used only for Zod validation before insert/update. */
const VALIDATION_HLC = formatHlc(0, 0, "validate");

interface BudgetRow {
  id: string;
  name: string;
  period_type: BudgetPeriodType;
  start_day: number;
  currency_code: string;
  rollover_enabled: number;
  total_limit_minor: number | null;
}

interface BudgetAllocationRow {
  id: string;
  budget_id: string;
  category_id: string;
  category_name: string;
  category_color: string;
  limit_minor: number;
  alert_threshold_pct: number;
  sort_order: number;
}

interface SpendRow {
  currency_code: string;
  total_minor: number;
}

function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function currencyId() {
  return generateUuidV7();
}

function sumSpendInCurrency(
  rows: readonly SpendRow[],
  targetCurrency: string,
): { totalMinor: number; missingCurrency: boolean } {
  let totalMinor = 0;
  let missingCurrency = false;
  for (const row of rows) {
    const amount = toNumber(row.total_minor);
    if (row.currency_code === targetCurrency) {
      totalMinor += amount;
      continue;
    }
    if (!canConvertCurrency(row.currency_code, targetCurrency)) {
      missingCurrency = true;
      continue;
    }
    try {
      totalMinor += convertMinor(amount, row.currency_code, targetCurrency);
    } catch {
      missingCurrency = true;
    }
  }
  return { totalMinor, missingCurrency };
}

function mapAllocation(
  row: BudgetAllocationRow,
  spentRows: readonly SpendRow[],
  previousSpentRows: readonly SpendRow[],
  budgetCurrency: string,
): BudgetAllocationView {
  const spent = sumSpendInCurrency(spentRows, budgetCurrency);
  const previous = sumSpendInCurrency(previousSpentRows, budgetCurrency);
  return {
    id: row.id,
    budgetId: row.budget_id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    categoryColor: row.category_color,
    limitMinor: toNumber(row.limit_minor),
    alertThresholdPct: toNumber(row.alert_threshold_pct),
    sortOrder: toNumber(row.sort_order),
    spentMinor: spent.totalMinor,
    previousSpentMinor: previous.totalMinor,
    missingCurrency: spent.missingCurrency || previous.missingCurrency,
  };
}

export function listBudgets(nowMs: number = Date.now()): BudgetView[] {
  const db = getPitaDatabase();
  const budgetRows = db.getAllSync<BudgetRow>(
    `SELECT id, name, period_type, start_day, currency_code, rollover_enabled, total_limit_minor
     FROM budgets
     WHERE deleted_at IS NULL
     ORDER BY name ASC`,
  );
  const allocationRows = db.getAllSync<BudgetAllocationRow>(
    `SELECT ba.id, ba.budget_id, ba.category_id, c.name AS category_name,
            c.color_hex AS category_color, ba.limit_minor, ba.alert_threshold_pct,
            c.sort_order AS sort_order
     FROM budget_allocations ba
     JOIN categories c ON c.id = ba.category_id
     WHERE ba.deleted_at IS NULL AND c.deleted_at IS NULL
     ORDER BY c.sort_order ASC, c.name ASC`,
  );
  const allocationsByBudget = new Map<string, BudgetAllocationRow[]>();
  for (const row of allocationRows) {
    const current = allocationsByBudget.get(row.budget_id);
    if (current) current.push(row);
    else allocationsByBudget.set(row.budget_id, [row]);
  }

  return budgetRows.map((budget) => {
    const window = budgetPeriodWindow(
      budget.period_type,
      toNumber(budget.start_day),
      nowMs,
    );
    const rows = allocationsByBudget.get(budget.id) ?? [];
    const allocations = rows.map((row) => {
      const spentRows = db.getAllSync<SpendRow>(
        `SELECT currency_code, COALESCE(SUM(amount_minor), 0) AS total_minor
         FROM transactions
         WHERE deleted_at IS NULL AND kind = 'expense' AND category_id = ?
           AND occurred_at >= ? AND occurred_at < ?
         GROUP BY currency_code
         ORDER BY currency_code ASC`,
        [row.category_id, window.startMs, window.endMs],
      );
      const previousRows = db.getAllSync<SpendRow>(
        `SELECT currency_code, COALESCE(SUM(amount_minor), 0) AS total_minor
         FROM transactions
         WHERE deleted_at IS NULL AND kind = 'expense' AND category_id = ?
           AND occurred_at >= ? AND occurred_at < ?
         GROUP BY currency_code
         ORDER BY currency_code ASC`,
        [row.category_id, window.previousStartMs, window.previousEndMs],
      );
      return mapAllocation(row, spentRows, previousRows, budget.currency_code);
    });
    return {
      id: budget.id,
      name: budget.name,
      periodType: budget.period_type,
      startDay: toNumber(budget.start_day),
      currencyCode: budget.currency_code,
      rolloverEnabled: toNumber(budget.rollover_enabled),
      totalLimitMinor:
        budget.total_limit_minor === null ? null : toNumber(budget.total_limit_minor),
      periodLabel: window.label,
      periodStartMs: window.startMs,
      periodEndMs: window.endMs,
      allocations,
    };
  });
}

export function getBudget(id: string, nowMs: number = Date.now()): BudgetView | null {
  return listBudgets(nowMs).find((budget) => budget.id === id) ?? null;
}

interface PreparedBudget {
  name: string;
  periodType: BudgetPeriodType;
  startDay: number;
  currencyCode: string;
  rolloverEnabled: number;
  totalLimitMinor: number | null;
  allocations: Array<{
    id: string;
    categoryId: string;
    limitMinor: number;
    alertThresholdPct: number;
  }>;
}

function prepareBudget(
  db: ReturnType<typeof getPitaDatabase>,
  budgetId: string,
  input: BudgetInput,
  existingAllocationsByCategory?: Map<string, { id: string }>,
): PreparedBudget {
  const name = input.name.trim();
  const periodType = input.periodType;
  const startDay = input.startDay;
  const currencyCode = input.currencyCode.trim().toUpperCase();
  const rolloverEnabled = input.rolloverEnabled ? 1 : 0;
  const totalLimitMinor = input.totalLimitMinor;

  const seen = new Set<string>();
  const allocations = input.allocations.map((allocation, index) => {
    const categoryId = allocation.categoryId.trim();
    if (!categoryId) {
      throw new Error(`Category limit ${index + 1} needs a category.`);
    }
    if (seen.has(categoryId)) {
      throw new Error("Each category can appear only once per budget.");
    }
    seen.add(categoryId);
    const existing = existingAllocationsByCategory?.get(categoryId);
    return {
      id: existing?.id ?? currencyId(),
      categoryId,
      limitMinor: allocation.limitMinor,
      alertThresholdPct: allocation.alertThresholdPct,
    };
  });

  const parsed = budgetWithAllocationsSchema.safeParse({
    budget: {
      id: budgetId,
      name,
      periodType,
      startDay,
      currencyCode,
      rolloverEnabled,
      totalLimitMinor,
      updatedHlc: VALIDATION_HLC,
      deletedAt: null,
    },
    allocations: allocations.map((allocation) => ({
      id: allocation.id,
      budgetId,
      categoryId: allocation.categoryId,
      limitMinor: allocation.limitMinor,
      alertThresholdPct: allocation.alertThresholdPct,
      updatedHlc: VALIDATION_HLC,
      deletedAt: null,
    })),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`${issue?.message ?? "Invalid budget."}${where}`);
  }

  for (const allocation of allocations) {
    const category = db.getFirstSync<{ id: string }>(
      "SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL",
      [allocation.categoryId],
    );
    if (!category) {
      throw new Error(`Category limit ${allocations.indexOf(allocation) + 1} uses a missing category.`);
    }
  }

  return {
    name,
    periodType,
    startDay,
    currencyCode,
    rolloverEnabled,
    totalLimitMinor: totalLimitMinor ?? null,
    allocations,
  };
}

export async function createBudget(input: BudgetInput): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const id = generateUuidV7();
  const prepared = prepareBudget(ctx.db, id, input);
  const result = await ctx.session.transaction(async () => {
    await insertLocalRow(ctx.session, ctx.clock, "budgets", {
      id,
      name: prepared.name,
      period_type: prepared.periodType,
      start_day: prepared.startDay,
      currency_code: prepared.currencyCode,
      rollover_enabled: prepared.rolloverEnabled,
      total_limit_minor: prepared.totalLimitMinor,
      deleted_at: null,
    });
    for (const allocation of prepared.allocations) {
      await insertLocalRow(ctx.session, ctx.clock, "budget_allocations", {
        id: allocation.id,
        budget_id: id,
        category_id: allocation.categoryId,
        limit_minor: allocation.limitMinor,
        alert_threshold_pct: allocation.alertThresholdPct,
        deleted_at: null,
      });
    }
    return { id };
  });
  triggerLiveSync();
  return result;
}

export async function updateBudget(
  id: string,
  input: BudgetInput,
): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<BudgetRow>(
    `SELECT id, name, period_type, start_day, currency_code, rollover_enabled, total_limit_minor
     FROM budgets WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
  if (!existing) {
    throw new Error("Budget not found.");
  }
  const existingAllocations = ctx.db.getAllSync<{
    id: string;
    category_id: string;
    limit_minor: number;
    alert_threshold_pct: number;
  }>(
    `SELECT id, category_id, limit_minor, alert_threshold_pct FROM budget_allocations
     WHERE budget_id = ? AND deleted_at IS NULL`,
    [id],
  );
  const existingByCategory = new Map(
    existingAllocations.map((row) => [row.category_id, { id: row.id }] as const),
  );
  const prepared = prepareBudget(ctx.db, id, input, existingByCategory);
  const inputCategories = new Set(prepared.allocations.map((allocation) => allocation.categoryId));
  const removed = existingAllocations.filter((row) => !inputCategories.has(row.category_id));

  const result = await ctx.session.transaction(async () => {
    const candidate: Record<string, SqlScalar> = {
      name: prepared.name,
      period_type: prepared.periodType,
      start_day: prepared.startDay,
      currency_code: prepared.currencyCode,
      rollover_enabled: prepared.rolloverEnabled,
      total_limit_minor: prepared.totalLimitMinor,
    };
    const changes: Record<string, SqlScalar> = {};
    for (const [column, value] of Object.entries(candidate)) {
      const current = (existing as unknown as Record<string, unknown>)[column];
      if ((current ?? null) !== value) changes[column] = value;
    }
    if (Object.keys(changes).length > 0) {
      await updateLocalRow(ctx.session, ctx.clock, "budgets", id, changes);
    }

    const existingById = new Map(existingAllocations.map((row) => [row.id, row] as const));
    for (const allocation of prepared.allocations) {
      const current = existingById.get(allocation.id);
      if (!current) {
        await insertLocalRow(ctx.session, ctx.clock, "budget_allocations", {
          id: allocation.id,
          budget_id: id,
          category_id: allocation.categoryId,
          limit_minor: allocation.limitMinor,
          alert_threshold_pct: allocation.alertThresholdPct,
          deleted_at: null,
        });
        continue;
      }
      const allocationChanges: Record<string, SqlScalar> = {};
      if (toNumber(current.limit_minor) !== allocation.limitMinor) {
        allocationChanges.limit_minor = allocation.limitMinor;
      }
      if (toNumber(current.alert_threshold_pct) !== allocation.alertThresholdPct) {
        allocationChanges.alert_threshold_pct = allocation.alertThresholdPct;
      }
      if (Object.keys(allocationChanges).length > 0) {
        await updateLocalRow(
          ctx.session,
          ctx.clock,
          "budget_allocations",
          allocation.id,
          allocationChanges,
        );
      }
    }

    const deletedAt = Date.now();
    for (const row of removed) {
      await deleteLocalRow(ctx.session, ctx.clock, "budget_allocations", row.id, deletedAt);
    }
    return { id };
  });
  triggerLiveSync();
  return result;
}

export async function deleteBudget(id: string): Promise<{ id: string }> {
  const ctx = await getLocalWriteContext();
  const existing = ctx.db.getFirstSync<{ id: string }>(
    "SELECT id FROM budgets WHERE id = ? AND deleted_at IS NULL",
    [id],
  );
  if (!existing) {
    throw new Error("Budget not found.");
  }
  const allocations = ctx.db.getAllSync<{ id: string }>(
    `SELECT id FROM budget_allocations WHERE budget_id = ? AND deleted_at IS NULL`,
    [id],
  );
  const result = await ctx.session.transaction(async () => {
    const deletedAt = Date.now();
    for (const allocation of allocations) {
      await deleteLocalRow(ctx.session, ctx.clock, "budget_allocations", allocation.id, deletedAt);
    }
    await deleteLocalRow(ctx.session, ctx.clock, "budgets", id, deletedAt);
    return { id };
  });
  triggerLiveSync();
  return result;
}

