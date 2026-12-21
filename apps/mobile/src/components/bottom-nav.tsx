import { usePathname, useRouter, type Href } from "expo-router";
import { CalendarClock, LayoutDashboard, PiggyBank, ReceiptText, RefreshCw } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme/theme";

const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: LayoutDashboard, matches: (path: string) => path === "/" },
  {
    href: "/transactions",
    label: "Ledger",
    icon: ReceiptText,
    matches: (path: string) => path.startsWith("/transactions"),
  },
  {
    href: "/budgets",
    label: "Budgets",
    icon: PiggyBank,
    matches: (path: string) => path.startsWith("/budgets"),
  },
  {
    href: "/bills",
    label: "Bills",
    icon: CalendarClock,
    matches: (path: string) => path.startsWith("/bills"),
  },
  {
    href: "/settings/sync",
    label: "Sync",
    icon: RefreshCw,
    matches: (path: string) => path.startsWith("/settings"),
  },
] as const;

export function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { palette } = useTheme();

  return (
    <View
      className="flex-row border-t border-line bg-surface px-3 pt-2"
      style={{ paddingBottom: Math.max(insets.bottom, 10) }}
    >
      {NAV_ITEMS.map((item) => {
        const active = item.matches(pathname);
        const Icon = item.icon;
        return (
          <Pressable
            key={item.href}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={item.label}
            onPress={() => {
              if (!active) router.replace(item.href as Href);
            }}
            className="flex-1 items-center gap-1 rounded-lg py-2 active:opacity-70"
          >
            <Icon
              size={21}
              strokeWidth={active ? 2.3 : 1.8}
              color={active ? palette.accent : palette.muted}
            />
            <Text className={`text-xs font-medium ${active ? "text-accent" : "text-muted"}`}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
