import type { HealthReport, StorageReport } from "./api";
import type { Tone } from "./components/Figures";

/** How full the disk is and what to say about it, or null when the system doesn't report its size. */
export function diskState(disk: StorageReport["disk"], health?: HealthReport): { ratio: number; used: number; total: number; free: number; tone: Tone; text: string } | null {
  const { totalBytes: total, freeBytes: free } = disk;
  if (!total || free === undefined) return null;
  const used = Math.max(0, total - free);
  const ratio = used / total;
  const tone: Tone = health?.checks.disk.ok === false || ratio >= 0.9 ? "critical" : ratio >= 0.8 ? "warning" : "good";
  const text = tone === "critical" ? "Almost full: free some space soon" : tone === "warning" ? "Getting full" : "Plenty of room";
  return { ratio, used, total, free, tone, text };
}

/** Records grouped by time left, soonest first. */
export function expiryRows(expiry: StorageReport["usage"]["expiry"]) {
  return [
    { name: "Within an hour", value: expiry.withinHour },
    { name: "1 to 24 hours", value: expiry.withinDay },
    { name: "1 to 7 days", value: expiry.withinWeek },
    { name: "Later", value: expiry.later },
    { name: "Never", value: expiry.never }
  ];
}
