import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatMinor } from "@pita/shared-schema/currency";
import { designTokens, logoFallbackFor } from "@pita/ui-tokens";

const fallback = logoFallbackFor("pita", "Pita");

export default function HomeScreen() {
  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <ScrollView
        className="flex-1"
        contentContainerClassName="px-screen-x py-8 gap-6"
      >
        <View className="flex-row items-center gap-3">
          <View
            className="h-12 w-12 items-center justify-center rounded-xl"
            style={{ backgroundColor: fallback.backgroundColor }}
          >
            <Text className="text-lg font-semibold" style={{ color: fallback.textColor }}>
              {fallback.initials}
            </Text>
          </View>
          <View>
            <Text className="text-2xl font-semibold tracking-tight text-ink">Pita</Text>
            <Text className="text-sm text-muted">
              {designTokens.name} · offline-first budget tracker
            </Text>
          </View>
        </View>

        <View className="rounded-xl border border-line bg-surface p-5">
          <Text className="text-xs font-medium uppercase tracking-wide text-muted">
            Net balance
          </Text>
          <Text className="mt-1 text-3xl font-semibold text-ink">
            {formatMinor(0, "PHP")}
          </Text>
          <Text className="mt-2 text-sm text-muted">
            Local-only mode. Your data stays encrypted on this device.
          </Text>
        </View>

        <View className="rounded-xl bg-accent-soft p-5">
          <Text className="text-base font-semibold text-ink">Phase 1 ready</Text>
          <Text className="mt-1 text-sm text-muted">
            Encrypted storage, shared schema and sync foundations are wired up.
            Add accounts and transactions in the next phase.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
