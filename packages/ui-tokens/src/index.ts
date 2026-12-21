import tokens from "../tokens.json";
export * from "./copy";
export * from "./theme";

/**
 * Shared design tokens for Project Pita (mobile NativeWind + desktop Tailwind).
 * The JSON file is the single source of truth; tailwind-preset.cjs maps both
 * palettes into CSS-variable-backed Tailwind color tokens.
 */

export const designTokens = tokens;

export type ColorScheme = "light" | "dark";
export type SemanticColorName = keyof typeof tokens.colors.light;
export type FontSizeName = keyof typeof tokens.typography.fontSize;

export const colors = tokens.colors.light;
export const darkColors = tokens.colors.dark;
export const typography = tokens.typography;
export const radius = tokens.radius;
export const spacing = tokens.spacing;
export const logoFallbackTokens = tokens.logoFallback;

/** Tailwind font-size token as [sizePx, lineHeightPx]. */
export function fontSize(name: FontSizeName): readonly [number, number] {
  const value = tokens.typography.fontSize[name];
  return [value[0] ?? 0, value[1] ?? 0];
}

/** Current balance formatting follows the sign: positive green, negative red, zero ink. */
export function amountColorName(amountMinor: number, scheme: ColorScheme = "light"): SemanticColorName {
  void scheme;
  if (amountMinor > 0) return "positive";
  if (amountMinor < 0) return "negative";
  return "ink";
}

/**
 * Deterministic logo fallback rules: when an institution has no logo (or the
 * remote download failed), show up to two initials on a stable palette color.
 */
export function logoInitials(name: string, maxInitials: number = tokens.logoFallback.maxInitials): string {
  const words = name
    .trim()
    .split(/[\s\-_/&+]+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    const single = words[0]!;
    // Strip emoji/punctuation; keep letters and digits (including non-Latin scripts).
    const chars = Array.from(single).filter((char) => /[\p{L}\p{N}]/u.test(char));
    const chosen = chars.length > 0 ? chars : Array.from(single);
    return chosen.slice(0, maxInitials).join("").toLocaleUpperCase();
  }
  return words
    .slice(0, maxInitials)
    .map((word) => Array.from(word).find((char) => /[\p{L}\p{N}]/u.test(char)) ?? "")
    .join("")
    .toLocaleUpperCase();
}

/** Stable palette index for an institution name/id (FNV-1a 32-bit hash). */
export function logoPaletteIndex(seed: string, paletteSize: number = tokens.logoFallback.palette.length): number {
  if (paletteSize <= 0) return 0;
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % paletteSize;
}

export interface LogoFallback {
  initials: string;
  backgroundColor: string;
  textColor: string;
}

/** Initials + deterministic color for an institution without a usable logo. */
export function logoFallbackFor(seed: string, displayName?: string): LogoFallback {
  const palette = tokens.logoFallback.palette;
  return {
    initials: logoInitials(displayName ?? seed),
    backgroundColor: palette[logoPaletteIndex(seed, palette.length)] ?? palette[0]!,
    textColor: tokens.logoFallback.textColor,
  };
}

/**
 * Pick a readable initial text color on an arbitrary brand color: white on
 * dark backgrounds, ink on light ones (WCAG relative luminance threshold).
 */
export function contrastTextFor(hexColor: string): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hexColor);
  if (!match) return colors.ink;
  const hex = match[1]!;
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return luminance > 0.45 ? colors.ink : colors.onAccent;
}
