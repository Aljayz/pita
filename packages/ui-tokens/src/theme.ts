import tokens from "../tokens.json";

/** User-selectable appearance preference. "system" follows the OS setting. */
export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export type ThemePalette = typeof tokens.colors.light;

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";
export const THEME_STORAGE_KEY = "pita.theme";

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

export function resolveTheme(
  preference: ThemePreference,
  systemScheme: ResolvedTheme | null | undefined,
): ResolvedTheme {
  if (preference === "light" || preference === "dark") return preference;
  return systemScheme === "dark" ? "dark" : "light";
}

export function paletteFor(theme: ResolvedTheme): ThemePalette {
  return theme === "dark" ? tokens.colors.dark : tokens.colors.light;
}

/** Convert "#RRGGBB" to a space-separated RGB channel triplet for CSS variables. */
export function hexToRgbChannels(hex: string): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return "0 0 0";
  const value = match[1]!;
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `${red} ${green} ${blue}`;
}

/** Map a semantic token name (for example "surfaceMuted") to its CSS variable. */
export function cssVarName(tokenName: string): string {
  return `--color-${tokenName.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** CSS custom properties for every semantic color in one resolved theme. */
export function themeCssVariables(theme: ResolvedTheme): Record<string, string> {
  const palette = paletteFor(theme);
  const variables: Record<string, string> = {};
  for (const [name, hex] of Object.entries(palette)) {
    variables[cssVarName(name)] = hexToRgbChannels(hex);
  }
  return variables;
}
