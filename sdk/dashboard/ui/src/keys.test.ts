import { describe, expect, it } from "vitest";
import { hasBinary, isEditable, logicalName, rateLimitSummary, runBulk } from "./keys";
import { countdown, duration, HOUR, MINUTE, DAY } from "./time";
import { newTtlDraft, resolveTtl } from "./ttl";
import { keyRow } from "./test/data";

describe("logicalName", () => {
  it("keeps the namespace prefix and undoes the escaping of hash and sorted-set names", () => {
    expect(logicalName("s:client:web-1:user:1")).toBe("client:web-1:user:1");
    expect(logicalName("h:app%3Auser%2541:name:first")).toBe("app:user%41");
    expect(logicalName("s:100%25")).toBe("100%25");
  });
});

describe("runBulk", () => {
  it("runs a few at a time and carries on after a failure", async () => {
    let running = 0;
    let most = 0;
    const result = await runBulk([1, 2, 3, 4, 5, 6, 7, 8, 9], async (item) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      if (item === 2) throw new Error("no");
    });
    expect(most).toBe(4);
    expect(result.done).toHaveLength(8);
    expect(result.failed.map(({ item }) => item)).toEqual([2]);
  });
});

describe("editing", () => {
  it("is refused for binary values, which would come back as a wrapper object", () => {
    expect(hasBinary({ nested: [{ type: "Buffer", data: [1] }] })).toBe(true);
    expect(isEditable(keyRow("string", "k", "s:k", { value: { type: "Buffer", data: [1] } }))).toBe(false);
    expect(isEditable(keyRow("string", "k", "s:k", { value: { type: "Buffer" } }))).toBe(true);
    expect(isEditable(keyRow("list", "k", "l:k", { value: [] }))).toBe(false);
  });
});

describe("durations", () => {
  it("read like a person would say them", () => {
    expect([42_000, 4 * MINUTE, 59.9 * MINUTE, 5 * HOUR + 10 * MINUTE, 3 * DAY, 7 * DAY - 900, 400 * DAY].map(duration))
      .toEqual(["42 s", "4 min", "1 h", "5 h 10 min", "3 days", "7 days", "13 months"]);
    expect(countdown(1_000, 1_000)).toBe("expired");
    expect(countdown(241_000, 1_000)).toBe("in 4 min");
  });
});

describe("resolveTtl", () => {
  const now = 1_000_000;
  it("turns each choice into milliseconds", () => {
    expect(resolveTtl(newTtlDraft("never"), now, now + 5)).toBeNull();
    expect(resolveTtl(newTtlDraft("3600000"), now)).toBe(HOUR);
    expect(resolveTtl({ ...newTtlDraft("custom"), amount: "1.5", unit: "hours" }, now)).toBe(90 * MINUTE);
    expect(resolveTtl(newTtlDraft("keep"), now, now + 7)).toBe(7);
    expect(resolveTtl(newTtlDraft("keep"), now, null)).toBeNull();
  });
  it("refuses what would delete the key at once or never come", () => {
    expect(() => resolveTtl(newTtlDraft("keep"), now, now - 1)).toThrow(/expired/);
    expect(() => resolveTtl({ ...newTtlDraft("date"), date: "1970-01-01T00:00" }, Date.now())).toThrow(/passed/);
    expect(() => resolveTtl(newTtlDraft("date"), now)).toThrow(/Pick a date/);
    for (const amount of ["", "0", "-5", "soon"]) expect(() => resolveTtl({ ...newTtlDraft("custom"), amount }, now)).toThrow(/above 0/);
    expect(() => resolveTtl({ ...newTtlDraft("custom"), amount: "1e15", unit: "days" }, now)).toThrow(/too far/);
  });
});

describe("rateLimitSummary", () => {
  const now = 1_000_000;
  const settings = { limit: 100, period: 60_000, burst: 100 };
  it("says how many requests are left and when the bucket is full again", () => {
    expect(rateLimitSummary({ tat: now + 2_000, ...settings }, now)).toBe("96 of 100 left · full in 2 s");
    expect(rateLimitSummary({ tat: now - 5, ...settings }, now)).toBe("100 of 100 left");
  });
  it("says when the next request is allowed once none are left", () => {
    expect(rateLimitSummary({ tat: now + 60_000, ...settings }, now)).toBe("0 of 100 left · next in 0.6 s");
  });
});
