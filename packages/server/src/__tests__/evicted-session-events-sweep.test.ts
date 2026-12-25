import { randomUUID } from "node:crypto";
import type { ContextTreeIoSkipReason } from "@first-tree/shared";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoEvents } from "../db/schema/context-tree-io-events.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { clearEvents, listEvents } from "../services/chat/sessions/events.js";
import { sweepDecidedEvictedSessionEvents } from "../services/chat/sessions/session-events-sweep.js";
import { summarizeAgent } from "../services/usage.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";
const DAY_MS = 24 * 60 * 60 * 1000;
const FAR_FUTURE = new Date("9999-12-31T00:00:00Z");
const EPOCH = new Date("1970-01-01T00:00:00Z");
/** Fixed timestamp for the usage-scenario rows, so two seeds are identical. */
const USAGE_EVENT_CREATED_AT = new Date("2026-12-18T00:00:00.000Z");

const getApp = useTestApp();

type TestApp = ReturnType<typeof getApp>;
type Seed = Awaited<ReturnType<typeof createTestAgent>>;

function readPayload() {
  return {
    toolUseId: `tu-${randomUUID()}`,
    name: "Read",
    args: {},
    status: "ok",
    toolFileRefs: [
      {
        origin: "tool_arg",
        repoUrl: TREE_REPO,
        repoBranch: "main",
        repoRelativePath: "NODE.md",
        pathKind: "file",
      },
    ],
  };
}

async function seedChat(app: TestApp, seed: Seed, chatId: string, state: "evicted" | "active") {
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state });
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

async function addIoRow(app: TestApp, seed: Seed, chatId: string, sourceId: string) {
  await app.db.insert(contextTreeIoEvents).values({
    id: `io-${sourceId}`,
    organizationId: seed.organizationId,
    agentId: seed.agent.uuid,
    chatId,
    sourceSessionEventId: sourceId,
    sourceIndex: 0,
    runtimeProvider: "claude-code",
    action: "read",
    source: "claude_read_tool",
    treeRepoUrl: TREE_REPO,
    treeBranch: "main",
    targetKind: "file",
    targetPath: "NODE.md",
    metadata: {},
  });
}

async function addSkipRow(
  app: TestApp,
  seed: Seed,
  chatId: string,
  sourceId: string,
  reason: ContextTreeIoSkipReason,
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

function tokenUsagePayload(input: number, output: number) {
  return {
    provider: "claude-code",
    model: "claude-opus-4-6",
    inputTokens: input,
    cachedInputTokens: 0,
    outputTokens: output,
  };
}

/**
 * One evicted session and one live session, each carrying a `token_usage`
 * event. Used by the usage-contract tests: every caller seeds its own copy
 * so the terminate path and the sweep path never share rows. Both copies
 * carry the same fixed timestamp, so the two paths are compared on byte
 * identical inputs.
 */
async function seedUsageScenario(app: TestApp) {
  const seed = await createTestAgent(app);
  const evictedChatId = `chat-${randomUUID()}`;
  const liveChatId = `chat-${randomUUID()}`;
  await app.db.insert(chats).values([
    { id: evictedChatId, organizationId: seed.organizationId, type: "direct", topic: "io" },
    { id: liveChatId, organizationId: seed.organizationId, type: "direct", topic: "io" },
  ]);
  await app.db.insert(agentChatSessions).values([
    { agentId: seed.agent.uuid, chatId: evictedChatId, state: "evicted" },
    { agentId: seed.agent.uuid, chatId: liveChatId, state: "active" },
  ]);
  await addEvent(app, seed, evictedChatId, {
    seq: 1,
    kind: "token_usage",
    payload: tokenUsagePayload(100, 10),
    createdAt: USAGE_EVENT_CREATED_AT,
  });
  await addEvent(app, seed, liveChatId, {
    seq: 1,
    kind: "token_usage",
    payload: tokenUsagePayload(7, 3),
    createdAt: USAGE_EVENT_CREATED_AT,
  });
  return { agentId: seed.agent.uuid, evictedChatId, liveChatId };
}

describe("sweepDecidedEvictedSessionEvents", () => {
  it("deletes decided io, terminal-skip and non-candidate events from an evicted session", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    await addEvent(app, seed, chatId, { seq: 1 });
    const ioId = await addEvent(app, seed, chatId, { seq: 2, kind: "tool_call", payload: readPayload() });
    await addIoRow(app, seed, chatId, ioId);
    const terminalSkipId = await addEvent(app, seed, chatId, { seq: 3, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, terminalSkipId, "unsupported_tool");

    const result = await sweepDecidedEvictedSessionEvents(app.db);

    expect(result.deletedEvents).toBe(3);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    // The decisions themselves (io row / skip row) are longer-lived records.
    expect(
      (
        await app.db
          .select({ id: contextTreeIoEvents.id })
          .from(contextTreeIoEvents)
          .where(eq(contextTreeIoEvents.sourceSessionEventId, ioId))
      ).length,
    ).toBe(1);
  });

  it("retains source rows behind re-judgeable skips and deletes the rest of the session", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const unboundId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, unboundId, "no_org_context_tree_binding");
    const mismatchId = await addEvent(app, seed, chatId, { seq: 2, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, mismatchId, "ref_repo_mismatch");
    const ioId = await addEvent(app, seed, chatId, { seq: 3, kind: "tool_call", payload: readPayload() });
    await addIoRow(app, seed, chatId, ioId);
    await addEvent(app, seed, chatId, { seq: 4 });

    const result = await sweepDecidedEvictedSessionEvents(app.db);

    expect(result.deletedEvents).toBe(2);
    expect(new Set(await remainingEventIds(app, seed.agent.uuid))).toEqual(new Set([unboundId, mismatchId]));
    const retainedSkips = await app.db
      .select({ source: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(inArray(contextTreeIoSkippedEvents.sourceSessionEventId, [unboundId, mismatchId]));
    expect(retainedSkips).toHaveLength(2);
  });

  it("deletes the source row behind a chat_not_in_org skip (terminal)", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const eventId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, eventId, "chat_not_in_org");

    await sweepDecidedEvictedSessionEvents(app.db);

    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
  });

  it("retains an undecided IO candidate so the background tick can decide it", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const pendingId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addEvent(app, seed, chatId, { seq: 2 });

    const result = await sweepDecidedEvictedSessionEvents(app.db);

    expect(result.deletedEvents).toBe(1);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([pendingId]);
  });

  it("never touches session events of live sessions", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "active");

    const pendingId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    const textId = await addEvent(app, seed, chatId, { seq: 2 });
    const ioId = await addEvent(app, seed, chatId, { seq: 3, kind: "tool_call", payload: readPayload() });
    await addIoRow(app, seed, chatId, ioId);

    const result = await sweepDecidedEvictedSessionEvents(app.db);

    expect(result.deletedEvents).toBe(0);
    expect(new Set(await remainingEventIds(app, seed.agent.uuid))).toEqual(new Set([pendingId, textId, ioId]));
  });

  it("prunes re-judgeable skips older than 30 days and keeps newer ones", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const now = new Date("2026-12-18T00:00:00.000Z");
    const staleAt = new Date(now.getTime() - 31 * DAY_MS);
    const freshAt = new Date(now.getTime() - 29 * DAY_MS);

    const staleUnbound = await addEvent(app, seed, chatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: staleAt,
    });
    await addSkipRow(app, seed, chatId, staleUnbound, "no_org_context_tree_binding", staleAt);
    const staleMismatch = await addEvent(app, seed, chatId, {
      seq: 2,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: staleAt,
    });
    await addSkipRow(app, seed, chatId, staleMismatch, "ref_repo_mismatch", staleAt);
    const freshId = await addEvent(app, seed, chatId, {
      seq: 3,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: freshAt,
    });
    await addSkipRow(app, seed, chatId, freshId, "ref_repo_mismatch", freshAt);

    const result = await sweepDecidedEvictedSessionEvents(app.db, { now });

    expect(result.prunedEvents).toBe(2);
    expect(result.prunedSkips).toBe(2);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([freshId]);
    const remainingSkips = await app.db
      .select({ source: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.agentId, seed.agent.uuid));
    expect(remainingSkips).toEqual([{ source: freshId }]);
  });

  it("visits at most 50 evicted sessions by default and finishes the rest on the next run", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatIds = Array.from({ length: 51 }, (_, index) => `chat-${String(index).padStart(2, "0")}`);
    chatIds.sort();
    await app.db
      .insert(chats)
      .values(
        chatIds.map((chatId) => ({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" })),
      );
    await app.db
      .insert(agentChatSessions)
      .values(chatIds.map((chatId) => ({ agentId: seed.agent.uuid, chatId, state: "evicted" })));
    await app.db.insert(sessionEvents).values(
      chatIds.map((chatId, index) => ({
        id: `ev-${chatId}`,
        agentId: seed.agent.uuid,
        chatId,
        seq: 1,
        kind: "assistant_text",
        payload: { text: `hello ${index}` },
      })),
    );

    const first = await sweepDecidedEvictedSessionEvents(app.db);
    expect(first.sessions).toBe(50);
    expect(first.deletedEvents).toBe(50);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([`ev-${chatIds[50]}`]);

    const second = await sweepDecidedEvictedSessionEvents(app.db);
    expect(second.sessions).toBe(1);
    expect(second.deletedEvents).toBe(1);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
  });

  it("is idempotent across repeated runs", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");

    const retainedId = await addEvent(app, seed, chatId, { seq: 1, kind: "tool_call", payload: readPayload() });
    await addSkipRow(app, seed, chatId, retainedId, "no_org_context_tree_binding");
    await addEvent(app, seed, chatId, { seq: 2 });

    const first = await sweepDecidedEvictedSessionEvents(app.db);
    expect(first.deletedEvents).toBe(1);
    const second = await sweepDecidedEvictedSessionEvents(app.db);
    expect(second.deletedEvents).toBe(0);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([retainedId]);
  });

  it("deletes an undecided IO candidate older than the backfill window", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const now = new Date("2026-12-18T00:00:00.000Z");

    // The background evaluator only looks 30 days back, so a 45-day-old
    // undecided candidate is never decided again: keeping it forever would
    // strand the row.
    const staleId = await addEvent(app, seed, chatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: new Date(now.getTime() - 45 * DAY_MS),
    });

    const result = await sweepDecidedEvictedSessionEvents(app.db, { now });

    expect(result.deletedEvents).toBe(1);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([]);
    void staleId;
  });

  it("retains an undecided IO candidate inside the backfill window", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await seedChat(app, seed, chatId, "evicted");
    const now = new Date("2026-12-18T00:00:00.000Z");

    const pendingId = await addEvent(app, seed, chatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: new Date(now.getTime() - 10 * DAY_MS),
    });

    const result = await sweepDecidedEvictedSessionEvents(app.db, { now });

    expect(result.deletedEvents).toBe(0);
    expect(await remainingEventIds(app, seed.agent.uuid)).toEqual([pendingId]);
  });

  it("prunes dangling re-judgeable skip rows older than the window and keeps live ones", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const evictedChatId = `chat-${randomUUID()}`;
    const liveChatId = `chat-${randomUUID()}`;
    await app.db.insert(chats).values([
      { id: evictedChatId, organizationId: seed.organizationId, type: "direct", topic: "io" },
      { id: liveChatId, organizationId: seed.organizationId, type: "direct", topic: "io" },
    ]);
    await app.db.insert(agentChatSessions).values([
      { agentId: seed.agent.uuid, chatId: evictedChatId, state: "evicted" },
      { agentId: seed.agent.uuid, chatId: liveChatId, state: "active" },
    ]);
    const now = new Date("2026-12-18T00:00:00.000Z");
    const stale = new Date(now.getTime() - 45 * DAY_MS);
    const fresh = new Date(now.getTime() - 10 * DAY_MS);

    // Dangling: the source session event is already gone.
    await addSkipRow(app, seed, evictedChatId, `ev-gone-stale-${randomUUID()}`, "no_org_context_tree_binding", stale);
    await addSkipRow(app, seed, evictedChatId, `ev-gone-fresh-${randomUUID()}`, "ref_repo_mismatch", fresh);
    // The source row still exists in a live session: keep the decision.
    const liveSourceId = await addEvent(app, seed, liveChatId, {
      seq: 1,
      kind: "tool_call",
      payload: readPayload(),
      createdAt: stale,
    });
    await addSkipRow(app, seed, liveChatId, liveSourceId, "no_org_context_tree_binding", stale);

    const result = await sweepDecidedEvictedSessionEvents(app.db, { now });

    expect(result.prunedDanglingSkips).toBe(1);
    expect(result.prunedSkips).toBe(1);
    const remainingSkips = await app.db
      .select({ source: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.agentId, seed.agent.uuid));
    expect(remainingSkips.map((row) => row.source)).toEqual(expect.arrayContaining([liveSourceId]));
    expect(remainingSkips).toHaveLength(2);
  });

  it("leaves live-session usage untouched and drops only the evicted session's usage rows", async () => {
    const app = getApp();
    const { agentId, evictedChatId, liveChatId } = await seedUsageScenario(app);

    const before = await summarizeAgent(app.db, {
      agentId,
      from: EPOCH,
      to: FAR_FUTURE,
    });
    expect(before.totals).toMatchObject({ inputTokens: 107, outputTokens: 13, turns: 2 });

    const swept = await sweepDecidedEvictedSessionEvents(app.db);
    expect(swept.deletedEvents).toBe(1);

    // The live session keeps every row, so its usage is unchanged.
    const liveRows = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.chatId, liveChatId));
    expect(liveRows).toHaveLength(1);
    expect((await listEvents(app.db, agentId, liveChatId)).items).toHaveLength(1);
    // The evicted session's history is empty after the sweep.
    expect((await listEvents(app.db, agentId, evictedChatId)).items).toEqual([]);

    // The agent's usage now counts only the live session's rows — the same
    // contract the terminate path already has (clearEvents deletes the same
    // rows when its drain succeeds).
    const after = await summarizeAgent(app.db, {
      agentId,
      from: EPOCH,
      to: FAR_FUTURE,
    });
    expect(after.totals).toMatchObject({ inputTokens: 7, outputTokens: 3, turns: 1, chats: 1 });
  });

  it("reports the same usage numbers as the terminate path for the same scenario", async () => {
    const app = getApp();

    // Two independent seeds: the terminate path and the sweep path must not
    // share rows, otherwise the first cleanup would leave the second path
    // nothing to measure.
    const terminateScenario = await seedUsageScenario(app);
    const sweepScenario = await seedUsageScenario(app);

    // Reset / terminate path: `clearEvents` drains and then deletes the
    // session's rows.
    await clearEvents(app.db, terminateScenario.agentId, terminateScenario.evictedChatId);
    const terminateUsage = await summarizeAgent(app.db, {
      agentId: terminateScenario.agentId,
      from: EPOCH,
      to: FAR_FUTURE,
    });

    // Sweep path: the background follow-up for a drain that could not finish.
    const swept = await sweepDecidedEvictedSessionEvents(app.db);
    expect(swept.deletedEvents).toBe(1);
    const sweepUsage = await summarizeAgent(app.db, {
      agentId: sweepScenario.agentId,
      from: EPOCH,
      to: FAR_FUTURE,
    });

    // Same cleanup contract, same numbers — asserted, not agreed.
    expect(sweepUsage.totals).toEqual(terminateUsage.totals);
    expect(sweepUsage.totals).toMatchObject({
      inputTokens: 7,
      cachedInputTokens: 0,
      outputTokens: 3,
      turns: 1,
      chats: 1,
    });
  });
});
