import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { admin, server } from "../test/server";
import { describeAction } from "./Audit";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/audit");
});

const entry = (id: number, action: string, target = "") => ({ id, at: "2026-12-23T10:00:00.000Z", actor: "operator", role: "admin", action, target, detail: "", remoteAddr: "127.0.0.1:5000" });

describe("the Audit log page (step 13.5)", () => {
  it("lists entries newest first, filters and pages", async () => {
    const queries: string[] = [];
    server({
      "GET /api/session": () => admin,
      "GET /api/connection": () => null,
      "GET /api/audit": (_body, _init, url) => {
        queries.push(url.search);
        if (url.searchParams.get("before") === "2") return { entries: [entry(1, "/api/login")], next: null };
        if (url.searchParams.get("action") === "logout") return { entries: [], next: null };
        return { entries: [entry(3, "request.DELETE", "/api/keys"), entry(2, "request.POST", "/api/servers/scopes")], next: 2 };
      }
    });
    render(<App />);
    const user = userEvent.setup();
    expect(await screen.findByText("Removed keys")).toBeInTheDocument();
    expect(screen.getByText("Changed servers/scopes")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show older" }));
    expect(await screen.findByText("Signed in")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Show"), "logout");
    await user.type(screen.getByLabelText("Account"), "operator");
    await user.click(screen.getByRole("button", { name: "Filter" }));
    expect(await screen.findByText("Nothing recorded")).toBeInTheDocument();
    expect(queries).toEqual(["", "?before=2", "?actor=operator&action=logout"]);
  });

  it("is only for admins", async () => {
    server({ "GET /api/session": () => ({ ...admin, role: "junior" }), "GET /api/connection": () => null, "GET /api/overview": () => ({}) });
    render(<App />);
    await screen.findAllByRole("link");
    expect(screen.queryByRole("link", { name: /Audit log/ })).not.toBeInTheDocument();
  });

  it("describes actions in plain words", () => {
    expect(describeAction({ action: "logout", target: "/api/logout" })).toBe("Signed out");
    expect(describeAction({ action: "import.v0.5", target: "x" })).toBe("Imported settings (v0.5)");
    expect(describeAction({ action: "request.POST", target: "/api/operations", detail: "queuePause" })).toBe("Ran queuePause");
    expect(describeAction({ action: "request.POST", target: "/api/operations", detail: "" })).toBe("Ran an operation");
    expect(describeAction({ action: "request.PUT", target: "/api/connection" })).toBe("Changed connection");
  });
});
