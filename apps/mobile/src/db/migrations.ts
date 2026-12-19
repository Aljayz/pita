import initialMigrationSql from "../../../../packages/shared-schema/migrations/0000_initial.sql";

/**
 * Drizzle migration bundle for drizzle-orm/expo-sqlite/migrator.
 * Mirrors packages/shared-schema/migrations/0000_initial.sql. Statements are
 * separated by `--> statement-breakpoint` so the migrator runs them one by one
 * inside its startup transaction.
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
    ],
  },
  migrations: {
    m0000: initialMigrationSql,
  },
};

export default PITA_MIGRATIONS;
