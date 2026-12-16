/** The text form of `ssdiskdb usage`. */
import type { UsageReport } from "../core/usage.ts";

export function formatBytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** Keys can hold terminal control characters; show them escaped. */
const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);

function table(rows: string[][]): string {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => `  ${row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join("  ")}`).join("\n");
}

export function formatUsage(report: UsageReport, storagePath: string): string {
  const share = (value: number) => (report.logicalBytes === 0 ? "0%" : `${Math.round((value / report.logicalBytes) * 100)}%`);
  const { disk, expiry } = report;
  const lines = [
    `Storage used by ${storagePath}`,
    "",
    table([
      ["On disk", formatBytes(disk.totalBytes)],
      ["  data files", formatBytes(disk.dataBytes)],
      ["  write-ahead log", formatBytes(disk.logBytes)],
      ["  accounts and settings", formatBytes(disk.configBytes)],
      ["  other", formatBytes(disk.otherBytes)],
      ["Keys and values, uncompressed", formatBytes(report.logicalBytes)],
      ["Indexes, uncompressed", formatBytes(report.indexBytes)]
    ]),
    ""
  ];
  if (!report.exact) lines.push(`Counting stopped after ${report.records} records: the figures below are lower bounds.`, "");
  if (report.keys === 0) return [...lines, "No keys yet."].join("\n");
  const groupRows = (groups: UsageReport["types"]) => Object.entries(groups)
    .sort(([, a], [, b]) => b.bytes - a.bytes)
    .map(([name, group]) => [printable(name), String(group.keys), formatBytes(group.bytes), share(group.bytes)]);
  lines.push("By type", table([["type", "keys", "size", "share"], ...groupRows(report.types)]), "");
  if (Object.keys(report.namespaces).length > 1) {
    lines.push("By namespace", table([["namespace", "keys", "size", "share"], ...groupRows(report.namespaces)]), "");
  }
  lines.push("Largest keys", table([
    ["key", "type", "size"],
    ...report.largest.map((key) => [
      printable(key.namespace === "Local" ? key.key : `${key.namespace} / ${key.key}`).slice(0, 60),
      key.type,
      formatBytes(key.bytes)
    ])
  ]), "");
  lines.push("Records by time left", table([
    ["under 1 hour", String(expiry.withinHour)],
    ["1 to 24 hours", String(expiry.withinDay)],
    ["1 to 7 days", String(expiry.withinWeek)],
    ["over 7 days", String(expiry.later)],
    ["never expires", String(expiry.never)]
  ]));
  return lines.join("\n");
}
