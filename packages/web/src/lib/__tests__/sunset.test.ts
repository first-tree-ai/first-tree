import { describe, expect, it } from "vitest";
import { extractSunsetAt } from "../../hooks/use-server-channel.js";
import { describeSunset } from "../sunset.js";

const sunsetAt = new Date("2026-12-31T12:00:00Z");

describe("describeSunset", () => {
  it.each([
    ["2026-12-24T12:00:00Z", "in 7 days"],
    ["2026-12-30T12:00:00Z", "in 1 day"],
    ["2026-12-31T06:30:00Z", "in 5 hours"],
    ["2026-12-31T11:30:00Z", "in less than an hour"],
  ])("at %s says %s", (now, label) => {
    expect(describeSunset(sunsetAt, new Date(now))).toMatchObject({ ended: false, remainingLabel: label });
  });

  it("reports the end at the exact shutdown time", () => {
    expect(describeSunset(sunsetAt, sunsetAt).ended).toBe(true);
  });
});

describe("extractSunsetAt", () => {
  it("accepts a valid time and hides the notice for all other values", () => {
    expect(extractSunsetAt({ sunsetAt: "2026-12-31T12:00:00Z" })).toEqual(sunsetAt);
    for (const value of [null, {}, { sunsetAt: null }, { sunsetAt: "soon" }, { sunsetAt: 5 }]) {
      expect(extractSunsetAt(value)).toBeNull();
    }
  });
});
