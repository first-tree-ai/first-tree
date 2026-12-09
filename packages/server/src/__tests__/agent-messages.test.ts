import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { messages } from "../db/schema/messages.js";
import { uuidv7 } from "../uuid.js";
import { createTestAgent, useTestApp } from "./helpers.js";

describe("Agent Messages API", () => {
  const getApp = useTestApp();

  async function setupChat(app: FastifyInstance) {
    const a1 = await createTestAgent(app, { name: `msg-a1-${crypto.randomUUID().slice(0, 6)}` });
    const a2 = await createTestAgent(app, { name: `msg-a2-${crypto.randomUUID().slice(0, 6)}` });

    const res = await a1.request("POST", "/api/v1/agent/chats", {
      type: "group",
      participantIds: [a2.agent.uuid],
    });
    const chat = res.json();
    return { a1, a2, chatId: chat.id };
  }

  it("rejects browser-only campaign action context on the agent task-chat endpoint", async () => {
    const app = getApp();
    const a1 = await createTestAgent(app, { name: `action-a1-${crypto.randomUUID().slice(0, 6)}` });
    const a2 = await createTestAgent(app, { name: `action-a2-${crypto.randomUUID().slice(0, 6)}` });

    const response = await a1.request("POST", "/api/v1/agent/chats", {
      mode: "task",
      initialRecipientAgentIds: [a2.agent.uuid],
      campaignAction: { campaign: "production-scan", repoSlug: "acme/app" },
      initialMessage: { format: "text", content: "Start the campaign action.", source: "agent" },
    });

    expect(response.statusCode).toBe(400);
  });

  it("rejects the obsolete campaign action field on the agent task-chat endpoint", async () => {
    const app = getApp();
    const a1 = await createTestAgent(app, { name: `legacy-action-a1-${crypto.randomUUID().slice(0, 6)}` });
    const a2 = await createTestAgent(app, { name: `legacy-action-a2-${crypto.randomUUID().slice(0, 6)}` });

    const response = await a1.request("POST", "/api/v1/agent/chats", {
      mode: "task",
      initialRecipientAgentIds: [a2.agent.uuid],
      scanFixRepoSlug: "acme/app",
      initialMessage: { format: "text", content: "Start the campaign action.", source: "agent" },
    });

    expect(response.statusCode).toBe(400);
  });

  it("sends and retrieves messages", async () => {
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);

    const sendRes = await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Hello!",
      // Agent endpoint enforces explicit routing — declare the peer's uuid.
      metadata: { mentions: [a2.agent.uuid] },
    });
    expect(sendRes.statusCode).toBe(201);
    // normalizeMentionsInContent on the agent endpoint prepends @<name>
    // since the agent's bare "Hello!" didn't include the mention.
    expect(sendRes.json().content).toBe(`@${a2.agent.name} Hello!`);

    const listRes = await a1.request("GET", `/api/v1/agent/chats/${chatId}/messages`);
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items).toHaveLength(1);
  });

  it("edits a message for a chat participant", async () => {
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);

    const sendRes = await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Original",
      metadata: { mentions: [a2.agent.uuid] },
    });
    expect(sendRes.statusCode).toBe(201);

    const editRes = await a1.request("PATCH", `/api/v1/agent/chats/${chatId}/messages/${sendRes.json().id}`, {
      format: "text",
      content: "Edited",
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().content).toBe("Edited");
    expect(editRes.json().createdAt).toEqual(expect.any(String));
  });

  it("keeps historical Feishu outbound delivery rows immutable for the sending Agent", async () => {
    // A row written by the removed Feishu channel mirrors what was delivered
    // to Feishu. The guard reads only stored metadata, so no binding row or
    // provider connection is seeded here.
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);
    const historicalId = uuidv7();
    const delivered = "Delivered to Feishu";
    await app.db.insert(messages).values({
      id: historicalId,
      chatId,
      senderId: a1.agent.uuid,
      format: "text",
      content: delivered,
      metadata: {
        feishu: {
          version: 1,
          direction: "outbound",
          botBindingId: "historical-binding",
          intent: {
            operation: "send",
            chatId: "oc_historical",
            chatType: "group",
            targetMessageId: null,
            replyInThread: false,
            idempotencyKey: historicalId,
            payloadSha256: "0".repeat(64),
          },
        },
      },
      source: "cli",
    });

    const blocked = await a1.request("PATCH", `/api/v1/agent/chats/${chatId}/messages/${historicalId}`, {
      content: "edited after provider delivery",
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe("Feishu message history cannot be edited");
    const [stored] = await app.db.select().from(messages).where(eq(messages.id, historicalId));
    expect(stored?.content).toBe(delivered);

    const ordinary = await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Ordinary message",
      metadata: { mentions: [a2.agent.uuid], feishu: { version: 1, direction: "outbound" } },
    });
    expect(ordinary.statusCode).toBe(201);
    // Callers cannot author delivery history on a new message.
    expect(ordinary.json().metadata.feishu).toBeUndefined();
    const edited = await a1.request("PATCH", `/api/v1/agent/chats/${chatId}/messages/${ordinary.json().id}`, {
      content: "Ordinary message, edited",
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().content).toBe("Ordinary message, edited");
  });

  it("strips caller-supplied edit timestamps and lets only editMessage create them", async () => {
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);

    const sendRes = await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Original",
      metadata: { mentions: [a2.agent.uuid], editedAt: "2099-01-01T00:00:00.000Z" },
    });
    expect(sendRes.statusCode).toBe(201);
    expect(sendRes.json().metadata.editedAt).toBeUndefined();

    const editRes = await a1.request("PATCH", `/api/v1/agent/chats/${chatId}/messages/${sendRes.json().id}`, {
      content: "Edited",
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().metadata.editedAt).toEqual(expect.any(String));
    expect(editRes.json().metadata.editedAt).not.toBe("2099-01-01T00:00:00.000Z");
  });

  it("rejects agent edits that would persist escaped multiline markdown", async () => {
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);

    const sendRes = await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "markdown",
      content: "Original",
      metadata: { mentions: [a2.agent.uuid] },
    });
    expect(sendRes.statusCode).toBe(201);

    const editRes = await a1.request("PATCH", `/api/v1/agent/chats/${chatId}/messages/${sendRes.json().id}`, {
      format: "markdown",
      content: "line1\\n\\nline2\\n\\nline3",
    });
    expect(editRes.statusCode).toBe(400);

    const listRes = await a1.request("GET", `/api/v1/agent/chats/${chatId}/messages`);
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items[0].content).toBe(`@${a2.agent.name} Original`);
  });

  it("creates inbox entries for recipient (fan-out)", async () => {
    const app = getApp();
    const { a1, a2, chatId } = await setupChat(app);

    // Agent endpoint enforces explicit routing — declare the peer via
    // either `metadata.mentions` (uuid) or `receiverNames` (name); CLI
    // uses receiverNames so use that here.
    await a1.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Fan-out test",
      receiverNames: [a2.agent.name],
    });

    const pollRes = await a2.request("GET", "/api/v1/agent/inbox");
    expect(pollRes.statusCode).toBe(200);
    const entries = pollRes.json();
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0].message.content).toContain("Fan-out test");
  });

  it("rejects message from non-participant", async () => {
    const app = getApp();
    const { chatId } = await setupChat(app);
    const outsider = await createTestAgent(app, { name: "outsider" });

    const res = await outsider.request("POST", `/api/v1/agent/chats/${chatId}/messages`, {
      format: "text",
      content: "Intruder!",
    });
    expect(res.statusCode).toBe(403);
  });
});
