import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { admin, server } from "../test/server";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/servers");
});

describe("the Allowed servers page with hashed keys (step 13.1)", () => {
  it("shows a generated key once, with a warning that it is not shown again", async () => {
    let listed: Array<{ address: string; apiKey: string; blocked: boolean; status: string; lastHeartbeat: string }> = [];
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => null,
      "GET /api/servers": () => listed,
      "POST /api/servers": (body) => {
        listed = [{ address: body.address, apiKey: "••••9f3a", blocked: false, status: "Offline", lastHeartbeat: "Never" }];
        return { apiKey: "ssdb_0123456789abcdef0123456789ab9f3a" };
      }
    });
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Server ID or IP address"), "web-1");
    await user.click(screen.getByRole("button", { name: "Allow server" }));
    expect(await screen.findByText("ssdb_0123456789abcdef0123456789ab9f3a")).toBeInTheDocument();
    expect(screen.getByText(/not shown again/)).toBeInTheDocument();

  });

  it("edits a key's access: permissions and key patterns", async () => {
    let sent: unknown = undefined;
    const row = { address: "web-1", apiKey: "••••9f3a", blocked: false, status: "Offline", lastHeartbeat: "Never", scopes: null as unknown };
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => null,
      "GET /api/servers": () => [row],
      "POST /api/servers/scopes": (body) => { sent = body; row.scopes = body.scopes; return "OK"; }
    });
    render(<App />);
    const user = userEvent.setup();
    expect(await screen.findByText("Full access")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Access" }));
    await user.click(screen.getByRole("checkbox", { name: "Write" }));
    await user.click(screen.getByRole("checkbox", { name: "Publish" }));
    await user.type(screen.getByLabelText("Key patterns"), "cache:*");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Access for web-1: read, subscribe · keys cache:\*/)).toBeInTheDocument();
    expect(sent).toEqual({ address: "web-1", scopes: { permissions: ["read", "subscribe"], keys: ["cache:*"] } });
  });

  it("sets a request limit", async () => {
    let sent: unknown = undefined;
    const row = { address: "web-1", apiKey: "••••9f3a", blocked: false, status: "Offline", lastHeartbeat: "Never", scopes: null as unknown };
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => null,
      "GET /api/servers": () => [row],
      "POST /api/servers/scopes": (body) => { sent = body; row.scopes = body.scopes; return "OK"; }
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Access" }));
    await user.type(screen.getByLabelText("Request limit"), "100");
    await user.selectOptions(screen.getByLabelText("Limit period"), "minute");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Access for web-1: All permissions · 100 requests per minute/)).toBeInTheDocument();
    expect(sent).toEqual({ address: "web-1", scopes: { permissions: ["read", "write", "publish", "subscribe"], rate: { limit: 100, period: 60000 } } });
  });
});
