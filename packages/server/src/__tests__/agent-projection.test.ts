import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agents } from "../db/schema/agents.js";
import { getAgent } from "../services/agents/identity.js";
import { createTestAgent, useTestApp } from "./helpers.js";

/**
 * PERF-052 regression: hot authorization + agent-self paths must not pull
 * the inline `avatarImageData` bytea blob. The dedicated
 * `GET /agents/:uuid/avatar` route is the only reader of the bytes; every
 * other surface works from the `avatarImageUrl` URL and updated-at stamp.
 */
describe("agent projections keep avatar bytes off hot paths", () => {
  const getApp = useTestApp();

  it("getAgent excludes avatarImageData while keeping avatar URL inputs", async () => {
    const app = getApp();
    const { agent } = await createTestAgent(app, { type: "human" });
    const uploadedAt = new Date("2026-06-01T12:00:00.000Z");
    await app.db
      .update(agents)
      .set({
        avatarImageData: Buffer.from("avatar-bytes"),
        avatarImageMime: "image/webp",
        avatarImageUpdatedAt: uploadedAt,
      })
      .where(eq(agents.uuid, agent.uuid));

    const loaded = await getAgent(app.db, agent.uuid);
    expect("avatarImageData" in loaded).toBe(false);
    expect(loaded.avatarImageUpdatedAt).toEqual(uploadedAt);
    expect(loaded.avatarImageMime).toBe("image/webp");
  });

  it("GET /api/v1/agent/me never serializes avatar image bytes", async () => {
    const app = getApp();
    const { agent, request } = await createTestAgent(app, { type: "human" });
    await app.db
      .update(agents)
      .set({ avatarImageData: Buffer.from("avatar-bytes"), avatarImageUpdatedAt: new Date() })
      .where(eq(agents.uuid, agent.uuid));

    const res = await request("GET", "/api/v1/agent/me");
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect("avatarImageData" in body).toBe(false);
    expect(body.uuid).toBe(agent.uuid);
  });
});
