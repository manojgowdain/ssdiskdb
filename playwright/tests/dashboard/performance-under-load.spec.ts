// Overview: the interval metrics match load this test counts itself (step 14.0).
// Other specs share the engine, so its totals may be higher than ours, never lower.
import { appHeaders, stack } from "../../lib/env.ts";
import { expect, open, test } from "../../lib/dashboard.ts";

interface Stats {
  interval?: { operationsPerSecond?: number; p50Ms?: number; p95Ms?: number; p99Ms?: number; cacheHitPercent?: number; cpuPercent?: number; residentBytes?: number };
  performance: { sampledAtMs: number; latencyHistogram: { counts: number[] } };
}
const total = (s: Stats) => s.performance.latencyHistogram.counts.reduce((a, b) => a + b, 0);
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

test("Overview: throughput, latency and CPU are right while the engine is under load", async ({ page, request }) => {
  const url = `${stack().engine.http}/v1/`, headers = { ...appHeaders(), "content-type": "application/json" };
  const call = async (method: string, args: unknown[]) => {
    const response = await fetch(url + method, { method: "POST", headers, body: JSON.stringify(args) });
    if (!response.ok) throw new Error(`${method}: ${response.status} ${await response.text()}`);
    await response.arrayBuffer();
  };
  const stats = async () => {
    const response = await request.get("/api/stats");
    expect(response.status()).toBe(200);
    return (await response.json()) as Stats;
  };

  await call("set", ["e2e:load", "x"]);
  let running = true, done = 0;
  // Eight clients, three reads to each write.
  const load = Promise.all(Array.from({ length: 8 }, async (_, worker) => {
    for (let i = 0; running; i++) {
      await call(i % 4 ? "get" : "set", i % 4 ? ["e2e:load"] : [`e2e:load:${worker}`, i]);
      done++;
    }
  }));
  try {
    const first = await stats(), doneAtFirst = done;
    const samples: Stats[] = [];
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 500));
      samples.push(await stats());
    }
    const last = samples.at(-1)!, counted = done - doneAtFirst;
    const seconds = (last.performance.sampledAtMs - first.performance.sampledAtMs) / 1000;
    const recorded = total(last) - total(first);
    // Requests in flight at either end may fall on the other side of a sample.
    expect(counted).toBeGreaterThan(50);
    expect(recorded).toBeGreaterThanOrEqual(counted * 0.9 - 16);

    const intervals = samples.map((s) => s.interval!);
    for (const v of intervals) {
      expect(v.operationsPerSecond).toBeGreaterThan(0);
      expect(v.p50Ms).toBeGreaterThan(0);
      expect(v.p95Ms).toBeGreaterThanOrEqual(v.p50Ms!);
      expect(v.p99Ms).toBeGreaterThanOrEqual(v.p95Ms!);
      expect(v.residentBytes).toBeGreaterThan(0);
    }
    // The rates shown agree with what the engine counted over the whole time.
    const shown = median(intervals.map((v) => v.operationsPerSecond!));
    expect(shown).toBeGreaterThan((recorded / seconds) * 0.5);
    expect(shown).toBeLessThan((recorded / seconds) * 2);
    expect(median(intervals.map((v) => v.cpuPercent!))).toBeGreaterThan(0);
    expect(median(intervals.map((v) => v.cacheHitPercent!))).toBeGreaterThan(50);

    await open(page, "overview", "Overview");
    const panel = page.getByRole("region", { name: "Engine performance" });
    await expect(panel).toContainText(/Operations per second\s*[1-9][\d,.]* ops\/s/);
    await expect(panel).toContainText(/P99 latency\s*[\d.,]+ ms/);
  } finally {
    running = false;
    await load;
  }
});
