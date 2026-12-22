import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { admin, junior, server } from "../test/server";

const counts = (dead: number, paused = false) => ({ waiting: 1, delayed: 0, active: 0, completed: 2, dead, paused, repeats: 0 });
const deadJob = { id: "7", data: { to: "a@example.com" }, state: "dead", priority: 0, attempts: 3, attemptsMade: 3, createdAt: 1, runAt: 1, worker: null, leaseUntil: null, progress: null, result: null, error: "SMTP timeout" };

/** Answers POST /api/operations from a table of operation name -> result. */
function operations(results: Record<string, (args: unknown[]) => unknown>) {
  return (body: { method: string; args: unknown[] }) => {
    const answer = results[body.method];
    if (!answer) return new Response(JSON.stringify({ error: `unexpected ${body.method}` }), { status: 400 });
    return { result: answer(body.args) };
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("the Queues page", () => {
  it("lists queues with their counts, shows dead jobs and retries one", async () => {
    window.history.replaceState(null, "", "/#/queues");
    const calls = server({
      "GET /api/session": () => admin,
      "POST /api/operations": operations({
        queueNames: () => ["emails"],
        queueCounts: () => counts(1),
        queueList: (args) => (args[1] === "dead" ? [deadJob] : []),
        queueRetry: () => true
      })
    });
    render(<App />);
    const table = await screen.findByRole("table", { name: "Queues" });
    expect(within(table).getByRole("button", { name: "emails" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "dead" }));
    expect(await screen.findByText("SMTP timeout")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    const retry = calls.find((call) => call.body?.method === "queueRetry");
    expect(retry?.body.args).toEqual(["emails", "7"]);
  });

  it("offers no changes to a read-only account", async () => {
    window.history.replaceState(null, "", "/#/queues");
    server({
      "GET /api/session": () => junior,
      "POST /api/operations": operations({ queueNames: () => ["emails"], queueCounts: () => counts(0), queueList: () => [deadJob] })
    });
    render(<App />);
    await screen.findByRole("cell", { name: "7" });
    expect(screen.queryByRole("button", { name: "Pause queue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });
});

describe("the Streams page", () => {
  it("shows groups with their lag and the newest entries", async () => {
    window.history.replaceState(null, "", "/#/streams");
    server({
      "GET /api/session": () => admin,
      "POST /api/operations": operations({
        streamNames: () => ["orders"],
        xlen: () => 3,
        xinfoGroups: () => [{ name: "billing", consumers: 1, pending: 2, lastDeliveredId: "1-0", lag: 1 }],
        xrevrange: () => [{ id: "1700000000000-0", fields: { n: 3 } }]
      })
    });
    render(<App />);
    const groups = await screen.findByRole("table", { name: "Consumer groups" });
    expect(within(groups).getByText("billing")).toBeInTheDocument();
    expect(await screen.findByText("1700000000000-0")).toBeInTheDocument();
  });
});

describe("the Locks page", () => {
  it("lists locks and elections with their holders", async () => {
    window.history.replaceState(null, "", "/#/locks");
    server({
      "GET /api/session": () => admin,
      "POST /api/operations": operations({
        lockNames: () => [{ name: "invoice-42", kind: "lock" }, { name: "nightly", kind: "election" }],
        lockInfo: () => ({ fence: 5, holders: [{ owner: "worker-1", token: 5, mode: "write", acquiredAt: 1, expiresAt: Date.now() + 60_000 }] }),
        leaderGet: () => null
      })
    });
    render(<App />);
    const table = await screen.findByRole("table", { name: "Locks" });
    expect(within(table).getByText("worker-1")).toBeInTheDocument();
    expect(within(table).getByText("free")).toBeInTheDocument();
  });

  it("explains an empty page", async () => {
    window.history.replaceState(null, "", "/#/locks");
    server({ "GET /api/session": () => admin, "POST /api/operations": operations({ lockNames: () => [] }) });
    render(<App />);
    expect(await screen.findByText("No locks yet")).toBeInTheDocument();
  });
});
