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
