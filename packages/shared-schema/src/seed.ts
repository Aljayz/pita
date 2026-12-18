import { generateUuidV7 } from "./uuidv7";

/**
 * Default seed data. Only categories are seeded on first launch; institutions
 * and accounts are always user-created.
 */

export interface SeedCategoryDefinition {
  name: string;
  direction: "expense" | "income" | "both";
  iconName: string;
  colorHex: string;
}

/** Row shape matching the categories table columns. */
export interface SeedCategoryRow {
  id: string;
  parent_id: string | null;
  name: string;
  direction: "expense" | "income" | "both";
  icon_name: string;
  color_hex: string;
  sort_order: number;
  updated_hlc: string;
  deleted_at: number | null;
}

/**
 * Palette stays inside the cool mint-tinted ledger tokens defined in
 * @pita/ui-tokens (deep greens, slate blues, muted clay and ochre).
 */
export const DEFAULT_CATEGORIES: readonly SeedCategoryDefinition[] = [
  { name: "Groceries", direction: "expense", iconName: "shopping-cart", colorHex: "#0E6B4E" },
  { name: "Dining", direction: "expense", iconName: "utensils", colorHex: "#B4692B" },
  { name: "Transport", direction: "expense", iconName: "bus", colorHex: "#1F5F86" },
  { name: "Rent & Housing", direction: "expense", iconName: "house", colorHex: "#4B5563" },
  { name: "Utilities", direction: "expense", iconName: "zap", colorHex: "#9A6700" },
  { name: "Health", direction: "expense", iconName: "heart-pulse", colorHex: "#B23A2B" },
  { name: "Entertainment", direction: "expense", iconName: "clapperboard", colorHex: "#6B4E9A" },
  { name: "Shopping", direction: "expense", iconName: "shopping-bag", colorHex: "#1D7A46" },
  { name: "Education", direction: "expense", iconName: "graduation-cap", colorHex: "#2F6F73" },
  { name: "Fees & Charges", direction: "expense", iconName: "receipt", colorHex: "#5B6B63" },
  { name: "Salary", direction: "income", iconName: "wallet", colorHex: "#1D7A46" },
  { name: "Freelance", direction: "income", iconName: "briefcase", colorHex: "#0E6B4E" },
  { name: "Other Income", direction: "income", iconName: "coins", colorHex: "#1F5F86" },
  { name: "Transfers", direction: "both", iconName: "arrow-left-right", colorHex: "#5B6B63" },
];

export interface BuildSeedCategoriesOptions {
  /** Injectable id generator (UUIDv7 by default) for deterministic tests. */
  newId?: () => string;
  /** HLC stamped on every seeded row (or a generator). */
  hlc: string | (() => string);
}

/** Build category rows ready to insert into SQLite. */
export function buildSeedCategories(options: BuildSeedCategoriesOptions): SeedCategoryRow[] {
  const newId = options.newId ?? (() => generateUuidV7());
  const nextHlc = typeof options.hlc === "function" ? options.hlc : () => options.hlc as string;
  const seen = new Set<string>();

  return DEFAULT_CATEGORIES.map((definition, index) => {
    const id = newId();
    if (seen.has(id)) {
      throw new Error("newId() returned a duplicate id while seeding categories");
    }
    seen.add(id);
    const hlc = nextHlc();
    return {
      id,
      parent_id: null,
      name: definition.name,
      direction: definition.direction,
      icon_name: definition.iconName,
      color_hex: definition.colorHex,
      sort_order: (index + 1) * 10,
      updated_hlc: hlc,
      deleted_at: null,
    };
  });
}
