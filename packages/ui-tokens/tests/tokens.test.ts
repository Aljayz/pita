import { describe, expect, it } from "vitest";
import {
  amountColorName,
  colors,
  contrastTextFor,
  darkColors,
  designTokens,
  fontSize,
  isThemePreference,
  logoFallbackFor,
  logoInitials,
  logoPaletteIndex,
  paletteFor,
  resolveTheme,
  themeCssVariables,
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

  it("resolves theme preference against the system scheme", () => {
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", null)).toBe("light");
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("sepia")).toBe(false);
  });

  it("builds matching CSS variables for both palettes", () => {
    const lightVars = themeCssVariables("light");
    const darkVars = themeCssVariables("dark");
    expect(Object.keys(lightVars).sort()).toEqual(Object.keys(darkVars).sort());
    expect(lightVars["--color-canvas"]).toBe("244 246 243");
    expect(darkVars["--color-canvas"]).toBe("14 21 18");
    expect(darkVars["--color-accent"]).toBe("134 221 184");
    expect(darkVars["--color-on-accent"]).toBe("8 19 15");
    expect(paletteFor("dark")).toBe(darkColors);
    expect(paletteFor("light")).toBe(colors);
  });

  it("keeps text and status token pairs at WCAG AA contrast", () => {
    const pairs: Array<[keyof typeof colors, keyof typeof colors]> = [
      ["ink", "canvas"],
      ["ink", "surface"],
      ["muted", "canvas"],
      ["muted", "surface"],
      ["muted", "surfaceMuted"],
      ["muted", "accentSoft"],
      ["accent", "canvas"],
      ["accent", "surface"],
      ["accent", "accentSoft"],
      ["onAccent", "accent"],
      ["positive", "positiveSoft"],
      ["negative", "negativeSoft"],
      ["warning", "warningSoft"],
      ["info", "infoSoft"],
      ["positive", "surface"],
      ["negative", "surface"],
      ["warning", "surface"],
      ["info", "surface"],
    ];
    const luminance = (hex: string) => {
      const channels = [1, 3, 5].map((start) => {
        const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };
    const ratio = (foreground: string, background: string) => {
      const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return (lighter! + 0.05) / (darker! + 0.05);
    };
    for (const palette of [colors, darkColors]) {
      for (const [foreground, background] of pairs) {
        expect(ratio(palette[foreground], palette[background])).toBeGreaterThanOrEqual(4.5);
      }
    }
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
