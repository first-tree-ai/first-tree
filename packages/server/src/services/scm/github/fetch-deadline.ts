/**
 * Application deadline for credential-bearing GitHub requests.
 *
 * Every `fetch` this module wraps is awaited by HTTP handlers; without a
 * deadline, DNS / TLS / upstream stalls hold requests, sockets, and heap
 * until transport defaults eventually fire (audit PERF-037). We bound the
 * whole request — connection through body — with a single overall
 * deadline via `AbortSignal.timeout`; connect-phase-only timeouts would
 * still leave bodies unbounded.
 *
 * No retry budget: call sites treat a deadline abort like any other
 * network failure (502-class), and GitHub credential operations are
 * user-facing round-trips where a silent retry could double-spend an
 * OAuth code or token mint.
 */

export const GITHUB_FETCH_DEADLINE_MS = 15_000;

/**
 * Stable error for a request that hits the deadline. Routes and callers
 * already map unknown service errors to 502-class responses, so the
 * timeout surfaces as the same "couldn't reach GitHub" copy as any
 * other network stall — distinguishable in logs by `error.name`.
 */
export class GithubRequestTimeoutError extends Error {
  constructor(url: string, deadlineMs: number) {
    super(`GitHub request timed out after ${deadlineMs}ms: ${url}`);
    this.name = "GithubRequestTimeoutError";
  }
}

/**
 * `fetch` with a hard overall deadline. Behavior is otherwise identical
 * to plain `fetch`: the `Response` is returned untouched (status checks
 * and body parsing stay at the call sites, including streaming reads).
 */
export async function fetchWithDeadline(
  url: string,
  init: RequestInit | undefined,
  deadlineMs = GITHUB_FETCH_DEADLINE_MS,
  doFetch: typeof fetch = fetch,
): Promise<Response> {
  const signal = AbortSignal.timeout(deadlineMs);
  const compositeSignal = init?.signal ? AbortSignal.any([init.signal, signal]) : signal;
  try {
    return await doFetch(url, { ...init, signal: compositeSignal });
  } catch (err) {
    if (signal.aborted) {
      throw new GithubRequestTimeoutError(url, deadlineMs);
    }
    throw err;
  }
}

/**
 * Drop-in `fetch` replacement with the default deadline — for call sites
 * that thread a `typeof fetch` seam (token minting, injected fetchers)
 * instead of passing `init` directly.
 */
export const boundedFetch: typeof fetch = (input, init) =>
  fetchWithDeadline(typeof input === "string" ? input : String(input), init);
