import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentUsageRoutes } from "../api/agent-usage.js";
import { orgUsageRoutes } from "../api/orgs/usage.js";
import { BadRequestError } from "../errors.js";
import * as usageService from "../services/usage.js";

vi.mock("../scope/require-resource.js", () => ({
  requireAgentAccess: vi.fn(async () => ({ scope: { humanAgentId: "human-1" } })),
}));
vi.mock("../scope/require-org.js", () => ({
  requireOrgMembership: vi.fn(async () => ({ organizationId: "org-1" })),
}));
vi.mock("../services/usage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/usage.js")>();
  return {
    ...actual,
    summarizeAgent: vi.fn(async () => ({ totals: {} })),
    listAgentTurns: vi.fn(async () => ({ rows: [], nextCursor: null })),
    aggregateByAgent: vi.fn(async () => []),
  };
});

const DAY = 24 * 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const AGENT = "11111111-1111-4111-8111-111111111111";

async function buildApp() {
  const app = Fastify();
  // Mirrors app.ts: AppError subclasses keep their statusCode instead of 500.
  app.setErrorHandler((error: Error, _request, reply) => {
    const status = error instanceof BadRequestError ? 400 : 500;
    return reply.status(status).send({ error: error.message });
  });
  app.decorate("db", {} as never);
  await app.register(agentUsageRoutes, { prefix: "/agents" });
  await app.register(orgUsageRoutes, { prefix: "/orgs/:orgId/usage" });
  await app.ready();
  return app;
}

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

  it("rejects a from older than the lookback floor", () => {
    expect(() =>
      usageService.resolveUsageWindow(
        { from: iso((usageService.MAX_USAGE_LOOKBACK_DAYS + 5) * DAY), to: iso(0) },
        { days: 30 },
      ),
    ).toThrow(BadRequestError);
  });

  it("rejects an unbounded epoch-to-now window", () => {
    expect(() => usageService.resolveUsageWindow({ from: "1970-01-01T00:00:00Z" }, { days: 30 })).toThrow(
      BadRequestError,
    );
  });

  it("keeps the default window unchanged when both bounds are omitted", () => {
    const { from, to } = usageService.resolveUsageWindow({}, { days: 30 });
    expect(to.getTime() - from.getTime()).toBe(30 * DAY);
  });
});

describe("usage routes return 400, not 500, for bad windows (issue #1712)", () => {
  beforeEach(() => {
    vi.mocked(usageService.summarizeAgent).mockClear();
  });

  it.each([
    ["reversed range", `from=${iso(0)}&to=${iso(DAY)}`],
    ["window over the span cap", `from=${iso(120 * DAY)}&to=${iso(0)}`],
    ["invalid from timestamp", "from=not-a-date"],
    ["invalid to timestamp", "to=%F0%9F%9A%AB"],
  ])("agent summary: %s -> 400", async (_label, qs) => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/agents/${AGENT}/usage/summary?${qs}` });
    expect(res.statusCode).toBe(400);
    expect(usageService.summarizeAgent).not.toHaveBeenCalled();
    await app.close();
  });

  it("agent turns: reversed range -> 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/agents/${AGENT}/usage/turns?from=${iso(0)}&to=${iso(DAY)}`,
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("org by-agent: window over the span cap -> 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/orgs/org-1/usage/by-agent?from=1970-01-01T00:00:00Z`,
    });
    expect(res.statusCode).toBe(400);
    expect(usageService.aggregateByAgent).not.toHaveBeenCalled();
    await app.close();
  });

  it("agent summary with the default window still returns 200", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/agents/${AGENT}/usage/summary` });
    expect(res.statusCode).toBe(200);
    expect(usageService.summarizeAgent).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
