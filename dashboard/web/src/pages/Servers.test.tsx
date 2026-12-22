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
});
