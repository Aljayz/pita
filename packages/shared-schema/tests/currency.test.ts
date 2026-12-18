import { describe, expect, it } from "vitest";
import {
  formatMinor,
  getCurrencyExponent,
  minorToMajorString,
  minorUnitScale,
  parseAmountToMinor,
} from "../src/currency";

describe("currency minor-unit helpers", () => {
  it("knows currency exponents", () => {
    expect(getCurrencyExponent("USD")).toBe(2);
    expect(getCurrencyExponent("php")).toBe(2);
    expect(getCurrencyExponent("JPY")).toBe(0);
    expect(getCurrencyExponent("KWD")).toBe(3);
    expect(getCurrencyExponent("CLF")).toBe(4);
    expect(() => getCurrencyExponent("US")).toThrow(RangeError);
    expect(() => getCurrencyExponent("123")).toThrow(RangeError);
    expect(minorUnitScale("USD")).toBe(100);
    expect(minorUnitScale("JPY")).toBe(1);
  });

  it("parses decimal strings to exact integer minor units", () => {
    expect(parseAmountToMinor("1250.50", "USD")).toBe(125050);
    expect(parseAmountToMinor("0.1", "USD")).toBe(10);
    expect(parseAmountToMinor("0.29", "USD")).toBe(29);
    expect(parseAmountToMinor("19.99", "USD")).toBe(1999);
    expect(parseAmountToMinor("-42.5", "USD")).toBe(-4250);
    expect(parseAmountToMinor("+7", "USD")).toBe(700);
    expect(parseAmountToMinor(" 12 ", "USD")).toBe(1200);
    expect(parseAmountToMinor("1500", "JPY")).toBe(1500);
    expect(parseAmountToMinor("1.234", "KWD")).toBe(1234);
    expect(parseAmountToMinor("-0.00", "USD")).toBe(0);
  });

  it("rejects malformed amounts and excess precision", () => {
    for (const bad of ["", ".", "1.", "1,250.50", "1e3", "abc", "1.2.3", "--1", "12.345"]) {
      expect(() => parseAmountToMinor(bad, "USD"), bad).toThrow(RangeError);
    }
    expect(() => parseAmountToMinor("10.5", "JPY")).toThrow(RangeError);
    expect(() => parseAmountToMinor("1.2345", "KWD")).toThrow(RangeError);
    expect(() => parseAmountToMinor("999999999999999999999", "USD")).toThrow(RangeError);
  });

  it("round-trips minor units to major strings", () => {
    expect(minorToMajorString(125050, "USD")).toBe("1250.50");
    expect(minorToMajorString(-5, "USD")).toBe("-0.05");
    expect(minorToMajorString(0, "USD")).toBe("0.00");
    expect(minorToMajorString(1500, "JPY")).toBe("1500");
    expect(minorToMajorString(5, "KWD")).toBe("0.005");
    expect(minorToMajorString(1, "CLF")).toBe("0.0001");
    for (const [minor, code] of [
      [125050, "USD"],
      [-99, "EUR"],
      [1500, "JPY"],
      [123456, "KWD"],
    ] as const) {
      expect(parseAmountToMinor(minorToMajorString(minor, code), code)).toBe(minor);
    }
    expect(() => minorToMajorString(1.5, "USD")).toThrow(RangeError);
  });

  it("formats with Intl currency style", () => {
    expect(formatMinor(125050, "USD", "en-US")).toBe("$1,250.50");
    expect(formatMinor(1500, "JPY", "en-US")).toBe("¥1,500");
    expect(formatMinor(-4250, "USD", "en-US")).toBe("-$42.50");
    expect(formatMinor(0, "USD", "en-US")).toBe("$0.00");
  });
});
