// Overview: the published 0.5 / 1.0 benchmark next to this server's live numbers (step 14.11).
import { readFileSync } from "node:fs";
import { expect, open, test } from "../../lib/dashboard.ts";

const { systems } = JSON.parse(readFileSync(new URL("../../../dashboard/web/src/benchmark.json", import.meta.url), "utf8"));

test("Overview: the Rust engine compared with 0.5", async ({ page }) => {
  await open(page, "overview", "Overview");
  const panel = page.getByRole("region", { name: "Engine performance" });
  await panel.getByRole("button", { name: "Rust engine vs 0.5" }).click();
  await expect(panel).toContainText(/This server now\s*[\d,.]+ ops\/s/);

  const table = panel.getByRole("table", { name: "Rust engine compared with 0.5" });
  await panel.getByLabel("Protocol").selectOption("grpc");
  await panel.getByLabel("Connections").selectOption("8");
  const row = systems[0].rows.find((r: { operation: string; transport: string; clients: number }) => r.operation === "SET" && r.transport === "grpc" && r.clients === 8);
  await expect(table.getByRole("row", { name: /^SET \d/ })).toContainText(`${row.ratio.toFixed(2)}x`);

  // On a phone the table scrolls inside its box, not the page.
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await panel.getByRole("button", { name: "Live" }).click();
  await expect(table).toBeHidden();
});
