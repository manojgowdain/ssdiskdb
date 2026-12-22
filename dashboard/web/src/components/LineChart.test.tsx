import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LineChart } from "./LineChart";

const times = [1_000, 3_000, 5_000];
const series = [
  { id: "reads", label: "Reads/s", color: "#338ced", values: [1, 4, 2] },
  { id: "writes", label: "Writes/s", color: "#e76624", values: [0, 0.5, 3] }
];

describe("LineChart", () => {
  it("names every series in a legend", () => {
    render(<LineChart title="Throughput" times={times} series={series} windowMs={10_000} />);
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Reads/s", "Writes/s"]);
  });

  it("draws only the samples inside the time window, inside the plot", () => {
    // Four minutes of samples every 2 s, shown in a two-minute window; the oldest one is a spike.
    const long = Array.from({ length: 121 }, (_, index) => index * 2_000);
    const values = long.map((_, index) => (index === 0 ? 900 : 5));
    const { container } = render(
      <LineChart title="Ops" times={long} series={[{ id: "ops", label: "ops/s", color: "#338ced", values }]} windowMs={120_000} />
    );
    const svg = container.querySelector("svg")!;
    const width = Number(svg.getAttribute("width"));
    const xs = [...(svg.querySelector("path.chart-line")!.getAttribute("d") ?? "").matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
    expect(xs.length).toBe(61);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(44);
    expect(Math.max(...xs)).toBeLessThanOrEqual(width);
    // The spike left the window, so it no longer sets the scale.
    expect(container.querySelector("svg")!.textContent).not.toMatch(/900|1,000|1000/);
  });

  it("keeps lines inside the plot when samples arrive out of order", () => {
    // A late sample from long before the window, after newer ones, as a restarted poller can send.
    const mixed = [100_000, 102_000, 1_000, 104_000];
    const { container } = render(
      <LineChart title="Ops" times={mixed} series={[{ id: "ops", label: "ops/s", color: "#338ced", values: [1, 2, 900, 3] }]} windowMs={120_000} />
    );
    const svg = container.querySelector("svg")!;
    const xs = [...(svg.querySelector("path.chart-line")!.getAttribute("d") ?? "").matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
    expect(xs.length).toBe(3);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(44);
    expect(svg.querySelector("path.chart-line")!.closest("g")!.getAttribute("clip-path")).toMatch(/^url\(#chart-clip-/);
  });

  it("shows every value in a table view, newest first", async () => {
    render(<LineChart title="Throughput" times={times} series={series} windowMs={10_000} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Show table" }));
    const table = screen.getByRole("table", { name: "Throughput" });
    const cells = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").slice(1).map((cell) => cell.textContent));
    expect(cells).toEqual([["2", "3"], ["4", "0.5"], ["1", "0"]]);
  });

  it("reads out the values at a point for keyboard users", async () => {
    render(<LineChart title="Throughput" times={times} series={series} windowMs={10_000} />);
    const user = userEvent.setup();
    await user.tab();
    const tooltip = screen.getByRole("status");
    expect(tooltip).toHaveTextContent("2Reads/s");
    expect(tooltip).toHaveTextContent("3Writes/s");
    await user.keyboard("{ArrowLeft}");
    expect(tooltip).toHaveTextContent("4Reads/s");
  });
});
