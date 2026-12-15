import { useSyncExternalStore } from "react";

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Expiry times are the server's clock. When this computer's clock is off, remaining times are worked out with the difference.
let clockOffset = 0;

/** Learns the server's clock from a reply's Date header (which only has whole seconds). */
export function noteServerTime(header: string | null): void {
  const at = header ? Date.parse(header) : NaN;
  if (!Number.isFinite(at)) return;
  const offset = at - Date.now();
  clockOffset = Math.abs(offset) > 2_000 ? offset : 0;
}

export function serverNow(): number {
  return Date.now() + clockOffset;
}

const listeners = new Set<() => void>();
let timer: number | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= window.setInterval(() => listeners.forEach((notify) => notify()), SECOND);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { window.clearInterval(timer); timer = undefined; }
  };
}

/** The server's time, in whole seconds, re-rendering once a second. Every caller shares one timer. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => Math.floor(serverNow() / SECOND) * SECOND);
}

/** A length of time in words: "42 s", "4 min", "5 h 10 min", "3 days". */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / SECOND));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  const days = Math.round(ms / DAY);
  if (days < 60) return `${days} days`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${Number((days / 365.25).toFixed(1))} years`;
}

export function countdown(expiresAt: number, now: number): string {
  return expiresAt <= now ? "expired" : `in ${duration(Math.max(SECOND, expiresAt - now))}`;
}

export function ago(at: number, now = Date.now()): string {
  return now - at < 5 * SECOND ? "just now" : `${duration(now - at)} ago`;
}

export function dateTime(at: number | string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** A date for <input type="datetime-local">, in this computer's time zone. */
export function toLocalInput(at: number): string {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16);
}
