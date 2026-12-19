import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { initializePitaDatabase } from "../src/db/startup";
import { startLiveSyncLoop } from "../src/sync/live-sync";
import "../global.css";

type BootState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "error"; message: string };

export default function RootLayout() {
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
          setBoot({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (boot.status !== "ready") return;
    return startLiveSyncLoop(1500);
  }, [boot.status]);

  if (boot.status === "loading") {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          backgroundColor: "#F4F6F3",
        }}
      >
        <ActivityIndicator color="#0E6B4E" />
        <Text style={{ color: "#14201B" }}>Opening encrypted database...</Text>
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
          backgroundColor: "#F7E5E2",
        }}
      >
        <Text style={{ fontSize: 20, fontWeight: "600", color: "#14201B" }}>
          Cannot open encrypted database
        </Text>
        <Text selectable style={{ color: "#14201B" }}>
          {boot.message}
        </Text>
        <Text style={{ color: "#5B6B63" }}>Pita refuses to run without SQLCipher.</Text>
      </View>
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: "#F4F6F3" },
          headerTintColor: "#14201B",
          headerTitleStyle: { fontWeight: "600", fontSize: 18 },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: "#F4F6F3" },
        }}
      >
        <Stack.Screen name="index" options={{ title: "Overview" }} />
        <Stack.Screen name="transactions" options={{ title: "Transactions" }} />
        <Stack.Screen name="settings/sync" options={{ title: "Sync" }} />
        <Stack.Screen
          name="transaction-form"
          options={{ title: "New transaction", presentation: "modal" }}
        />
        <Stack.Screen
          name="account-form"
          options={{ title: "Add account", presentation: "modal" }}
        />
      </Stack>
    </>
  );
}
