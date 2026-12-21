import { usePathname, useRouter, type Href } from "expo-router";
import {
  CalendarClock,
  LayoutDashboard,
  PiggyBank,
  Plus,
  ReceiptText,
  type LucideIcon,
} from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme/theme";

interface NavItem {
  href: Href;
  label: string;
  icon: LucideIcon;
  matches: (path: string) => boolean;
}

const LEFT_ITEMS: NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard, matches: (path) => path === "/" },
  {
    href: "/transactions",
    label: "Ledger",
    icon: ReceiptText,
    matches: (path) => path.startsWith("/transactions"),
  },
];

const RIGHT_ITEMS: NavItem[] = [
  {
    href: "/budgets",
    label: "Budgets",
    icon: PiggyBank,
    matches: (path) => path.startsWith("/budgets"),
  },
  {
    href: "/bills",
    label: "Bills",
    icon: CalendarClock,
    matches: (path) => path.startsWith("/bills"),
  },
];

export function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { palette } = useTheme();

  const renderTab = (item: NavItem) => {
    const active = item.matches(pathname);
    const Icon = item.icon;
    return (
      <Pressable
        key={String(item.href)}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={item.label}
        onPress={() => {
          if (!active) router.replace(item.href);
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
  };

  return (
    <View
      className="border-t border-line bg-surface px-2 pt-2"
      style={{ paddingBottom: Math.max(insets.bottom, 8) }}
    >
      <View className="flex-row items-center">
        {LEFT_ITEMS.map(renderTab)}
        <View className="flex-1 items-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add transaction"
            onPress={() => router.push("/transaction-form" as Href)}
            className="h-14 w-14 items-center justify-center rounded-full active:opacity-85"
            style={{
              transform: [{ translateY: -22 }],
              backgroundColor: palette.accent,
              shadowColor: "#000000",
              shadowOpacity: 0.22,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 4 },
              elevation: 5,
            }}
          >
            <Plus size={26} color={palette.onAccent} strokeWidth={2.6} />
          </Pressable>
        </View>
        {RIGHT_ITEMS.map(renderTab)}
      </View>
    </View>
  );
}
