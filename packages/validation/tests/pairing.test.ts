import { describe, expect, it } from "vitest";
import {
  buildPairingQr,
  isValidPairingSecret,
  normalizePairingEndpoint,
  parsePairingQr,
  PAIRING_SECRET_MAX_LENGTH,
} from "../src";

const SECRET = "pita-pairing-secret-0123456789";
const ENDPOINT = "http://100.64.12.34:47821";

describe("pairing QR payload", () => {
  it("round-trips endpoint, secret and device id", () => {
    const qr = buildPairingQr({ endpoint: `${ENDPOINT}/`, secret: SECRET, deviceId: "desktop-linux" });
    expect(qr).toBe(
      `pita://pair?v=1&endpoint=${encodeURIComponent(ENDPOINT)}&secret=${encodeURIComponent(SECRET)}&device=desktop-linux`,
    );
    expect(parsePairingQr(qr)).toEqual({
      ok: true,
      payload: { endpoint: ENDPOINT, secret: SECRET, deviceId: "desktop-linux" },
    });
  });

  it("handles secrets with URI-reserved characters and an omitted device id", () => {
    const secret = "a+b&c=d?e/f%g#h!0123456789";
    expect(isValidPairingSecret(secret)).toBe(true);
    const parsed = parsePairingQr(buildPairingQr({ endpoint: ENDPOINT, secret }));
    expect(parsed).toEqual({
      ok: true,
      payload: { endpoint: ENDPOINT, secret, deviceId: null },
    });
  });

  it("accepts a valid LAN endpoint and optional trailing slash after the host", () => {
    expect(normalizePairingEndpoint(" http://192.168.1.20:47821/ ")).toBe(
      "http://192.168.1.20:47821",
    );
    expect(normalizePairingEndpoint("https://pita.tailnet.ts.net:47821")).toBe(
      "https://pita.tailnet.ts.net:47821",
    );
    expect(
      parsePairingQr("pita://pair?v=1&endpoint=http%3A%2F%2F192.168.1.20%3A47821&secret=" + SECRET).ok,
    ).toBe(true);
  });

  it("rejects non-Pita QR text and unsupported versions", () => {
    expect(parsePairingQr("https://example.com")).toMatchObject({ ok: false });
    expect(parsePairingQr("pita://pair")).toMatchObject({ ok: false });
    expect(
      parsePairingQr(
        `pita://pair?v=2&endpoint=${encodeURIComponent(ENDPOINT)}&secret=${encodeURIComponent(SECRET)}`,
      ),
    ).toMatchObject({ ok: false });
  });

  it("rejects malformed encoding and invalid endpoints", () => {
    expect(
      parsePairingQr("pita://pair?v=1&endpoint=%E0%A4%A&secret=" + SECRET),
    ).toMatchObject({ ok: false });
    for (const bad of [
      "ftp://100.64.12.34:47821",
      "http://100.64.12.34:47821/path",
      "http://user:pass@100.64.12.34:47821",
      "http://100.64.12.34:99999",
      "not a url",
    ]) {
      expect(normalizePairingEndpoint(bad)).toBeNull();
      expect(
        parsePairingQr(
          `pita://pair?v=1&endpoint=${encodeURIComponent(bad)}&secret=${encodeURIComponent(SECRET)}`,
        ),
      ).toMatchObject({ ok: false });
    }
    expect(() => buildPairingQr({ endpoint: "ftp://host", secret: SECRET })).toThrow(RangeError);
  });

  it("enforces the secret length and whitespace limits", () => {
    expect(isValidPairingSecret("short")).toBe(false);
    expect(isValidPairingSecret("has whitespace 0123456789")).toBe(false);
    expect(isValidPairingSecret("x".repeat(PAIRING_SECRET_MAX_LENGTH))).toBe(true);
    expect(isValidPairingSecret("x".repeat(PAIRING_SECRET_MAX_LENGTH + 1))).toBe(false);
    expect(() => buildPairingQr({ endpoint: ENDPOINT, secret: "too-short" })).toThrow(RangeError);
    expect(
      parsePairingQr(
        `pita://pair?v=1&endpoint=${encodeURIComponent(ENDPOINT)}&secret=${encodeURIComponent("short")}`,
      ),
    ).toMatchObject({ ok: false });
  });
});
