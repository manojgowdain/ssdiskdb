import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import benchmark from "../../benchmark.json";
import results from "../../../../../benchmarks/results-2.json";
import { EngineComparison } from "./EngineComparison";
import { EnginePerformance, resetPerformanceHistory } from "./EnginePerformance";
import type { Stats } from "../../api";

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

describe("EngineComparison", () => {
  it("has the medians of benchmarks/results-2.json", () => {
    expect(benchmark.systems.map((s) => s.name)).toEqual(results.systems.map((s) => s.name));
    for (const [index, system] of results.systems.entries()) {
      for (const engine of ["node", "rust"] as const) {
        const expected = new Map<string, number[]>();
        for (const row of system.rows.filter((r) => r.engine === engine)) {
          const key = `${row.operation} ${row.transport} ${row.clients}`;
          expected.set(key, [...(expected.get(key) ?? []), row.opsPerSecond]);
        }
        expect(benchmark.systems[index].rows.map((row) => row[engine].ops)).toEqual([...expected.values()].map((v) => Math.round(median(v))));
      }
    }
  });

  it("shows the chosen protocol and connections next to this server's numbers", async () => {
    render(<EngineComparison live={{ operationsPerSecond: 1234, p99Ms: 1.5, residentBytes: 50 * 1048576 }} />);
    expect(screen.getByText("1,234 ops/s")).toBeInTheDocument();
    expect(screen.getByText("1.5 ms")).toBeInTheDocument();
    const hot = (transport: string, clients: number) => benchmark.systems[0].rows.find((r) => r.operation === "GET, hot key" && r.transport === transport && r.clients === clients)!;
    const cells = () => within(screen.getByRole("table")).getByText("GET, hot key").closest("tr")!;
    expect(cells()).toHaveTextContent(hot("resp", 64).rust.ops.toLocaleString());
    await userEvent.selectOptions(screen.getByLabelText("Protocol"), "gRPC");
    await userEvent.selectOptions(screen.getByLabelText("Connections"), "1");
    expect(cells()).toHaveTextContent(hot("grpc", 1).node.ops.toLocaleString());
    expect(cells()).toHaveTextContent(`${hot("grpc", 1).ratio.toFixed(2)}x`);
  });

  it("opens from the performance panel and goes back to the live charts", async () => {
    resetPerformanceHistory();
    const stats = { performance: { sampledAtMs: 1000 }, interval: { operationsPerSecond: 7 } } as unknown as Stats;
    render(<EnginePerformance stats={stats} source="local" />);
    await userEvent.click(screen.getByRole("button", { name: "Rust engine vs 0.5" }));
    expect(screen.getByRole("table", { name: "Rust engine compared with 0.5" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Resident memory chart/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Live" }));
    expect(screen.getByLabelText(/Resident memory chart/)).toBeInTheDocument();
  });
});
