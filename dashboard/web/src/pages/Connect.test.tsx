import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { admin, server } from "../test/server";

const KEY = "ssdb_0123456789abcdef0123456789abcdef";
const connection = {
  listeners: { dashboard: { port: 8971, tls: false }, grpc: { port: 8972, tls: false }, resp: { port: 6379, host: "127.0.0.1", tls: false, password: true } },
  settings: { https: "none" },
  canEdit: true,
  tls: { active: false, source: null, uploaded: null, coversDomain: null, restartNeeded: false }
};

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/connect");
});

describe("the connect page", () => {
  it("keeps the API key off the screen until the admin asks for it", async () => {
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => connection,
      "GET /api/servers": () => [{ address: "my-app", status: "Offline", blocked: false, apiKey: KEY, lastHeartbeat: "Never" }]
    });
    render(<App />);
    const fill = await screen.findByRole("checkbox", { name: "Fill in the API key" });
    expect(fill).not.toBeChecked();
    expect(document.body.textContent).not.toContain(KEY);
    expect(document.body.textContent).toContain("<api-key>");

    await userEvent.click(fill);
    expect(document.body.textContent).toContain(KEY);
    expect(screen.getByText(/Treat them like a password/)).toBeInTheDocument();
  });

  it("shows the engine address and dashboard address separately", async () => {
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => connection,
      "GET /api/servers": () => []
    });
    render(<App />);
    expect(await screen.findByText("Engine address (for apps)")).toBeInTheDocument();
    expect(screen.getByText("Dashboard address (for operators)")).toBeInTheDocument();
    expect(screen.getByText(/Do not point application SDKs at the dashboard port/)).toBeInTheDocument();
  });
});
