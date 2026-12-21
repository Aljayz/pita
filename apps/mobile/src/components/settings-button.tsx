import { useRouter, type Href } from "expo-router";
import { Settings } from "lucide-react-native";
import { useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { getLiveSyncSnapshot, subscribeLiveSync } from "../sync/live-sync";
import { shouldShowSettingsSyncDot } from "../sync/sync-policy";
import { useTheme } from "../theme/theme";

/** Header gear that opens Settings. Shows an amber dot only while waiting. */
export function SettingsGearButton() {
  const router = useRouter();
  const { palette } = useTheme();
  const liveSync = useSyncExternalStore(subscribeLiveSync, getLiveSyncSnapshot);
  const showDot = shouldShowSettingsSyncDot(liveSync.mode, liveSync.uiStatus);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={showDot ? "Settings, sync waiting" : "Settings"}
      onPress={() => router.push("/settings/sync" as Href)}
      className="h-11 w-11 items-center justify-center rounded-full active:bg-surface-muted"
    >
      <Settings size={23} color={palette.ink} strokeWidth={1.9} />
      {showDot ? (
        <View
          className="absolute right-[9px] top-[9px] h-2 w-2 rounded-full border"
          style={{ backgroundColor: palette.warning, borderColor: palette.canvas }}
        />
      ) : null}
    </Pressable>
  );
}
