import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../core/concurrency.js";

/**
 * PERF-046: startup fan-out paths share one bounded helper. Pin the contract
 * — no more than `limit` tasks in flight, results keep input order, and a
 * rejection still surfaces while started tasks settle.
 */
describe("mapWithConcurrency", () => {
  it("never exceeds the concurrency limit and keeps result order", async () => {
    let inFlight = 0;
    let peak = 0;
    const result = await mapWithConcurrency([10, 20, 30, 40, 50, 60, 70], 3, async (n, index) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return `${index}:${n}`;
    });

    expect(peak).toBeLessThanOrEqual(3);
    expect(result).toEqual(["0:10", "1:20", "2:30", "3:40", "4:50", "5:60", "6:70"]);
  });

  it("runs every task even when limit exceeds item count", async () => {
    const seen: number[] = [];
    await mapWithConcurrency([1, 2], 8, async (n) => {
      seen.push(n);
    });
    expect(seen.sort()).toEqual([1, 2]);
  });

  it("propagates the first rejection", async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });
});
