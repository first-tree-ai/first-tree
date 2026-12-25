import { describe, expect, it } from "vitest";
import { createTurnPollCadence, TURN_POLL_MAX_MS } from "../../tui/turn-poll.js";

describe("createTurnPollCadence (PERF-043)", () => {
  it("starts at the base interval", () => {
    const cadence = createTurnPollCadence(250);
    expect(cadence.nextDelayMs()).toBe(250);
  });

  it("backs off on unchanged polls and resets to the base on a change", () => {
    const cadence = createTurnPollCadence(250);
    cadence.observe(false);
    expect(cadence.nextDelayMs()).toBe(500);
    cadence.observe(false);
    expect(cadence.nextDelayMs()).toBe(1000);
    cadence.observe(true);
    expect(cadence.nextDelayMs()).toBe(250);
  });

  it("caps the backed-off interval", () => {
    const cadence = createTurnPollCadence(3000);
    cadence.observe(false);
    cadence.observe(false);
    expect(cadence.nextDelayMs()).toBe(TURN_POLL_MAX_MS);
  });
});
