// Overview: "Reads from RAM" follows the engine's value cache, which is on by default (steps 18.8 and 18.10).
import { appHeaders, stack } from "../../lib/env.ts";
import { expect, open, test } from "../../lib/dashboard.ts";

test("Overview: reads of the same key are shown as reads from RAM", async ({ page, request }) => {
  const call = async (method: string, args: unknown[]) => {
    const response = await request.post(`${stack().engine.http}/v1/${method}`, { headers: appHeaders(), data: args });
    expect(response.status(), await response.text()).toBe(200);
  };
  await call("set", ["e2e:ram", "kept in memory"]);
  for (let i = 0; i < 50; i++) await call("get", ["e2e:ram"]);

  await open(page, "overview", "Overview");
  const summary = page.getByRole("region", { name: "Summary" }).getByRole("group", { name: "Reads from RAM" });
  // The share, how many reads that is, and the memory used with the limit the engine chose itself.
  await expect(summary).toContainText(/[1-9]\d*%/);
  await expect(summary).toContainText(/of \S+ needed no disk · .+ of .+ RAM/);
  await expect(page.getByRole("region", { name: "Engine performance" })).toContainText(/Reads from RAM\s*[\d.]+%/);
});
