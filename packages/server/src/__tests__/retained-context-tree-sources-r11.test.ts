import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { upsertSessionState } from "../services/chat/sessions/activity.js";
import {
  clearEvents,
  listChatSpeakerEvents,
  listEvents,
  summarizeContextTreeUsage,
} from "../services/chat/sessions/events.js";
import { rejudgeRetainedContextTreeIoForOrganization } from "../services/context-tree/io.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";

const getApp = useTestApp();
type TestApp = ReturnType<typeof getApp>;
type Seed = Awaited<ReturnType<typeof createTestAgent>>;

function usagePayload() {
  return { purpose: "design_decision" as const, treeRepoUrl: TREE_REPO, nodePath: "NODE.md" };
}

async function seedChat(app: TestApp, seed: Seed, state: "evicted" | "active") {
  const chatId = `chat-${randomUUID()}`;
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state });
  await app.db.insert(chatMembership).values({ chatId, agentId: seed.agent.uuid, accessMode: "speaker" });
  return chatId;
}

async function addEvent(app: TestApp, seed: Seed, chatId: string, seq: number, kind: string, payload: unknown) {
  const id = `ev-${randomUUID()}`;
  await app.db.insert(sessionEvents).values({ id, agentId: seed.agent.uuid, chatId, seq, kind, payload });
  return id;
}

async function addSkip(app: TestApp, seed: Seed, chatId: string, sourceId: string, reason: string) {
  await app.db.insert(contextTreeIoSkippedEvents).values({
    sourceSessionEventId: sourceId,
    organizationId: seed.organizationId,
    agentId: seed.agent.uuid,
    chatId,
    runtimeProvider: "claude-code",
    toolName: "Read",
    reason,
    eventCreatedAt: new Date(),
    decidedAt: new Date(),
  });
}

async function readSurfaces(app: TestApp, seed: Seed, chatId: string) {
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

describe("retained Context Tree sources across reset and reactivation", () => {
  it("hides an undecided retained candidate left by an incomplete drain on all three read surfaces", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = await seedChat(app, seed, "evicted");
    await addEvent(app, seed, chatId, 1, "context_tree_usage", usagePayload());
    await clearEvents(app.db, seed.agent.uuid, chatId, { drainBudgetMs: 0 });
    const retainedRows = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(retainedRows).toHaveLength(1);
    const retainedId = retainedRows[0]?.id;
    expect(retainedId).toBeDefined();
    if (!retainedId) throw new Error("expected retained event id");
    const visibleId = await addEvent(app, seed, chatId, 3, "assistant_text", { text: "visible" });

    const visible = await readSurfaces(app, seed, chatId);
    expect(visible).toEqual({ events: [visibleId], speakers: [visibleId], usage: [], usageCount: 0 });

    const rows = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, retainedId));
    expect(rows).toEqual([{ id: retainedId }]);
  });

  it("keeps a retained skip source hidden after reactivation while new events stay visible", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = await seedChat(app, seed, "evicted");
    const retainedId = await addEvent(app, seed, chatId, 1, "context_tree_usage", usagePayload());
    await addSkip(app, seed, chatId, retainedId, "no_org_context_tree_binding");

    await upsertSessionState(app.db, seed.agent.uuid, chatId, "active", seed.organizationId);

    expect(await readSurfaces(app, seed, chatId)).toEqual({ events: [], speakers: [], usage: [], usageCount: 0 });

    const freshId = await addEvent(app, seed, chatId, 2, "assistant_text", { text: "fresh" });
    const visible = await readSurfaces(app, seed, chatId);
    expect(visible.events).toEqual([freshId]);
    expect(visible.speakers).toEqual([freshId]);
    expect(visible.usage).toEqual([]);
    expect(visible.usageCount).toBe(0);
  });

  it("keeps a retained skip source hidden after reactivation and a rebind that still retains it", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = await seedChat(app, seed, "evicted");
    const retainedId = await addEvent(app, seed, chatId, 1, "context_tree_usage", usagePayload());
    await addSkip(app, seed, chatId, retainedId, "ref_repo_mismatch");

    await upsertSessionState(app.db, seed.agent.uuid, chatId, "active", seed.organizationId);
    await rejudgeRetainedContextTreeIoForOrganization(app.db, seed.organizationId, null);

    const skips = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, retainedId));
    expect(skips).toEqual([{ reason: "no_org_context_tree_binding" }]);

    expect(await readSurfaces(app, seed, chatId)).toEqual({ events: [], speakers: [], usage: [], usageCount: 0 });

    const freshId = await addEvent(app, seed, chatId, 2, "assistant_text", { text: "fresh-after-rebind" });
    const visible = await readSurfaces(app, seed, chatId);
    expect(visible.events).toEqual([freshId]);
    expect(visible.speakers).toEqual([freshId]);
    expect(visible.usage).toEqual([]);
    expect(visible.usageCount).toBe(0);
  });
});
