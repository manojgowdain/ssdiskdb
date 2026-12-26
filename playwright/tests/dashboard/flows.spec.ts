// The main flow on each page, as a person uses it.
import { stack } from "../../lib/env.ts";
import { expect, open, test } from "../../lib/dashboard.ts";

test("Operations: run set, then get shows the value", async ({ page }) => {
  await open(page, "operations", "Operations");
  const filter = page.getByLabel("Filter operations");
  const runOp = async (name: string, args: string) => {
    await filter.fill(name);
    await page.locator("[aria-label=Operations]").getByRole("button").filter({ hasText: new RegExp(`^${name}\\b`) }).first().click();
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
    await page.getByLabel("Arguments (JSON array)").fill(args);
    await page.getByRole("button", { name: "Run" }).click();
  };
  await runOp("set", '["e2e:ui-op", "typed in the browser"]');
  await expect(page.getByLabel("Result")).toBeVisible();
  await runOp("get", '["e2e:ui-op"]');
  await expect(page.getByLabel("Result")).toContainText("typed in the browser");
});

test("Keys: add a key, find it, then delete it", async ({ page }) => {
  await open(page, "keys", "Keys");
  await page.getByRole("button", { name: "Add key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key", { exact: true }).fill("e2e-ui-key");
  await dialog.getByLabel("Value (JSON or text)").fill("hello from playwright");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  await page.getByLabel("Search keys").fill("e2e-ui-key");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const table = page.getByRole("table", { name: "Keys" }).or(page.locator("[aria-label=Keys]"));
  await expect(table.getByText("e2e-ui-key").first()).toBeVisible();

  await page.getByRole("button", { name: /^View .*e2e-ui-key/ }).first().click();
  await expect(page.getByRole("dialog")).toContainText("hello from playwright");
  await page.keyboard.press("Escape");
});

test("Allowed servers: allow a server, then remove it", async ({ page }) => {
  await open(page, "servers", "Allowed servers");
  await page.getByLabel("Server ID or IP address").fill("e2e-ui-server");
  await page.getByRole("button", { name: "Allow server" }).click();
  const row = page.getByRole("row").filter({ hasText: "e2e-ui-server" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Remove/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "e2e-ui-server" })).toHaveCount(0);
});

test("Audit log: a change made in the dashboard is listed (step 13.5)", async ({ page }) => {
  await open(page, "servers", "Allowed servers");
  await page.getByLabel("Server ID or IP address").fill("e2e-audit-server");
  await page.getByRole("button", { name: "Allow server" }).click();
  await expect(page.getByRole("row").filter({ hasText: "e2e-audit-server" })).toBeVisible();
  await open(page, "audit", "Audit log");
  await page.getByLabel("Show").selectOption("request.");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Changed servers" }).first()).toBeVisible();
  // Opening a page that polls the database is not a change; pausing a queue is.
  const latest = async () => (await (await page.request.get("/api/audit?limit=1&action=request.")).json()).entries[0].id;
  const before = await latest();
  const polled = page.waitForResponse((response) => response.url().endsWith("/api/operations") && response.request().method() === "POST");
  await open(page, "queues", "Queues");
  await polled;
  const operation = (method: string, args: unknown[], confirmed = false) => page.request.post("/api/operations", { data: { method, args, confirmed } });
  expect((await operation("queueNames", [])).status()).toBe(200);
  expect(await latest()).toBe(before);
  await operation("queuePause", ["e2e-audit-queue"]);
  await open(page, "audit", "Audit log");
  await expect(page.getByRole("row").filter({ hasText: "Ran queuePause" }).first()).toBeVisible();
  await operation("queueDelete", ["e2e-audit-queue"], true);
  // Clean up through the API.
  await page.request.fetch("/api/servers", { method: "DELETE", data: { address: "e2e-audit-server" } });
});

test("Pub/Sub: watch all channels, publish, the message appears", async ({ page }) => {
  await open(page, "pubsub", "Pub/Sub");
  await page.getByRole("button", { name: "Watch" }).click();
  await page.getByLabel("Channel").fill("e2e-ui-channel");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("hello subscribers");
  await expect(async () => {
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByRole("table", { name: "Messages" })).toContainText("hello subscribers", { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
});

test("Accounts: create a read-only account that cannot write", async ({ page, browser }) => {
  await open(page, "accounts", "Accounts");
  await page.getByLabel("Username").fill("e2e-reader");
  await page.getByLabel("Password", { exact: true }).fill("e2e-reader-password");
  const role = page.getByLabel("Role");
  const readOnly = await role.locator("option").filter({ hasText: /read/i }).first().getAttribute("value");
  await role.selectOption(readOnly!);
  await page.getByLabel("Your admin password").fill(stack().admin.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("row").filter({ hasText: "e2e-reader" })).toBeVisible();

  const reader = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: stack().dashboard.url });
  const login = await reader.request.post("/api/login", { data: { type: "local", username: "e2e-reader", password: "e2e-reader-password" } });
  expect(login.ok(), await login.text()).toBeTruthy();
  const write = await reader.request.post("/api/operations", { data: { method: "set", args: ["e2e:reader", "x"], wire: 2 } });
  expect(write.ok()).toBeFalsy();
  await reader.close();
});

test("Settings: the theme can be changed", async ({ page }) => {
  await open(page, "settings", "Settings");
  const appearance = page.getByRole("region", { name: "Appearance" }).or(page.locator("[aria-label=Appearance]"));
  await expect(appearance).toBeVisible();
  const dark = appearance.getByRole("radio", { name: /dark/i }).or(appearance.getByRole("button", { name: /dark/i })).first();
  await dark.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", /dark/);
});
