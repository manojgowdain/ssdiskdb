// Every page in the menu opens, with its heading, title and no console errors.
import { expect, open, pages, test } from "../../lib/dashboard.ts";

for (const [id, label] of pages) {
  test(`page ${label} opens`, async ({ page }) => {
    await open(page, id, label);
    await expect(page).toHaveTitle(`${label} · SSDiskDB Insights`);
  });
}

test("the menu links to every page", async ({ page }) => {
  await open(page, "overview", "Overview");
  const nav = page.getByRole("navigation", { name: "Dashboard" });
  for (const [, label] of pages) {
    await nav.getByRole("link", { name: label, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: label })).toBeVisible();
  }
});
