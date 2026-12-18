/**
 * SHA-256 content-addressed media store (CAS) path resolver.
 * Pure string logic: no Node.js path module, safe for React Native and browser.
 *
 * Layout: <root>/media/sha256/<first-2-hex>/<sha256>.<ext>
 */

const SHA256_RE = /^[0-9a-f]{64}$/;
const EXT_RE = /^[a-z0-9]{1,8}$/;

/** Lowercase image/document extensions accepted for CAS blobs. */
export const ALLOWED_MEDIA_EXTENSIONS = [
  "webp",
  "png",
  "jpg",
  "jpeg",
  "svg",
  "gif",
  "heic",
  "pdf",
] as const;

export type AllowedMediaExtension = (typeof ALLOWED_MEDIA_EXTENSIONS)[number];

const ALLOWED_EXT_SET = new Set<string>(ALLOWED_MEDIA_EXTENSIONS);

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_RE.test(value);
}

/** Normalize ".WEBP" / "webp" to "webp"; throws on unsupported or unsafe extensions. */
export function normalizeMediaExtension(ext: string): AllowedMediaExtension {
  const normalized = ext.startsWith(".") ? ext.slice(1) : ext;
  const lower = normalized.trim().toLowerCase();
  if (!EXT_RE.test(lower) || !ALLOWED_EXT_SET.has(lower)) {
    throw new RangeError(`Unsupported media extension: ${JSON.stringify(ext)}`);
  }
  return lower as AllowedMediaExtension;
}

function normalizeRoot(rootDir: string): string {
  if (typeof rootDir !== "string" || rootDir.length === 0) {
    throw new RangeError("CAS root directory must be a non-empty string");
  }
  if (rootDir.includes("\u0000")) {
    throw new RangeError("CAS root directory must not contain NUL bytes");
  }
  const withoutTrailing = rootDir.replace(/\/+$/, "");
  if (withoutTrailing.split("/").some((segment) => segment === "..")) {
    throw new RangeError("CAS root directory must not contain '..' segments");
  }
  // A root of "/" (or multiple slashes) keeps its leading slash.
  return withoutTrailing.length === 0 ? "/" : withoutTrailing;
}

/** Two-hex shard directory for a SHA-256 digest. */
export function mediaCasShard(sha256: string): string {
  if (!isValidSha256Hex(sha256)) {
    throw new RangeError(`Invalid lowercase hex SHA-256: ${JSON.stringify(sha256)}`);
  }
  return sha256.slice(0, 2);
}

/** Resolve the canonical absolute-or-relative path for a CAS blob. */
export function resolveMediaCasPath(rootDir: string, sha256: string, ext: string): string {
  const root = normalizeRoot(rootDir);
  const shard = mediaCasShard(sha256);
  const normalizedExt = normalizeMediaExtension(ext);
  const prefix = root === "/" ? "" : root;
  return `${prefix}/media/sha256/${shard}/${sha256}.${normalizedExt}`;
}

/** Directory that holds all blobs for one SHA-256. */
export function resolveMediaCasDirectory(rootDir: string, sha256: string): string {
  const root = normalizeRoot(rootDir);
  const shard = mediaCasShard(sha256);
  const prefix = root === "/" ? "" : root;
  return `${prefix}/media/sha256/${shard}`;
}

/** Relative path (under the CAS root) used for portable metadata like local_media_state. */
export function mediaCasRelativePath(sha256: string, ext: string): string {
  const shard = mediaCasShard(sha256);
  const normalizedExt = normalizeMediaExtension(ext);
  return `media/sha256/${shard}/${sha256}.${normalizedExt}`;
}

/** Map a trusted MIME type to the extension stored in the CAS. */
export function extensionForMimeType(mimeType: string): AllowedMediaExtension {
  switch (mimeType.trim().toLowerCase()) {
    case "image/webp":
      return "webp";
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/svg+xml":
      return "svg";
    case "image/gif":
      return "gif";
    case "image/heic":
      return "heic";
    case "application/pdf":
      return "pdf";
    default:
      throw new RangeError(`Unsupported media MIME type: ${JSON.stringify(mimeType)}`);
  }
}
