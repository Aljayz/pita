import {
  isValidSha256Hex,
  normalizeMediaExtension,
  resolveMediaCasPath,
  type MediaCasTransfer,
} from "@pita/sync-core";
import { expoSha256Hex } from "../domain/receipts";
import { getPitaDatabase } from "../db/startup";
import {
  createMobileMediaCasLocalStore,
  getMobileMediaCasRoot,
} from "../media/local-cas";

/**
 * Receipt media is not part of the HLC delta log. After metadata rows sync,
 * the phone uploads referenced CAS blobs to the peer/relay so the desktop can
 * serve them from GET /api/v1/media/{sha256} and verify them by digest.
 */

export interface MediaSyncSummary {
  total: number;
  uploaded: number;
  alreadyPresent: number;
  errors: string[];
}

const uploadedBlobCache = new Map<string, Set<string>>();

interface ReceiptMediaRow {
  sha256: string;
  mime_type: string;
  ext: string;
}

function listReceiptMediaRows(): ReceiptMediaRow[] {
  const db = getPitaDatabase();
  return db.getAllSync<ReceiptMediaRow>(
    `SELECT DISTINCT tr.media_sha256 AS sha256, ma.mime_type AS mime_type, ma.ext AS ext
     FROM transaction_receipts tr
     JOIN transactions t ON t.id = tr.transaction_id
     JOIN media_assets ma ON ma.sha256 = tr.media_sha256
     WHERE tr.deleted_at IS NULL
       AND t.deleted_at IS NULL
       AND ma.deleted_at IS NULL
     ORDER BY tr.media_sha256 ASC`,
  );
}

export async function syncReceiptMediaToTransfer(
  transfer: MediaCasTransfer,
  cacheKey: string,
): Promise<MediaSyncSummary> {
  const rows = listReceiptMediaRows();
  const summary: MediaSyncSummary = {
    total: rows.length,
    uploaded: 0,
    alreadyPresent: 0,
    errors: [],
  };
  if (rows.length === 0) return summary;

  const root = getMobileMediaCasRoot();
  const localStore = createMobileMediaCasLocalStore();
  let cache = uploadedBlobCache.get(cacheKey);
  if (!cache) {
    cache = new Set<string>();
    uploadedBlobCache.set(cacheKey, cache);
  }

  for (const row of rows) {
    if (!isValidSha256Hex(row.sha256)) {
      summary.errors.push(`Receipt media id ${String(row.sha256).slice(0, 12)} is invalid.`);
      continue;
    }
    if (cache.has(row.sha256)) {
      summary.alreadyPresent += 1;
      continue;
    }
    let ext: string;
    try {
      ext = normalizeMediaExtension(row.ext);
    } catch {
      summary.errors.push(`Receipt ${row.sha256.slice(0, 12)} has an unsupported file type.`);
      continue;
    }
    const path = resolveMediaCasPath(root, row.sha256, ext);
    const bytes = await localStore.read(path);
    if (!bytes || bytes.byteLength === 0) {
      summary.errors.push(`Receipt photo ${row.sha256.slice(0, 12)} is missing from local storage.`);
      continue;
    }
    const digest = await expoSha256Hex(bytes);
    if (digest !== row.sha256) {
      summary.errors.push(`Receipt photo ${row.sha256.slice(0, 12)} failed its SHA-256 check.`);
      continue;
    }
    if (await transfer.hasMedia(row.sha256)) {
      summary.alreadyPresent += 1;
      cache.add(row.sha256);
      continue;
    }
    await transfer.putMedia(row.sha256, bytes, row.mime_type);
    summary.uploaded += 1;
    cache.add(row.sha256);
  }

  return summary;
}

/** Clear in-memory upload markers (used after pairing changes or in tests). */
export function clearUploadedMediaCache(): void {
  uploadedBlobCache.clear();
}
