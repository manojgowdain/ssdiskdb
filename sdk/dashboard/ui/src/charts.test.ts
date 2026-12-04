import { describe, expect, it } from "vitest";
import { compact, formatRate, niceTicks, toRate } from "./charts";

describe("compact", () => {
  it("writes numbers in full under 10,000 and shortens bigger ones", () => {
    expect(compact(0)).toBe("0");
    expect(compact(1284)).toBe("1,284");
    expect(compact(10_000)).toBe("10K");
    expect(compact(12_900)).toBe("12.9K");
    expect(compact(4_200_000)).toBe("4.2M");
  });
});

describe("formatRate", () => {
  it("keeps one decimal for small rates", () => {
    expect(formatRate(0)).toBe("0");
    expect(formatRate(0.5)).toBe("0.5");
    expect(formatRate(9.94)).toBe("9.9");
    expect(formatRate(1520.4)).toBe("1,520");
  });
});

describe("niceTicks", () => {
  it("rounds the axis up to clean steps from zero", () => {
    expect(niceTicks(87)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(4)).toEqual([0, 1, 2, 3, 4]);
    expect(niceTicks(0.5)).toEqual([0, 0.2, 0.4, 0.6]);
  });

  it("gives an empty chart an axis to stand on", () => {
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});

describe("toRate", () => {
  it("turns two counter snapshots into per-second rates", () => {
    const rate = toRate({ at: 0, reads: 10, writes: 4, deletes: 0 }, { at: 2000, reads: 30, writes: 5, deletes: 2 });
    expect(rate).toEqual({ at: 2000, reads: 10, writes: 0.5, deletes: 1 });
  });

  it("reads a counter reset (a server restart) as zero, never as a negative rate", () => {
    const rate = toRate({ at: 0, reads: 500, writes: 9, deletes: 1 }, { at: 1000, reads: 3, writes: 9, deletes: 1 });
    expect(rate?.reads).toBe(0);
  });

  it("needs time to pass", () => {
    expect(toRate({ at: 5, reads: 1, writes: 1, deletes: 1 }, { at: 5, reads: 2, writes: 2, deletes: 2 })).toBeNull();
  });
});
