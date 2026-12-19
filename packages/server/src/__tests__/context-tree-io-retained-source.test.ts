import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoEvents } from "../db/schema/context-tree-io-events.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";
import { organizations } from "../db/schema/organizations.js";
import { sessionEvents } from "../db/schema/session-events.js";
import {
  appendEvent,
  listChatSpeakerEvents,
  listEvents,
  summarizeContextTreeUsage,
} from "../services/chat/sessions/events.js";
import { finalizeTerminatedSession } from "../services/chat/sessions/lifecycle.js";
import { sweepDecidedEvictedSessionEvents } from "../services/chat/sessions/session-events-sweep.js";
import { recordFromSessionEvent } from "../services/context-tree/io.js";
import * as contextTreeSettings from "../services/context-tree/settings.js";
import { putOrgSetting } from "../services/settings/organization.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";
const ALT_TREE_REPO = "https://github.com/acme/alternate-context.git";
const DAY_MS = 24 * 60 * 60 * 1000;

const getApp = useTestApp();
type TestApp = ReturnType<typeof getApp>;
type Seed = Awaited<ReturnType<typeof createTestAgent>>;

function readPayload(repoUrl = TREE_REPO) {
  return {
    toolUseId: `tu-${randomUUID()}`,
    name: "Read",
    args: {},
    status: "ok" as const,
    toolFileRefs: [
      {
        origin: "tool_arg" as const,
        repoUrl,
        repoBranch: "main",
        repoRelativePath: "NODE.md",
        pathKind: "file" as const,
      },
    ],
  };
}

function usagePayload() {
  return {
    purpose: "design_decision" as const,
    treeRepoUrl: TREE_REPO,
    nodePath: "NODE.md",
  };
}

async function seedChat(app: TestApp, seed: Seed, chatId: string, state: "evicted" | "suspended" | "active") {
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state });
  await app.db.insert(chatMembership).values({ chatId, agentId: seed.agent.uuid, accessMode: "speaker" });
}

async function addEvent(
  app: TestApp,
  seed: Seed,
  chatId: string,
  input: { id?: string; seq: number; kind?: string; payload?: unknown; createdAt?: Date },
) {
  const id = input.id ?? `ev-${randomUUID()}`;
  await app.db.insert(sessionEvents).values({
    id,
    agentId: seed.agent.uuid,
    chatId,
    seq: input.seq,
    kind: input.kind ?? "assistant_text",
    payload: input.payload ?? { text: "hello" },
    createdAt: input.createdAt ?? new Date(),
  });
  return id;
}

async function addSkipRow(
  app: TestApp,
  seed: Seed,
  chatId: string,
  sourceId: string,
  reason: string,
  eventCreatedAt = new Date(),
) {
  await app.db.insert(contextTreeIoSkippedEvents).values({
    sourceSessionEventId: sourceId,
    organizationId: seed.organizationId,
    agentId: seed.agent.uuid,
    chatId,
    runtimeProvider: "claude-code",
    toolName: "Read",
    reason,
    eventCreatedAt,
    decidedAt: eventCreatedAt,
  });
}

async function remainingEventIds(app: TestApp, agentId: string) {
  const rows = await app.db
    .select({ id: sessionEvents.id })
    .from(sessionEvents)
    .where(eq(sessionEvents.agentId, agentId))
    .orderBy(sessionEvents.createdAt, sessionEvents.id);
  return rows.map((row) => row.id);
}

async function skipReasonsBySource(app: TestApp, organizationId: string) {
  const rows = await app.db
    .select({
      source: contextTreeIoSkippedEvents.sourceSessionEventId,
      reason: contextTreeIoSkippedEvents.reason,
    })
    .from(contextTreeIoSkippedEvents)
    .where(eq(contextTreeIoSkippedEvents.organizationId, organizationId));
  return new Map(rows.map((row) => [row.source, row.reason]));
}

async function bindTree(app: TestApp, seed: Seed, repo = TREE_REPO) {
  await putOrgSetting(
    app.db,
    seed.organizationId,
    "context_tree",
    { repo, branch: "main" },
    { updatedBy: seed.userId },
  );
}

describe("Context Tree IO retained sources across Reset, rebind and reads", () => {
  it("Reset on an unbound organization succeeds, hides retained sources, and keeps source and skip rows", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "suspended");

    const readEvent = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: readPayload(),
    });
    const usageEvent = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "context_tree_usage",
      payload: usagePayload(),
    });
    await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "assistant_text",
      payload: { text: "visible history" },
    });
    // Control: before Reset nothing is hidden.
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toHaveLength(3);
    expect((await summarizeContextTreeUsage(app.db, seed.organizationId, 30)).usageCount).toBe(1);

    const res = await seed.request("POST", `/api/v1/agents/${seed.agent.uuid}/sessions/${chatId}/terminate`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: "evicted", transitioned: true });

    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(eq(agentChatSessions.chatId, chatId));
    expect(session?.state).toBe("evicted");

    // Every visible surface hides the retained rows; the non-candidate event
    // was deleted outright.
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
    const eventsRes = await seed.request("GET", `/api/v1/agents/${seed.agent.uuid}/sessions/${chatId}/events`);
    expect(eventsRes.statusCode).toBe(200);
    expect(eventsRes.json()).toMatchObject({ items: [], nextCursor: null });
    expect((await listChatSpeakerEvents(app.db, chatId)).feeds.flatMap((feed) => feed.items)).toEqual([]);
    const usage = await summarizeContextTreeUsage(app.db, seed.organizationId, 30);
    expect(usage.usageCount).toBe(0);
    expect(usage.agentCount).toBe(0);
    expect(usage.recentEvents).toEqual([]);

    // Retained input stays in the table behind re-judgeable skip rows.
    expect(new Set(await remainingEventIds(app, seed.agent.uuid))).toEqual(new Set([readEvent.id, usageEvent.id]));
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(
      new Map([
        [readEvent.id, "no_org_context_tree_binding"],
        [usageEvent.id, "no_org_context_tree_binding"],
      ]),
    );
  });

  it("initialization re-judges and consumes retained sources without restoring visibility", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const readId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, readId, "no_org_context_tree_binding");
    const usageId = await addEvent(app, seed, chatId, { seq: 2, kind: "context_tree_usage", payload: usagePayload() });
    await addSkipRow(app, seed, chatId, usageId, "no_org_context_tree_binding");

    await contextTreeSettings.putInitializedOrgContextTreeBinding(
      app.db,
      seed.organizationId,
      { repo: TREE_REPO, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: seed.userId },
    );

    // The same transaction re-judged both sources into IO rows and consumed
    // their source + skip rows.
    const ioRows = await app.db
      .select({ sourceEvent: contextTreeIoEvents.sourceSessionEventId, source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.organizationId, seed.organizationId));
    expect(new Map(ioRows.map((row) => [row.sourceEvent, row.source]))).toEqual(
      new Map([
        [readId, "claude_read_tool"],
        [usageId, "legacy_context_tree_usage"],
      ]),
    );
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map());

    // Visibility never returns, and the usage panel stays empty (it reads
    // session_events, not context_tree_io_events).
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
    expect((await listChatSpeakerEvents(app.db, chatId)).feeds.flatMap((feed) => feed.items)).toEqual([]);
    expect((await summarizeContextTreeUsage(app.db, seed.organizationId, 30)).usageCount).toBe(0);
  });

  it("re-judges ref_repo_mismatch retained sources when the organization rebinds", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    await bindTree(app, seed, ALT_TREE_REPO);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "suspended");
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: readPayload(TREE_REPO),
    });

    const res = await seed.request("POST", `/api/v1/agents/${seed.agent.uuid}/sessions/${chatId}/terminate`);
    expect(res.statusCode).toBe(200);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map([[event.id, "ref_repo_mismatch"]]));
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([event.id]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);

    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map());
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
  });

  it("deletes chat_not_in_org source rows during cleanup (terminal)", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    await bindTree(app, seed, TREE_REPO);
    const foreignOrgId = `org-${randomUUID()}`;
    await app.db
      .insert(organizations)
      .values({ id: foreignOrgId, name: `foreign-${randomUUID()}`, displayName: "Foreign Org" });
    const chatId = `chat-${randomUUID()}`;
    await app.db.insert(chats).values({ id: chatId, organizationId: foreignOrgId, type: "direct", topic: "foreign" });
    await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state: "suspended" });
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: readPayload(),
    });

    const result = await finalizeTerminatedSession(app.db, seed.agent.uuid, chatId, seed.organizationId);

    expect(result).toEqual({ state: "evicted", transitioned: true });
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map([[event.id, "chat_not_in_org"]]));
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
  });

  it("prunes retained source and skip rows older than the 30-day backfill window on the sweep", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const now = new Date("2026-12-18T00:00:00.000Z");
    const stale = new Date(now.getTime() - 45 * DAY_MS);
    const fresh = new Date(now.getTime() - 10 * DAY_MS);

    const staleId = await addEvent(app, seed, chatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: stale,
    });
    await addSkipRow(app, seed, chatId, staleId, "no_org_context_tree_binding", stale);
    const freshId = await addEvent(app, seed, chatId, {
      seq: 2,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: fresh,
    });
    await addSkipRow(app, seed, chatId, freshId, "ref_repo_mismatch", fresh);

    const result = await sweepDecidedEvictedSessionEvents(app.db, { now });

    expect(result.prunedEvents).toBe(1);
    expect(result.prunedSkips).toBe(1);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([freshId]);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map([[freshId, "ref_repo_mismatch"]]));
  });

  it("drains and deletes everything for a bound organization with decidable events", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    await bindTree(app, seed, TREE_REPO);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "suspended");
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: readPayload(),
    });

    const result = await finalizeTerminatedSession(app.db, seed.agent.uuid, chatId, seed.organizationId);

    expect(result).toEqual({ state: "evicted", transitioned: true });
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map());
    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
  });

  it("hides retained-reason skip sources of evicted sessions from all three read surfaces without hiding terminal skips", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const hiddenTool = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, hiddenTool, "no_org_context_tree_binding");
    const visibleTool = await addEvent(app, seed, chatId, { seq: 2, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, visibleTool, "unsupported_tool");
    const hiddenUsage = await addEvent(app, seed, chatId, {
      seq: 3,
      kind: "context_tree_usage",
      payload: usagePayload(),
    });
    await addSkipRow(app, seed, chatId, hiddenUsage, "ref_repo_mismatch");
    const visibleUsage = await addEvent(app, seed, chatId, {
      seq: 4,
      kind: "context_tree_usage",
      payload: usagePayload(),
    });
    await addSkipRow(app, seed, chatId, visibleUsage, "chat_not_in_org");
    const plain = await addEvent(app, seed, chatId, { seq: 5, kind: "assistant_text", payload: { text: "plain" } });

    const listed = await listEvents(app.db, seed.agent.uuid, chatId);
    expect(new Set(listed.items.map((item) => item.id))).toEqual(new Set([visibleTool, visibleUsage, plain]));

    const feeds = await listChatSpeakerEvents(app.db, chatId);
    expect(new Set(feeds.feeds.flatMap((feed) => feed.items).map((item) => item.id))).toEqual(
      new Set([visibleTool, visibleUsage, plain]),
    );

    const usage = await summarizeContextTreeUsage(app.db, seed.organizationId, 30);
    expect(usage.usageCount).toBe(1);
    expect(usage.recentEvents.map((item) => item.id)).toEqual([visibleUsage]);
  });

  it("keeps live-session candidate events visible even when they carry re-judgeable skips", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "active");
    const readId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, readId, "no_org_context_tree_binding");
    const mismatchId = await addEvent(app, seed, chatId, { seq: 2, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, mismatchId, "ref_repo_mismatch");
    const usageId = await addEvent(app, seed, chatId, { seq: 3, kind: "context_tree_usage", payload: usagePayload() });
    await addSkipRow(app, seed, chatId, usageId, "no_org_context_tree_binding");

    const listed = await listEvents(app.db, seed.agent.uuid, chatId);
    expect(new Set(listed.items.map((item) => item.id))).toEqual(new Set([readId, mismatchId, usageId]));

    const feeds = await listChatSpeakerEvents(app.db, chatId);
    expect(new Set(feeds.feeds.flatMap((feed) => feed.items).map((item) => item.id))).toEqual(
      new Set([readId, mismatchId, usageId]),
    );

    const usage = await summarizeContextTreeUsage(app.db, seed.organizationId, 30);
    expect(usage.usageCount).toBe(1);
    expect(usage.recentEvents.map((item) => item.id)).toEqual([usageId]);
  });

  it("keeps live-session terminal skips visible on all three read surfaces", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "active");
    const toolId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, toolId, "unsupported_tool");
    const usageId = await addEvent(app, seed, chatId, {
      seq: 2,
      kind: "context_tree_usage",
      payload: usagePayload(),
    });
    await addSkipRow(app, seed, chatId, usageId, "chat_not_in_org");

    const listed = await listEvents(app.db, seed.agent.uuid, chatId);
    expect(listed.items.map((item) => item.id)).toEqual([toolId, usageId]);

    const feeds = await listChatSpeakerEvents(app.db, chatId);
    expect(feeds.feeds.flatMap((feed) => feed.items).map((item) => item.id)).toEqual([toolId, usageId]);

    const usage = await summarizeContextTreeUsage(app.db, seed.organizationId, 30);
    expect(usage.usageCount).toBe(1);
    expect(usage.recentEvents.map((item) => item.id)).toEqual([usageId]);

    // Paired control: terminal reasons never hide a live row, while a
    // retained reason still hides an evicted row.
    const evictedChatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, evictedChatId, "evicted");
    const retainedId = await addEvent(app, seed, evictedChatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
    });
    await addSkipRow(app, seed, evictedChatId, retainedId, "no_org_context_tree_binding");
    expect((await listEvents(app.db, seed.agent.uuid, evictedChatId)).items).toEqual([]);
  });

  it("filters a large evicted speaker window without joining session state per row", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const hiddenIds: string[] = [];
    const visibleIds: string[] = [];
    for (let seq = 1; seq <= 205; seq += 1) {
      const id = await addEvent(app, seed, chatId, {
        seq,
        kind: "tool_call",
        payload: readPayload(),
      });
      if (seq % 2 === 0) {
        await addSkipRow(app, seed, chatId, id, seq % 4 === 0 ? "no_org_context_tree_binding" : "ref_repo_mismatch");
        hiddenIds.push(id);
      } else {
        visibleIds.push(id);
      }
    }

    const feeds = await listChatSpeakerEvents(app.db, chatId, { limit: 10, direction: "desc" });
    const feed = feeds.feeds.find((item) => item.agentId === seed.agent.uuid);
    expect(feed?.items.map((item) => item.seq)).toEqual([205, 203, 201, 199, 197, 195, 193, 191, 189, 187]);
    expect(feed?.items.map((item) => item.id)).toEqual(visibleIds.slice(-10).reverse());
    expect(feed?.nextCursor).toBe(187);
    expect(feed?.items.some((item) => hiddenIds.includes(item.id))).toBe(false);

    const asc = await listChatSpeakerEvents(app.db, chatId, { limit: 3, direction: "asc" });
    const ascFeed = asc.feeds.find((item) => item.agentId === seed.agent.uuid);
    expect(ascFeed?.items.map((item) => item.seq)).toEqual([1, 3, 5]);
    expect(ascFeed?.nextCursor).toBe(5);
  });

  it("re-judges a live session into IO on bind/rebind without consuming its source history", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "active");
    const unboundEvent = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: readPayload(),
    });
    await recordFromSessionEvent(app.db, {
      organizationId: seed.organizationId,
      agentId: seed.agent.uuid,
      chatId,
      runtimeProvider: "claude-code",
      sessionEvent: unboundEvent,
    });
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(
      new Map([[unboundEvent.id, "no_org_context_tree_binding"]]),
    );
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toHaveLength(1);

    // Initialization re-judges in the binding transaction: IO row written,
    // skip row gone, live source row and its visibility kept.
    await contextTreeSettings.putInitializedOrgContextTreeBinding(
      app.db,
      seed.organizationId,
      { repo: TREE_REPO, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: seed.userId },
    );
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([unboundEvent.id]);
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map());
    expect(
      await app.db
        .select({ source: contextTreeIoEvents.source })
        .from(contextTreeIoEvents)
        .where(eq(contextTreeIoEvents.sourceSessionEventId, unboundEvent.id)),
    ).toEqual([{ source: "claude_read_tool" }]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toHaveLength(1);

    // A live repo mismatch behaves the same on a later rebind.
    const secondChatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, secondChatId, "active");
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    const secondEvent = await appendEvent(app.db, seed.agent.uuid, secondChatId, {
      kind: "tool_call",
      payload: readPayload(),
    });
    await recordFromSessionEvent(app.db, {
      organizationId: seed.organizationId,
      agentId: seed.agent.uuid,
      chatId: secondChatId,
      runtimeProvider: "claude-code",
      sessionEvent: secondEvent,
    });
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(
      new Map([[secondEvent.id, "ref_repo_mismatch"]]),
    );
    expect((await listEvents(app.db, seed.agent.uuid, secondChatId)).items).toHaveLength(1);

    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    expect(new Set(await remainingEventIds(app, seed.agent.uuid))).toEqual(new Set([unboundEvent.id, secondEvent.id]));
    expect(await skipReasonsBySource(app, seed.organizationId)).toEqual(new Map());
    expect(
      await app.db
        .select({ source: contextTreeIoEvents.source })
        .from(contextTreeIoEvents)
        .where(eq(contextTreeIoEvents.sourceSessionEventId, secondEvent.id)),
    ).toEqual([{ source: "claude_read_tool" }]);
    expect((await listEvents(app.db, seed.agent.uuid, secondChatId)).items).toHaveLength(1);
  });

  it("known limitation: reactivating an evicted session makes its retained rows visible until a rebind", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const retainedId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, retainedId, "no_org_context_tree_binding");

    // While evicted the retained row is hidden.
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);

    // r9 has no per-row retained marker (schema is frozen), so the read filter
    // is keyed on session state. Reactivating the session (which the session
    // state machine allows) makes the old row visible again until a rebind
    // consumes it.
    await app.db.update(agentChatSessions).set({ state: "active" }).where(eq(agentChatSessions.chatId, chatId));
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items.map((item) => item.id)).toEqual([retainedId]);
  });
});
