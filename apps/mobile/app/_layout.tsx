import { Stack } from "expo-router";
import { copy } from "@pita/ui-tokens";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { SettingsGearButton } from "../src/components/settings-button";
import { initializePitaDatabase } from "../src/db/startup";
import { getSyncMode } from "../src/lib/prefs";
import { syncBackgroundTaskForMode } from "../src/sync/background-task";
import "../src/sync/background-task";
import { startLiveSyncLoop } from "../src/sync/live-sync";
import { ThemeProvider, useTheme } from "../src/theme/theme";
import "../global.css";

type BootState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "error" };

function RootNavigator() {
  const { palette, resolved } = useTheme();
  const [boot, setBoot] = useState<BootState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    initializePitaDatabase()
      .then(() => {
        if (!cancelled) {
          setBoot({ status: "ready" });
        }
      })
      .catch((error: unknown) => {
        console.error("[Pita] database boot failed:", error);
        if (!cancelled) {
          setBoot({ status: "error" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (boot.status !== "ready") return;
    void syncBackgroundTaskForMode(getSyncMode());
    return startLiveSyncLoop();
  }, [boot.status]);

  if (boot.status === "loading") {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          backgroundColor: palette.canvas,
        }}
      >
        <ActivityIndicator color={palette.accent} />
        <Text style={{ color: palette.ink }}>{copy.protection.openingLedger}</Text>
      </View>
    );
  }

  if (boot.status === "error") {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          gap: 8,
          padding: 24,
          backgroundColor: palette.negativeSoft,
        }}
      >
        <Text style={{ fontSize: 20, fontWeight: "600", color: palette.ink }}>
          {copy.protection.cannotOpenTitle}
        </Text>
        <Text style={{ color: palette.ink }}>{copy.protection.cannotOpenBody}</Text>
      </View>
    );
  }

  return (
    <>
      <StatusBar style={resolved === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.canvas },
          headerTintColor: palette.ink,
          headerTitleStyle: { fontWeight: "600", fontSize: 18 },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: palette.canvas },
        }}
      >
        <Stack.Screen
          name="index"
          options={{ title: "Overview", headerRight: () => <SettingsGearButton /> }}
        />
        <Stack.Screen
          name="transactions"
          options={{ title: "Ledger", headerRight: () => <SettingsGearButton /> }}
        />
        <Stack.Screen
          name="budgets"
          options={{ title: "Budgets", headerRight: () => <SettingsGearButton /> }}
        />
        <Stack.Screen
          name="bills"
          options={{ title: "Bills", headerRight: () => <SettingsGearButton /> }}
        />
        <Stack.Screen name="transfers" options={{ title: "Transfers" }} />
        <Stack.Screen name="settings/sync" options={{ title: "Settings" }} />
        <Stack.Screen
          name="transaction-form"
          options={{ title: "New transaction", presentation: "modal" }}
        />
        <Stack.Screen
          name="budget-form"
          options={{ title: "Budget", presentation: "modal" }}
        />
        <Stack.Screen
          name="bill-form"
          options={{ title: "Bill", presentation: "modal" }}
        />
        <Stack.Screen
          name="transfer-form"
          options={{ title: "Transfer", presentation: "modal" }}
        />
        <Stack.Screen
          name="account-form"
          options={{ title: "Add account", presentation: "modal" }}
        />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <ThemeProvider>
      <RootNavigator />
    </ThemeProvider>
  );
}
