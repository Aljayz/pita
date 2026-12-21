/**
 * Shared plain-language UI copy for Project Pita.
 *
 * Default UI copy avoids technical terms. Technical wording lives only in the
 * Advanced / Diagnostics section on the Sync screen.
 */

export const copy = {
  protection: {
    protectedOnDevice: "Protected on this device",
    localOnly: "Local only · Protected on this device",
    desktopStorage: "Your records stay on this computer until you choose to sync.",
    openingLedger: "Opening your ledger…",
    cannotOpenTitle: "Pita could not open your data",
    cannotOpenBody:
      "Restart Pita. If the problem continues, reinstall the latest version. Your data stays on this device.",
  },
  changes: {
    count(count: number): string {
      return `${count} ${count === 1 ? "change" : "changes"}`;
    },
    waitingToSync(count: number): string {
      if (count <= 0) return "No changes waiting to sync";
      return count === 1 ? "1 change waiting to sync" : `${count} changes waiting to sync`;
    },
    pendingDeltas(count: number): string {
      return count === 1 ? "1 pending local delta" : `${count} pending local deltas`;
    },
    mergedConflicts(count: number): string {
      return count === 1 ? "merged 1 conflicting edit" : `merged ${count} conflicting edits`;
    },
    conflictReview(count: number): string {
      return count === 1
        ? "1 conflicting edit needs review"
        : `${count} conflicting edits need review`;
    },
  },
  sync: {
    waitingForDesktop: "Waiting for your desktop",
    syncingChanges: "Syncing changes…",
    needsAttention: "Sync needs attention",
    syncedAt(time: string): string {
      return `Synced ${time}`;
    },
    syncNow: "Sync now",
    desktopName: "Your desktop",
    pairingCode: "Pairing code",
  },
  appearance: {
    title: "Appearance",
    hint: "Follows your device setting.",
    system: "System",
    light: "Light",
    dark: "Dark",
  },
  advanced: {
    title: "Advanced / Diagnostics",
    show: "Show",
    hide: "Hide",
    sqlcipher: "SQLCipher AES-256 local DB",
    transport:
      "Field-level LWW HLC deltas over HMAC-SHA256 signed P2P requests (X-Device-Id / X-Timestamp / X-Signature); receipt media stored by SHA-256 content address; sync cursors track per-peer pull/push HLC positions.",
  },
} as const;

export const SCAN_QR_ERROR =
  "That QR code is not a Pita desktop pairing code. On your desktop, open Sync, select Show pairing QR code, then scan it again.";

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message ?? "");
  }
  return error === null || error === undefined ? "" : String(error);
}

/**
 * Map known technical errors to plain, actionable messages.
 * Other messages (such as form validation hints) pass through unchanged.
 */
export function plainError(error: unknown, fallback = "Something went wrong. Try again."): string {
  const message = messageOf(error).trim();
  if (!message) return fallback;
  const lower = message.toLowerCase();

  if (lower.includes("sqlcipher") || lower.includes("encrypted database")) {
    return "Pita could not open its protected data on this device. Restart the app. If the problem continues, reinstall the latest version.";
  }
  if (lower.includes("database is locked") || lower.includes("no sqlcipher key")) {
    return "Pita could not unlock your saved data. Restart the app and try again.";
  }
  if (lower.includes("timed out") || lower.includes("timeout") || lower.includes("abort")) {
    return "The connection timed out. Check that the desktop app is open and on the same network, then try again.";
  }
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("rejected the pairing") ||
    lower.includes("invalid pairing secret") ||
    lower.includes("pairing secret is not configured") ||
    lower.includes("no pairing secret is configured")
  ) {
    return "The desktop did not accept the connection. Check the pairing code on both devices, then try again.";
  }
  if (lower.includes("set a pairing secret")) {
    return "Create a pairing code before turning on sync.";
  }
  if (lower.includes("stored pairing secret")) {
    return "Pita could not read the saved pairing code. Set a new pairing code and try again.";
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("network request failed") ||
    lower.includes("networkerror") ||
    lower.includes("could not reach") ||
    lower.includes("econnrefused")
  ) {
    return "Could not reach the desktop. Check that the desktop app is open and on the same network, then try again.";
  }
  if (lower.includes("failed to bind")) {
    return "Pita could not use that network address. Choose another address and try again.";
  }
  if (
    lower.includes("failed to read") ||
    lower.includes("failed to write") ||
    lower.includes("failed to update") ||
    lower.includes("failed to insert") ||
    lower.includes("failed to append") ||
    lower.includes("hlc_changes") ||
    lower.includes("sqlite") ||
    lower.includes("lock poisoned") ||
    lower.includes("http ") ||
    lower.includes("json") ||
    lower.includes("payload") ||
    lower.includes("desktop pull") ||
    lower.includes("desktop push") ||
    lower.includes("desktop media") ||
    lower.includes("desktop pairing check")
  ) {
    return fallback;
  }
  return message;
}

/** Map Supabase credential/connection errors to plain, actionable messages. */
export function plainCloudError(error: unknown): string {
  const message = messageOf(error).trim();
  const lower = message.toLowerCase();
  if (lower.includes("row-level security") || lower.includes("bypass")) {
    return "Secret keys cannot be used in the app. Use the publishable key from your Supabase project settings (starts with sb_publishable_).";
  }
  if (lower.includes("project url must start with https") || lower.includes("project base url")) {
    return "Enter your Supabase project address starting with https://, for example https://your-project.supabase.co.";
  }
  if (lower.includes("publishable")) return message;
  return "Could not save your cloud settings. Check the project address and publishable key, then try again.";
}
