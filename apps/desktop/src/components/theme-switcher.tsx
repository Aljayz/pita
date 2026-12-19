import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { copy, type ThemePreference } from "@pita/ui-tokens";
import { useTheme } from "../theme";
import { cx } from "./primitives";

const OPTIONS: Array<{ value: ThemePreference; label: string; icon: LucideIcon }> = [
  { value: "system", label: copy.appearance.system, icon: Monitor },
  { value: "light", label: copy.appearance.light, icon: Sun },
  { value: "dark", label: copy.appearance.dark, icon: Moon },
];

export function ThemeSwitcher() {
  const { preference, setPreference } = useTheme();

  return (
    <div
      className="flex items-center gap-0.5 rounded-lg border border-line bg-surface-muted/60 p-0.5"
      role="group"
      aria-label={copy.appearance.title}
    >
      {OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = preference === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => setPreference(option.value)}
            aria-pressed={active}
            title={option.label}
            className={cx(
              "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35",
              active ? "bg-surface text-accent shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            <Icon size={11} />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
