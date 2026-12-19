import initialMigrationSql from "../../../../packages/shared-schema/migrations/0000_initial.sql";
import transactionTagsMigrationSql from "../../../../packages/shared-schema/migrations/0001_transaction_tags.sql";
import budgetPeriodsMigrationSql from "../../../../packages/shared-schema/migrations/0002_budget_periods.sql";

/**
 * Drizzle migration bundle for drizzle-orm/expo-sqlite/migrator.
 * Mirrors packages/shared-schema/migrations/*.sql. Statements are separated by
 * `--> statement-breakpoint` so the migrator runs them one by one inside its
 * startup transaction.
 */
export const PITA_MIGRATIONS = {
  journal: {
    entries: [
      {
        idx: 0,
        when: 1766148000000,
        tag: "0000_initial",
        breakpoints: true,
      },
      {
        idx: 1,
        when: 1766180000000,
        tag: "0001_transaction_tags",
        breakpoints: true,
      },
      {
        idx: 2,
        when: 1766210000000,
        tag: "0002_budget_periods",
        breakpoints: true,
      },
    ],
  },
  migrations: {
    m0000: initialMigrationSql,
    m0001: transactionTagsMigrationSql,
    m0002: budgetPeriodsMigrationSql,
  },
};

export default PITA_MIGRATIONS;
