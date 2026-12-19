const shortDateFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const syncTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatShortDate(ms: number): string {
  return shortDateFormatter.format(new Date(ms));
}

export function formatSyncTime(ms: number | null): string {
  if (ms === null) return "Never";
  const diff = Math.max(0, Date.now() - ms);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return syncTimeFormatter.format(new Date(ms));
}

export function formatDueLabel(daysUntil: number): string {
  if (daysUntil <= 0) return "Due today";
  if (daysUntil === 1) return "Tomorrow";
  return `In ${daysUntil} days`;
}

export function formatShortHash(hash: string, length: number = 12): string {
  return hash.length <= length ? hash : `${hash.slice(0, length)}…`;
}
