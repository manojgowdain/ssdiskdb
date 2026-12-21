import { useEffect, useRef, useState } from "react";
import { EnginePerformance } from "./overview/EnginePerformance";
import { api, rateLimitTotals } from "../api";
import { toRate, type CounterSnapshot, type RateSample } from "../charts";
import { Skeleton } from "../components/Feedback";
import { Notice } from "../components/Notice";
import { useInterval } from "../hooks";
import { DEFAULT_LAYOUT, usePreferences, WINDOW_CHOICES, type WidgetId, type WidgetSetting } from "../preferences";
import { useLoader, useSession } from "../session";
import { Widget, type OverviewData } from "./overview/widgets";
import { WIDGET_TITLES, WidgetFrame, type Move } from "./overview/WidgetFrame";

const RECOUNT_MS = 30_000;
const KEEP_MS = Math.max(...WINDOW_CHOICES);

// Samples outlive the page, so leaving the Overview and coming back keeps the chart. `source` is whose counters they are.
const history: { source: string; last: CounterSnapshot | null; rates: RateSample[] } = { source: "", last: null, rates: [] };

/** `layout` with the widget at `from` moved to the place of the one at `to`. */
export function moveWidget(layout: WidgetSetting[], from: WidgetId, to: WidgetId): WidgetSetting[] {
  const fromIndex = layout.findIndex((widget) => widget.id === from);
  const toIndex = layout.findIndex((widget) => widget.id === to);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return layout;
  const next = [...layout];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function Overview() {
  const { session } = useSession();
  const { preferences, update } = usePreferences();
  const { layout, refreshMs, windowMs } = preferences;
  const [live, setLive] = useState(true);
  const [editing, setEditing] = useState(false);
  const shown = layout.filter((widget) => widget.visible);
  const shows = (...ids: WidgetId[]) => shown.some((widget) => ids.includes(widget.id));
  const wantsStorage = !session.remote && shows("storage", "expiring", "cache");

  const source = session.connection ?? "local";
  if (history.source !== source) Object.assign(history, { source, last: null, rates: [] });

  const { data: stats, error, reload } = useLoader(() => api.stats(), []);
  const counts = useLoader(() => api.overview(), []);
  const storage = useLoader(async () => (wantsStorage ? api.storage() : undefined), [wantsStorage]);
  const checked = (stats ? rateLimitTotals(stats)?.checks ?? 0 : 0) > 0;
  const wantsRateLimits = checked && !session.remote && shows("ratelimits");
  const rateLimits = useLoader(async () => (wantsRateLimits ? api.rateLimits() : undefined), [wantsRateLimits]);
  const [rates, setRates] = useState<RateSample[]>(history.rates);
  const [countedAt, setCountedAt] = useState<number | null>(null);

  useInterval(() => { reload(); if (wantsRateLimits) rateLimits.reload(); }, refreshMs, live);
  useInterval(() => { counts.reload(); if (wantsStorage) storage.reload(); }, RECOUNT_MS, live);

  useEffect(() => {
    if (counts.data) setCountedAt(Date.now());
  }, [counts.data]);

  // Each stats reply is a snapshot of cumulative counters; two of them make one rate sample.
  useEffect(() => {
    if (!stats) return;
    const snapshot = { at: Date.now(), reads: stats.reads ?? 0, writes: stats.writes ?? 0, deletes: stats.deletes ?? 0 };
    if (history.last && snapshot.at - history.last.at < refreshMs / 2) return;
    const rate = history.last ? toRate(history.last, snapshot) : null;
    history.last = snapshot;
    if (rate) history.rates = [...history.rates, rate].filter((sample) => sample.at >= snapshot.at - KEEP_MS);
    setRates(history.rates);
  }, [stats, refreshMs]);

  if (error && !stats) return <Notice kind="error">{error}</Notice>;
  if (!stats) return <div className="panel"><Skeleton lines={5} /></div>;

  const newest = rates.at(-1)?.at ?? 0;
  const data: OverviewData = {
    stats,
    rates: rates.filter((sample) => sample.at >= newest - windowMs),
    windowMs,
    counts: { data: counts.data, error: counts.error, loading: counts.loading, at: countedAt, recount: counts.reload },
    storage: session.remote ? null : { data: storage.data, error: storage.error },
    rateLimits: session.remote ? null : { data: rateLimits.data, error: rateLimits.error }
  };
  // A panel with nothing to show yet is left out, and doesn't count as a place in the layout.
  const available = (id: WidgetId) => id !== "ratelimits" || checked;

  return (
    <div className="overview">
      <div className="overview-bar">
        <span className="live small">
          <span className={live ? "live-dot" : "live-dot paused"} aria-hidden="true" />
          {live ? "Live" : "Paused"} <span className="muted">· updates every {refreshMs / 1000} s</span>
        </span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={() => setLive(!live)}>{live ? "Pause" : "Resume"}</button>
        {!editing && <button type="button" className="ghost" onClick={() => setEditing(true)}>Edit layout</button>}
      </div>
      <EnginePerformance stats={stats} disconnected={Boolean(error)} source={source} windowMs={windowMs} />
      <Notice kind="error">{error}</Notice>
      {counts.error && !counts.data && <p className="panel muted small">Couldn't count the keys: {counts.error}</p>}
      {shown.length === 0 && !editing && <p className="panel muted">Every widget is hidden. Choose “Edit layout” to bring some back.</p>}
      <LayoutGrid layout={layout} available={available} data={data} editing={editing} onChange={(next) => update({ layout: next })} onDone={() => setEditing(false)} />
    </div>
  );
}

function LayoutGrid({ layout, available, data, editing, onChange, onDone }: {
  layout: WidgetSetting[];
  available: (id: WidgetId) => boolean;
  data: OverviewData;
  editing: boolean;
  onChange: (layout: WidgetSetting[]) => void;
  onDone: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ id: WidgetId; move: Move } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const shown = layout.filter((widget) => widget.visible && available(widget.id));
  const hidden = layout.filter((widget) => !widget.visible);

  // Moving an element in the page drops its focus: put it back, so the same button can be pressed again.
  useEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>(`[data-widget="${target.id}"] [data-move]`) ?? [])];
    (buttons.find((button) => button.dataset.move === target.move && !button.disabled) ?? buttons.find((button) => !button.disabled))?.focus();
  }, [layout]);

  const change = (id: WidgetId, part: Partial<WidgetSetting>) => onChange(layout.map((widget) => (widget.id === id ? { ...widget, ...part } : widget)));
  const place = (id: WidgetId, target: WidgetId) => {
    const next = moveWidget(layout, id, target);
    if (next === layout) return;
    const visible = next.filter((widget) => widget.visible && available(widget.id));
    setAnnouncement(`${WIDGET_TITLES[id]} is now ${visible.findIndex((widget) => widget.id === id) + 1} of ${visible.length}.`);
    onChange(next);
  };

  return (
    <>
      {editing && (
        <section className="panel edit-bar" aria-label="Edit layout">
          <p>Drag widgets into the order you like, or use the arrow buttons. Changes are saved as you go, on this browser only.</p>
          <div className="toolbar">
            {hidden.map((widget) => (
              <button type="button" key={widget.id} className="ghost small-button" onClick={() => change(widget.id, { visible: true })}>Show {WIDGET_TITLES[widget.id]}</button>
            ))}
            <span className="spacer" />
            <button type="button" className="ghost" onClick={() => { onChange(DEFAULT_LAYOUT); setAnnouncement("The layout is back to the original."); }}>Reset layout</button>
            <button type="button" onClick={onDone}>Done</button>
          </div>
        </section>
      )}
      <p className="sr-only" aria-live="polite">{announcement}</p>
      <div className="widgets" ref={grid}>
        {shown.map((setting, index) => (
          <WidgetFrame
            key={setting.id}
            setting={setting}
            editing={editing}
            first={index === 0}
            last={index === shown.length - 1}
            onMove={(move) => { refocus.current = { id: setting.id, move }; place(setting.id, shown[index + (move === "up" ? -1 : 1)].id); }}
            onWidth={() => change(setting.id, { width: setting.width === "full" ? "half" : "full" })}
            onHide={() => { change(setting.id, { visible: false }); setAnnouncement(`${WIDGET_TITLES[setting.id]} is hidden.`); }}
            onDropWidget={(dragged) => place(dragged as WidgetId, setting.id)}
          >
            <Widget id={setting.id} data={data} />
          </WidgetFrame>
        ))}
      </div>
    </>
  );
}
