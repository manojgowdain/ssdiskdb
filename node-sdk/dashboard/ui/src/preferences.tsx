import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export const THEMES = ["system", "light", "dark"] as const;
export const ACCENTS = ["green", "blue", "plum", "clay"] as const;
export const DENSITIES = ["comfortable", "compact"] as const;
export const REFRESH_CHOICES = [2_000, 5_000, 10_000, 30_000];
export const WINDOW_CHOICES = [60_000, 120_000, 300_000, 900_000];
export const PAGE_SIZES = [25, 50, 100, 200];

export const WIDGETS = ["summary", "throughput", "storage", "types", "expiring", "namespaces", "cache", "activity", "ratelimits", "connect"] as const;
export type WidgetId = (typeof WIDGETS)[number];
export interface WidgetSetting { id: WidgetId; visible: boolean; width: "half" | "full" }

export interface Preferences {
  theme: (typeof THEMES)[number];
  accent: (typeof ACCENTS)[number];
  density: (typeof DENSITIES)[number];
  refreshMs: number;
  windowMs: number;
  pageSize: number;
  layout: WidgetSetting[];
}

const FULL_WIDTH: WidgetId[] = ["summary", "throughput", "connect"];

export const DEFAULT_LAYOUT: WidgetSetting[] = WIDGETS.map((id) => ({ id, visible: true, width: FULL_WIDTH.includes(id) ? "full" : "half" }));

export const DEFAULTS: Preferences = {
  theme: "system", accent: "green", density: "comfortable", refreshMs: 2_000, windowMs: 120_000, pageSize: 50, layout: DEFAULT_LAYOUT
};

const VERSION = 1;
/** The look of the last person to sign in here, for the sign-in screen. */
const LAST_USER = "";

const storageKey = (user: string) => `ssdiskdb:preferences:${user}`;

function pick<T>(choices: readonly T[], value: unknown, fallback: T): T {
  return choices.includes(value as T) ? value as T : fallback;
}

/** Each known widget once, in the stored order; widgets added in later versions go at the end. */
function readLayout(value: unknown): WidgetSetting[] {
  if (!Array.isArray(value)) return DEFAULT_LAYOUT;
  const layout = new Map<WidgetId, WidgetSetting>();
  for (const item of value) {
    if (!item || typeof item !== "object" || !WIDGETS.includes(item.id) || layout.has(item.id)) continue;
    layout.set(item.id, { id: item.id, visible: item.visible !== false, width: item.width === "full" ? "full" : "half" });
  }
  for (const widget of DEFAULT_LAYOUT) if (!layout.has(widget.id)) layout.set(widget.id, widget);
  return [...layout.values()];
}

/** Reads stored preferences; anything missing, damaged or from another version falls back to the default. */
export function readPreferences(text: string | null): Preferences {
  let stored: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text ?? "null");
    if (parsed && typeof parsed === "object" && parsed.version === VERSION) stored = parsed;
  } catch { /* Damaged data: use the defaults. */ }
  return {
    theme: pick(THEMES, stored.theme, DEFAULTS.theme),
    accent: pick(ACCENTS, stored.accent, DEFAULTS.accent),
    density: pick(DENSITIES, stored.density, DEFAULTS.density),
    refreshMs: pick(REFRESH_CHOICES, stored.refreshMs, DEFAULTS.refreshMs),
    windowMs: pick(WINDOW_CHOICES, stored.windowMs, DEFAULTS.windowMs),
    pageSize: pick(PAGE_SIZES, stored.pageSize, DEFAULTS.pageSize),
    layout: readLayout(stored.layout)
  };
}

function load(user: string): Preferences {
  try { return readPreferences(window.localStorage.getItem(storageKey(user))); } catch { return DEFAULTS; }
}

/** False when the browser refuses to store anything (private windows, blocked site data). */
function save(user: string, preferences: Preferences): boolean {
  try {
    const text = JSON.stringify({ version: VERSION, ...preferences });
    window.localStorage.setItem(storageKey(user), text);
    window.localStorage.setItem(storageKey(LAST_USER), text);
    return true;
  } catch {
    return false;
  }
}

const darkQuery = () => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : undefined);

function applyLook({ theme, accent, density }: Preferences): void {
  const { dataset } = document.documentElement;
  dataset.theme = theme === "system" ? (darkQuery()?.matches ? "dark" : "light") : theme;
  dataset.accent = accent;
  dataset.density = density;
}

/** Sets the colours before the first paint, so the page doesn't flash in the wrong theme. */
export function applyStoredLook(): void {
  applyLook(load(LAST_USER));
}

interface PreferencesState {
  preferences: Preferences;
  update: (change: Partial<Preferences>) => void;
  reset: () => void;
  /** False when changes last only until this page is closed. */
  stored: boolean;
}

const PreferencesContext = createContext<PreferencesState | null>(null);

export function usePreferences(): PreferencesState {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error("usePreferences must be used inside PreferencesProvider");
  return value;
}

/** Preferences of one signed-in person. Mount it with `key={user}` so another account loads its own. */
export function PreferencesProvider({ user, children }: { user: string; children: ReactNode }) {
  const [preferences, setPreferences] = useState(() => load(user));
  const [stored, setStored] = useState(true);

  useEffect(() => {
    applyLook(preferences);
    if (preferences.theme !== "system") return;
    const query = darkQuery();
    const follow = () => applyLook(preferences);
    query?.addEventListener("change", follow);
    return () => query?.removeEventListener("change", follow);
  }, [preferences]);

  const update = useCallback((change: Partial<Preferences>) => {
    setPreferences((current) => ({ ...current, ...change }));
  }, []);
  const reset = useCallback(() => setPreferences(DEFAULTS), []);

  useEffect(() => setStored(save(user, preferences)), [user, preferences]);

  const value = useMemo(() => ({ preferences, update, reset, stored }), [preferences, update, reset, stored]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}
