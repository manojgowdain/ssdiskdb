import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { backupOverview } from "../test/data";
import { admin, server, type Handler } from "../test/server";

const restored = { result: { restored: 12, skippedExpired: 1, safetyBackup: "before-restore-1.ssdbak" } };

function open(routes: Record<string, Handler> = {}, session = admin) {
  const calls = server({ "GET /api/session": () => session, "GET /api/backups": () => backupOverview, ...routes });
  render(<App />);
  return calls;
}
const sent = (calls: ReturnType<typeof server>) => calls.filter((call) => call.method === "POST" && call.path === "/api/backups").map((call) => call.body);

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/backups");
});

describe("the backups page", () => {
  it("is only for an admin on the server itself", async () => {
    for (const session of [{ ...admin, role: "senior" as const }, { ...admin, remote: true }]) {
      const calls = server({ "GET /api/session": () => session, "GET /api/stats": () => ({}) });
      const { unmount } = render(<App />);
      expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Backups" })).toBeNull();
      expect(calls.some((call) => call.path === "/api/backups")).toBe(false);
      unmount();
    }
  });

  it("shows where each copy is, with a download for each place", async () => {
    open();
    const link = await screen.findByRole("link", { name: "Download ssdiskdb-20261215.ssdbak from your bucket" });
    expect(link).toHaveAttribute("href", "/api/backups/file?name=ssdiskdb-20261215.ssdbak&place=remote");
    expect(screen.getByRole("button", { name: "Copy auto-20261214.ssdbak to your bucket" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy auto-20261213.ssdbak to this server" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy ssdiskdb-20261215/ })).toBeNull();
  });

  it("replaces data only after the word is typed, and names the safety copy", async () => {
    const calls = open({ "POST /api/backups": () => restored });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Restore ssdiskdb-20261215.ssdbak" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("safety copy of your current data is taken first");
    expect(within(dialog).getByRole("button", { name: "Replace all data" })).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/to confirm/), "replace{Enter}");
    expect(await screen.findByText(/Restored 12 records\..*saved as before-restore-1\.ssdbak/)).toBeInTheDocument();
    expect(sent(calls)).toEqual([{ action: "restore", name: "ssdiskdb-20261215.ssdbak", mode: "replace" }]);
  });

  it("needs the passphrase of an encrypted backup, and shows why a restore failed", async () => {
    const calls = open({ "POST /api/backups": () => new Response(JSON.stringify({ error: "Please wait: a backup is being taken" }), { status: 409 }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Restore auto-20261214.ssdbak" }));
    await user.click(screen.getByRole("radio", { name: /Merge into it/ }));
    expect(screen.getByRole("button", { name: "Merge backup" })).toBeDisabled();
    await user.type(screen.getByLabelText("Passphrase of this backup"), "long-enough");
    await user.click(screen.getByRole("button", { name: "Merge backup" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please wait");
    expect(sent(calls)).toEqual([{ action: "restore", name: "auto-20261214.ssdbak", mode: "merge", passphrase: "long-enough" }]);
  });

  it("deletes one copy and says what happens to the other", async () => {
    const calls = open({ "POST /api/backups": () => ({}) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete ssdiskdb-20261215.ssdbak from this server" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("The copy in your bucket stays.");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sent(calls)).toEqual([{ action: "delete", name: "ssdiskdb-20261215.ssdbak", place: "local" }]));
  });

  it("adds a file from this computer as it is, and refuses other files", async () => {
    let uploaded: unknown;
    const calls = open({ "POST /api/backups/file": (_body, init) => { uploaded = init.body; return {}; } });
    const user = userEvent.setup({ applyAccept: false });
    const picker = await screen.findByLabelText("Backup file from this computer");
    await user.upload(picker, new File(["x"], "holiday.jpg"));
    expect(await screen.findByRole("alert")).toHaveTextContent("ends in .ssdbak");
    const file = new File(["backup"], "old.ssdbak");
    await user.upload(picker, file);
    expect(await screen.findByText(/Added old\.ssdbak/)).toBeInTheDocument();
    expect(uploaded).toBe(file);
    expect(calls.find((call) => call.path === "/api/backups/file")?.query.get("name")).toBe("old.ssdbak");
  });
});

describe("the bucket", () => {
  it("never shows a secret, even if the server sent one", async () => {
    open({ "GET /api/backups": () => ({ ...backupOverview, storage: { ...backupOverview.storage, secretAccessKey: "top-secret" } }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Change" }));
    const secret = screen.getByLabelText("Secret access key");
    expect(secret).toHaveAttribute("type", "password");
    expect(secret).toHaveValue("");
    expect(document.body.innerHTML).not.toContain("top-secret");
  });

  it("builds the address from what the service shows, and clears the form afterwards", async () => {
    const calls = open({ "GET /api/backups": () => ({ ...backupOverview, storage: undefined }), "POST /api/backups": () => ({}) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Connect a bucket" }));
    await user.selectOptions(screen.getByLabelText("Service"), "r2");
    await user.type(screen.getByLabelText("Account ID"), "ABC123");
    await user.type(screen.getByLabelText("Bucket"), "my-backups");
    await user.type(screen.getByLabelText("Access key ID"), "AKID");
    await user.type(screen.getByLabelText("Secret access key"), "s3cret");
    await user.click(screen.getByRole("button", { name: "Test and connect" }));
    expect(await screen.findByText(/Connected to my-backups/)).toBeInTheDocument();
    expect(sent(calls)).toEqual([{
      action: "connect",
      storage: { endpoint: "https://abc123.r2.cloudflarestorage.com", region: "auto", bucket: "my-backups", prefix: "", accessKeyId: "AKID", secretAccessKey: "s3cret" }
    }]);
    expect(screen.queryByLabelText("Secret access key")).toBeNull();
  });
});
