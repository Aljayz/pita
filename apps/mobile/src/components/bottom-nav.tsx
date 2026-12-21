import { useCallback, useEffect, useState } from "react";
import { useFocusEffect, usePathname, useRouter, type Href } from "expo-router";
import {
  LayoutDashboard,
  Plus,
  ReceiptText,
  Target,
  Wallet,
  type LucideIcon,
} from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { onLocalOutboxWrite } from "../db/mutations";
import { hasDueSoonOrOverdueBills } from "../domain/plan-status";
import { useTheme } from "../theme/theme";

/** Center Add transaction button: mint accent with a high-contrast dark plus. */
export const ADD_BUTTON_BG = "#8CE0B2";
export const ADD_BUTTON_ICON = "#09150F";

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
    href: "/accounts",
    label: "Accounts",
    icon: Wallet,
    matches: (path) => path.startsWith("/accounts"),
  },
  {
    href: "/plan",
    label: "Plan",
    icon: Target,
    matches: (path) => path.startsWith("/plan"),
  },
];

export function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { palette } = useTheme();
  const [planHasDueBills, setPlanHasDueBills] = useState(false);

  const refreshPlanDue = useCallback(() => {
    setPlanHasDueBills(hasDueSoonOrOverdueBills());
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshPlanDue();
    }, [refreshPlanDue]),
  );

  useEffect(
    () =>
      onLocalOutboxWrite(() => {
        refreshPlanDue();
      }),
    [refreshPlanDue],
  );

  const renderTab = (item: NavItem) => {
    const active = item.matches(pathname);
    const Icon = item.icon;
    const isPlan = item.label === "Plan";
    return (
      <Pressable
        key={String(item.href)}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={isPlan && planHasDueBills ? "Plan, bill due soon" : item.label}
        onPress={() => {
          if (!active) router.replace(item.href);
        }}
        className="flex-1 items-center gap-1 rounded-lg py-2 active:opacity-70"
      >
        <View>
          <Icon
            size={21}
            strokeWidth={active ? 2.3 : 1.8}
            color={active ? palette.accent : palette.muted}
          />
          {isPlan && planHasDueBills ? (
            <View
              className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: palette.warning }}
            />
          ) : null}
        </View>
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
              backgroundColor: ADD_BUTTON_BG,
              shadowColor: "#000000",
              shadowOpacity: 0.22,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 4 },
              elevation: 5,
            }}
          >
            <Plus size={26} color={ADD_BUTTON_ICON} strokeWidth={2.6} />
          </Pressable>
        </View>
        {RIGHT_ITEMS.map(renderTab)}
      </View>
    </View>
  );
}
