import { Text, View } from "react-native";
import { getSyncLabel, type SyncUiStatus } from "../sync/sync-policy";
import { useTheme } from "../theme/theme";

export type SyncStatusDisplay = SyncUiStatus | "local_only";

interface SyncStatusLabelProps {
  status: SyncStatusDisplay;
  variant: "hero" | "card";
  /** Overview keeps the device-protection line for local-only mode. */
  localOnlyLabel?: string;
}

/**
 * Quiet connection label shared by Overview and Sync.
 * "Synced" when connected, "Waiting..." when not connected, and no label
 * while syncing. The fixed-height slot keeps surrounding controls still.
 */
export function SyncStatusLabel({
  status,
  variant,
  localOnlyLabel = "Local only",
}: SyncStatusLabelProps) {
  const { palette } = useTheme();
  const hero = variant === "hero";
  const label = status === "local_only" ? localOnlyLabel : getSyncLabel(status);
  const containerClassName = hero
    ? "h-5 flex-1 flex-row items-center gap-1.5 pr-2"
    : "h-5 flex-row items-center gap-1.5";

  if (label === null) {
    // Syncing stays quiet: keep the slot, show nothing.
    return <View className={containerClassName} accessible={false} />;
  }

  const dotColor = hero
    ? status === "local_only"
      ? palette.onAccent
      : status === "connected"
        ? palette.positiveSoft
        : palette.warningSoft
    : status === "local_only"
      ? palette.muted
      : status === "connected"
        ? palette.positive
        : palette.warning;

  const labelClassName = hero
    ? "flex-1 text-[11px] text-accent-foreground/80"
    : "text-xs font-medium text-muted";

  return (
    <View
      className={containerClassName}
      accessible
      accessibilityLabel={`Sync status: ${label}`}
    >
      <View className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: dotColor }} />
      <Text className={labelClassName} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}
