import { describe, expect, it } from "vitest";
import {
  MediaCasResolver,
  mediaCasRelativePath,
  resolveMediaCasPath,
  sha256Hex,
  type MediaCasLocalStore,
  type MediaCasTransfer,
} from "../src/media-cas";

const HELLO = new Uint8Array([104, 101, 108, 108, 111]);
const HELLO_SHA = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

function createMemoryLocalStore(): MediaCasLocalStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    async has(path) {
      return files.has(path);
    },
    async read(path) {
      return files.get(path) ?? null;
    },
    async write(path, bytes) {
      files.set(path, new Uint8Array(bytes));
    },
  };
}

function createMemoryTransfer(
  initial: Record<string, Uint8Array> = {},
): MediaCasTransfer & { blobs: Map<string, Uint8Array>; putCalls: number; getCalls: number } {
  const blobs = new Map<string, Uint8Array>(Object.entries(initial));
  const state = {
    blobs,
    putCalls: 0,
    getCalls: 0,
    async hasMedia(sha256: string) {
      return blobs.has(sha256);
    },
    async getMedia(sha256: string) {
      state.getCalls += 1;
      return blobs.get(sha256) ?? null;
    },
    async putMedia(sha256: string, bytes: Uint8Array) {
      state.putCalls += 1;
      blobs.set(sha256, new Uint8Array(bytes));
      return { sha256, alreadyPresent: false };
    },
  };
  return state;
}

describe("media CAS SHA-256 resolver", () => {
  it("hashes blobs with lowercase hex SHA-256", async () => {
    expect(await sha256Hex(HELLO)).toBe(HELLO_SHA);
    expect(await sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("hashes, stores and deduplicates a local receipt photo before optional upload", async () => {
    const local = createMemoryLocalStore();
    const transfer = createMemoryTransfer();
    const resolver = new MediaCasResolver({ rootDir: "/data/app", localStore: local, transfer });

    const first = await resolver.ingestLocal(HELLO, "image/png", { upload: true });
    expect(first.sha256).toBe(HELLO_SHA);
    expect(first.ext).toBe("png");
    expect(first.relativePath).toBe(mediaCasRelativePath(HELLO_SHA, "png"));
    expect(first.path).toBe(resolveMediaCasPath("/data/app", HELLO_SHA, "png"));
    expect(first.path).toBe(
      `/data/app/media/sha256/2c/${HELLO_SHA}.png`,
    );
    expect(first.uploaded).toBe(true);
    expect(local.files.get(first.path)).toEqual(HELLO);
    expect(transfer.putCalls).toBe(1);
    expect(transfer.blobs.get(HELLO_SHA)).toEqual(HELLO);

    // Same bytes again: local store and upload both deduplicate.
    const second = await resolver.ingestLocal(HELLO, "image/png", { upload: true });
    expect(second.sha256).toBe(HELLO_SHA);
    expect(second.uploaded).toBe(false);
    expect(transfer.putCalls).toBe(1);
    expect(local.files.size).toBe(1);
  });

  it("downloads a blob on demand and verifies its SHA-256 before writing to local storage", async () => {
    const local = createMemoryLocalStore();
    const transfer = createMemoryTransfer({ [HELLO_SHA]: HELLO });
    const resolver = new MediaCasResolver({ rootDir: "/cache/pita", localStore: local, transfer });
    const expectedPath = resolveMediaCasPath("/cache/pita", HELLO_SHA, "png");

    const downloaded = await resolver.ensureLocal(HELLO_SHA, "png");
    expect(downloaded).toEqual({ path: expectedPath, downloaded: true });
    expect(local.files.get(expectedPath)).toEqual(HELLO);
    expect(transfer.getCalls).toBe(1);

    // Already local: no network/relay fetch.
    const cached = await resolver.ensureLocal(HELLO_SHA, "png");
    expect(cached).toEqual({ path: expectedPath, downloaded: false });
    expect(transfer.getCalls).toBe(1);
  });

  it("rejects corrupted downloads and missing blobs without writing them locally", async () => {
    const local = createMemoryLocalStore();
    const corrupted = createMemoryTransfer({ [HELLO_SHA]: new Uint8Array([1, 2, 3]) });
    const resolver = new MediaCasResolver({ rootDir: "/cache/pita", localStore: local, transfer: corrupted });

    await expect(resolver.ensureLocal(HELLO_SHA, "png")).rejects.toThrow(/Media hash mismatch/);
    expect(local.files.size).toBe(0);

    const missingResolver = new MediaCasResolver({
      rootDir: "/cache/pita",
      localStore: local,
      transfer: createMemoryTransfer(),
    });
    await expect(missingResolver.ensureLocal(HELLO_SHA, "png")).rejects.toThrow(/not found/);
    expect(local.files.size).toBe(0);
  });
});
