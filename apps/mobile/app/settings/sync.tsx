import { useCallback, useEffect, useState } from "react";
import { useFocusEffect } from "expo-router";
import {
  Check,
  CircleAlert,
  Cloud,
  Eye,
  EyeOff,
  Laptop,
  RefreshCw,
  Unplug,
  Wifi,
  WifiOff,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import type { SyncMode } from "@pita/sync-core";
import { BottomNav } from "../../src/components/bottom-nav";
import { getPitaDatabase } from "../../src/db/startup";
import { countLocalChanges, listSyncCursors } from "../../src/domain/queries";
import type { SyncCursorView } from "../../src/domain/types";
import { getOrCreateDeviceId } from "../../src/lib/device-id";
import { formatShortHash, formatSyncTime } from "../../src/lib/format";
import {
  getDesktopSyncUrl,
  getSyncMode,
  setDesktopSyncUrl,
  setSyncMode,
} from "../../src/lib/prefs";
import {
  clearSupabaseCredentials,
  getPairingSecret,
  loadSupabaseCredentials,
  saveSupabaseCredentials,
  setPairingSecret,
} from "../../src/lib/secure-store";
import { testSupabaseConnection } from "../../src/lib/supabase";
import { createDesktopP2PClient } from "../../src/sync/p2p-client";
import { createMobileSupabaseRelay } from "../../src/sync/cloud-relay";
import { createMobileSyncEngine } from "../../src/sync/sync-engine";

const SYNC_MODES: Array<{ value: SyncMode; label: string; description: string }> = [
  { value: "local_only", label: "Local only", description: "No network sync. Data stays on this device." },
  {
    value: "tailscale_only",
    label: "Desktop P2P",
    description: "Signed direct sync to your desktop over Tailscale or local network.",
  },
  {
    value: "tailscale_plus_cloud",
    label: "P2P + Cloud",
    description: "Desktop P2P plus your own optional Supabase relay.",
  },
];

const DESKTOP_URL_PATTERN = /^https?:\/\/[^/\s]+/i;

type PeerState = "idle" | "checking" | "online" | "offline";

function SectionTitle({ children }: { children: string }) {
  return <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{children}</Text>;
}

function SecretInput({
  value,
  onChangeText,
  visible,
  onToggleVisible,
  placeholder,
  accessibilityLabel,
}: {
  value: string;
  onChangeText: (value: string) => void;
  visible: boolean;
  onToggleVisible: () => void;
  placeholder: string;
  accessibilityLabel: string;
}) {
  return (
    <View className="flex-row items-center rounded-xl border border-line bg-surface px-3">
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#7B8A83"
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
        className="flex-1 py-3 font-mono text-sm text-ink"
        accessibilityLabel={accessibilityLabel}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={visible ? "Hide value" : "Show value"}
        hitSlop={8}
        onPress={onToggleVisible}
      >
        {visible ? <EyeOff size={17} color="#5B6B63" /> : <Eye size={17} color="#5B6B63" />}
      </Pressable>
    </View>
  );
}

export default function SyncSettingsScreen() {
  const [deviceId, setDeviceId] = useState("");
  const [cursors, setCursors] = useState<SyncCursorView[]>([]);
  const [localChanges, setLocalChanges] = useState(0);
  const [mode, setMode] = useState<SyncMode>("local_only");

  const [desktopUrl, setDesktopUrl] = useState("");
  const [pairingSecret, setPairingSecretState] = useState("");
  const [showPairingSecret, setShowPairingSecret] = useState(false);
  const [peerState, setPeerState] = useState<PeerState>("idle");
  const [peerDetail, setPeerDetail] = useState("");
  const [savingPeer, setSavingPeer] = useState(false);

  const [supabaseUrl, setSupabaseUrl] = useState("");
  const [supabaseKey, setSupabaseKey] = useState("");
  const [showSupabaseKey, setShowSupabaseKey] = useState(false);
  const [hasStoredSupabase, setHasStoredSupabase] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudMessage, setCloudMessage] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pulse = useSharedValue(1);
  useEffect(() => {
    if (syncing) {
      pulse.value = withRepeat(
        withSequence(withTiming(0.97, { duration: 500 }), withTiming(1, { duration: 500 })),
        -1,
        true,
      );
    } else {
      cancelAnimation(pulse);
      pulse.value = withTiming(1, { duration: 150 });
    }
  }, [pulse, syncing]);
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value }] }));

  const refreshLocalState = useCallback(() => {
    try {
      setCursors(listSyncCursors());
      setLocalChanges(countLocalChanges());
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : String(refreshError));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        try {
          const id = await getOrCreateDeviceId();
          const [secret, credentials] = await Promise.all([
            getPairingSecret(),
            loadSupabaseCredentials(),
          ]);
          if (cancelled) return;
          setDeviceId(id);
          setMode(getSyncMode());
          setDesktopUrl(getDesktopSyncUrl());
          setPairingSecretState(secret ?? "");
          if (credentials) {
            setSupabaseUrl(credentials.projectUrl);
            setSupabaseKey(credentials.publishableKey);
            setHasStoredSupabase(true);
          } else {
            setHasStoredSupabase(false);
          }
          refreshLocalState();
        } catch (focusError) {
          if (!cancelled) {
            setError(focusError instanceof Error ? focusError.message : String(focusError));
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [refreshLocalState]),
  );

  const applyMode = (next: SyncMode) => {
    setMode(next);
    setSyncMode(next);
    setFeedback(null);
  };

  const normalizeDesktopUrl = (): string => {
    const url = desktopUrl.trim().replace(/\/+$/, "");
    if (!DESKTOP_URL_PATTERN.test(url)) {
      throw new Error("Desktop URL must start with http:// or https://, e.g. http://100.64.0.10:47821.");
    }
    return url;
  };

  const savePeerSettings = async () => {
    if (savingPeer) return;
    setError(null);
    setFeedback(null);
    setSavingPeer(true);
    try {
      const url = normalizeDesktopUrl();
      const secret = pairingSecret.trim();
      if (secret.length < 16) {
        throw new Error("Pairing secret must be at least 16 characters.");
      }
      setDesktopSyncUrl(url);
      setDesktopUrl(url);
      await setPairingSecret(secret);
      setFeedback("Desktop peer settings saved securely on this device.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSavingPeer(false);
    }
  };

  const checkPeer = async () => {
    setError(null);
    let url: string;
    try {
      url = normalizeDesktopUrl();
    } catch (checkError) {
      setError(checkError instanceof Error ? checkError.message : String(checkError));
      return;
    }
    setPeerState("checking");
    setPeerDetail("Checking /v1/health…");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${url}/v1/health`, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        device_id?: unknown;
        schema_version?: unknown;
      };
      setPeerState("online");
      setPeerDetail(
        `Desktop ${typeof payload.device_id === "string" ? payload.device_id : "peer"} · schema v${String(payload.schema_version ?? "?")}`,
      );
    } catch (checkError) {
      setPeerState("offline");
      setPeerDetail(
        checkError instanceof Error && checkError.name === "AbortError"
          ? "Timed out after 5 seconds."
          : checkError instanceof Error
            ? checkError.message
            : String(checkError),
      );
    } finally {
      clearTimeout(timer);
    }
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    setFeedback(null);
    try {
      const activeMode = getSyncMode();
      if (activeMode === "local_only") {
        throw new Error("Sync mode is Local only. Choose Desktop P2P or P2P + Cloud to sync.");
      }
      const id = await getOrCreateDeviceId();
      const engine = createMobileSyncEngine({ database: getPitaDatabase(), deviceId: id });
      const parts: string[] = [];

      const url = normalizeDesktopUrl();
      const secret = pairingSecret.trim();
      if (secret.length < 16) {
        throw new Error("Enter the desktop pairing secret before syncing.");
      }
      setDesktopSyncUrl(url);
      await setPairingSecret(secret);
      const client = createDesktopP2PClient({
        baseUrl: url,
        localDeviceId: id,
        pairingSecret: secret,
      });
      const desktopCycle = await engine.syncWithPeer(client.peerKey, client);
      parts.push(
        `Desktop pulled ${desktopCycle.pull.received} and pushed ${desktopCycle.push.pushedChanges} deltas`,
      );

      if (activeMode === "tailscale_plus_cloud") {
        const credentials = await loadSupabaseCredentials();
        if (!credentials) {
          throw new Error("Desktop sync finished, but no Supabase credentials are saved.");
        }
        const relay = createMobileSupabaseRelay({
          projectUrl: credentials.projectUrl,
          publishableKey: credentials.publishableKey,
          userAccessToken: credentials.userAccessToken ?? null,
        });
        const cloudCycle = await engine.syncWithPeer(relay.peerKey, relay);
        parts.push(
          `Cloud pulled ${cloudCycle.pull.received} and pushed ${cloudCycle.push.pushedChanges} deltas`,
        );
      }

      setFeedback(parts.join(" · "));
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : String(syncError));
    } finally {
      refreshLocalState();
      setSyncing(false);
    }
  };

  const handleTestCloud = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const result = await testSupabaseConnection({
        projectUrl: supabaseUrl,
        publishableKey: supabaseKey,
        userAccessToken: null,
      });
      if (result.ok) {
        setCloudMessage(result.message);
      } else {
        setCloudError(result.message);
      }
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSaveCloud = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const saved = await saveSupabaseCredentials({
        projectUrl: supabaseUrl,
        publishableKey: supabaseKey,
        userAccessToken: null,
      });
      setSupabaseUrl(saved.projectUrl);
      setSupabaseKey(saved.publishableKey);
      setHasStoredSupabase(true);
      setCloudMessage("Supabase credentials saved securely on this device.");
    } catch (saveError) {
      setCloudError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleDisconnectCloud = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      await clearSupabaseCredentials();
      setHasStoredSupabase(false);
      setSupabaseUrl("");
      setSupabaseKey("");
      setCloudMessage("Cloud relay disconnected. Local data was not touched.");
    } catch (disconnectError) {
      setCloudError(
        disconnectError instanceof Error ? disconnectError.message : String(disconnectError),
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const peerDotColor =
    peerState === "online"
      ? "#1D7A46"
      : peerState === "offline"
        ? "#B23A2B"
        : peerState === "checking"
          ? "#9A6700"
          : "#5B6B63";

  return (
    <View className="flex-1 bg-canvas">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 20, paddingBottom: 32, gap: 20 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        <View className="rounded-xl border border-line bg-surface p-4">
          <SectionTitle>This device</SectionTitle>
          <Text selectable className="mt-2 font-mono text-sm text-ink">
            {deviceId || "Loading device id…"}
          </Text>
          <Text className="mt-1 text-xs text-muted">
            {localChanges} local {localChanges === 1 ? "delta" : "deltas"} in the sync log ·
            SQLCipher encrypted
          </Text>
        </View>

        <View className="gap-2">
          <SectionTitle>Sync mode</SectionTitle>
          <View className="gap-2">
            {SYNC_MODES.map((option) => {
              const active = mode === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => applyMode(option.value)}
                  className={`rounded-xl border p-3 active:opacity-80 ${
                    active ? "border-accent bg-accent-soft" : "border-line bg-surface"
                  }`}
                >
                  <View className="flex-row items-center justify-between">
                    <Text className={`text-sm font-semibold ${active ? "text-accent" : "text-ink"}`}>
                      {option.label}
                    </Text>
                    {active ? <Check size={16} color="#0E6B4E" /> : null}
                  </View>
                  <Text className="mt-1 text-xs leading-4 text-muted">{option.description}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View className="gap-3 rounded-xl border border-line bg-surface p-4">
          <View className="flex-row items-center gap-2">
            <Laptop size={16} color="#0E6B4E" />
            <Text className="text-base font-semibold text-ink">Desktop peer</Text>
          </View>
          <Text className="text-xs leading-4 text-muted">
            Enter your desktop Tailscale or local address. Requests are signed with
            HMAC-SHA256 using the shared pairing secret.
          </Text>
          <TextInput
            value={desktopUrl}
            onChangeText={setDesktopUrl}
            placeholder="http://100.64.0.10:47821"
            placeholderTextColor="#7B8A83"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            className="rounded-xl border border-line bg-canvas px-4 py-3 font-mono text-sm text-ink"
            accessibilityLabel="Desktop sync URL"
          />
          <SecretInput
            value={pairingSecret}
            onChangeText={setPairingSecretState}
            visible={showPairingSecret}
            onToggleVisible={() => setShowPairingSecret((current) => !current)}
            placeholder="Pairing secret (min 16 characters)"
            accessibilityLabel="Pairing secret"
          />
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              disabled={savingPeer}
              onPress={() => void savePeerSettings()}
              className="flex-1 items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
            >
              <Text className="text-sm font-semibold text-ink">
                {savingPeer ? "Saving…" : "Save peer"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => void checkPeer()}
              className="flex-1 flex-row items-center justify-center gap-2 rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted"
            >
              {peerState === "online" ? (
                <Wifi size={16} color="#1D7A46" />
              ) : peerState === "offline" ? (
                <WifiOff size={16} color="#B23A2B" />
              ) : (
                <RefreshCw size={15} color="#5B6B63" />
              )}
              <Text className="text-sm font-semibold text-ink">
                {peerState === "checking" ? "Checking…" : "Check peer"}
              </Text>
            </Pressable>
          </View>
          <View className="flex-row items-center gap-2">
            <View className="h-2 w-2 rounded-full" style={{ backgroundColor: peerDotColor }} />
            <Text selectable className="flex-1 text-xs text-muted">
              {peerState === "idle"
                ? "Peer status unknown. Save and check to test the connection."
                : peerDetail}
            </Text>
          </View>
        </View>

        <View className="gap-3">
          <Animated.View style={pulseStyle}>
            <Pressable
              accessibilityRole="button"
              disabled={syncing}
              onPress={() => void handleSync()}
              className="flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3.5 active:opacity-85 disabled:opacity-60"
            >
              {syncing ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <RefreshCw size={17} color="#FFFFFF" strokeWidth={2.2} />
              )}
              <Text className="text-sm font-semibold text-accent-foreground">
                {syncing ? "Syncing deltas…" : "Sync now"}
              </Text>
            </Pressable>
          </Animated.View>
          {mode === "local_only" ? (
            <Text className="text-center text-xs text-muted">
              Select Desktop P2P or P2P + Cloud to enable sync.
            </Text>
          ) : null}
        </View>

        {feedback ? (
          <View className="flex-row items-start gap-2 rounded-xl bg-positive-soft px-3 py-3">
            <Check size={17} color="#1D7A46" />
            <Text selectable className="flex-1 text-sm text-positive">
              {feedback}
            </Text>
          </View>
        ) : null}
        {error ? (
          <View className="flex-row items-start gap-2 rounded-xl bg-negative-soft px-3 py-3">
            <CircleAlert size={17} color="#B23A2B" />
            <Text selectable className="flex-1 text-sm text-negative">
              {error}
            </Text>
          </View>
        ) : null}

        <View className="gap-2">
          <SectionTitle>Sync cursors</SectionTitle>
          {cursors.length === 0 ? (
            <View className="rounded-xl border border-dashed border-line bg-surface px-4 py-5">
              <Text className="text-center text-sm text-muted">
                No peers synced yet. Your first completed sync records a cursor here.
              </Text>
            </View>
          ) : (
            <View className="overflow-hidden rounded-xl border border-line bg-surface">
              {cursors.map((cursor) => (
                <View
                  key={cursor.peerKey}
                  className="gap-1 border-b border-line px-4 py-3 last:border-b-0"
                >
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 pr-3 font-mono text-xs font-semibold text-ink" numberOfLines={1}>
                      {cursor.peerKey}
                    </Text>
                    <Text className="text-xs text-muted">{formatSyncTime(cursor.lastSuccessAt)}</Text>
                  </View>
                  <Text className="text-[11px] text-muted" style={{ fontVariant: ["tabular-nums"] }}>
                    pull {formatShortHash(cursor.lastPulledHlc ?? "—", 18)} · push{" "}
                    {formatShortHash(cursor.lastPushedHlc ?? "—", 18)}
                  </Text>
                  {cursor.lastError ? (
                    <Text selectable className="text-xs text-negative" numberOfLines={2}>
                      Last error: {cursor.lastError}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          )}
        </View>

        <View className="gap-3 rounded-xl border border-line bg-surface p-4">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-2">
              <Cloud size={16} color="#1F5F86" />
              <Text className="text-base font-semibold text-ink">Cloud relay (optional)</Text>
            </View>
            {hasStoredSupabase ? (
              <View className="rounded-full bg-positive-soft px-2 py-0.5">
                <Text className="text-[10px] font-semibold text-positive">Connected</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-xs leading-4 text-muted">
            Bring your own Supabase project. Only publishable keys starting with{" "}
            sb_publishable_ are accepted. Never paste an sb_secret_ or service_role key.
          </Text>
          <TextInput
            value={supabaseUrl}
            onChangeText={setSupabaseUrl}
            placeholder="https://your-project.supabase.co"
            placeholderTextColor="#7B8A83"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            className="rounded-xl border border-line bg-canvas px-4 py-3 font-mono text-sm text-ink"
            accessibilityLabel="Supabase project URL"
          />
          <SecretInput
            value={supabaseKey}
            onChangeText={setSupabaseKey}
            visible={showSupabaseKey}
            onToggleVisible={() => setShowSupabaseKey((current) => !current)}
            placeholder="sb_publishable_…"
            accessibilityLabel="Supabase publishable key"
          />
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              disabled={cloudBusy}
              onPress={() => void handleTestCloud()}
              className="flex-1 items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
            >
              <Text className="text-sm font-semibold text-ink">Test connection</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={cloudBusy}
              onPress={() => void handleSaveCloud()}
              className="flex-1 items-center rounded-xl bg-accent py-2.5 active:opacity-85 disabled:opacity-60"
            >
              <Text className="text-sm font-semibold text-accent-foreground">Save key</Text>
            </Pressable>
          </View>
          {hasStoredSupabase ? (
            <Pressable
              accessibilityRole="button"
              disabled={cloudBusy}
              onPress={() => void handleDisconnectCloud()}
              className="flex-row items-center justify-center gap-1.5 rounded-xl border border-line py-2.5 active:bg-negative-soft disabled:opacity-60"
            >
              <Unplug size={15} color="#B23A2B" />
              <Text className="text-sm font-semibold text-negative">Disconnect cloud relay</Text>
            </Pressable>
          ) : null}
          {cloudMessage ? (
            <Text selectable className="text-xs text-positive">
              {cloudMessage}
            </Text>
          ) : null}
          {cloudError ? (
            <Text selectable className="text-xs text-negative">
              {cloudError}
            </Text>
          ) : null}
        </View>
      </ScrollView>
      <BottomNav />
    </View>
  );
}
