// Number formatting and scales shared by the Overview charts.

/** Cumulative counters from /api/stats, stamped with when they were read. */
export interface CounterSnapshot { at: number; reads: number; writes: number; deletes: number }

/** Operations per second between two snapshots, stamped with the later one's time. */
export interface RateSample { at: number; reads: number; writes: number; deletes: number }

/** In full under 10,000 (1,284), shortened above it (12.9K, 4.2M). */
export function compact(value: number): string {
  if (Math.abs(value) < 10_000) return Math.round(value).toLocaleString("en-US");
  const [divisor, suffix] = Math.abs(value) < 1_000_000 ? [1_000, "K"] : Math.abs(value) < 1_000_000_000 ? [1_000_000, "M"] : [1_000_000_000, "B"];
  return `${Number((value / divisor).toFixed(1))}${suffix}`;
}

/** A per-second rate: one decimal below 10, whole numbers above. */
export function formatRate(value: number): string {
  if (value === 0) return "0";
  return value < 10 ? String(Number(value.toFixed(1))) : compact(value);
}

export function bytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** Axis ticks from 0 up to a clean value at or above `max`, about `count` steps. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((multiple) => multiple * power).find((candidate) => candidate >= rough)!;
  const steps = Math.ceil(max / step - 1e-9);
  return Array.from({ length: steps + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

/** Per-second rates between two snapshots, or null when no time passed. */
export function toRate(previous: CounterSnapshot, current: CounterSnapshot): RateSample | null {
  const seconds = (current.at - previous.at) / 1000;
  if (seconds <= 0) return null;
  // A counter that went down means the server restarted: that interval reads as zero, never negative.
  const rate = (before: number, after: number) => Math.max(0, (after - before) / seconds);
  return {
    at: current.at,
    reads: rate(previous.reads, current.reads),
    writes: rate(previous.writes, current.writes),
    deletes: rate(previous.deletes, current.deletes)
  };
}
