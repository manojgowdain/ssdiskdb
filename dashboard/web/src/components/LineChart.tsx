import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatRate, niceTicks } from "../charts";

export interface LineSeries { id: string; label: string; color: string; values: number[] }

const MARGIN = { top: 14, bottom: 28, left: 44 };
/** Below this width the legend names the lines, and the plot takes the room of the end labels. */
const NARROW = 460;
/** End labels closer than this would collide; then the legend and the tooltip carry the names. */
const LABEL_GAP = 14;

function ago(ms: number): string {
  if (ms <= 0) return "now";
  return ms >= 60_000 ? `${Number((ms / 60_000).toFixed(1))} min ago` : `${Math.round(ms / 1000)} s ago`;
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Width of `element`, kept current as it resizes. */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Several series over time on one axis. Hover or focus it to read every
 * series at a point (arrow keys move along it); "Show table" lists every value.
 */
export function LineChart({ title, times: allTimes, series: allSeries, windowMs, height = 240, formatValue = formatRate }: {
  title: string;
  times: number[];
  series: LineSeries[];
  windowMs: number;
  height?: number;
  formatValue?: (value: number) => string;
}) {
  const [ref, width] = useWidth(640);
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const narrow = width < NARROW;
  const clipId = `chart-clip-${useId().replace(/:/g, "")}`;
  const plotWidth = width - MARGIN.left - (narrow ? 10 : 84);
  const plotHeight = height - MARGIN.top - MARGIN.bottom;
  const end = allTimes.length ? Math.max(...allTimes) : 0;
  const start = end - windowMs;
  // Callers may keep more history than the window shows, and samples can arrive
  // out of order. Older samples would be drawn left of the plot (over the page)
  // and could set the scale, so only samples inside the window are kept, in time
  // order; the plot is also clipped (see clipId).
  const keep = allTimes.map((at, index) => ({ at, index })).filter(({ at }) => at >= start && at <= end).sort((a, b) => a.at - b.at);
  const times = keep.map(({ at }) => at);
  const series = allSeries.map((line) => ({ ...line, values: keep.map(({ index }) => line.values[index] ?? 0) }));
  const ticks = niceTicks(Math.max(0, ...series.flatMap((line) => line.values)));
  const top = ticks.at(-1)!;
  const x = (at: number) => MARGIN.left + ((at - start) / windowMs) * plotWidth;
  const y = (value: number) => MARGIN.top + plotHeight - (value / top) * plotHeight;
  const last = times.length - 1;
  const point = active !== null && active <= last ? active : null;

  const endLabels = series.map((line) => ({ line, at: y(line.values[last] ?? 0) })).sort((a, b) => a.at - b.at);
  const labelsFit = !narrow && endLabels.every((label, index) => index === 0 || label.at - endLabels[index - 1].at >= LABEL_GAP);

  const nearest = (event: PointerEvent<HTMLDivElement>) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    const pointerX = event.clientX - left;
    let best = 0;
    times.forEach((at, index) => { if (Math.abs(x(at) - pointerX) < Math.abs(x(times[best]) - pointerX)) best = index; });
    return best;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (last < 0) return;
    const current = point ?? last;
    if (event.key === "ArrowLeft") setActive(Math.max(0, current - 1));
    else if (event.key === "ArrowRight") setActive(Math.min(last, current + 1));
    else if (event.key === "Home") setActive(0);
    else if (event.key === "End") setActive(last);
    else if (event.key === "Escape") setActive(null);
    else return;
    event.preventDefault();
  };

  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <h2>{title}</h2>
        <ul className="legend" aria-label="Legend">
          {series.map((line) => (
            <li key={line.id}><span className="legend-line" style={{ background: line.color }} aria-hidden="true" />{line.label}</li>
          ))}
        </ul>
      </figcaption>

      <div
        ref={ref}
        className="plot"
        style={{ height }}
        tabIndex={0}
        aria-label={`${title} chart. Use the left and right arrow keys to read the values at each point.`}
        onPointerMove={(event) => last >= 0 && setActive(nearest(event))}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(last >= 0 ? last : null)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        <svg width={width} height={height} aria-hidden="true" overflow="hidden">
          <defs>
            <clipPath id={clipId}>
              <rect x={MARGIN.left - 5} y={MARGIN.top - 5} width={plotWidth + 10} height={plotHeight + 10} />
            </clipPath>
          </defs>
          {ticks.map((tick) => (
            <g key={tick}>
              <line className={tick === 0 ? "chart-baseline" : "chart-grid"} x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
              <text className="chart-tick" x={MARGIN.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{formatValue(tick)}</text>
            </g>
          ))}
          {[windowMs, windowMs / 2, 0].map((msAgo, index) => (
            <text key={msAgo} className="chart-tick" x={x(end - msAgo)} y={height - 8} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"}>{ago(msAgo)}</text>
          ))}
          <g clipPath={`url(#${clipId})`}>
          {series.map((line) => (
            <path
              key={line.id}
              className="chart-line"
              style={{ stroke: line.color }}
              d={line.values.map((value, index) => `${index === 0 ? "M" : "L"}${x(times[index]).toFixed(1)},${y(value).toFixed(1)}`).join(" ")}
            />
          ))}
          </g>
          {point !== null && <line className="chart-crosshair" x1={x(times[point])} x2={x(times[point])} y1={MARGIN.top} y2={MARGIN.top + plotHeight} />}
          {last >= 0 && series.map((line) => {
            const index = point ?? last;
            return <circle key={line.id} className="chart-dot" cx={x(times[index])} cy={y(line.values[index] ?? 0)} r={4} style={{ fill: line.color }} />;
          })}
          {last >= 0 && point === null && labelsFit && endLabels.map(({ line, at }) => (
            <text key={line.id} className="chart-end-label" x={x(end) + 10} y={at} dy="0.32em">{line.label}</text>
          ))}
        </svg>
        {last < 0 && <p className="chart-empty muted small">Collecting samples…</p>}
        {point !== null && (
          <div
            className="chart-tooltip"
            role="status"
            style={{ left: Math.min(Math.max(x(times[point]) + 12, 0), width - 150) }}
          >
            <span className="chart-tooltip-time">{clock(times[point])}</span>
            {series.map((line) => (
              <span className="chart-tooltip-row" key={line.id}>
                <span className="legend-line" style={{ background: line.color }} aria-hidden="true" />
                <strong>{formatValue(line.values[point] ?? 0)}</strong>
                <span className="muted">{line.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="chart-foot">
        <button type="button" className="ghost small-button" onClick={() => setShowTable(!showTable)} aria-expanded={showTable}>
          {showTable ? "Hide table" : "Show table"}
        </button>
      </div>
      {showTable && (
        <div className="chart-table">
          <table aria-label={title}>
            <thead><tr><th>Time</th>{series.map((line) => <th key={line.id}>{line.label}</th>)}</tr></thead>
            <tbody>
              {times.map((_, index) => index).reverse().map((index) => (
                <tr key={times[index]}>
                  <td>{clock(times[index])}</td>
                  {series.map((line) => <td key={line.id}>{formatValue(line.values[index] ?? 0)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}
