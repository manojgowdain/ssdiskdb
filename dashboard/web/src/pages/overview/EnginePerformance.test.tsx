import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { EnginePerformance, resetPerformanceHistory } from "./EnginePerformance";
import type { Stats } from "../../api";

function makeStats(at: number, ops: number, ioKind = "process"): Stats {
  return {
    reads: 10,
    writes: 5,
    performance: { sampledAtMs: at },
    interval: {
      operationsPerSecond: ops,
      p50Ms: 0.5,
      p95Ms: 2.1,
      p99Ms: 5.4,
      cacheHitPercent: 92.5,
      cpuPercent: 12.3,
      residentBytes: 64 * 1048576,
      ioReadBytesPerSecond: 4096,
      ioWriteBytesPerSecond: 2048,
      ioKind
    }
  } as unknown as Stats;
}

describe("EnginePerformance", () => {
  beforeEach(() => resetPerformanceHistory());

  it("renders units and live charts across samples", () => {
    const { rerender } = render(<EnginePerformance stats={makeStats(1000, 120)} source="local" />);
    rerender(<EnginePerformance stats={makeStats(2000, 240)} source="local" />);
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("240 ops/s");
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("0.5 ms");
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("92.5%");
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("64 MiB");
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("4 KiB/s");
    expect(screen.getByLabelText(/Latency percentiles chart/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Reads from RAM and CPU chart/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Resident memory chart/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Disk \/ process I\/O chart/)).toBeInTheDocument();
  });

  it("shows idle and disconnected states clearly", () => {
    const { rerender } = render(<EnginePerformance stats={makeStats(1000, 0)} source="local" />);
    expect(screen.getByText("Idle (0 ops/s)")).toBeInTheDocument();

    rerender(<EnginePerformance stats={makeStats(1000, 0)} disconnected source="local" />);
    expect(screen.getByText("Disconnected")).toBeInTheDocument();
    expect(screen.getByText(/Lost connection to the engine metrics endpoint/)).toBeInTheDocument();
  });

  it("keeps the share of reads from RAM while nothing is read", () => {
    const idle = { cacheHits: 3, cacheMisses: 1, performance: { sampledAtMs: 1000 }, interval: { operationsPerSecond: 0 } } as unknown as Stats;
    const { rerender } = render(<EnginePerformance stats={idle} source="local" />);
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("Reads from RAM75%");
    rerender(<EnginePerformance stats={{ ...idle, cacheHits: 0, cacheMisses: 0 }} source="local" />);
    expect(screen.getByRole("region", { name: "Engine performance" })).toHaveTextContent("Reads from RAMNo reads yet");
  });

  it("displays dashes for unavailable counters", () => {
    const stats = {
      performance: { sampledAtMs: 1000 },
      interval: { operationsPerSecond: 0, ioKind: "unavailable" }
    } as unknown as Stats;
    render(<EnginePerformance stats={stats} source="local" />);
    expect(screen.getByText(/I\/O source: unavailable/)).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(5);
  });
});
