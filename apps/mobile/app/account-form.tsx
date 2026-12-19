import { useState } from "react";
import { Stack, useRouter } from "expo-router";
import { CircleAlert } from "lucide-react-native";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { formatMinor } from "@pita/shared-schema/currency";
import { plainError } from "@pita/ui-tokens";
import { parseUserAmountToMinor } from "@pita/shared-schema/finance";
import { createAccount } from "../src/domain/writes";
import type { NewAccountInput } from "../src/domain/types";
import { useTheme } from "../src/theme/theme";

const INSTITUTION_KINDS = ["bank", "ewallet", "cash", "credit", "investment", "other"] as const;
const ACCOUNT_TYPES = ["checking", "savings", "ewallet", "cash", "credit_card", "loan"] as const;

function FieldLabel({ children }: { children: string }) {
  return <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>;
}

function Pill({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={`rounded-lg border px-3 py-2 active:opacity-75 ${
        active ? "border-accent bg-accent-soft" : "border-line bg-surface"
      }`}
    >
      <Text className={`text-sm font-medium capitalize ${active ? "text-accent" : "text-ink"}`}>
        {label.replace("_", " ")}
      </Text>
    </Pressable>
  );
}

export default function AccountFormScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const [institutionName, setInstitutionName] = useState("");
  const [institutionKind, setInstitutionKind] =
    useState<NewAccountInput["institutionKind"]>("bank");
  const [accountName, setAccountName] = useState("");
  const [accountType, setAccountType] = useState<NewAccountInput["accountType"]>("checking");
  const [currencyCode, setCurrencyCode] = useState("PHP");
  const [openingBalanceText, setOpeningBalanceText] = useState("0");
  const [includeInNetWorth, setIncludeInNetWorth] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedCurrency = currencyCode.trim().toUpperCase();
  let openingMinor: number | null = null;
  let openingPreview = "Enter the starting balance";
  let openingError = false;
  try {
    if (openingBalanceText.trim().length > 0) {
      openingMinor = parseUserAmountToMinor(openingBalanceText, normalizedCurrency);
      openingPreview = formatMinor(openingMinor, normalizedCurrency);
    }
  } catch {
    openingMinor = null;
    openingPreview = "Enter an amount like 1250.50";
    openingError = true;
  }

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (institutionName.trim().length === 0) {
        throw new Error("Enter a bank, e-wallet or cash source name.");
      }
      if (accountName.trim().length === 0) {
        throw new Error("Enter an account name.");
      }
      if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
        throw new Error("Enter a 3-letter currency code like PHP or USD.");
      }
      if (openingMinor === null) {
        throw new Error("Enter a valid opening balance.");
      }
      await createAccount({
        institutionName,
        institutionKind,
        accountName,
        accountType,
        currencyCode: normalizedCurrency,
        openingBalanceMinor: openingMinor,
        includeInNetWorth,
      });
      router.back();
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the account. Check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: "Add account" }} />
      <View className="flex-1 bg-canvas">
        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            className="flex-1"
            contentContainerStyle={{ padding: 20, paddingBottom: 36, gap: 20 }}
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
          >
            <View className="gap-2">
              <FieldLabel>Institution or source</FieldLabel>
              <TextInput
                value={institutionName}
                onChangeText={setInstitutionName}
                placeholder="BPI, GCash, Cash wallet…"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Institution name"
              />
              <View className="flex-row flex-wrap gap-2">
                {INSTITUTION_KINDS.map((option) => (
                  <Pill
                    key={option}
                    label={option}
                    active={institutionKind === option}
                    onPress={() => setInstitutionKind(option)}
                  />
                ))}
              </View>
            </View>

            <View className="gap-2">
              <FieldLabel>Account name</FieldLabel>
              <TextInput
                value={accountName}
                onChangeText={setAccountName}
                placeholder="Everyday checking"
                placeholderTextColor={palette.muted}
                maxLength={120}
                className="rounded-xl border border-line bg-surface px-4 py-3 text-base text-ink"
                accessibilityLabel="Account name"
              />
              <View className="flex-row flex-wrap gap-2">
                {ACCOUNT_TYPES.map((option) => (
                  <Pill
                    key={option}
                    label={option}
                    active={accountType === option}
                    onPress={() => setAccountType(option)}
                  />
                ))}
              </View>
            </View>

            <View className="gap-2">
              <FieldLabel>Currency</FieldLabel>
              <TextInput
                value={currencyCode}
                onChangeText={(value) => setCurrencyCode(value.toUpperCase().slice(0, 3))}
                placeholder="PHP"
                placeholderTextColor={palette.muted}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={3}
                className="w-28 rounded-xl border border-line bg-surface px-4 py-3 text-base font-semibold text-ink"
                accessibilityLabel="Currency code"
              />
              <Text className="text-xs text-muted">
                Use a 3-letter currency code like PHP or USD. Amounts stay in this currency.
                The dashboard also shows an estimate in PHP.
              </Text>
            </View>

            <View className="gap-2">
              <FieldLabel>Opening balance</FieldLabel>
              <TextInput
                value={openingBalanceText}
                onChangeText={setOpeningBalanceText}
                placeholder="0.00"
                placeholderTextColor={palette.muted}
                keyboardType="decimal-pad"
                className="rounded-xl border border-line bg-surface px-4 py-3 text-lg font-semibold text-ink"
                style={{ fontVariant: ["tabular-nums"] }}
                accessibilityLabel="Opening balance"
              />
              <Text selectable className={`text-xs ${openingError ? "text-negative" : "text-muted"}`}>
                {openingPreview}
              </Text>
            </View>

            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: includeInNetWorth }}
              onPress={() => setIncludeInNetWorth((current) => !current)}
              className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
            >
              <View className="flex-1 pr-3">
                <Text className="text-sm font-semibold text-ink">Include in net worth</Text>
                <Text className="mt-0.5 text-xs text-muted">
                  Turn off for tracking-only or borrowed-money accounts.
                </Text>
              </View>
              <View
                className={`h-6 w-11 justify-center rounded-full px-0.5 ${
                  includeInNetWorth ? "bg-accent" : "bg-line"
                }`}
              >
                <View
                  className={`h-5 w-5 rounded-full bg-accent-foreground ${includeInNetWorth ? "self-end" : "self-start"}`}
                />
              </View>
            </Pressable>

            {error ? (
              <View className="flex-row items-start gap-2 rounded-xl bg-negative-soft px-3 py-3">
                <CircleAlert size={17} color={palette.negative} />
                <Text selectable className="flex-1 text-sm text-negative">
                  {error}
                </Text>
              </View>
            ) : null}

            <View className="flex-row gap-3">
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => router.back()}
                className="flex-1 items-center rounded-xl border border-line bg-surface py-3 active:bg-surface-muted disabled:opacity-60"
              >
                <Text className="text-sm font-semibold text-ink">Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => void handleSave()}
                className="flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85 disabled:opacity-50"
              >
                {saving ? <ActivityIndicator size="small" color={palette.onAccent} /> : null}
                <Text className="text-sm font-semibold text-accent-foreground">
                  {saving ? "Saving…" : "Save account"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
