import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { storageReport } from "../test/data";
import { admin, junior, server, type Handler } from "../test/server";

const damaged = {
  ok: false, scannedKeys: 5, records: 5, expiredPending: 0, corrupt: ["s:bad"], corruptCount: 1,
  staleTtlRows: 0, missingTtlRows: 2, orphanIndexRows: 0, missingIndexRows: 0, unknownKeys: 0, repaired: 0
};

function open(routes: Record<string, Handler> = {}, session = admin) {
  const calls = server({ "GET /api/session": () => session, "GET /api/storage": () => storageReport, ...routes });
  render(<App />);
  return calls;
}
const maintenance = (calls: ReturnType<typeof server>) => calls.filter((call) => call.path === "/api/maintenance").map((call) => call.body);

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/storage");
});

describe("the storage page", () => {
  it("shows what takes up space, largest first, and warns in words when the disk is nearly full", async () => {
    open();
    const types = await screen.findByRole("list", { name: "Size by type" });
    expect(within(types).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["string4.0 MB", "sorted set1.0 KB"]);
    expect(within(screen.getByRole("list", { name: "Files on disk by kind" })).getAllByRole("listitem")[0]).toHaveTextContent("Data files2.0 MB");
    expect(screen.getByRole("region", { name: "Space on this disk" })).toHaveTextContent("Almost full");
    expect(screen.getByRole("link", { name: "report" })).toHaveAttribute("href", "#/keys?search=report&namespace=Local");
    expect(screen.queryByText(/are minimums/)).toBeNull();
  });

  it("says when the figures are lower bounds", async () => {
    open({ "GET /api/storage": () => ({ ...storageReport, usage: { ...storageReport.usage, exact: false, records: 200_000 } }) });
    expect(await screen.findByText(/counting stopped after 200,000 records/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Space on this disk" })).toHaveTextContent("at least 5.0 MB uncompressed");
  });

  it("keeps maintenance for the admin", async () => {
    open({}, junior);
    await screen.findByRole("list", { name: "Size by type" });
    expect(screen.queryByRole("region", { name: "Maintenance" })).toBeNull();
  });

  it("asks before making the database read-only, then counts again", async () => {
    const calls = open({ "POST /api/maintenance": () => ({ result: null }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Make read-only" }));
    expect(maintenance(calls)).toEqual([]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make read-only" }));
    expect(await screen.findByText("The database is now read-only.")).toBeInTheDocument();
    expect(maintenance(calls)).toEqual([{ action: "readonly", readOnly: true }]);
    await waitFor(() => expect(calls.filter((call) => call.path === "/api/storage").at(-1)?.query.get("fresh")).toBe("1"));
  });

  it("reports damage, and repairs only after a question", async () => {
    const calls = open({ "POST /api/maintenance": (body) => ({ result: body.repair ? { ...damaged, repaired: 2 } : damaged }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Run check" }));
    expect(await screen.findByText("The check found problems.")).toBeInTheDocument();
    expect(screen.getByText("s:bad")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Repair indexes" }));
    await user.click(screen.getByRole("button", { name: "Repair" }));
    expect(await screen.findByText(/Repaired 2 index rows/)).toBeInTheDocument();
    expect(maintenance(calls)).toEqual([{ action: "check" }, { action: "check", repair: true }]);
  });
});
