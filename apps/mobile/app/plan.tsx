import { useCallback, useEffect, useState } from "react";
import { useFocusEffect } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { BottomNav } from "../src/components/bottom-nav";
import { BillsView } from "../src/components/plan-bills-view";
import { BudgetsView } from "../src/components/plan-budgets-view";
import { onLocalOutboxWrite } from "../src/db/mutations";
import { hasDueSoonOrOverdueBills } from "../src/domain/plan-status";
import type { PlanSegment } from "../src/domain/plan";
import { getPlanSegment, setPlanSegment } from "../src/lib/prefs";
import { useTheme } from "../src/theme/theme";

const SEGMENTS: Array<{ value: PlanSegment; label: string }> = [
  { value: "budgets", label: "Budgets" },
  { value: "bills", label: "Bills" },
];

export default function PlanScreen() {
  const { palette } = useTheme();
  const [segment, setSegment] = useState<PlanSegment>(() => getPlanSegment());
  const [billsDue, setBillsDue] = useState(false);

  const refreshDue = useCallback(() => {
    setBillsDue(hasDueSoonOrOverdueBills());
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshDue();
    }, [refreshDue]),
  );

  useEffect(
    () =>
      onLocalOutboxWrite(() => {
        refreshDue();
      }),
    [refreshDue],
  );

  useEffect(() => {
    refreshDue();
  }, [segment, refreshDue]);

  const chooseSegment = (next: PlanSegment) => {
    if (next === segment) return;
    setSegment(next);
    setPlanSegment(next);
  };

  return (
    <View className="flex-1 bg-canvas">
      <View className="border-b border-line px-5 pb-3 pt-3">
        <View className="flex-row rounded-xl border border-line bg-surface p-1">
          {SEGMENTS.map((option) => {
            const active = segment === option.value;
            const showDot = option.value === "bills" && billsDue;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={showDot ? `${option.label}, bill due soon` : option.label}
                onPress={() => chooseSegment(option.value)}
                className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-lg py-2 active:opacity-80 ${
                  active ? "bg-accent-soft" : ""
                }`}
              >
                <Text
                  className={`text-sm font-semibold ${active ? "text-accent" : "text-muted"}`}
                >
                  {option.label}
                </Text>
                {showDot ? (
                  <View
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: palette.warning }}
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>
      {segment === "budgets" ? <BudgetsView /> : <BillsView />}
      <BottomNav />
    </View>
  );
}
