// Shared steps for the dashboard browser tests.
import { expect, test as base, type Page } from "@playwright/test";
import { stack } from "./env.ts";

export const pages = [
  ["overview", "Overview"], ["keys", "Keys"], ["operations", "Operations"], ["pubsub", "Pub/Sub"],
  ["queues", "Queues"], ["streams", "Streams"], ["locks", "Locks"],
  ["storage", "Storage"], ["backups", "Backups"], ["servers", "Allowed servers"], ["accounts", "Accounts"], ["audit", "Audit log"],
  ["connect", "Connect"], ["settings", "Settings"],
] as const;

/** A page fixture that fails the test on any console error or uncaught exception. */
export const test = base.extend<{ errors: string[] }>({
  baseURL: async ({}, use) => use(stack().dashboard.url),
  errors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await use(errors);
    expect(errors, "console errors on the page").toEqual([]);
  }, { auto: true }],
});
export { expect };

export async function open(page: Page, id: string, heading: string): Promise<void> {
  await page.goto(`/#/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
}
