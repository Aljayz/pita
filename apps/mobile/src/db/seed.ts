import type { SQLiteDatabase } from "expo-sqlite";
import { DEFAULT_CATEGORIES, generateUuidV7 } from "@pita/shared-schema";
import { insertLocalRow } from "@pita/sync-core";
import { getMobileHlcClock } from "../domain/clock";
import { getOrCreateDeviceId } from "../lib/device-id";
import { createExpoLocalMutationSession } from "./mutations";

/**
 * Seed default categories on first launch. Rows go through insertLocalRow so
 * every seeded category receives an HLC and outbox hlc_changes entries, which
 * means categories sync to peers like any other local mutation.
 */
export async function ensureDefaultCategories(database: SQLiteDatabase): Promise<void> {
  const existing = database.getFirstSync<{ count: number }>(
    "SELECT COUNT(*) AS count FROM categories",
  );
  if ((existing?.count ?? 0) > 0) return;

  const deviceId = await getOrCreateDeviceId();
  const clock = getMobileHlcClock(database, deviceId);
  const session = createExpoLocalMutationSession(database, { notifyOutbox: false });

  await session.transaction(async () => {
    for (const [index, category] of DEFAULT_CATEGORIES.entries()) {
      await insertLocalRow(session, clock, "categories", {
        id: generateUuidV7(),
        parent_id: null,
        name: category.name,
        direction: category.direction,
        icon_name: category.iconName,
        color_hex: category.colorHex,
        sort_order: (index + 1) * 10,
        deleted_at: null,
      });
    }
  });
}
