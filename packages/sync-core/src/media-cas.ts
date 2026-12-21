/**
 * SHA-256 content-addressed media store (CAS) path resolver and transfer helper.
 * Pure string logic plus Web Crypto digest: no Node.js path module, safe for
 * React Native and browser.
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

/** Compute the lowercase hex SHA-256 digest of a byte array. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API is unavailable; cannot compute SHA-256.");
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy);
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Local storage backend for CAS blobs (mobile cache or desktop app data directory). */
export interface MediaCasLocalStore {
  has(path: string): Promise<boolean>;
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, bytes: Uint8Array): Promise<void>;
}

export interface MediaUploadResult {
  sha256: string;
  /** True when the peer already had the blob (deduplicated upload skipped). */
  alreadyPresent: boolean;
}

/** Minimal relay/peer media surface used for on-demand binary transfer. */
export interface MediaCasTransfer {
  hasMedia(sha256: string): Promise<boolean>;
  getMedia(sha256: string): Promise<Uint8Array | null>;
  putMedia(sha256: string, bytes: Uint8Array, contentType: string): Promise<MediaUploadResult>;
}

export interface MediaCasIngestResult {
  sha256: string;
  ext: AllowedMediaExtension;
  relativePath: string;
  path: string;
  uploaded: boolean;
}

export type MediaHashFunction = (bytes: Uint8Array) => Promise<string>;

export interface MediaCasResolverOptions {
  rootDir: string;
  localStore: MediaCasLocalStore;
  transfer?: MediaCasTransfer;
  /** Injectable SHA-256 implementation (mobile passes expo-crypto on Hermes). */
  hashBytes?: MediaHashFunction;
}

/**
 * Content-addressed media resolver. Blobs are hashed with SHA-256 before they
 * are stored or uploaded, deduplicated by digest, and downloaded on demand
 * after the received bytes are verified against the expected digest.
 */
export class MediaCasResolver {
  private readonly rootDir: string;
  private readonly localStore: MediaCasLocalStore;
  private readonly transfer?: MediaCasTransfer;
  private readonly hashBytes: MediaHashFunction;

  constructor(options: MediaCasResolverOptions) {
    this.rootDir = normalizeRoot(options.rootDir);
    this.localStore = options.localStore;
    this.transfer = options.transfer;
    this.hashBytes = options.hashBytes ?? sha256Hex;
  }

  /** Hash, store locally (deduplicated) and optionally upload a new binary blob. */
  async ingestLocal(
    bytes: Uint8Array,
    mimeType: string,
    options: { upload?: boolean } = {},
  ): Promise<MediaCasIngestResult> {
    const sha256 = await this.hashBytes(bytes);
    if (!isValidSha256Hex(sha256)) {
      throw new Error("Media hash implementation returned an invalid SHA-256 digest.");
    }
    const ext = extensionForMimeType(mimeType);
    const path = resolveMediaCasPath(this.rootDir, sha256, ext);
    const relativePath = mediaCasRelativePath(sha256, ext);
    if (!(await this.localStore.has(path))) {
      await this.localStore.write(path, bytes);
    }
    let uploaded = false;
    if (options.upload && this.transfer) {
      if (!(await this.transfer.hasMedia(sha256))) {
        await this.transfer.putMedia(sha256, bytes, mimeType);
        uploaded = true;
      }
    }
    return { sha256, ext, relativePath, path, uploaded };
  }

  /** Return the local blob path, downloading and hash-verifying it on demand. */
  async ensureLocal(
    sha256: string,
    ext: string,
    transfer: MediaCasTransfer | undefined = this.transfer,
  ): Promise<{ path: string; downloaded: boolean }> {
    const path = resolveMediaCasPath(this.rootDir, sha256, ext);
    if (await this.localStore.has(path)) {
      return { path, downloaded: false };
    }
    if (!transfer) {
      throw new Error(`Media blob ${sha256} is not available locally and no transfer is configured.`);
    }
    const bytes = await transfer.getMedia(sha256);
    if (!bytes) {
      throw new Error(`Media blob ${sha256} was not found on the peer or relay.`);
    }
    const actual = await this.hashBytes(bytes);
    if (actual !== sha256) {
      throw new Error(`Media hash mismatch: expected ${sha256}, got ${actual}.`);
    }
    await this.localStore.write(path, bytes);
    return { path, downloaded: true };
  }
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
