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
