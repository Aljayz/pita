import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit config for future migration generation.
 *
 * The canonical schema lives in migrations/0000_initial.sql because Drizzle's
 * SQLite schema builder cannot express every CHECK constraint, partial index and
 * PRAGMA used by the ledger. Run `drizzle-kit generate` only for new migrations
 * and review the output against the DDL.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./migrations",
  strict: true,
  verbose: false,
});
