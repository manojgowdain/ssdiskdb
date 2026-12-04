import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import type { Operation, Session } from "./api";

type Handler = (body: any, init: RequestInit, url: URL) => unknown | Response;
interface Call { method: string; path: string; body: any; query: URLSearchParams }

/** A fake dashboard server: routes are "METHOD /path" (query ignored). */
function server(routes: Record<string, Handler>) {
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

const admin: Session = { setupRequired: false, authenticated: true, username: "owner", role: "admin" };
const junior: Session = { setupRequired: false, authenticated: true, username: "intern", role: "junior" };
const operations: Operation[] = [
  { name: "get", category: "Strings and keys", readOnly: true, exampleArgs: ["user:1"] },
  { name: "set", category: "Strings and keys", readOnly: false, exampleArgs: ["user:1", { name: "Ada" }] },
  { name: "del", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: ["user:1"] }
];
const stats = { reads: 1, writes: 2, deletes: 0, operationsPerSecond: 0, cacheHits: 0, cacheMisses: 0 };
const keyPage = {
  cursor: null,
  entries: [{ type: "string", server: "Local", key: "user:1", name: "", fullName: "user:1", rawKey: "s:user:1", value: { name: "Ada" } }]
};

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("first run", () => {
  it("creates the admin with the token from the setup link and removes the token from the address bar", async () => {
    window.history.replaceState(null, "", "/setup?token=one-time-token");
    let created = false;
    const calls = server({
      "GET /api/session": () => (created ? admin : { setupRequired: true, authenticated: false }),
      "POST /api/setup": () => { created = true; return { username: "owner", role: "admin" }; },
      "GET /api/stats": () => stats
    });
    render(<App />);
    const user = userEvent.setup();
    expect(await screen.findByLabelText("Setup token")).toHaveValue("one-time-token");
    expect(window.location.search).toBe("");
    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "correct-horse");
    await user.type(screen.getByLabelText("Confirm password"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "Create admin account" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(calls.find((call) => call.path === "/api/setup")?.body).toEqual({ token: "one-time-token", username: "owner", password: "correct-horse" });
  });

  it("does not submit when the passwords differ", async () => {
    const calls = server({ "GET /api/session": () => ({ setupRequired: true, authenticated: false }) });
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Setup token"), "t");
    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "correct-horse");
    await user.type(screen.getByLabelText("Confirm password"), "correct-horsf");
    await user.click(screen.getByRole("button", { name: "Create admin account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
    expect(calls.some((call) => call.path === "/api/setup")).toBe(false);
  });
});

describe("sign-in", () => {
  it("shows the server's error for a wrong password", async () => {
    server({
      "GET /api/session": () => ({ setupRequired: false, authenticated: false }),
      "POST /api/login": () => new Response(JSON.stringify({ error: "Invalid username or password" }), { status: 401 })
    });
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username or password");
  });
});

describe("read-only accounts", () => {
  it("hide account management and every write control on the Keys page", async () => {
    window.history.replaceState(null, "", "/#/keys");
    server({ "GET /api/session": () => junior, "GET /api/keys": () => keyPage });
    render(<App />);
    expect(await screen.findByText("user:1")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    expect(within(nav).queryByText("Accounts")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add key" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Flush/ })).toBeNull();
  });

  it("cannot run write operations", async () => {
    window.history.replaceState(null, "", "/#/operations");
    server({ "GET /api/session": () => junior, "GET /api/operations": () => operations });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "set" }));
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    expect(screen.getByText(/Read-only accounts/)).toBeInTheDocument();
  });
});

describe("operations", () => {
  it("ask for confirmation before a destructive operation and send confirmed only after it", async () => {
    window.history.replaceState(null, "", "/#/operations");
    const calls = server({
      "GET /api/session": () => admin,
      "GET /api/operations": () => operations,
      "POST /api/operations": () => ({ result: 1 })
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "del" }));
    await user.click(screen.getByRole("button", { name: "Run" }));
    const dialog = await screen.findByRole("dialog");
    expect(calls.some((call) => call.method === "POST" && call.path === "/api/operations")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Run del" }));
    await waitFor(() => expect(screen.getByLabelText("Result")).toHaveTextContent("1"));
    const run = calls.find((call) => call.method === "POST" && call.path === "/api/operations");
    expect(run?.body).toMatchObject({ method: "del", args: ["user:1"], confirmed: true });
  });

  it("show Buffers and missing values from the wire format", async () => {
    window.history.replaceState(null, "", "/#/operations");
    server({
      "GET /api/session": () => admin,
      "GET /api/operations": () => operations,
      "POST /api/operations": () => ({ result: [{ $ssdb: "undefined" }, { $ssdb: "buffer", base64: "AAH/" }] })
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "get" }));
    await user.click(screen.getByRole("button", { name: "Run" }));
    const result = await screen.findByLabelText("Result");
    expect(result).toHaveTextContent("(nil)");
    expect(result).toHaveTextContent("AAH/");
  });
});

describe("keys", () => {
  it("flush needs the word flush typed first", async () => {
    window.history.replaceState(null, "", "/#/keys");
    const calls = server({ "GET /api/session": () => admin, "GET /api/keys": () => keyPage, "POST /api/flush": () => "OK" });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Flush…" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Flush" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/to confirm/), "flush");
    await user.click(confirm);
    await waitFor(() => expect(calls.some((call) => call.path === "/api/flush")).toBe(true));
  });

  it("reload fetches the current page again", async () => {
    window.history.replaceState(null, "", "/#/keys");
    const calls = server({ "GET /api/session": () => admin, "GET /api/keys": () => keyPage });
    render(<App />);
    const user = userEvent.setup();
    await screen.findByText("user:1");
    const loads = () => calls.filter((call) => call.path === "/api/keys").length;
    const before = loads();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(loads()).toBe(before + 1));
  });
});

describe("key pages", () => {
  const row = (n: number) => ({ type: "string", server: "Local", key: `k${n}`, name: "", fullName: `k${n}`, rawKey: `s:k${n}`, value: n });
  /** A fake /api/keys with `count` keys, counting at most `counted` of them. */
  const pagedKeys = (count: number, counted = count) => (_body: unknown, _init: RequestInit, url: URL) => {
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("limit"));
    const all = Array.from({ length: count }, (_, i) => row(i + 1));
    return { entries: all.slice((page - 1) * size, page * size), cursor: null, page, pageSize: size, total: Math.min(count, counted), exact: count <= counted };
  };

  it("are numbered, and a click opens that page", async () => {
    window.history.replaceState(null, "", "/#/keys");
    const calls = server({ "GET /api/session": () => admin, "GET /api/keys": pagedKeys(125) });
    render(<App />);
    const user = userEvent.setup();
    expect(await screen.findByText("k1")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–50 of 125 keys")).toBeInTheDocument();
    const pages = screen.getByRole("navigation", { name: "Pages" });
    expect(within(pages).getByRole("button", { name: "Page 1" })).toHaveAttribute("aria-current", "page");
    expect(within(pages).getByRole("button", { name: "Previous page" })).toBeDisabled();
    await user.click(within(pages).getByRole("button", { name: "Page 3" }));
    expect(await screen.findByText("k101")).toBeInTheDocument();
    expect(screen.getByText("Showing 101–125 of 125 keys")).toBeInTheDocument();
    expect(calls.filter((call) => call.path === "/api/keys").at(-1)?.query.get("page")).toBe("3");
    expect(within(pages).getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("say when there are more keys than the server counted", async () => {
    window.history.replaceState(null, "", "/#/keys");
    server({ "GET /api/session": () => admin, "GET /api/keys": pagedKeys(20_000, 10_000) });
    render(<App />);
    expect(await screen.findByText("Showing 1–50 of 10,000+ keys")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("button", { name: "Next page" })).toBeEnabled();
  });
});

describe("overview", () => {
  const counts = { total: 71, exact: true, types: { hash: 20, string: 40, zset: 11 }, namespaces: { manoj: 70, Local: 1 } };
  const rows = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map((item) => item.textContent);

  it("charts the keys by type and by namespace, largest first", async () => {
    server({ "GET /api/session": () => admin, "GET /api/stats": () => stats, "GET /api/overview": () => counts });
    render(<App />);
    expect(await screen.findByRole("list", { name: "Keys by type" })).toBeInTheDocument();
    expect(rows("Keys by type")).toEqual(["string40", "hash20", "zset11"]);
    expect(rows("Keys by namespace")).toEqual(["manoj70", "Local1"]);
    expect(within(screen.getByRole("group", { name: "Keys" })).getByText("71")).toBeInTheDocument();
  });

  it("say when counting stopped early", async () => {
    server({ "GET /api/session": () => admin, "GET /api/stats": () => stats, "GET /api/overview": () => ({ ...counts, total: 50_000, exact: false }) });
    render(<App />);
    expect(await within(await screen.findByRole("group", { name: "Keys" })).findByText("50K+")).toBeInTheDocument();
  });

  it("show the cache hit rate, or that the cache is off", async () => {
    server({ "GET /api/session": () => admin, "GET /api/stats": () => ({ ...stats, cacheHits: 9, cacheMisses: 1 }), "GET /api/overview": () => counts });
    const { unmount } = render(<App />);
    expect(await within(await screen.findByRole("group", { name: "Cache hit rate" })).findByText("90%")).toBeInTheDocument();
    unmount();

    server({ "GET /api/session": () => admin, "GET /api/stats": () => stats, "GET /api/overview": () => counts });
    render(<App />);
    expect(await within(await screen.findByRole("group", { name: "Cache hit rate" })).findByText("Off")).toBeInTheDocument();
  });

  it("keep the rest of the page when the key counts fail", async () => {
    server({ "GET /api/session": () => admin, "GET /api/stats": () => stats });
    render(<App />);
    expect(await screen.findByRole("group", { name: "Cache hit rate" })).toBeInTheDocument();
    expect(await screen.findByText(/Couldn't count the keys/)).toBeInTheDocument();
  });
});

/** jsdom has no EventSource: this stand-in records each stream and lets a test push messages. */
class FakeEventSource {
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(readonly url: string) { FakeEventSource.instances.push(this); }
  close() { this.readyState = FakeEventSource.CLOSED; }
  emit(data: unknown) { act(() => this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(data) }))); }
}

describe("pub/sub", () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    window.history.replaceState(null, "", "/#/pubsub");
  });
  const messages = () => within(screen.getByRole("table", { name: "Messages" })).getAllByRole("row").slice(1)
    .map((row) => within(row).getAllByRole("cell").slice(1).map((cell) => cell.textContent));

  it("shows live messages as they arrive, newest first, for the pattern being watched", async () => {
    server({ "GET /api/session": () => admin, "GET /api/pubsub/channels": () => [{ channel: "orders", subscribers: 2 }] });
    render(<App />);
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Pub/Sub" })).toBeInTheDocument();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const stream = FakeEventSource.instances[0];
    expect(stream.url).toBe("/api/pubsub/events?pattern=*");
    stream.emit({ channel: "orders", message: "order 7 shipped", at: 1_000 });
    stream.emit({ channel: "alerts", message: "<b>disk</b> 91%", at: 2_000 });
    expect(messages()).toEqual([["alerts", "<b>disk</b> 91%"], ["orders", "order 7 shipped"]]);
    expect(within(await screen.findByRole("list", { name: "Channels" })).getByRole("listitem")).toHaveTextContent("orders2 subscribers");

    await user.clear(screen.getByLabelText("Pattern"));
    await user.type(screen.getByLabelText("Pattern"), "news.*");
    await user.click(screen.getByRole("button", { name: "Watch" }));
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
    expect(FakeEventSource.instances.at(-1)!.url).toBe("/api/pubsub/events?pattern=news.*");
  });

  it("publishes a message and says how many listeners received it", async () => {
    const calls = server({ "GET /api/session": () => admin, "GET /api/pubsub/channels": () => [], "POST /api/pubsub/publish": () => ({ receivers: 3 }) });
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Channel"), "orders");
    await user.type(screen.getByLabelText("Message"), "order 8 packed");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByText("Published to orders: 3 listeners received it.")).toBeInTheDocument();
    expect(calls.find((call) => call.path === "/api/pubsub/publish")?.body).toEqual({ channel: "orders", message: "order 8 packed" });
  });

  it("let juniors watch but not publish", async () => {
    server({ "GET /api/session": () => junior, "GET /api/pubsub/channels": () => [] });
    render(<App />);
    expect(await screen.findByRole("table", { name: "Messages" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("explain that a remote connection has no Pub/Sub", async () => {
    server({ "GET /api/session": () => ({ ...admin, remote: true }) });
    render(<App />);
    expect(await screen.findByText(/runs inside the server process/)).toBeInTheDocument();
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});

describe("key rows", () => {
  const mixed = {
    cursor: null,
    entries: [
      { type: "list", server: "Local", key: "queue", name: "", fullName: "queue", rawKey: "l:queue", value: ["a"] },
      { type: "hash", server: "Local", key: "role", name: "prof:1", fullName: "prof:1:role", rawKey: "h:prof%3A1:role", value: "admin" }
    ]
  };

  it("offer Delete for every type and send the stored key", async () => {
    window.history.replaceState(null, "", "/#/keys");
    const calls = server({ "GET /api/session": () => admin, "GET /api/keys": () => mixed, "DELETE /api/keys": () => "OK" });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete queue" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.body?.key === "l:queue")).toBe(true));
  });

  it("say that a hash row deletes only that field", async () => {
    window.history.replaceState(null, "", "/#/keys");
    server({ "GET /api/session": () => admin, "GET /api/keys": () => mixed });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete prof:1:role" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Delete field role of hash prof:1?");
  });
});

describe("allowed servers", () => {
  it("render hostile server IDs and keys as text, never as markup", async () => {
    window.history.replaceState(null, "", "/#/servers");
    const hostile = `x"><img src=x onerror="window.__pwned=1">`;
    server({
      "GET /api/session": () => admin,
      "GET /api/servers": () => [{ address: hostile, status: "Offline", blocked: false, apiKey: `k'><svg onload=alert(1)>`, lastHeartbeat: "Never" }]
    });
    render(<App />);
    expect(await screen.findByText(hostile)).toBeInTheDocument();
    expect(document.querySelector("img[src='x']")).toBeNull();
    expect(document.querySelector("svg[onload]")).toBeNull();
    expect((window as any).__pwned).toBeUndefined();
  });

  it("reject an invalid server ID before calling the server", async () => {
    window.history.replaceState(null, "", "/#/servers");
    const calls = server({ "GET /api/session": () => admin, "GET /api/servers": () => [] });
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Server ID or IP address"), "ten:b");
    await user.click(screen.getByRole("button", { name: "Allow server" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("letters, digits");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });
});
