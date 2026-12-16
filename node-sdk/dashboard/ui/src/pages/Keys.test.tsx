import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import type { KeyEntry } from "../api";
import { keyRow } from "../test/data";
import { admin, junior, server, type Handler } from "../test/server";
import { HOUR, MINUTE } from "../time";

function open(entries: KeyEntry[], routes: Record<string, Handler> = {}, session = admin) {
  window.history.replaceState(null, "", "/#/keys");
  const calls = server({ "GET /api/session": () => session, "GET /api/keys": () => ({ entries, cursor: null, total: entries.length, exact: true }), ...routes });
  render(<App />);
  return calls;
}
const post = (calls: ReturnType<typeof server>, path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map((call) => call.body);

beforeEach(() => window.localStorage.clear());

describe("the Expires column", () => {
  it("counts down, and says never", async () => {
    open([keyRow("string", "a", "s:a", { expiresAt: Date.now() + 4 * MINUTE + 5_000 }), keyRow("string", "b", "s:b")]);
    expect(await screen.findByRole("button", { name: "Expires in 4 min. Change the expiry of a" })).toHaveTextContent("in 4 min");
    expect(screen.getByRole("button", { name: /Expires never. Change the expiry of b/ })).toBeInTheDocument();
  });

  it("is plain text for read-only accounts, who also can't select or edit", async () => {
    open([keyRow("string", "a", "s:a")], {}, junior);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "View a" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /expiry/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit value" })).toBeNull();
  });

  it("doesn't claim never when a remote connection leaves the expiry out", async () => {
    open([keyRow("string", "a", "s:a")], {}, { ...admin, remote: true });
    expect(await screen.findByRole("button", { name: /Expires unknown/ })).toBeInTheDocument();
  });
});

describe("the expiry dialog", () => {
  it("sets a preset, and a custom length", async () => {
    const calls = open([keyRow("string", "a", "s:a")], { "POST /api/keys/ttl": (body) => ({ ttl: body.ttl }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Change the expiry of a/ }));
    await user.click(screen.getByRole("radio", { name: "7 days" }));
    await user.click(screen.getByRole("button", { name: "Save expiry" }));
    expect(await screen.findByText("a now expires in 7 days.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Change the expiry of a/ }));
    await user.click(screen.getByRole("radio", { name: "Custom length" }));
    await user.click(screen.getByRole("button", { name: "Save expiry" }));
    expect(screen.getByRole("alert")).toHaveTextContent("above 0");
    await user.type(screen.getByLabelText("Expire after"), "90");
    await user.selectOptions(screen.getByLabelText("Unit"), "seconds");
    await user.click(screen.getByRole("button", { name: "Save expiry" }));
    await waitFor(() => expect(post(calls, "/api/keys/ttl")).toEqual([{ key: "s:a", ttl: 7 * 24 * HOUR }, { key: "s:a", ttl: 90_000 }]));
  });

  it("says that it reaches the whole hash, and can remove the expiry", async () => {
    const calls = open([keyRow("hash", "email", "h:user%3A1:email", { name: "user:1", expiresAt: Date.now() + HOUR })], { "POST /api/keys/ttl": () => ({ ttl: -1 }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Change the expiry of/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("applies to the whole hash user:1");
    await user.click(screen.getByRole("radio", { name: "Never expire" }));
    await user.click(screen.getByRole("button", { name: "Save expiry" }));
    await waitFor(() => expect(post(calls, "/api/keys/ttl")).toEqual([{ key: "h:user%3A1:email", ttl: null }]));
  });
});

describe("editing a value", () => {
  it("keeps the time left, the namespace and the text as text", async () => {
    const calls = open([keyRow("string", "pin", "s:client:web-1:pin", { server: "web-1", value: "42", expiresAt: Date.now() + HOUR })], { "POST /api/keys": () => "OK" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "View pin" }));
    await user.click(screen.getByRole("button", { name: "Edit value" }));
    const value = screen.getByLabelText("New value");
    await user.clear(value);
    await user.type(value, "43");
    await user.click(screen.getByRole("button", { name: "Save value" }));
    await waitFor(() => expect(post(calls, "/api/keys")).toHaveLength(1));
    const [{ ttl, ...rest }] = post(calls, "/api/keys");
    expect(rest).toEqual({ type: "string", key: "client:web-1:pin", value: "43" });
    expect(ttl).toBeGreaterThan(HOUR - 60_000);
    expect(ttl).toBeLessThanOrEqual(HOUR);
  });

  it("refuses broken JSON, and asks for an expiry when the current one is unknown", async () => {
    const calls = open([keyRow("json", "doc", "json:doc", { value: { a: 1 } })], { "POST /api/keys": () => "OK" }, { ...admin, remote: true });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "View doc" }));
    await user.click(screen.getByRole("button", { name: "Edit value" }));
    await user.type(screen.getByLabelText("New value"), "x");
    await user.click(screen.getByRole("button", { name: "Save value" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("valid JSON");
    await user.type(screen.getByLabelText("New value"), "{Backspace}");
    await user.click(screen.getByRole("button", { name: "Save value" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose when it expires");
    expect(post(calls, "/api/keys")).toEqual([]);
    await user.click(screen.getByRole("radio", { name: "Never expire" }));
    await user.click(screen.getByRole("button", { name: "Save value" }));
    await waitFor(() => expect(post(calls, "/api/keys")).toEqual([{ type: "json", key: "doc", value: { a: 1 } }]));
  });
});

describe("adding a key", () => {
  it("sends list items and the expiry", async () => {
    const calls = open([], { "POST /api/keys": () => "OK" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add key" }));
    await user.selectOptions(within(screen.getByRole("dialog")).getByLabelText("Type"), "list");
    await user.type(screen.getByLabelText("Key"), "queue");
    await user.type(screen.getByLabelText("Items, one per line"), "first{Enter}2{Enter}");
    await user.click(screen.getByRole("radio", { name: "1 hour" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post(calls, "/api/keys")).toEqual([{ type: "list", key: "queue", value: ["first", 2], ttl: HOUR }]));
  });
});

describe("several keys at once", () => {
  it("say exactly what failed and keep it selected", async () => {
    const entries = ["a", "b", "c"].map((key) => keyRow("string", key, `s:${key}`));
    const calls = open(entries, {
      "DELETE /api/keys": (body) => (body.key === "s:b" ? new Response("disk is full", { status: 500 }) : "OK")
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Select every key on this page" }));
    await user.click(screen.getByRole("button", { name: "Delete selected" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Delete 3" }));
    expect(await screen.findByText("Deleted 2 of 3 rows.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("1 could not be deleted");
    expect(screen.getByRole("alert")).toHaveTextContent("b: disk is full");
    expect(screen.getByRole("checkbox", { name: "Select b" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select a" })).not.toBeChecked();
  });

  it("set the expiry of a hash once, however many of its fields are selected", async () => {
    const entries = ["name", "email"].map((field) => keyRow("hash", field, `h:user:${field}`, { name: "user" }));
    const calls = open([...entries, keyRow("string", "a", "s:a")], { "POST /api/keys/ttl": (body) => ({ ttl: body.ttl }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Select every key on this page" }));
    await user.click(screen.getByRole("button", { name: "Set expiry" }));
    expect(screen.getByRole("dialog", { name: "Set the expiry of 2 keys" })).toHaveTextContent("including what you didn't select");
    await user.click(screen.getByRole("button", { name: "Save expiry" }));
    expect(await screen.findByText("Changed 2 of 2 keys. Each one now expires in 1 h.")).toBeInTheDocument();
    expect(post(calls, "/api/keys/ttl")).toHaveLength(2);
  });
});

describe("rate limits", () => {
  it("shows rate limits with their namespace and logical name, and can't edit them", async () => {
    const value = { tat: Date.now() + 2_000, limit: 100, period: 60_000, burst: 100 };
    open([keyRow("ratelimit", "api:asha", "rl:client:my-app:api:asha", { server: "my-app", value, expiresAt: value.tat })]);
    const row = (await screen.findByRole("button", { name: "View api:asha" })).closest("tr")!;
    expect(within(row).getByText("rate limit")).toHaveClass("badge");
    expect(within(row).getByText("my-app")).toBeInTheDocument();
    expect(row).toHaveTextContent(/9\d of 100 left · full in [\d.]+ s/);
    await userEvent.setup().click(within(row).getByRole("button", { name: "View api:asha" }));
    expect(screen.queryByRole("button", { name: "Edit value" })).toBeNull();
  });
});
