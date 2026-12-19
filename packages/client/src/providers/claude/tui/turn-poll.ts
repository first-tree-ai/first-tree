/**
 * Adaptive poll cadence for the claude-code TUI turn loop (PERF-043).
 *
 * The turn loop spawns one `tmux capture-pane` client per poll. Polling a
 * settled turn at a fixed 250ms cadence for up to ten minutes spawns ~2,400
 * processes; backing the interval off while nothing changes keeps latency for
 * a change bounded (interval resets on change) while cutting process count.
 */

export const TURN_POLL_MAX_MS = 5000;

/** Multiplier applied per consecutive unchanged poll, clamped to the max. */
const TURN_POLL_BACKOFF_MULTIPLIER = 2;

export type TurnPollCadence = {
  /** Milliseconds to sleep before the next poll. */
  nextDelayMs(): number;
  /** Feed one observed poll; `changed` resets to the base interval. */
  observe(changed: boolean): void;
};

export function createTurnPollCadence(baseDelayMs: number): TurnPollCadence {
  let delayMs = baseDelayMs;
  return {
    nextDelayMs: () => delayMs,
    observe(changed) {
      delayMs = changed ? baseDelayMs : Math.min(delayMs * TURN_POLL_BACKOFF_MULTIPLIER, TURN_POLL_MAX_MS);
    },
  };
}
