import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { DEFAULTS, readPreferences } from "../preferences";
import { storageReport } from "../test/data";
import { admin, server } from "../test/server";

const routes = {
  "GET /api/session": () => admin,
  "GET /api/stats": () => ({ reads: 1, writes: 2, deletes: 0 }),
  "GET /api/overview": () => ({ total: 1, exact: true, types: { string: 1 }, namespaces: { Local: 1 } }),
  "GET /api/storage": () => storageReport
};
const order = () => [...document.querySelectorAll<HTMLElement>("[data-widget]")].map((widget) => widget.dataset.widget);

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("the layout", () => {
  it("can be changed with the keyboard, and is still there next time", async () => {
    server(routes);
    const first = render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit layout" }));
    screen.getByRole("button", { name: "Move Storage used up" }).focus();
    await user.keyboard("{Enter}{Enter}");
    expect(order().slice(0, 3)).toEqual(["storage", "summary", "throughput"]);
    expect(screen.getByText("Storage used is now 1 of 9.")).toBeInTheDocument();
    // It can't go further up, so the focus moved to the button that still works.
    expect(screen.getByRole("button", { name: "Move Storage used down" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Make Storage used full width" }));
    await user.click(screen.getByRole("button", { name: "Hide Cache" }));
    first.unmount();

    render(<App />);
    await screen.findByRole("button", { name: "Edit layout" });
    expect(order()).toEqual(["storage", "summary", "throughput", "types", "expiring", "namespaces", "activity", "connect"]);
    expect(document.querySelector("[data-widget='storage']")).toHaveClass("full");
    await user.click(screen.getByRole("button", { name: "Edit layout" }));
    await user.click(screen.getByRole("button", { name: "Show Cache" }));
    expect(order()).toContain("cache");
    await user.click(screen.getByRole("button", { name: "Reset layout" }));
    // Rate limits stays out until there has been a check.
    expect(order()).toEqual(DEFAULTS.layout.map((widget) => widget.id).filter((id) => id !== "ratelimits"));
  });

  it("shows how much is stored and what expires", async () => {
    server(routes);
    render(<App />);
    expect(await within(await screen.findByRole("region", { name: "Storage used" })).findByText("3.0 MB")).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "Records by time left" })).toHaveTextContent("Within an hour1");
  });
});

describe("stored preferences", () => {
  it("survive damage: what can't be read becomes the default", () => {
    for (const text of [null, "", "{", "[]", "7", `{"version":99,"theme":"dark"}`]) expect(readPreferences(text)).toEqual(DEFAULTS);
    const read = readPreferences(JSON.stringify({ version: 1, theme: "dark", accent: "neon", pageSize: 7, layout: [{ id: "cache", visible: false, width: "wide" }, null, { id: "cache" }, { id: "gone" }] }));
    expect(read).toMatchObject({ theme: "dark", accent: "green", pageSize: 50 });
    expect(read.layout[0]).toEqual({ id: "cache", visible: false, width: "half" });
    expect(read.layout).toHaveLength(DEFAULTS.layout.length);
  });

  it("belong to one account, and set the look of the page", async () => {
    window.history.replaceState(null, "", "/#/settings");
    server(routes);
    const first = render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "Dark" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    first.unmount();
    server({ ...routes, "GET /api/session": () => ({ ...admin, username: "someone-else" }) });
    render(<App />);
    expect(await screen.findByRole("radio", { name: "Same as my computer" })).toBeChecked();
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });

  it("work for the visit when the browser blocks storage", async () => {
    window.history.replaceState(null, "", "/#/settings");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    server(routes);
    render(<App />);
    await userEvent.setup().click(await screen.findByRole("radio", { name: "Compact" }));
    await waitFor(() => expect(document.documentElement).toHaveAttribute("data-density", "compact"));
    expect(screen.getByText(/doesn't let the page store anything/)).toBeInTheDocument();
  });
});

describe("the rate-limit panel", () => {
  const activity = { checks: 1240, refused: 38, topRefused: [{ namespace: "Local", key: "api:lin", refused: 210 }, { namespace: "my-app", key: "bot-7", refused: 9 }] };
  it("shows once there are checks", async () => {
    server({ ...routes, "GET /api/stats": () => ({ reads: 1, writes: 2, deletes: 0, rateLimits: { checks: 1240, refused: 38 } }), "GET /api/ratelimits": () => activity });
    render(<App />);
    const panel = await screen.findByRole("region", { name: "Rate limits" });
    expect(panel).toHaveTextContent("1,240 checks · 3.1% refused");
    expect(await within(panel).findByText("api:lin")).toBeInTheDocument();
    expect(panel).toHaveTextContent("api:lin210");
    expect(panel).toHaveTextContent("my-app › bot-79");
  });
  it("stays hidden while nothing was checked", async () => {
    server({ ...routes, "GET /api/stats": () => ({ reads: 1, writes: 2, deletes: 0, rateLimits: { checks: 0, refused: 0 } }) });
    render(<App />);
    await screen.findByRole("region", { name: "Summary" });
    expect(screen.queryByRole("region", { name: "Rate limits" })).toBeNull();
  });
});
