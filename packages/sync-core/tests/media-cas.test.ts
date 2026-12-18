import { describe, expect, it } from "vitest";
import {
  ALLOWED_MEDIA_EXTENSIONS,
  extensionForMimeType,
  isValidSha256Hex,
  mediaCasRelativePath,
  mediaCasShard,
  normalizeMediaExtension,
  resolveMediaCasDirectory,
  resolveMediaCasPath,
} from "../src/media-cas";

const SHA = "a".repeat(64);
const SHA2 = "0123456789abcdef".repeat(4);

describe("SHA-256 CAS path resolver", () => {
  it("resolves <root>/media/sha256/<first2>/<sha>.<ext>", () => {
    expect(resolveMediaCasPath("/app/data", SHA, "webp")).toBe(`/app/data/media/sha256/aa/${SHA}.webp`);
    expect(resolveMediaCasPath("/app/data/", SHA2, "PNG")).toBe(`/app/data/media/sha256/01/${SHA2}.png`);
    expect(resolveMediaCasPath("data", SHA, ".SVG")).toBe(`data/media/sha256/aa/${SHA}.svg`);
    expect(resolveMediaCasDirectory("/app/data", SHA2)).toBe("/app/data/media/sha256/01");
    expect(mediaCasRelativePath(SHA2, "jpg")).toBe(`media/sha256/01/${SHA2}.jpg`);
    expect(mediaCasShard(SHA2)).toBe("01");
  });

  it("accepts only lowercase 64-hex digests", () => {
    expect(isValidSha256Hex(SHA)).toBe(true);
    expect(isValidSha256Hex("A".repeat(64))).toBe(false);
    expect(isValidSha256Hex("a".repeat(63))).toBe(false);
    expect(isValidSha256Hex("a".repeat(65))).toBe(false);
    expect(isValidSha256Hex("../" + "a".repeat(61))).toBe(false);
    expect(isValidSha256Hex(null)).toBe(false);
    expect(() => resolveMediaCasPath("/root", "A".repeat(64), "webp")).toThrow(RangeError);
    expect(() => resolveMediaCasPath("/root", "../" + "a".repeat(61), "webp")).toThrow(RangeError);
  });

  it("normalizes allowed extensions and rejects unknown or unsafe ones", () => {
    for (const ext of ALLOWED_MEDIA_EXTENSIONS) {
      expect(normalizeMediaExtension(ext)).toBe(ext);
      expect(normalizeMediaExtension(`.${ext.toUpperCase()}`)).toBe(ext);
    }
    for (const ext of ["", "exe", "html", "js", "webp/../../etc", "a.b", "tiff", "webp\u0000"]) {
      expect(() => normalizeMediaExtension(ext), ext).toThrow(RangeError);
    }
    expect(() => resolveMediaCasPath("/root", SHA, "html")).toThrow(RangeError);
  });

  it("rejects empty, NUL or traversing CAS roots", () => {
    for (const root of ["", "/root/\u0000", "/root/../etc", "..", "a/../../b"]) {
      expect(() => resolveMediaCasPath(root, SHA, "webp"), JSON.stringify(root)).toThrow(RangeError);
    }
    expect(resolveMediaCasPath("/", SHA, "webp")).toBe(`/media/sha256/aa/${SHA}.webp`);
  });

  it("maps trusted MIME types to CAS extensions", () => {
    expect(extensionForMimeType("image/webp")).toBe("webp");
    expect(extensionForMimeType("image/png")).toBe("png");
    expect(extensionForMimeType("image/jpeg")).toBe("jpg");
    expect(extensionForMimeType("IMAGE/SVG+XML")).toBe("svg");
    expect(extensionForMimeType("image/gif")).toBe("gif");
    expect(extensionForMimeType("image/heic")).toBe("heic");
    expect(extensionForMimeType("application/pdf")).toBe("pdf");
    for (const mime of ["text/html", "application/javascript", "image/bmp", ""]) {
      expect(() => extensionForMimeType(mime), mime).toThrow(RangeError);
    }
  });
});
