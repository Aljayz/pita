import { describe, expect, it } from "vitest";
import {
  amountColorName,
  colors,
  contrastTextFor,
  darkColors,
  designTokens,
  fontSize,
  logoFallbackFor,
  logoInitials,
  logoPaletteIndex,
} from "../src";

describe("design tokens", () => {
  it("defines matching light and dark semantic color sets", () => {
    expect(Object.keys(colors).sort()).toEqual(Object.keys(darkColors).sort());
    expect(colors.canvas).toMatch(/^#[0-9A-F]{6}$/);
    expect(designTokens.colors.light.accent).toBe("#0E6B4E");
  });

  it("exposes a typographic scale as [size, lineHeight]", () => {
    expect(fontSize("base")).toEqual([16, 24]);
    expect(fontSize("xs")).toEqual([12, 16]);
    expect(designTokens.typography.fontFamily.mono).toContain("Geist Mono");
  });

  it("maps amount signs to semantic colors", () => {
    expect(amountColorName(125050)).toBe("positive");
    expect(amountColorName(-500)).toBe("negative");
    expect(amountColorName(0)).toBe("ink");
  });
});

describe("logo fallback", () => {
  it("derives up to two initials", () => {
    expect(logoInitials("Maya Bank")).toBe("MB");
    expect(logoInitials("Bank Central Asia")).toBe("BC");
    expect(logoInitials("cash")).toBe("CA");
    expect(logoInitials("  ") ).toBe("?");
    expect(logoInitials("GoPay")).toBe("GO");
  });

  it("assigns a deterministic palette color", () => {
    expect(logoPaletteIndex("Maya Bank")).toBe(logoPaletteIndex("Maya Bank"));
    expect(logoFallbackFor("maya-bank", "Maya Bank")).toEqual(logoFallbackFor("maya-bank", "Maya Bank"));
    const fallback = logoFallbackFor("maya-bank", "Maya Bank");
    expect(designTokens.logoFallback.palette).toContain(fallback.backgroundColor);
    expect(fallback.initials).toBe("MB");
  });

  it("picks readable contrast text", () => {
    expect(contrastTextFor("#14201B")).toBe("#FFFFFF");
    expect(contrastTextFor("#FFFFFF")).toBe("#14201B");
    expect(contrastTextFor("not-a-color")).toBe("#14201B");
  });
});
