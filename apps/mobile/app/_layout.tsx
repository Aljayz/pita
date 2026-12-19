import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { initializePitaDatabase } from "../src/db/startup";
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
      .then((result) => {
        if (!cancelled) {
          console.log(`[Pita] SQLCipher active: PRAGMA cipher_version = ${result.cipherVersion}`);
          setBoot({ status: "ready" });
        }
      })
      .catch((error: unknown) => {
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

  if (boot.status === "loading") {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          backgroundColor: "#F5F8F6",
        }}
      >
        <ActivityIndicator />
        <Text>Opening encrypted database...</Text>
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
          backgroundColor: "#FFF4F2",
        }}
      >
        <Text style={{ fontSize: 20, fontWeight: "600" }}>Cannot open encrypted database</Text>
        <Text>{boot.message}</Text>
        <Text>Pita refuses to run without SQLCipher.</Text>
      </View>
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
