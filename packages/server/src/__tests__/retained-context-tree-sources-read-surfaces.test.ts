import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { upsertSessionState } from "../services/chat/sessions/activity.js";
import { listChatSpeakerEvents, listEvents, summarizeContextTreeUsage } from "../services/chat/sessions/events.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";

const getApp = useTestApp();
type TestApp = ReturnType<typeof getApp>;
type Seed = Awaited<ReturnType<typeof createTestAgent>>;

function readPayload() {
  return {
    toolUseId: `tu-${randomUUID()}`,
    name: "Read",
    args: {},
    status: "ok" as const,
    toolFileRefs: [
      {
        origin: "tool_arg" as const,
        repoUrl: TREE_REPO,
        repoBranch: "main",
        repoRelativePath: "NODE.md",
        pathKind: "file" as const,
      },
    ],
  };
}

async function seedChat(app: TestApp, seed: Seed, state: "evicted" | "active") {
  const chatId = `chat-${randomUUID()}`;
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state });
  await app.db.insert(chatMembership).values({ chatId, agentId: seed.agent.uuid, accessMode: "speaker" });
  return chatId;
}

async function visibleIds(app: TestApp, seed: Seed, chatId: string) {
  const listed = await listEvents(app.db, seed.agent.uuid, chatId);
  const feeds = await listChatSpeakerEvents(app.db, chatId);
  const usage = await summarizeContextTreeUsage(app.db, seed.organizationId, 30);
  return {
    events: listed.items.map((item) => item.id),
    speakers: feeds.feeds.flatMap((feed) => feed.items).map((item) => item.id),
    usage: usage.recentEvents.map((item) => item.id),
    usageCount: usage.usageCount,
  };
}

describe("retained Context Tree sources stay hidden on live reactivated sessions", () => {
  it("keeps retained skip sources hidden after reactivation while new events stay visible", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = await seedChat(app, seed, "evicted");
    const retainedId = `ev-${randomUUID()}`;
    await app.db.insert(sessionEvents).values({
      id: retainedId,
      agentId: seed.agent.uuid,
      chatId,
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
    });

    await upsertSessionState(app.db, seed.agent.uuid, chatId, "active", seed.organizationId);

    const before = await visibleIds(app, seed, chatId);
    expect(before).toEqual({ events: [], speakers: [], usage: [], usageCount: 0 });

    const inserted = await app.db
      .insert(sessionEvents)
      .values({
        id: `ev-${randomUUID()}`,
        agentId: seed.agent.uuid,
        chatId,
        seq: 2,
        kind: "assistant_text",
        payload: { text: "fresh after reactivation" },
      })
      .returning({ id: sessionEvents.id });
    expect(inserted).toHaveLength(1);
    const newEventId = inserted[0]?.id;
    expect(newEventId).toBeDefined();

    const after = await visibleIds(app, seed, chatId);
    expect(after.events).toEqual([newEventId]);
    expect(after.speakers).toEqual([newEventId]);
    expect(after.usage).toEqual([]);
    expect(after.usageCount).toBe(0);
  });
});
