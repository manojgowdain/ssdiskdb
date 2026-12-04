import { useEffect } from "react";
import { api } from "../api";
import { Notice } from "../components/Notice";
import { useLoader } from "../session";

function bytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function Overview() {
  const { data: stats, error, reload } = useLoader(() => api.stats(), []);
  useEffect(() => {
    const timer = window.setInterval(reload, 5000);
    return () => window.clearInterval(timer);
  });

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!stats) return <p role="status">Loading…</p>;
  const lookups = (stats.cacheHits ?? 0) + (stats.cacheMisses ?? 0);
  const tiles: Array<[string, string]> = [
    ["Operations / s", String(stats.operationsPerSecond ?? 0)],
    ["Reads", String(stats.reads ?? 0)],
    ["Writes", String(stats.writes ?? 0)],
    ["Deletes", String(stats.deletes ?? 0)],
    ["Cache hit rate", lookups ? `${Math.round(((stats.cacheHits ?? 0) / lookups) * 100)}%` : "—"],
    ["Expired keys", String(stats.expiredKeys ?? 0)],
    ["Bytes read", bytes(stats.bytesRead ?? 0)],
    ["Bytes written", bytes(stats.bytesWritten ?? 0)],
    ["Active connections", String(stats.activeConnections ?? 0)],
    ["TTL sweeps", String(stats.ttlCleanupRuns ?? 0)]
  ];
  return (
    <section className="tiles" aria-label="Server statistics">
      {tiles.map(([label, value]) => (
        <div className="tile" key={label}>
          <span className="tile-label">{label}</span>
          <span className="tile-value">{value}</span>
        </div>
      ))}
    </section>
  );
}
