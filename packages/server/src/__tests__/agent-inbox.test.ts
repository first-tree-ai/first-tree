import { describe, expect, it } from "vitest";
import { createTestAgent, useTestApp } from "./helpers.js";

describe("Agent Inbox API", () => {
  const getApp = useTestApp();

  it("keeps pending entries unchanged when the debug GET reads the inbox", async () => {
    const app = getApp();
    const a1 = await createTestAgent(app, { name: "inbox-a1" });
    const a2 = await createTestAgent(app, { name: "inbox-a2" });

    const chatRes = await a1.request("POST", "/api/v1/agent/chats", {
      type: "group",
      participantIds: [a2.agent.uuid],
    });
    const chatId = chatRes.json().id;

    // Agent endpoint enforces explicit routing — declare the recipient
    // by name so the message wakes a2 rather than being silently parked.
    await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Inbox test",
      receiverNames: [a2.agent.name],
    });

    const firstRes = await a2.request("GET", "/api/v1/agent/inbox");
    expect(firstRes.statusCode).toBe(200);
    const entries = firstRes.json();
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries.every((entry: { status: string }) => entry.status === "pending")).toBe(true);

    const secondRes = await a2.request("GET", "/api/v1/agent/inbox");
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.json()).toEqual(entries);
  });

  it("rejects unauthenticated inbox access", async () => {
    const app = getApp();
    const res = await app.inject({ method: "GET", url: "/api/v1/agent/inbox" });
    expect(res.statusCode).toBe(401);
  });
});
