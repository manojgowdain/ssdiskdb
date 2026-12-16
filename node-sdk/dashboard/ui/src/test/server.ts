import { vi } from "vitest";
import type { Session } from "../api";

export type Handler = (body: any, init: RequestInit, url: URL) => unknown | Response;
export interface Call { method: string; path: string; body: any; query: URLSearchParams }

/** A fake dashboard server: routes are "METHOD /path" (query ignored). */
export function server(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://dashboard.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body, query: url.searchParams });
    const handler = routes[`${method} ${url.pathname}`];
    if (!handler) return new Response(JSON.stringify({ error: `no route ${method} ${url.pathname}` }), { status: 404 });
    const result = handler(body, init, url);
    return result instanceof Response ? result : new Response(JSON.stringify(result ?? "OK"), { status: 200 });
  }));
  return calls;
}

export const admin: Session = { setupRequired: false, authenticated: true, username: "owner", role: "admin" };
export const junior: Session = { setupRequired: false, authenticated: true, username: "intern", role: "junior" };
