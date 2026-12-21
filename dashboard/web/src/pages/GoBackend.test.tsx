import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
declare const process: { env: Record<string, string | undefined> };
const { env } = process;
import { App } from "../App";

afterEach(() => vi.unstubAllGlobals());
const live = it.skipIf(!env.SSDB_DASH_TEST_HTTP);
function open(page: string) {
  const fetchHttp = globalThis.fetch;
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", env.SSDB_DASH_TEST_COOKIE!);
    return fetchHttp(new URL(path, env.SSDB_DASH_TEST_HTTP), { ...init, headers });
  });
  window.history.replaceState(null, "", "/#/" + page);
  render(<App />);
}
live("Overview receives real engine performance counters", async () => {
  open("overview");
  expect(await screen.findByRole("region", { name: "Engine performance" })).toHaveTextContent("Resident memory");
});
live("Operations runs a catalog method on the Go backend", async () => {
  open("operations");
  fireEvent.click(await screen.findByRole("button", { name: "dbsize" }));
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(await screen.findByLabelText("Result")).toHaveTextContent(/\d/);
});
live("Keys lists, edits expiry and deletes a real engine key", async () => {
  open("keys");
  const { api } = await import("../api");
  await api.saveKey({ type: "string", key: "live-test-key", value: "hello" });
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  const entry = (await api.keys({ page: 1, limit: 50 })).entries.find(row => row.fullName === "live-test-key");
  expect(entry?.value).toBe("hello");
  await api.setTtl(entry!.rawKey, 60000);
  expect((await api.setTtl(entry!.rawKey, null)).ttl).toBe(-1);
  // Reopen the page to exercise its HTTP listing and row controls.
  window.location.hash = "#/operations";
  fireEvent(window, new HashChangeEvent("hashchange"));
  await screen.findByRole("button", { name: "dbsize" });
  window.location.hash = "#/keys";
  fireEvent(window, new HashChangeEvent("hashchange"));
  expect(await screen.findByRole("button", { name: "View live-test-key" })).toBeInTheDocument();
  await api.deleteKey(entry!.rawKey);
  expect((await api.keys({ page: 1, limit: 50 })).entries).toHaveLength(0);
  await api.saveKey({ type: "list", key: "live-list", value: ["one"] });
  await api.flush();
  expect((await api.keys({ page: 1, limit: 50 })).entries).toHaveLength(0);
});
live("Storage counts keys and checks integrity on the local engine", async () => {
  open("storage");
  expect(await screen.findByRole("button", { name: "Count again" })).toBeInTheDocument();
  const { api } = await import("../api");
  expect((await api.storage(true)).health.status).toBe("ok");
  expect(await api.maintenance({ action: "check" })).toHaveProperty("ok", true);
});
live("Backups lists a real engine backup and exposes its download", async () => {
  const { api } = await import("../api");
  open("backups");
  expect(await screen.findByRole("region", { name: "Your backups" })).toBeInTheDocument();
  const created = await api.runBackup<{ name: string }>({ action: "create", compress: false });
  expect(created?.name).toMatch(/\.ssdbak$/);
  expect((await api.backups()).backups.some(item => item.name === created!.name)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(await screen.findByRole("link", { name: new RegExp("Download " + created!.name) }))
    .toHaveAttribute("href", api.backupFileUrl(created!.name, "local"));
  await api.runBackup({ action: "delete", name: created!.name, place: "local" });
  expect((await api.backups()).backups.some(item => item.name === created!.name)).toBe(false);
});

// jsdom does not provide EventSource. This adapter consumes the actual HTTP
// response from Go, dispatching complete SSE frames to the React page.
class LiveEventSource {
  static CLOSED = 2;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  private abort = new AbortController();

  constructor(path: string) {
    void this.listen(path);
  }

  private async listen(path: string) {
    try {
      const response = await fetch(path, { signal: this.abort.signal });
      if (!response.ok || !response.body) throw new Error("SSE connection failed");
      this.readyState = 1;
      this.onopen?.();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (!this.abort.signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        let end: number;
        while ((end = pending.indexOf("\n\n")) >= 0) {
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          const data = frame.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
          if (data) this.onmessage?.({ data });
        }
      }
      if (!this.abort.signal.aborted) this.onerror?.();
    } catch {
      if (!this.abort.signal.aborted) this.onerror?.();
    }
  }

  close() {
    this.readyState = LiveEventSource.CLOSED;
    this.abort.abort();
  }
}

live("Pub/Sub shows a message published through the live Go and Rust services", async () => {
  vi.stubGlobal("EventSource", LiveEventSource);
  open("pubsub");
  expect(await screen.findByText("Live", { exact: true })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Channel", { exact: true }), { target: { value: "dashboard.live" } });
  fireEvent.change(screen.getByLabelText("Message", { exact: true }), { target: { value: "message from dashboard" } });
  fireEvent.click(screen.getByRole("button", { name: "Publish", exact: true }));
  expect(await screen.findByText("message from dashboard", { selector: "td" })).toBeInTheDocument();
  expect(await screen.findByText("Published to dashboard.live: 1 listener received it.")).toBeInTheDocument();
});

live("Connect loads engine listeners and saves public address on the Go backend", async () => {
  open("connect");
  expect(await screen.findByRole("heading", { name: "Your connection" })).toBeInTheDocument();
  const domain = await screen.findByLabelText("Domain or IP address");
  fireEvent.change(domain, { target: { value: "db.live.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Save address" }));
  expect(await screen.findByText("Saved. Every address and code sample on this page now uses it.")).toBeInTheDocument();
  const { api } = await import("../api");
  expect((await api.connection()).settings.domain).toBe("db.live.example");
  await api.saveConnection({ https: "none" });
});
