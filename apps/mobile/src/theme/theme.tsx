import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useColorScheme, View } from "react-native";
import { vars } from "nativewind";
import * as SystemUI from "expo-system-ui";
import {
  paletteFor,
  resolveTheme,
  themeCssVariables,
  type ResolvedTheme,
  type ThemePalette,
  type ThemePreference,
} from "@pita/ui-tokens";
import { getThemePreference, setThemePreference } from "../lib/prefs";

interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  palette: ThemePalette;
  setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    getThemePreference(),
  );
  const resolved = resolveTheme(preference, systemScheme);
  const palette = paletteFor(resolved);
  const cssVariables = useMemo(() => vars(themeCssVariables(resolved)), [resolved]);

  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
    setPreferenceState(next);
  }, []);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(palette.canvas).catch(() => {
      // Web and some development hosts do not expose a root background color.
    });
  }, [palette.canvas]);

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolved, palette, setPreference }),
    [preference, resolved, palette, setPreference],
  );

  return (
    <ThemeContext.Provider value={value}>
      <View className="flex-1" style={cssVariables}>
        {children}
      </View>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error("useTheme must be used inside ThemeProvider.");
  }
  return value;
}
