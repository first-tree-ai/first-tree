import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BadRequestError } from "../errors.js";
import * as usageService from "../services/usage.js";

const DAY = 24 * 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const AGENT = "11111111-1111-4111-8111-111111111111";

/**
 * Build an app that mounts the real usage routes with mocked scope + service
 * edges. Route modules are imported after `vi.resetModules()` + `vi.doMock()`
 * on purpose: vitest.config.ts runs `pool: "forks"` with `isolate: false`, so
 * files share a module registry in CI and a top-level `vi.mock()` is ignored
 * for modules another file already loaded. Same pattern as
 * `context-tree-routes-mocked.test.ts`.
 */
async function buildApp() {
  vi.resetModules();

  const requireAgentAccess = vi.fn(async () => ({ scope: { humanAgentId: "human-1" } }));
  const requireOrgMembership = vi.fn(async () => ({ organizationId: "org-1" }));
  const summarizeAgent = vi.fn(async (_db: unknown, _args: { from: Date; to: Date }) => ({ totals: {} }));
  const listAgentTurns = vi.fn(async () => ({ rows: [], nextCursor: null }));
  const aggregateByAgent = vi.fn(async () => []);

  vi.doMock("../scope/require-resource.js", () => ({ requireAgentAccess }));
  vi.doMock("../scope/require-org.js", () => ({ requireOrgMembership }));
  vi.doMock("../services/usage.js", async (importOriginal) => ({
    // Keep the real resolveUsageWindow/constants; only stub the query edges.
    ...(await importOriginal<typeof import("../services/usage.js")>()),
    summarizeAgent,
    listAgentTurns,
    aggregateByAgent,
  }));

  const { agentUsageRoutes } = await import("../api/agent-usage.js");
  const { orgUsageRoutes } = await import("../api/orgs/usage.js");

  const app = Fastify();
  // Mirrors app.ts: an AppError carries its own statusCode; anything else is 500.
  app.setErrorHandler((error: Error, _request, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    return reply.status(status).send({ error: error.message });
  });
  app.decorate("db", {} as never);
  await app.register(agentUsageRoutes, { prefix: "/agents" });
  await app.register(orgUsageRoutes, { prefix: "/orgs/:orgId/usage" });
  await app.ready();

  return {
    app,
    mocks: { requireAgentAccess, requireOrgMembership, summarizeAgent, listAgentTurns, aggregateByAgent },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("resolveUsageWindow bounds (issue #1712)", () => {
  it("rejects a reversed range instead of accepting it silently", () => {
    expect(() => usageService.resolveUsageWindow({ from: iso(0), to: iso(DAY) }, { days: 30 })).toThrow(
      BadRequestError,
    );
  });

  it("rejects from equal to to", () => {
    const t = iso(DAY);
    expect(() => usageService.resolveUsageWindow({ from: t, to: t }, { days: 30 })).toThrow(BadRequestError);
  });

  it("rejects a window wider than the maximum span", () => {
    expect(() =>
      usageService.resolveUsageWindow(
        { from: iso((usageService.MAX_USAGE_WINDOW_DAYS + 1) * DAY - 1000), to: iso(0) },
        { days: 30 },
      ),
    ).toThrow(BadRequestError);
  });

  it("accepts a window exactly at the maximum span", () => {
    const { from, to } = usageService.resolveUsageWindow(
      { from: iso(usageService.MAX_USAGE_WINDOW_DAYS * DAY - 1000), to: iso(1000) },
      { days: 30 },
    );
    expect(to.getTime() - from.getTime()).toBeLessThanOrEqual(usageService.MAX_USAGE_WINDOW_DAYS * DAY);
  });

  it("accepts a short historical window older than a year", () => {
    // Review feedback on #2480: a fixed earliest bound rejected reads like
    // this even though they fit the span budget.
    const { from, to } = usageService.resolveUsageWindow({ from: "2020-01-01", to: "2020-02-15" }, { days: 30 });
    expect(from.toISOString()).toBe("2020-01-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2020-02-15T00:00:00.000Z");
  });

  it("rejects an unbounded epoch-to-now window", () => {
    expect(() => usageService.resolveUsageWindow({ from: "1970-01-01T00:00:00Z" }, { days: 30 })).toThrow(
      BadRequestError,
    );
  });

  it.each([
    ["calendar overflow (Feb 30)", "2026-02-30"],
    ["calendar overflow with time (Apr 31)", "2026-04-31T00:00:00Z"],
    ["month overflow", "2026-13-01"],
    ["hour overflow", "2026-12-11T24:00:00Z"],
    ["minute overflow", "2026-12-11T00:60:00Z"],
    ["second overflow", "2026-12-11T00:00:60Z"],
    ["missing timezone", "2026-12-11T00:00:00"],
    ["trailing garbage", "2026-12-11T00:00:00Zjunk"],
    ["non-ISO input", "12/11/2026"],
    ["fraction beyond milliseconds", "2026-12-11T00:00:00.1234Z"],
  ])("rejects malformed or JS-normalized timestamp: %s", (_label, value) => {
    expect(() => usageService.resolveUsageWindow({ from: value }, { days: 30 })).toThrow(BadRequestError);
  });

  it("accepts date-only, Z, and explicit-offset timestamps", () => {
    const dateOnly = usageService.resolveUsageWindow({ from: "2026-12-01", to: "2026-12-05" }, { days: 30 });
    expect(dateOnly.from.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(dateOnly.to.toISOString()).toBe("2026-12-05T00:00:00.000Z");

    const zulu = usageService.resolveUsageWindow(
      { from: "2026-12-01T08:30:00.250Z", to: "2026-12-05T00:00:00Z" },
      { days: 30 },
    );
    expect(zulu.from.toISOString()).toBe("2026-12-01T08:30:00.250Z");

    const offset = usageService.resolveUsageWindow(
      { from: "2026-12-01T16:30:00.250+08:00", to: "2026-12-05T00:00:00Z" },
      { days: 30 },
    );
    expect(offset.from.toISOString()).toBe("2026-12-01T08:30:00.250Z");
  });

  it("keeps the default window unchanged when both bounds are omitted", () => {
    const { from, to } = usageService.resolveUsageWindow({}, { days: 30 });
    expect(to.getTime() - from.getTime()).toBe(30 * DAY);
  });
});

describe("usage routes return 400, not 500, for bad windows (issue #1712)", () => {
  it.each([
    ["reversed range", `from=${iso(0)}&to=${iso(DAY)}`],
    ["window over the span cap", `from=${iso(120 * DAY)}&to=${iso(0)}`],
    ["invalid from timestamp", "from=not-a-date"],
    ["invalid to timestamp", "to=%F0%9F%9A%AB"],
    ["JS-normalized calendar date", "from=2026-02-30&to=2026-03-05"],
  ])("agent summary: %s -> 400", async (_label, qs) => {
    const { app, mocks } = await buildApp();
    const res = await app.inject({ method: "GET", url: `/agents/${AGENT}/usage/summary?${qs}` });
    expect(res.statusCode).toBe(400);
    expect(mocks.summarizeAgent).not.toHaveBeenCalled();
    await app.close();
  });

  it("agent turns: reversed range -> 400", async () => {
    const { app, mocks } = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/agents/${AGENT}/usage/turns?from=${iso(0)}&to=${iso(DAY)}`,
    });
    expect(res.statusCode).toBe(400);
    expect(mocks.listAgentTurns).not.toHaveBeenCalled();
    await app.close();
  });

  it("org by-agent: window over the span cap -> 400", async () => {
    const { app, mocks } = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/orgs/org-1/usage/by-agent?from=1970-01-01T00:00:00Z`,
    });
    expect(res.statusCode).toBe(400);
    expect(mocks.aggregateByAgent).not.toHaveBeenCalled();
    await app.close();
  });

  it("agent summary with the default window still returns 200", async () => {
    const { app, mocks } = await buildApp();
    const res = await app.inject({ method: "GET", url: `/agents/${AGENT}/usage/summary` });
    expect(res.statusCode).toBe(200);
    expect(mocks.summarizeAgent).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("agent summary: short historical window older than a year -> 200", async () => {
    const { app, mocks } = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/agents/${AGENT}/usage/summary?from=2020-01-01&to=2020-02-15`,
    });
    expect(res.statusCode).toBe(200);
    expect(mocks.summarizeAgent).toHaveBeenCalledTimes(1);
    expect(mocks.summarizeAgent.mock.calls[0]?.[1]).toMatchObject({
      from: new Date("2020-01-01T00:00:00.000Z"),
      to: new Date("2020-02-15T00:00:00.000Z"),
    });
    await app.close();
  });
});
