import { cx } from "./primitives";
import { getSyncLabel, type SyncUiStatus } from "../sync-ui";

/**
 * Quiet connection label shared by Overview and Settings. The fixed-height
 * slot keeps surrounding controls still when the label hides while syncing.
 */
export function SyncStatusLabel({
  status,
  variant = "card",
  className,
}: {
  status: SyncUiStatus;
  variant?: "hero" | "card";
  className?: string;
}) {
  const label = getSyncLabel(status);
  const container = cx(
    "inline-flex h-5 items-center gap-1.5 whitespace-nowrap",
    variant === "hero" ? "text-[11px]" : "text-xs font-medium",
    label === null ? "text-transparent" : status === "connected" ? "text-muted" : "text-warning",
    className,
  );
  return (
    <span
      className={container}
      role="status"
      aria-live="polite"
      aria-label={label ? `Sync status: ${label}` : "Sync status: syncing"}
    >
      {label === null ? null : (
        <>
          <span
            aria-hidden="true"
            className={cx(
              "h-1.5 w-1.5 rounded-full",
              status === "connected" ? "bg-muted/60" : "bg-warning",
            )}
          />
          <span>{label}</span>
        </>
      )}
    </span>
  );
}
