import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useFocusEffect } from "expo-router";
import {
  Camera,
  Check,
  CircleAlert,
  Cloud,
  Eye,
  EyeOff,
  Laptop,
  Palette,
  QrCode,
  RefreshCw,
  Unplug,
  Wifi,
  WifiOff,
  X,
} from "lucide-react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isValidPairingSecret, parseCloudQr, parsePairingQr } from "@pita/validation";
import {
  copy,
  darkColors,
  plainCloudError,
  plainError,
  SCAN_QR_ERROR,
  type ThemePreference,
} from "@pita/ui-tokens";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { CLOUD_SETUP_SQL, deriveSyncKeyHex, type SyncMode } from "@pita/sync-core";
import { BottomNav } from "../../src/components/bottom-nav";
import { countLocalChanges, listSyncCursors } from "../../src/domain/queries";
import type { SyncCursorView } from "../../src/domain/types";
import { getOrCreateDeviceId } from "../../src/lib/device-id";
import { formatShortHash, formatSyncTime } from "../../src/lib/format";
import {
  getDesktopSyncUrl,
  getSyncMode,
  getWifiOnlyUploads,
  setDesktopSyncUrl,
  setSyncMode,
  setWifiOnlyUploads,
} from "../../src/lib/prefs";
import {
  clearCloudE2eeKey,
  clearSupabaseCredentials,
  clearSupabaseSession,
  getPairingSecret,
  loadCloudE2eeKeyHex,
  loadSupabaseCredentials,
  saveCloudE2eeKeyHex,
  saveSupabaseCredentials,
  setPairingSecret,
} from "../../src/lib/secure-store";
import {
  getSupabaseSessionInfo,
  resetPitaSupabaseClient,
  signInWithSupabasePassword,
  signOutSupabase,
  signUpWithSupabasePassword,
  testSupabaseConnection,
  type SupabaseSessionInfo,
} from "../../src/lib/supabase";
import { syncBackgroundTaskForMode } from "../../src/sync/background-task";
import { createDesktopP2PClient } from "../../src/sync/p2p-client";
import {
  getLiveSyncSnapshot,
  runLiveP2PSync,
  subscribeLiveSync,
  triggerLiveSync,
} from "../../src/sync/live-sync";
import { useTheme } from "../../src/theme/theme";

const SYNC_MODES: Array<{ value: SyncMode; label: string; description: string }> = [
  { value: "local_only", label: "Local only", description: "No network sync. Your data stays on this phone." },
  {
    value: "tailscale_only",
    label: "Desktop sync",
    description: "Sync directly with your own desktop on the same network or over Tailscale.",
  },
  {
    value: "tailscale_plus_cloud",
    label: "Desktop + cloud",
    description: "Sync with your desktop and your own optional Supabase cloud project.",
  },
];

const DESKTOP_URL_PATTERN = /^https?:\/\/[^/\s]+/i;

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: "system", label: copy.appearance.system },
  { value: "light", label: copy.appearance.light },
  { value: "dark", label: copy.appearance.dark },
];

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
  const { palette } = useTheme();
  return (
    <View className="flex-row items-center rounded-xl border border-line bg-surface px-3">
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={palette.muted}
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
        {visible ? (
          <EyeOff size={17} color={palette.muted} />
        ) : (
          <Eye size={17} color={palette.muted} />
        )}
      </Pressable>
    </View>
  );
}

export default function SyncSettingsScreen() {
  const { palette, preference, setPreference } = useTheme();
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

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const scanLockedRef = useRef(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const insets = useSafeAreaInsets();

  const [supabaseUrl, setSupabaseUrl] = useState("");
  const [supabaseKey, setSupabaseKey] = useState("");
  const [showSupabaseKey, setShowSupabaseKey] = useState(false);
  const [hasStoredSupabase, setHasStoredSupabase] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudMessage, setCloudMessage] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sessionInfo, setSessionInfo] = useState<SupabaseSessionInfo>({
    signedIn: false,
    email: null,
    userId: null,
    expiresAt: null,
  });
  const [passphrase, setPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [hasE2eeKey, setHasE2eeKey] = useState(false);
  const [wifiOnly, setWifiOnly] = useState(true);

  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const liveSync = useSyncExternalStore(subscribeLiveSync, getLiveSyncSnapshot);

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
      setError(plainError(refreshError, "Could not read your sync status. Try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        try {
          const id = await getOrCreateDeviceId();
          const [secret, credentials, e2eeKeyHex] = await Promise.all([
            getPairingSecret(),
            loadSupabaseCredentials(),
            loadCloudE2eeKeyHex(),
          ]);
          if (cancelled) return;
          setDeviceId(id);
          setMode(getSyncMode());
          setDesktopUrl(getDesktopSyncUrl());
          setPairingSecretState(secret ?? "");
          setHasE2eeKey(Boolean(e2eeKeyHex));
          setWifiOnly(getWifiOnlyUploads());
          if (credentials) {
            setSupabaseUrl(credentials.projectUrl);
            setSupabaseKey(credentials.publishableKey);
            setHasStoredSupabase(true);
            const info = await getSupabaseSessionInfo(credentials);
            if (!cancelled) setSessionInfo(info);
          } else {
            setHasStoredSupabase(false);
            setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
          }
          refreshLocalState();
        } catch (focusError) {
          if (!cancelled) {
            setError(plainError(focusError, "Could not load your sync settings. Try again."));
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [refreshLocalState]),
  );

  useEffect(() => {
    const result = liveSync.lastResult;
    if (!result) return;
    const activity =
      result.desktop.pullReceived +
      result.desktop.pushedChanges +
      (result.cloud ? result.cloud.pullReceived + result.cloud.pushedChanges : 0);
    if (activity > 0) refreshLocalState();
  }, [liveSync.lastResult, liveSync.lastSyncedAt, refreshLocalState]);

  useEffect(() => {
    if (liveSync.mode === "local_only") return;
    if (liveSync.status === "success" && liveSync.lastSyncedAt) {
      setPeerState("online");
      setPeerDetail(`Connected · last sync ${formatSyncTime(liveSync.lastSyncedAt)}`);
    } else if (liveSync.status === "error" && liveSync.lastError) {
      setPeerState("offline");
      setPeerDetail(
        plainError(
          liveSync.lastError,
          "Could not reach the desktop. Check that the desktop app is open and on the same network, then try again.",
        ),
      );
    }
  }, [liveSync.lastError, liveSync.lastSyncedAt, liveSync.mode, liveSync.status]);

  const applyMode = (next: SyncMode) => {
    setMode(next);
    setSyncMode(next);
    void syncBackgroundTaskForMode(next);
    setFeedback(null);
    if (next !== "local_only") triggerLiveSync();
  };

  const normalizeDesktopUrl = (): string => {
    const url = desktopUrl.trim().replace(/\/+$/, "");
    if (!DESKTOP_URL_PATTERN.test(url)) {
      throw new Error("Enter the desktop address starting with http:// or https://, for example http://100.64.0.10:47821.");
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
      if (!isValidPairingSecret(secret)) {
        throw new Error("Pairing code must be 16 to 256 characters with no spaces.");
      }
      setDesktopSyncUrl(url);
      setDesktopUrl(url);
      await setPairingSecret(secret);
      setFeedback("Desktop connection saved on this device.");
    } catch (saveError) {
      setError(plainError(saveError, "Could not save the desktop connection. Try again."));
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
      setError(plainError(checkError, "Enter a valid desktop address and try again."));
      return;
    }
    setPeerState("checking");
    setPeerDetail("Checking connection…");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${url}/v1/health`, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await response.json();
      setPeerState("online");
      setPeerDetail("Desktop found and ready to sync.");
    } catch (checkError) {
      setPeerState("offline");
      setPeerDetail(
        plainError(
          checkError,
          "Could not reach the desktop. Check that the desktop app is open and on the same network, then try again.",
        ),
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
        throw new Error("Sync is off. Choose Desktop sync or Desktop + cloud to turn it on.");
      }
      const url = normalizeDesktopUrl();
      const secret = pairingSecret.trim();
      if (!isValidPairingSecret(secret)) {
        throw new Error("Enter a valid pairing code before syncing.");
      }
      setDesktopSyncUrl(url);
      await setPairingSecret(secret);
      const result = await runLiveP2PSync({
        manual: true,
        mode: activeMode,
        desktopUrl: url,
        pairingSecret: secret,
      });
      if (!result) {
        throw new Error("Sync did not run. Check the desktop connection settings.");
      }
      setPeerState("online");
      setPeerDetail("Connected to your desktop");
      const parts: string[] = [
        `Received ${copy.changes.count(result.desktop.pullReceived)} from desktop and sent ${copy.changes.count(result.desktop.pushedChanges)}`,
      ];
      if (result.desktop.conflictsResolved > 0) {
        parts.push(copy.changes.mergedConflicts(result.desktop.conflictsResolved));
      }
      if (result.desktop.mediaUploaded > 0) {
        parts.push(
          `uploaded ${result.desktop.mediaUploaded} receipt ${
            result.desktop.mediaUploaded === 1 ? "photo" : "photos"
          }`,
        );
      } else if (result.desktop.mediaAlreadyPresent > 0) {
        parts.push(
          `${result.desktop.mediaAlreadyPresent} receipt ${
            result.desktop.mediaAlreadyPresent === 1 ? "photo" : "photos"
          } already on desktop`,
        );
      }
      if (result.desktop.mediaErrors.length > 0) {
        parts.push("some receipt photos could not be sent");
      }
      if (result.cloud) {
        parts.push(
          `Received ${copy.changes.count(result.cloud.pullReceived)} from cloud and sent ${copy.changes.count(result.cloud.pushedChanges)}`,
        );
        if (result.cloud.conflictsResolved > 0) {
          parts.push(copy.changes.mergedConflicts(result.cloud.conflictsResolved));
        }
      }
      setFeedback(parts.join(" · "));
    } catch (syncError) {
      setError(
        plainError(
          syncError,
          "Sync could not finish. Check that the desktop app is open and on the same network, then try again.",
        ),
      );
    } finally {
      refreshLocalState();
      setSyncing(false);
    }
  };

  const openScanner = async () => {
    setScannerError(null);
    scanLockedRef.current = false;
    setScanLocked(false);
    setScannerOpen(true);
    if (!cameraPermission?.granted) {
      try {
        await requestCameraPermission();
      } catch (permissionError) {
        setScannerError(
          permissionError instanceof Error ? permissionError.message : String(permissionError),
        );
      }
    }
  };

  const closeScanner = () => {
    setScannerOpen(false);
    setScannerError(null);
    scanLockedRef.current = false;
    setScanLocked(false);
  };

  const handleScanAgain = () => {
    setScannerError(null);
    scanLockedRef.current = false;
    setScanLocked(false);
  };

  const pairFromQr = async (raw: string) => {
    if (/^pita:\/\/cloud\b/i.test(raw.trim())) {
      const parsedCloud = parseCloudQr(raw);
      if (!parsedCloud.ok) {
        setScannerError(parsedCloud.error);
        return;
      }
      try {
        const previous = await loadSupabaseCredentials();
        const saved = await saveSupabaseCredentials({
          projectUrl: parsedCloud.payload.projectUrl,
          publishableKey: parsedCloud.payload.publishableKey,
        });
        if (
          previous &&
          (previous.projectUrl !== saved.projectUrl ||
            previous.publishableKey !== saved.publishableKey)
        ) {
          await clearSupabaseSession();
        }
        const keyHex = deriveSyncKeyHex(parsedCloud.payload.passphrase, saved.projectUrl);
        await saveCloudE2eeKeyHex(keyHex);
        resetPitaSupabaseClient();
        setScannerOpen(false);
        setScannerError(null);
        setCloudError(null);
        setSupabaseUrl(saved.projectUrl);
        setSupabaseKey(saved.publishableKey);
        setHasStoredSupabase(true);
        setHasE2eeKey(true);
        setPassphrase("");
        const info = await getSupabaseSessionInfo(saved);
        setSessionInfo(info);
        setCloudMessage(
          "Cloud settings imported from QR. Sign in to Supabase on this phone to start cloud sync.",
        );
      } catch (pairCloudError) {
        setScannerError(plainError(pairCloudError, "Could not import cloud settings from QR."));
      } finally {
        scanLockedRef.current = false;
        setScanLocked(false);
      }
      return;
    }

    const parsed = parsePairingQr(raw);
    if (!parsed.ok) {
      setScannerError(SCAN_QR_ERROR);
      return;
    }

    const { endpoint, secret } = parsed.payload;
    setScannerOpen(false);
    setScannerError(null);
    setError(null);
    setFeedback(null);
    setPeerState("checking");
    setPeerDetail("Checking the desktop connection…");

    try {
      const id = deviceId || (await getOrCreateDeviceId());
      setDesktopSyncUrl(endpoint);
      setDesktopUrl(endpoint);
      await setPairingSecret(secret);
      setPairingSecretState(secret);
      const nextMode = getSyncMode() === "local_only" ? "tailscale_only" : getSyncMode();
      setSyncMode(nextMode);
      setMode(nextMode);

      const client = createDesktopP2PClient({
        baseUrl: endpoint,
        localDeviceId: id,
        pairingSecret: secret,
      });
      await client.verifyPairing(5000);
      setPeerState("online");
      setPeerDetail("Connected to your desktop");
      setFeedback("Paired with your desktop. Your changes will sync automatically.");
      triggerLiveSync();
    } catch (pairError) {
      setPeerState("offline");
      setPeerDetail(
        plainError(
          pairError,
          "Could not reach the desktop. Check that the desktop app is open and on the same network, then try again.",
        ),
      );
      setError(
        "Pairing code saved, but Pita could not connect to the desktop. Check that the desktop app is open and on the same network, then try again.",
      );
    } finally {
      scanLockedRef.current = false;
      setScanLocked(false);
    }
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    if (scanLockedRef.current) return;
    scanLockedRef.current = true;
    setScanLocked(true);
    void pairFromQr(data);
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

  const loadSavedCloud = async () => {
    const credentials = await loadSupabaseCredentials();
    if (!credentials) {
      throw new Error("Save your project address and publishable key first.");
    }
    return credentials;
  };

  const persistCloudInputs = async () => {
    const previous = await loadSupabaseCredentials();
    const saved = await saveSupabaseCredentials({
      projectUrl: supabaseUrl,
      publishableKey: supabaseKey,
    });
    const projectChanged =
      !previous ||
      previous.projectUrl !== saved.projectUrl ||
      previous.publishableKey !== saved.publishableKey;
    if (projectChanged && previous) {
      await clearSupabaseSession();
      await clearCloudE2eeKey();
    }
    resetPitaSupabaseClient();
    setSupabaseUrl(saved.projectUrl);
    setSupabaseKey(saved.publishableKey);
    setHasStoredSupabase(true);
    return { saved, projectChanged };
  };

  const handleSaveCloud = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const { saved, projectChanged } = await persistCloudInputs();
      if (projectChanged) {
        setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
        setHasE2eeKey(false);
      }
      const info = await getSupabaseSessionInfo(saved);
      setSessionInfo(info);
      setCloudMessage("Cloud sync settings saved on this device.");
    } catch (saveError) {
      setCloudError(plainCloudError(saveError));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSignIn = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const { saved, projectChanged } = await persistCloudInputs();
      if (projectChanged) {
        setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
        setHasE2eeKey(false);
      }
      const info = await signInWithSupabasePassword({
        projectUrl: saved.projectUrl,
        publishableKey: saved.publishableKey,
        email,
        password,
      });
      setSessionInfo(info);
      setPassword("");
      setCloudMessage(info.email ? `Signed in as ${info.email}.` : "Signed in to Supabase.");
    } catch (signInError) {
      setCloudError(plainCloudError(signInError));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSignUp = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const { saved, projectChanged } = await persistCloudInputs();
      if (projectChanged) {
        setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
        setHasE2eeKey(false);
      }
      const result = await signUpWithSupabasePassword({
        projectUrl: saved.projectUrl,
        publishableKey: saved.publishableKey,
        email,
        password,
      });
      setSessionInfo(result.info);
      setPassword("");
      setCloudMessage(
        result.needsEmailConfirmation
          ? "Account created. Check your email to confirm, then sign in."
          : "Account created and signed in.",
      );
    } catch (signUpError) {
      setCloudError(plainCloudError(signUpError));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSignOut = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const credentials = await loadSavedCloud();
      await signOutSupabase(credentials);
      resetPitaSupabaseClient();
      setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
      setCloudMessage("Signed out of Supabase. Cloud sync is paused until you sign in again.");
    } catch (signOutError) {
      setCloudError(plainError(signOutError, "Could not sign out. Try again."));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSavePassphrase = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      const keyHex = deriveSyncKeyHex(passphrase, supabaseUrl);
      await saveCloudE2eeKeyHex(keyHex);
      setHasE2eeKey(true);
      setPassphrase("");
      setCloudMessage(
        "Encryption passphrase saved. Use the same passphrase on every device that syncs to this cloud project.",
      );
    } catch (passphraseError) {
      setCloudError(plainError(passphraseError, "Could not save the encryption passphrase."));
    } finally {
      setCloudBusy(false);
    }
  };

  const toggleWifiOnly = () => {
    const next = !wifiOnly;
    setWifiOnly(next);
    setWifiOnlyUploads(next);
  };

  const handleDisconnectCloud = async () => {
    setCloudBusy(true);
    setCloudError(null);
    setCloudMessage(null);
    try {
      await clearSupabaseCredentials();
      resetPitaSupabaseClient();
      setHasStoredSupabase(false);
      setHasE2eeKey(false);
      setSessionInfo({ signedIn: false, email: null, userId: null, expiresAt: null });
      setSupabaseUrl("");
      setSupabaseKey("");
      setEmail("");
      setPassword("");
      setPassphrase("");
      applyMode("local_only");
      setCloudMessage("Cloud sync disconnected. This device is back on local-only mode and your data did not change.");
    } catch (disconnectError) {
      setCloudError(plainError(disconnectError, "Could not disconnect cloud sync. Try again."));
    } finally {
      setCloudBusy(false);
    }
  };

  const peerDotColor =
    peerState === "online"
      ? palette.positive
      : peerState === "offline"
        ? palette.negative
        : peerState === "checking"
          ? palette.warning
          : palette.muted;
  const liveSyncDotColor =
    mode === "local_only"
      ? palette.muted
      : liveSync.status === "success"
        ? palette.positive
        : liveSync.status === "syncing"
          ? palette.warning
          : liveSync.status === "error"
            ? palette.negative
            : palette.muted;
  const liveSyncLabel =
    mode === "local_only"
      ? "Local only"
      : liveSync.status === "syncing"
        ? copy.sync.syncingChanges
        : liveSync.status === "success"
          ? copy.sync.syncedAt(formatSyncTime(liveSync.lastSyncedAt))
          : liveSync.status === "error"
            ? copy.sync.needsAttention
            : copy.sync.waitingForDesktop;
  const liveSyncConflicts = liveSync.lastResult?.conflictsResolved ?? 0;

  return (
    <View className="flex-1 bg-canvas">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 20, paddingBottom: 32, gap: 20 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        <View className="gap-3 rounded-xl border border-line bg-surface p-4">
          <View className="flex-row items-center gap-2">
            <Palette size={16} color={palette.accent} />
            <Text className="text-base font-semibold text-ink">{copy.appearance.title}</Text>
          </View>
          <Text className="text-xs text-muted">{copy.appearance.hint}</Text>
          <View className="flex-row gap-2">
            {THEME_OPTIONS.map((option) => {
              const active = preference === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setPreference(option.value)}
                  className={`flex-1 items-center rounded-lg border py-2 active:opacity-80 ${
                    active ? "border-accent bg-accent-soft" : "border-line bg-canvas"
                  }`}
                >
                  <Text
                    className={`text-sm font-semibold ${
                      active ? "text-accent" : "text-ink"
                    }`}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View className="rounded-xl border border-line bg-surface p-4">
          <SectionTitle>This phone</SectionTitle>
          <Text className="mt-2 text-sm font-semibold text-ink">
            {copy.protection.protectedOnDevice}
          </Text>
          <Text className="mt-1 text-xs text-muted">
            {copy.changes.waitingToSync(localChanges)}
          </Text>
          <View className="mt-3 flex-row flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-3">
            <View className="flex-row items-center gap-1.5">
              <View className="h-2 w-2 rounded-full" style={{ backgroundColor: liveSyncDotColor }} />
              <Text className="text-xs font-medium text-ink">{liveSyncLabel}</Text>
            </View>
            {mode !== "local_only" && localChanges > 0 ? (
              <Text className="text-xs text-muted">{copy.changes.waitingToSync(localChanges)}</Text>
            ) : null}
          </View>
          {liveSyncConflicts > 0 ? (
            <Text selectable className="mt-1.5 text-xs text-muted">
              Last sync: {copy.changes.mergedConflicts(liveSyncConflicts)}.
            </Text>
          ) : null}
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
                    {active ? <Check size={16} color={palette.accent} /> : null}
                  </View>
                  <Text className="mt-1 text-xs leading-4 text-muted">{option.description}</Text>
                </Pressable>
              );
            })}
          </View>
          {mode !== "local_only" ? (
            <Text className="text-[11px] leading-4 text-muted">
              Background sync runs while the phone is locked. While sync is on, Pita keeps a
              device-only copy of the database key that works after the first unlock. Turn sync
              off to remove that copy.
            </Text>
          ) : null}
        </View>

        <View className="gap-3 rounded-xl border border-line bg-surface p-4">
          <View className="flex-row items-center gap-2">
            <Laptop size={16} color={palette.accent} />
            <Text className="text-base font-semibold text-ink">{copy.sync.desktopName}</Text>
          </View>
          <Text className="text-xs leading-4 text-muted">
            Scan the QR code on your desktop, or enter its address and pairing code below.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void openScanner()}
            className="flex-row items-center justify-center gap-2 rounded-xl bg-accent py-3 active:opacity-85"
          >
            <QrCode size={17} color={palette.onAccent} />
            <Text className="text-sm font-semibold text-accent-foreground">Scan desktop QR code</Text>
          </Pressable>
          <View className="flex-row items-center gap-2">
            <View className="h-px flex-1 bg-line" />
            <Text className="text-[11px] text-muted">or enter manually</Text>
            <View className="h-px flex-1 bg-line" />
          </View>
          <TextInput
            value={desktopUrl}
            onChangeText={setDesktopUrl}
            placeholder="http://100.64.0.10:47821"
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            className="rounded-xl border border-line bg-canvas px-4 py-3 font-mono text-sm text-ink"
            accessibilityLabel="Desktop address"
          />
          <SecretInput
            value={pairingSecret}
            onChangeText={setPairingSecretState}
            visible={showPairingSecret}
            onToggleVisible={() => setShowPairingSecret((current) => !current)}
            placeholder="Pairing code (16+ characters)"
            accessibilityLabel="Pairing code"
          />
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              disabled={savingPeer}
              onPress={() => void savePeerSettings()}
              className="flex-1 items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
            >
              <Text className="text-sm font-semibold text-ink">
                {savingPeer ? "Saving…" : "Save desktop"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => void checkPeer()}
              className="flex-1 flex-row items-center justify-center gap-2 rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted"
            >
              {peerState === "online" ? (
                <Wifi size={16} color={palette.positive} />
              ) : peerState === "offline" ? (
                <WifiOff size={16} color={palette.negative} />
              ) : (
                <RefreshCw size={15} color={palette.muted} />
              )}
              <Text className="text-sm font-semibold text-ink">
                {peerState === "checking" ? "Checking…" : "Check connection"}
              </Text>
            </Pressable>
          </View>
          <View className="flex-row items-center gap-2">
            <View className="h-2 w-2 rounded-full" style={{ backgroundColor: peerDotColor }} />
            <Text selectable className="flex-1 text-xs text-muted">
              {peerState === "idle"
                ? "Connection not checked yet. Save, then check the connection."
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
                <ActivityIndicator size="small" color={palette.onAccent} />
              ) : (
                <RefreshCw size={17} color={palette.onAccent} strokeWidth={2.2} />
              )}
              <Text className="text-sm font-semibold text-accent-foreground">
                {syncing ? copy.sync.syncingChanges : copy.sync.syncNow}
              </Text>
            </Pressable>
          </Animated.View>
          {mode === "local_only" ? (
            <Text className="text-center text-xs text-muted">
              Choose Desktop sync or Desktop + cloud to turn on sync.
            </Text>
          ) : null}
        </View>

        {feedback ? (
          <View className="flex-row items-start gap-2 rounded-xl bg-positive-soft px-3 py-3">
            <Check size={17} color={palette.positive} />
            <Text selectable className="flex-1 text-sm text-positive">
              {feedback}
            </Text>
          </View>
        ) : null}
        {error ? (
          <View className="flex-row items-start gap-2 rounded-xl bg-negative-soft px-3 py-3">
            <CircleAlert size={17} color={palette.negative} />
            <Text selectable className="flex-1 text-sm text-negative">
              {error}
            </Text>
          </View>
        ) : null}

        <View className="gap-3 rounded-xl border border-line bg-surface p-4">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-2">
              <Cloud size={16} color={palette.info} />
              <Text className="text-base font-semibold text-ink">Cloud sync (optional)</Text>
            </View>
            {hasStoredSupabase ? (
              <View className="rounded-full bg-positive-soft px-2 py-0.5">
                <Text className="text-[10px] font-semibold text-positive">Connected</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-xs leading-4 text-muted">
            Connect your own Supabase project for optional cloud sync. Use the publishable
            key that starts with sb_publishable_. Never paste a secret or service key here.
          </Text>
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              onPress={() => void openScanner()}
              className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted"
            >
              <QrCode size={15} color={palette.accent} />
              <Text className="text-xs font-semibold text-ink">Scan cloud QR</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void Share.share({ title: "Pita Supabase setup SQL", message: CLOUD_SETUP_SQL }).catch(
                  (shareError: unknown) => setCloudError(plainError(shareError, "Could not share the setup SQL.")),
                );
              }}
              className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted"
            >
              <Text className="text-xs font-semibold text-ink">Export setup SQL</Text>
            </Pressable>
          </View>
          <TextInput
            value={supabaseUrl}
            onChangeText={setSupabaseUrl}
            placeholder="https://your-project.supabase.co"
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            className="rounded-xl border border-line bg-canvas px-4 py-3 font-mono text-sm text-ink"
            accessibilityLabel="Supabase project address"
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
              <Text className="text-sm font-semibold text-accent-foreground">Save</Text>
            </Pressable>
          </View>
          {hasStoredSupabase ? (
            <View className="gap-2 rounded-xl border border-line bg-canvas p-3">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-xs font-semibold text-ink">Supabase account</Text>
                <Text className={`text-[11px] font-semibold ${sessionInfo.signedIn ? "text-positive" : "text-muted"}`}>
                  {sessionInfo.signedIn
                    ? `Signed in${sessionInfo.email ? ` · ${sessionInfo.email}` : ""}`
                    : "Not signed in"}
                </Text>
              </View>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                placeholderTextColor={palette.muted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                className="rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink"
                accessibilityLabel="Supabase email"
              />
              <SecretInput
                value={password}
                onChangeText={setPassword}
                visible={showPassword}
                onToggleVisible={() => setShowPassword((current) => !current)}
                placeholder="Supabase password"
                accessibilityLabel="Supabase password"
              />
              <View className="flex-row gap-2">
                <Pressable
                  accessibilityRole="button"
                  disabled={cloudBusy}
                  onPress={() => void handleSignIn()}
                  className="flex-1 items-center rounded-xl bg-accent py-2.5 active:opacity-85 disabled:opacity-60"
                >
                  <Text className="text-sm font-semibold text-accent-foreground">Sign in</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={cloudBusy}
                  onPress={() => void handleSignUp()}
                  className="flex-1 items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
                >
                  <Text className="text-sm font-semibold text-ink">Create account</Text>
                </Pressable>
              </View>
              {sessionInfo.signedIn ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={cloudBusy}
                  onPress={() => void handleSignOut()}
                  className="items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
                >
                  <Text className="text-sm font-semibold text-ink">Sign out</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {hasStoredSupabase ? (
            <View className="gap-2 rounded-xl border border-line bg-canvas p-3">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-xs font-semibold text-ink">Cloud encryption</Text>
                <Text className={`text-[11px] font-semibold ${hasE2eeKey ? "text-positive" : "text-warning"}`}>
                  {hasE2eeKey ? "Passphrase saved" : "Passphrase needed"}
                </Text>
              </View>
              <Text className="text-[11px] leading-4 text-muted">
                Values and receipt photos are encrypted on this device before upload. Use the same
                passphrase on every device for this project.
              </Text>
              <SecretInput
                value={passphrase}
                onChangeText={setPassphrase}
                visible={showPassphrase}
                onToggleVisible={() => setShowPassphrase((current) => !current)}
                placeholder="Sync passphrase (12+ characters)"
                accessibilityLabel="Cloud encryption passphrase"
              />
              <Pressable
                accessibilityRole="button"
                disabled={cloudBusy || passphrase.length === 0}
                onPress={() => void handleSavePassphrase()}
                className="items-center rounded-xl border border-line bg-surface py-2.5 active:bg-surface-muted disabled:opacity-60"
              >
                <Text className="text-sm font-semibold text-ink">Save passphrase</Text>
              </Pressable>
            </View>
          ) : null}

          {hasStoredSupabase ? (
            <Pressable
              accessibilityRole="button"
              disabled={cloudBusy}
              onPress={toggleWifiOnly}
              className="flex-row items-center justify-between rounded-xl border border-line bg-canvas px-3 py-2.5 active:bg-surface-muted"
            >
              <Text className="text-xs font-medium text-ink">Upload receipts on Wi-Fi only</Text>
              <Text className={`text-[11px] font-semibold ${wifiOnly ? "text-positive" : "text-muted"}`}>
                {wifiOnly ? "On" : "Off"}
              </Text>
            </Pressable>
          ) : null}

          {hasStoredSupabase ? (
            <Pressable
              accessibilityRole="button"
              disabled={cloudBusy}
              onPress={() => void handleDisconnectCloud()}
              className="flex-row items-center justify-center gap-1.5 rounded-xl border border-line py-2.5 active:bg-negative-soft disabled:opacity-60"
            >
              <Unplug size={15} color={palette.negative} />
              <Text className="text-sm font-semibold text-negative">Disconnect cloud sync</Text>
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

        <View className="gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showAdvanced }}
            onPress={() => setShowAdvanced((current) => !current)}
            className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 active:bg-surface-muted"
          >
            <Text className="text-sm font-semibold text-ink">{copy.advanced.title}</Text>
            <Text className="text-xs text-muted">
              {showAdvanced ? copy.advanced.hide : copy.advanced.show}
            </Text>
          </Pressable>
          {showAdvanced ? (
            <View className="gap-4 rounded-xl border border-line bg-surface p-4">
              <View>
                <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Device ID
                </Text>
                <Text selectable className="mt-1 font-mono text-xs text-ink">
                  {deviceId || "Loading device id…"}
                </Text>
              </View>
              <View>
                <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Local storage
                </Text>
                <Text className="mt-1 text-xs text-muted">{copy.advanced.sqlcipher}</Text>
                <Text className="mt-1 text-xs text-muted">
                  {copy.changes.pendingDeltas(localChanges)} · outbox table hlc_changes
                </Text>
              </View>
              <View>
                <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Protocol
                </Text>
                <Text className="mt-1 text-xs leading-4 text-muted">{copy.advanced.transport}</Text>
                <Text className="mt-1 text-xs text-muted">
                  Last error: {liveSync.lastError ?? "none"}
                </Text>
              </View>
              <View>
                <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Sync cursors
                </Text>
                {cursors.length === 0 ? (
                  <Text className="mt-1 text-xs text-muted">
                    No sync cursors recorded. The first completed sync writes one per peer.
                  </Text>
                ) : (
                  <View className="mt-1 gap-2">
                    {cursors.map((cursor) => (
                      <View key={cursor.peerKey} className="gap-1 border-b border-line pb-2 last:border-b-0 last:pb-0">
                        <View className="flex-row items-center justify-between">
                          <Text className="flex-1 pr-3 font-mono text-xs font-semibold text-ink" numberOfLines={1}>
                            {cursor.peerKey}
                          </Text>
                          <Text className="text-xs text-muted">
                            {formatSyncTime(cursor.lastSuccessAt)}
                          </Text>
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
            </View>
          ) : null}
        </View>
      </ScrollView>
      <BottomNav />

      <Modal
        visible={scannerOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        statusBarTranslucent
        onRequestClose={closeScanner}
      >
        <View
          className="flex-1"
          style={{ paddingTop: insets.top, backgroundColor: darkColors.canvas }}
        >
          <View className="flex-row items-center justify-between px-5 py-4">
            <View className="flex-1 pr-3">
              <Text className="text-base font-semibold text-white">Scan Pita QR code</Text>
              <Text className="mt-0.5 text-xs text-white/65">
                Scan the desktop pairing QR code, or a cloud pairing QR code from desktop Sync.
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close QR scanner"
              onPress={closeScanner}
              className="h-10 w-10 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
            >
              <X size={20} color={darkColors.ink} />
            </Pressable>
          </View>

          {!cameraPermission?.granted ? (
            <View className="flex-1 items-center justify-center gap-4 px-8 pb-10">
              <View className="h-16 w-16 items-center justify-center rounded-full bg-white/10">
                <Camera size={28} color={darkColors.ink} />
              </View>
              <Text selectable className="text-center text-sm leading-5 text-white">
                Pita needs camera access to scan the QR code on your desktop.
              </Text>
              {cameraPermission?.canAskAgain === false ? (
                <Text selectable className="text-center text-xs leading-4 text-white/60">
                  Camera access is blocked. Enable Camera for Pita in system settings, then try
                  again.
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => void requestCameraPermission()}
                className="rounded-xl border border-line bg-surface px-5 py-3 active:opacity-85"
              >
                <Text className="text-sm font-semibold text-ink">Allow camera</Text>
              </Pressable>
              <Text className="text-center text-xs leading-4 text-white/60">
                The QR code contains your pairing code. Scan only your own desktop.
              </Text>
            </View>
          ) : (
            <View className="flex-1">
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={scanLocked ? undefined : handleBarcodeScanned}
              />
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center px-8"
              >
                <View className="h-64 w-64 rounded-3xl border-2 border-white/90" />
              </View>
              <View
                className="absolute bottom-0 left-0 right-0 gap-3 px-6"
                style={{ paddingBottom: Math.max(insets.bottom, 20) + 8 }}
              >
                {scannerError ? (
                  <View className="rounded-xl border border-negative/30 bg-black/70 px-4 py-3">
                    <Text selectable className="text-center text-sm text-white">
                      {scannerError}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={handleScanAgain}
                      className="mt-3 items-center rounded-lg border border-line bg-surface py-2.5 active:opacity-85"
                    >
                      <Text className="text-sm font-semibold text-ink">Scan again</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View className="rounded-xl bg-black/65 px-4 py-3">
                    <Text className="text-center text-sm text-white">
                      Align the desktop QR code inside the frame.
                    </Text>
                    <Text className="mt-1 text-center text-xs leading-4 text-white/65">
                      Pita saves the desktop address and pairing code on this phone, then checks
                      the connection.
                    </Text>
                  </View>
                )}
              </View>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}
