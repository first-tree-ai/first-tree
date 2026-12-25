import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { connectDatabase, sslOptions } from "../db/connection.js";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { agents } from "../db/schema/agents.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoEvents } from "../db/schema/context-tree-io-events.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";

import { organizations } from "../db/schema/organizations.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { appendEvent, clearEvents, listEvents } from "../services/chat/sessions/events.js";
import { archiveAllSessionsForAgent, finalizeTerminatedSession } from "../services/chat/sessions/lifecycle.js";
import {
  buildContextTreeIoSummary,
  evaluateContextTreeIoSessionEvents,
  recordFromSessionEvent,
  summarizeContextTreeIoSkippedEvents,
} from "../services/context-tree/io.js";
import * as contextTreeSettings from "../services/context-tree/settings.js";
import { deleteOrgSetting, putOrgSetting } from "../services/settings/organization.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";
const ALT_TREE_REPO = "https://github.com/acme/alternate-context.git";

const getApp = useTestApp();

function databaseUrlWithApplicationName(url: string, applicationName: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("application_name", applicationName);
  return parsed.toString();
}

async function waitForPostgresLockWait(
  observer: ReturnType<typeof postgres>,
  applicationNames: readonly string[],
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await observer<{ application_name: string; wait_event_type: string | null }[]>`
      SELECT application_name, wait_event_type
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND application_name IN ${observer(applicationNames)}
    `;
    const waitingNames = new Set(
      rows.filter((row) => row.wait_event_type === "Lock").map((row) => row.application_name),
    );
    if (applicationNames.every((name) => waitingNames.has(name))) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for PostgreSQL lock waits: ${applicationNames.join(", ")}`);
}

async function seedContextTreeChat() {
  const app = getApp();
  const seed = await createTestAgent(app);
  await putOrgSetting(
    app.db,
    seed.organizationId,
    "context_tree",
    { repo: TREE_REPO, branch: "main" },
    { updatedBy: seed.userId },
  );
  const chatId = `chat-${crypto.randomUUID()}`;
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  return { ...seed, chatId };
}

async function appendRecordableRead(
  app: ReturnType<typeof getApp>,
  seed: Awaited<ReturnType<typeof seedContextTreeChat>>,
) {
  return appendEvent(app.db, seed.agent.uuid, seed.chatId, {
    kind: "tool_call",
    payload: {
      toolUseId: `tu-read-${crypto.randomUUID()}`,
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
    },
  });
}

async function appendPermanentSkip(
  app: ReturnType<typeof getApp>,
  seed: Awaited<ReturnType<typeof seedContextTreeChat>>,
) {
  return appendEvent(app.db, seed.agent.uuid, seed.chatId, {
    kind: "tool_call",
    payload: {
      toolUseId: `tu-shell-${crypto.randomUUID()}`,
      name: "Bash",
      args: { command: "echo x > /tmp/context-tree/NODE.md" },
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
    },
  });
}

async function seedPendingShellWrites(
  app: ReturnType<typeof getApp>,
  seed: Awaited<ReturnType<typeof seedContextTreeChat>>,
  count: number,
) {
  await app.db.insert(sessionEvents).values(
    Array.from({ length: count }, (_, index) => ({
      id: `ev-clear-${crypto.randomUUID()}`,
      agentId: seed.agent.uuid,
      chatId: seed.chatId,
      seq: index + 1,
      kind: "tool_call",
      payload: {
        toolUseId: `tu-clear-${index}`,
        name: "Bash",
        args: { command: "echo x > /tmp/context-tree/NODE.md" },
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
      },
    })),
  );
}

async function seedSuspendedSession(
  app: ReturnType<typeof getApp>,
  agentId: string,
  chatId: string,
  state = "suspended",
) {
  await app.db.insert(agentChatSessions).values({ agentId, chatId, state });
}

describe("context-tree IO snapshot summary is read-only", () => {
  it("does not backfill, scan session_events, or persist skips during the snapshot aggregate", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await appendRecordableRead(app, seed);
    await appendPermanentSkip(app, seed);

    const timings: string[] = [];
    const summary = await buildContextTreeIoSummary(app.db, seed.organizationId, 7, [], undefined, {
      contextTreeBinding: { repo: TREE_REPO, branch: "main" },
      timing: (name) => timings.push(name),
    });

    expect(timings.filter((name) => name.startsWith("io_backfill") || name.startsWith("io_skipped_scan"))).toEqual([]);
    expect(timings.filter((name) => name.startsWith("io_skipped_decide") || name === "io_skipped_binding")).toEqual([]);

    const ioRows = await app.db
      .select({ id: contextTreeIoEvents.id })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.organizationId, seed.organizationId));
    expect(ioRows).toHaveLength(0);
    expect(summary.summary.read.eventCount).toBe(0);
    expect(summary.skipped.totalEventCount).toBe(0);
  });

  it("keeps repeated snapshot aggregates free of session_events scans", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await appendRecordableRead(app, seed);
    await appendPermanentSkip(app, seed);

    for (let attempt = 0; attempt < 3; attempt++) {
      const timings: string[] = [];
      await buildContextTreeIoSummary(app.db, seed.organizationId, 7, [], undefined, {
        contextTreeBinding: { repo: TREE_REPO, branch: "main" },
        timing: (name) => timings.push(name),
      });
      expect(timings.filter((name) => name.includes("backfill") || name.includes("skipped_scan"))).toEqual([]);
    }
  });

  it("evaluates one skipped event once, then reports the same skip aggregate", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await appendPermanentSkip(app, seed);

    const first = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(first).toMatchObject({ evaluatedEvents: 1, skippedEvents: 1, recordedEvents: 0, truncated: false });

    // Nothing is left undecided, so a second run evaluates nothing (no
    // session_events re-scan, no duplicate row).
    const second = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(second.evaluatedEvents).toBe(0);

    const rows = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(rows).toHaveLength(1);

    const skipped = await summarizeContextTreeIoSkippedEvents(app.db, seed.organizationId, 7);
    expect(skipped.totalEventCount).toBe(1);
    expect(skipped.reasons.map((row) => ({ reason: row.reason, eventCount: row.eventCount }))).toEqual([
      { reason: "unsupported_shell_command", eventCount: 1 },
    ]);
  });

  it("discovers organizations from agents, resumes its page, and never starves an org", async () => {
    const app = getApp();
    // `seedContextTreeChat` reuses the default organization, so create two
    // extra organizations with their own agents to exercise page resume.
    const base = await seedContextTreeChat();
    const extra: Array<{ organizationId: string; agentUuid: string; chatId: string; repo: string }> = [];
    for (let index = 0; index < 2; index++) {
      const organizationId = crypto.randomUUID();
      await app.db.insert(organizations).values({
        id: organizationId,
        name: `rot-${crypto.randomUUID().slice(0, 8)}`,
        displayName: "Rotation Org",
      });
      const [agent] = await app.db
        .insert(agents)
        .values({
          uuid: `agent-${crypto.randomUUID()}`,
          name: `rot-${crypto.randomUUID().slice(0, 8)}`,
          displayName: "Rotation Agent",
          type: "agent",
          organizationId,
          // The manager only needs to exist (the FK is on id); the extra
          // organizations exist to exercise organization discovery, not
          // membership modelling.
          managerId: base.memberId,
          inboxId: `inbox-${crypto.randomUUID()}`,
        })
        .returning({ uuid: agents.uuid });
      const chatId = `chat-${crypto.randomUUID()}`;
      await app.db.insert(chats).values({ id: chatId, organizationId, type: "direct", topic: "io" });
      extra.push({
        organizationId,
        agentUuid: agent?.uuid ?? "",
        chatId,
        // A repository may belong to one team only, so each organization binds
        // its own tree.
        repo: `https://github.com/acme/rotation-context-${index}.git`,
      });
    }
    for (const org of extra) {
      await putOrgSetting(
        app.db,
        org.organizationId,
        "context_tree",
        { repo: org.repo, branch: "main" },
        { updatedBy: base.userId },
      );
    }

    const appendSkip = (agentUuid: string, chatId: string, repo: string) =>
      appendEvent(app.db, agentUuid, chatId, {
        kind: "tool_call",
        payload: {
          toolUseId: `tu-rot-${crypto.randomUUID()}`,
          name: "Bash",
          args: { command: "echo x > /tmp/context-tree/NODE.md" },
          status: "ok",
          toolFileRefs: [
            {
              origin: "tool_arg",
              repoUrl: repo,
              repoBranch: "main",
              repoRelativePath: "NODE.md",
              pathKind: "file",
            },
          ],
        },
      });
    await appendSkip(base.agent.uuid, base.chatId, TREE_REPO);
    for (const org of extra) await appendSkip(org.agentUuid, org.chatId, org.repo);

    // One org per tick: the resume cursor must walk the whole list instead of
    // re-visiting the first org forever.
    const organizationCount = 1 + extra.length;
    let cursor: string | null = null;
    const visitedPerTick: string[][] = [];
    for (let tick = 0; tick < organizationCount; tick++) {
      const run = await evaluateContextTreeIoSessionEvents(app.db, {
        windowDays: 7,
        maxOrganizations: 1,
        organizationPageAfter: cursor,
      });
      expect(run.organizationsVisited).toBe(1);
      if (tick < organizationCount - 1) {
        expect(run.nextOrganizationPageAfter).not.toBeNull();
      } else {
        expect(run.nextOrganizationPageAfter).toBeNull();
      }
      cursor = run.nextOrganizationPageAfter;
      const decidedNow = await app.db
        .select({ organizationId: contextTreeIoSkippedEvents.organizationId })
        .from(contextTreeIoSkippedEvents);
      visitedPerTick.push(decidedNow.map((row) => row.organizationId));
    }

    // Every tick decided a different organization's event: no org starved.
    expect(visitedPerTick.map((rows) => rows.length)).toEqual([1, 2, 3]);
    expect(new Set(visitedPerTick[2]).size).toBe(3);

    const decided = await app.db
      .select({ organizationId: contextTreeIoSkippedEvents.organizationId })
      .from(contextTreeIoSkippedEvents);
    expect(new Set(decided.map((row) => row.organizationId)).size).toBe(organizationCount);
    expect(decided).toHaveLength(organizationCount);
  });

  it("returns no organization cursor for an exactly-full terminal page", async () => {
    const app = getApp();
    const base = await seedContextTreeChat();
    const organizationId = crypto.randomUUID();
    await app.db.insert(organizations).values({
      id: organizationId,
      name: `terminal-${crypto.randomUUID().slice(0, 8)}`,
      displayName: "Terminal Org",
    });
    await app.db.insert(agents).values({
      uuid: `agent-${crypto.randomUUID()}`,
      name: `terminal-${crypto.randomUUID().slice(0, 8)}`,
      displayName: "Terminal Agent",
      type: "agent",
      organizationId,
      managerId: base.memberId,
      inboxId: `inbox-${crypto.randomUUID()}`,
    });

    // Exactly two organizations exist and the page size is two: the full page
    // is terminal and must not hand back a resume cursor.
    const run = await evaluateContextTreeIoSessionEvents(app.db, {
      windowDays: 7,
      maxOrganizations: 2,
    });

    expect(run.organizationsVisited).toBe(2);
    expect(run.truncated).toBe(false);
    expect(run.nextOrganizationPageAfter).toBeNull();
  });

  it("persists a live skip exactly once when the chat row is missing, without throwing", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendEvent(app.db, seed.agent.uuid, seed.chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: "tu-live-missing-chat",
        name: "Bash",
        args: { command: "echo x > /tmp/context-tree/NODE.md" },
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
      },
    });

    // The live path passes the session's chat id, but the chat row is gone
    // (deleted chat / another org). The FK must not abort the decision.
    await expect(
      recordFromSessionEvent(app.db, {
        organizationId: seed.organizationId,
        agentId: seed.agent.uuid,
        chatId: `missing-${crypto.randomUUID()}`,
        runtimeProvider: "claude-code",
        sessionEvent: event,
      }),
    ).resolves.toBeUndefined();

    const rows = await app.db
      .select({ chatId: contextTreeIoSkippedEvents.chatId, reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(rows).toEqual([{ chatId: null, reason: "unsupported_shell_command" }]);

    // Decided once: the background evaluator has nothing left to do.
    const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(evaluated.evaluatedEvents).toBe(0);
  });

  it("does not evaluate events outside the snapshot window", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const inside = await appendPermanentSkip(app, seed);
    const outside = await app.db
      .insert(sessionEvents)
      .values({
        id: `ev-old-${crypto.randomUUID()}`,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        seq: 2,
        kind: "tool_call",
        payload: {
          toolUseId: "tu-old",
          name: "Bash",
          args: { command: "echo x > /tmp/context-tree/NODE.md" },
          status: "ok",
        },
        createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      })
      .returning({ id: sessionEvents.id });

    const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 30,
    });
    expect(evaluated.evaluatedEvents).toBe(1);

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided.map((row) => row.id)).toEqual([inside.id]);
    expect(decided.some((row) => row.id === outside[0]?.id)).toBe(false);
  });

  it("stops at the per-run event bound and resumes on the next run", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const eventIds: string[] = [];
    for (let index = 0; index < 5; index++) {
      eventIds.push((await appendPermanentSkip(app, seed)).id);
    }

    const first = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
      batchSize: 2,
      maxEvents: 2,
      maxBatchesPerOrganization: 1,
    });
    expect(first).toMatchObject({ evaluatedEvents: 2, truncated: true, skippedEvents: 2 });

    const second = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
      batchSize: 2,
      maxEvents: 2,
      maxBatchesPerOrganization: 1,
    });
    expect(second.evaluatedEvents).toBe(2);

    const third = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
      batchSize: 2,
      maxEvents: 2,
    });
    expect(third).toMatchObject({ evaluatedEvents: 1, truncated: false });

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(eventIds.length);
  });

  it("caps batches per organization within one run", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    for (let index = 0; index < 4; index++) {
      await appendPermanentSkip(app, seed);
    }

    const first = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
      batchSize: 1,
      maxBatchesPerOrganization: 2,
    });
    // Two batches of one row each; the rest survives for a later tick.
    expect(first).toMatchObject({ evaluatedEvents: 2, truncated: true });

    const second = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
      batchSize: 1,
      maxBatchesPerOrganization: 2,
    });
    expect(second.evaluatedEvents).toBe(2);

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(4);
  });

  it("backfills history that never reached the live write path", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    // No `recordFromSessionEvent` call: this is the upgrade/legacy state where
    // the live write side never actually wrote.
    const legacy = await app.db
      .insert(sessionEvents)
      .values({
        id: `ev-legacy-${crypto.randomUUID()}`,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        seq: 1,
        kind: "context_tree_usage",
        payload: { purpose: "design_decision", treeRepoUrl: null, nodePath: "NODE.md" },
        createdAt: new Date(Date.now() - 60 * 1000),
      })
      .returning({ id: sessionEvents.id });

    // Re-judged against the new binding.
    const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(evaluated).toMatchObject({ evaluatedEvents: 1, recordedEvents: 1, skippedEvents: 0 });

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, legacy[0]?.id ?? ""));
    expect(ioRows).toEqual([{ source: "legacy_context_tree_usage" }]);
  });

  it("re-judges the organization's live events after the binding changes and keeps the source row", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendEvent(app.db, seed.agent.uuid, seed.chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: "tu-binding-change",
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
      },
    });

    // Bind to the *other* repository first so the ref is a repo mismatch.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "trunk" },
      { updatedBy: seed.userId },
    );
    await evaluateContextTreeIoSessionEvents(app.db, { organizationId: seed.organizationId, windowDays: 7 });
    const before = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId, reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(before).toEqual([{ id: event.id, reason: "ref_repo_mismatch" }]);

    // Saving the SAME binding again is not a change: decisions survive.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { provider: "github", repo: ALT_TREE_REPO, branch: "trunk" },
      { updatedBy: seed.userId },
    );
    const unchanged = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(unchanged).toEqual([{ id: event.id }]);

    // A rewording of the SAME repo (different branch) is not a new binding
    // for the skip decisions: rows survive, so nothing is re-evaluated.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    const stillThere = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(stillThere).toEqual([{ id: event.id }]);

    // A real rebind to the ref's repository re-judges the retained event in
    // the same transaction: the IO row is written and the source + skip rows
    // are consumed so visibility never returns.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: TREE_REPO, branch: "trunk" },
      { updatedBy: seed.userId },
    );
    const cleared = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(cleared).toEqual([]);

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    // A live session keeps its source row and visibility; only evicted
    // retained rows are consumed.
    const kept = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(kept).toEqual([{ id: event.id }]);
    expect((await listEvents(app.db, seed.agent.uuid, seed.chatId)).items.map((item) => item.id)).toEqual([event.id]);

    const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(evaluated).toMatchObject({ evaluatedEvents: 0, recordedEvents: 0, skippedEvents: 0 });
  });

  it("drains a single organization's default backlog on consecutive ticks", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    // 450 candidates = two full default ticks (2 batches x 100) plus a tail.
    await app.db.insert(sessionEvents).values(
      Array.from({ length: 450 }, (_, index) => ({
        id: `ev-cursor-${crypto.randomUUID()}`,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        seq: index + 1,
        kind: "tool_call",
        payload: {
          toolUseId: `tu-cursor-${index}`,
          name: "Bash",
          args: { command: "echo x > /tmp/context-tree/NODE.md" },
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
        },
      })),
    );

    const first = await evaluateContextTreeIoSessionEvents(app.db, { windowDays: 7 });
    expect(first).toMatchObject({ evaluatedEvents: 200, skippedEvents: 200, truncated: true });
    // The single-org page is terminal; carrying its own id would make the next
    // tick fetch an empty page and idle for a full 30s interval.
    expect(first.nextOrganizationPageAfter).toBeNull();

    const second = await evaluateContextTreeIoSessionEvents(app.db, {
      windowDays: 7,
      organizationPageAfter: first.nextOrganizationPageAfter,
    });
    expect(second).toMatchObject({ evaluatedEvents: 200, skippedEvents: 200, truncated: true });

    const third = await evaluateContextTreeIoSessionEvents(app.db, {
      windowDays: 7,
      organizationPageAfter: second.nextOrganizationPageAfter,
    });
    expect(third).toMatchObject({
      evaluatedEvents: 50,
      skippedEvents: 50,
      truncated: false,
      nextOrganizationPageAfter: null,
    });

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(450);
  });

  it("evaluates an undecided candidate before clearEvents deletes its session event", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendRecordableRead(app, seed);

    await clearEvents(app.db, seed.agent.uuid, seed.chatId);

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(remaining).toHaveLength(0);
  });

  it("drains pending candidates across bounded evaluation rounds before deleting", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await seedPendingShellWrites(app, seed, 201);

    await clearEvents(app.db, seed.agent.uuid, seed.chatId);

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(201);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
  });

  it("stops a best-effort drain on budget exhaustion and keeps only the undecided candidate", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await seedPendingShellWrites(app, seed, 201);

    // A zero budget stops the drain after one bounded slice (200) instead of
    // failing Resets: the 200 decided terminal skips are deleted and the one
    // still-undecided candidate stays for the background evaluator.
    await clearEvents(app.db, seed.agent.uuid, seed.chatId, { drainBudgetMs: 0 });

    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(200);
    const retained = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(retained).toHaveLength(1);

    // Retrying with the normal budget drains the last candidate and deletes.
    await clearEvents(app.db, seed.agent.uuid, seed.chatId);

    const allDecided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(allDecided).toHaveLength(201);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
  });

  it("completes cleanup on binding-dependent skips and re-judges the retained source on init", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${crypto.randomUUID()}`;
    await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
    await seedSuspendedSession(app, seed.agent.uuid, chatId, "evicted");
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: `tu-unbound-clear-${crypto.randomUUID()}`,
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
      },
    });

    // The event decides as a binding-dependent skip: cleanup succeeds, hides
    // the source on read surfaces, and keeps both the source and skip rows so
    // a later binding can re-judge it.
    await clearEvents(app.db, seed.agent.uuid, chatId);

    const skipped = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(skipped).toEqual([{ reason: "no_org_context_tree_binding" }]);
    const retained = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(retained).toEqual([{ id: event.id }]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);

    // Initializing the binding re-judges the retained source inside the same
    // transaction: the IO row is written and both the source and skip rows are
    // deleted, so visibility never returns.
    await contextTreeSettings.putInitializedOrgContextTreeBinding(
      app.db,
      seed.organizationId,
      { repo: TREE_REPO, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: seed.userId },
    );

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(remaining).toEqual([]);
    const remainingSkips = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(remainingSkips).toEqual([]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
  });

  it("Reset evicts on budget exhaustion and leaves only the undecided candidate", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await seedSuspendedSession(app, seed.agent.uuid, seed.chatId, "suspended");
    await seedPendingShellWrites(app, seed, 201);

    // The reset commits even when the drain stops at its budget: 200 decided
    // terminal skips are deleted and the one undecided candidate stays for the
    // background evaluator.
    const result = await finalizeTerminatedSession(
      app.db,
      seed.agent.uuid,
      seed.chatId,
      seed.organizationId,
      undefined,
      undefined,
      { drainBudgetMs: 0 },
    );
    expect(result).toEqual({ state: "evicted", transitioned: true });
    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, seed.agent.uuid), eq(agentChatSessions.chatId, seed.chatId)));
    expect(session?.state).toBe("evicted");
    const retained = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(retained).toHaveLength(1);
    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(200);

    // A retry (or the background tick) decides the last candidate and the
    // next cleanup removes it.
    const retried = await finalizeTerminatedSession(app.db, seed.agent.uuid, seed.chatId, seed.organizationId);
    expect(retried).toEqual({ state: "evicted", transitioned: false });
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
    const allDecided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(allDecided).toHaveLength(201);
  });

  it("Reset drains more pending IO than one evaluation budget within the default budget", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    await seedSuspendedSession(app, seed.agent.uuid, seed.chatId, "errored");
    await seedPendingShellWrites(app, seed, 201);

    const result = await finalizeTerminatedSession(app.db, seed.agent.uuid, seed.chatId, seed.organizationId);

    expect(result).toEqual({ state: "evicted", transitioned: true });
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(decided).toHaveLength(201);
  });

  it("Reset evicts on a binding-dependent skip and keeps the retained source hidden until init", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${crypto.randomUUID()}`;
    await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
    await seedSuspendedSession(app, seed.agent.uuid, chatId, "suspended");
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: `tu-unbound-reset-${crypto.randomUUID()}`,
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
      },
    });

    const result = await finalizeTerminatedSession(app.db, seed.agent.uuid, chatId, seed.organizationId);
    expect(result).toEqual({ state: "evicted", transitioned: true });

    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, seed.agent.uuid), eq(agentChatSessions.chatId, chatId)));
    expect(session?.state).toBe("evicted");
    const retained = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(retained).toEqual([{ id: event.id }]);
    const skipped = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(skipped).toEqual([{ reason: "no_org_context_tree_binding" }]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);

    await contextTreeSettings.putInitializedOrgContextTreeBinding(
      app.db,
      seed.organizationId,
      { repo: TREE_REPO, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: seed.userId },
    );

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(remaining).toEqual([]);
    expect((await listEvents(app.db, seed.agent.uuid, chatId)).items).toEqual([]);
  });

  it("still deletes clearEvents source rows whose skip does not depend on the binding", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendPermanentSkip(app, seed);

    await clearEvents(app.db, seed.agent.uuid, seed.chatId);

    const skipped = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(skipped).toEqual([{ reason: "unsupported_shell_command" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toEqual([]);
  });

  it("evaluates undecided candidates before archiveAllSessionsForAgent deletes them", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendPermanentSkip(app, seed);

    await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId);

    const skipped = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(skipped).toEqual([{ reason: "unsupported_shell_command" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
  });

  it("archives using the runtime switch claim's old provider to decide pending events", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendEvent(app.db, seed.agent.uuid, seed.chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: `tu-cursor-cleanup-${crypto.randomUUID()}`,
        name: "read",
        args: { path: "/tmp/context-tree/NODE.md" },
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
      },
    });
    const claimId = `claim-${crypto.randomUUID()}`;
    await app.db
      .update(agents)
      .set({
        // The switch already committed the new runtime route; archiving must
        // still classify the old provider's pending event with the claim's
        // `oldRuntimeProvider`.
        runtimeProvider: "codex",
        metadata: {
          runtimeSwitch: {
            claimId,
            phase: "committed",
            claimedAt: new Date().toISOString(),
            claimedByUserId: seed.userId,
            claimedByMemberId: seed.memberId,
            oldClientId: seed.clientId,
            oldRuntimeProvider: "cursor",
            targetClientId: seed.clientId,
            targetRuntimeProvider: "codex",
          },
        },
      })
      .where(eq(agents.uuid, seed.agent.uuid));

    await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, {
      runtimeSwitchClaimId: claimId,
    });

    const ioRows = await app.db
      .select({ action: contextTreeIoEvents.action, source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ action: "read", source: "cursor_read_tool" }]);
    const skipped = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(skipped).toEqual([]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.agentId, seed.agent.uuid));
    expect(remaining).toHaveLength(0);
  });

  it("drops skip rows decided against a binding that changed before the batch committed", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    // The event's ref points at TREE_REPO. Bind ALT_REPO first so evaluating
    // under that (old) binding would decide it as `ref_repo_mismatch`.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    const event = await appendRecordableRead(app, seed);

    const databaseUrl = process.env.DATABASE_URL ?? "";
    if (!databaseUrl) throw new Error("DATABASE_URL is required for the binding race test");
    const suffix = crypto.randomUUID().slice(0, 8);
    const evaluatorName = `ct_eval_${suffix}`;
    const holder = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    const observer = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    const evaluator = connectDatabase(databaseUrlWithApplicationName(databaseUrl, evaluatorName));
    let releaseHolder = (): void => undefined;
    const holderRelease = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let reportHolderLocked = (): void => undefined;
    const holderLocked = new Promise<void>((resolve) => {
      reportHolderLocked = resolve;
    });
    let holderTransaction: Promise<unknown> | undefined;
    let evaluation: Promise<unknown> | undefined;

    try {
      holderTransaction = holder.begin(async (tx) => {
        await tx.unsafe("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [seed.organizationId]);
        reportHolderLocked();
        await holderRelease;
        // The rebind commits while the evaluator is blocked on the org lock,
        // after it already loaded the old ALT_REPO binding.
        await tx.unsafe(
          `UPDATE organization_settings
              SET value = jsonb_build_object('provider', 'github', 'repo', $2::text, 'branch', 'main'),
                  version = version + 1,
                  updated_at = now()
            WHERE organization_id = $1 AND namespace = 'context_tree'`,
          [seed.organizationId, TREE_REPO],
        );
      });
      const holderFailure = holderTransaction.catch((error: unknown) => {
        throw error;
      });
      await Promise.race([holderLocked, holderFailure]);

      evaluation = evaluateContextTreeIoSessionEvents(evaluator, {
        organizationId: seed.organizationId,
        windowDays: 7,
      });
      await waitForPostgresLockWait(observer, [evaluatorName]);
      releaseHolder();
      await Promise.all([holderTransaction, evaluation]);

      // The batch re-read the binding under the org lock, saw TREE_REPO, and
      // discarded its stale `ref_repo_mismatch` insert.
      const staleSkips = await app.db
        .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
        .from(contextTreeIoSkippedEvents)
        .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
      expect(staleSkips).toEqual([]);

      // Still undecided: a fresh run against the current binding records IO.
      const retried = await evaluateContextTreeIoSessionEvents(app.db, {
        organizationId: seed.organizationId,
        windowDays: 7,
      });
      expect(retried).toMatchObject({ evaluatedEvents: 1, recordedEvents: 1, skippedEvents: 0 });
      const ioRows = await app.db
        .select({ id: contextTreeIoEvents.sourceSessionEventId })
        .from(contextTreeIoEvents)
        .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
      expect(ioRows).toHaveLength(1);
    } finally {
      releaseHolder();
      await Promise.allSettled(
        [holderTransaction, evaluation].filter((operation): operation is Promise<unknown> => operation !== undefined),
      );
      await Promise.allSettled([holder.end(), observer.end(), evaluator.end()]);
    }
  });

  it("drops a live skip decided against a binding that changed before the insert committed", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    // The event's ref points at TREE_REPO. Bind ALT_REPO first so the live
    // decision made under that (old) binding would be `ref_repo_mismatch`.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    const event = await appendRecordableRead(app, seed);

    const databaseUrl = process.env.DATABASE_URL ?? "";
    if (!databaseUrl) throw new Error("DATABASE_URL is required for the live binding race test");
    const suffix = crypto.randomUUID().slice(0, 8);
    const recorderName = `ct_live_${suffix}`;
    const holder = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    const observer = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    const recorder = connectDatabase(databaseUrlWithApplicationName(databaseUrl, recorderName));
    let releaseHolder = (): void => undefined;
    const holderRelease = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let reportHolderLocked = (): void => undefined;
    const holderLocked = new Promise<void>((resolve) => {
      reportHolderLocked = resolve;
    });
    let holderTransaction: Promise<unknown> | undefined;
    let liveWrite: Promise<void> | undefined;

    try {
      holderTransaction = holder.begin(async (tx) => {
        await tx.unsafe("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [seed.organizationId]);
        reportHolderLocked();
        await holderRelease;
        // The rebind commits while the live write is blocked on the org lock,
        // after it already decided the event against the old ALT_REPO binding.
        await tx.unsafe(
          `UPDATE organization_settings
              SET value = jsonb_build_object('provider', 'github', 'repo', $2::text, 'branch', 'main'),
                  version = version + 1,
                  updated_at = now()
            WHERE organization_id = $1 AND namespace = 'context_tree'`,
          [seed.organizationId, TREE_REPO],
        );
      });
      const holderFailure = holderTransaction.catch((error: unknown) => {
        throw error;
      });
      await Promise.race([holderLocked, holderFailure]);

      liveWrite = recordFromSessionEvent(recorder, {
        organizationId: seed.organizationId,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        runtimeProvider: "claude-code",
        // A caller-preloaded stale binding: the write decides `ref_repo_mismatch`
        // outside the lock, then must be discarded when the locked re-read sees
        // the committed TREE_REPO binding.
        contextTreeBinding: { repo: ALT_TREE_REPO, branch: "main" },
        sessionEvent: event,
      });
      await Promise.race([
        liveWrite.then(() => "completed" as const),
        waitForPostgresLockWait(observer, [recorderName]).then(() => "waiting" as const),
      ]);
      releaseHolder();
      await Promise.all([holderTransaction, liveWrite]);

      // The live path re-read the binding under the org lock, saw TREE_REPO,
      // and discarded its stale `ref_repo_mismatch` skip.
      const staleSkips = await app.db
        .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
        .from(contextTreeIoSkippedEvents)
        .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
      expect(staleSkips).toEqual([]);

      // Still undecided: the next evaluation records IO against the new binding.
      const retried = await evaluateContextTreeIoSessionEvents(app.db, {
        organizationId: seed.organizationId,
        windowDays: 7,
      });
      expect(retried).toMatchObject({ evaluatedEvents: 1, recordedEvents: 1, skippedEvents: 0 });
      const ioRows = await app.db
        .select({ id: contextTreeIoEvents.sourceSessionEventId })
        .from(contextTreeIoEvents)
        .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
      expect(ioRows).toHaveLength(1);
    } finally {
      releaseHolder();
      await Promise.allSettled(
        [holderTransaction, liveWrite].filter((operation): operation is Promise<unknown> => operation !== undefined),
      );
      await Promise.allSettled([holder.end(), observer.end(), recorder.end()]);
    }
  });

  it("reads the organization binding exactly once for a production-shaped live candidate", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendRecordableRead(app, seed);
    const bindingSpy = vi.spyOn(contextTreeSettings, "getOrgContextTreeBinding");
    const transactionSpy = vi.spyOn(app.db, "transaction");
    try {
      bindingSpy.mockClear();
      transactionSpy.mockClear();

      // Production live path (session-frames.ts) passes no `contextTreeBinding`.
      await recordFromSessionEvent(app.db, {
        organizationId: seed.organizationId,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        runtimeProvider: "claude-code",
        sessionEvent: event,
      });

      expect(bindingSpy).toHaveBeenCalledTimes(1);
      expect(transactionSpy).toHaveBeenCalledTimes(1);
      const ioRows = await app.db
        .select({ id: contextTreeIoEvents.sourceSessionEventId })
        .from(contextTreeIoEvents)
        .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
      expect(ioRows).toHaveLength(1);

      // Non-candidates return before taking the lock or reading settings.
      bindingSpy.mockClear();
      transactionSpy.mockClear();
      await recordFromSessionEvent(app.db, {
        organizationId: seed.organizationId,
        agentId: seed.agent.uuid,
        chatId: seed.chatId,
        runtimeProvider: "claude-code",
        sessionEvent: {
          id: `ev-chat-${crypto.randomUUID()}`,
          kind: "assistant_text",
          payload: { text: "not IO" },
          createdAt: new Date().toISOString(),
        },
      });
      expect(bindingSpy).not.toHaveBeenCalled();
      expect(transactionSpy).not.toHaveBeenCalled();
    } finally {
      bindingSpy.mockRestore();
      transactionSpy.mockRestore();
    }
  });

  it("re-judges and consumes retained skip sources when initialization binds the tree", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${crypto.randomUUID()}`;
    await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
    await seedSuspendedSession(app, seed.agent.uuid, chatId, "evicted");
    const event = await appendEvent(app.db, seed.agent.uuid, chatId, {
      kind: "tool_call",
      payload: {
        toolUseId: `tu-init-${crypto.randomUUID()}`,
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
      },
    });

    await evaluateContextTreeIoSessionEvents(app.db, { organizationId: seed.organizationId, windowDays: 7 });
    const before = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(before).toEqual([{ reason: "no_org_context_tree_binding" }]);

    await contextTreeSettings.putInitializedOrgContextTreeBinding(
      app.db,
      seed.organizationId,
      { repo: TREE_REPO, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: seed.userId },
    );

    const cleared = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(cleared).toEqual([]);

    const ioRows = await app.db
      .select({ source: contextTreeIoEvents.source })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toEqual([{ source: "claude_read_tool" }]);
    const remaining = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(remaining).toEqual([]);

    const rejudged = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(rejudged).toMatchObject({ evaluatedEvents: 0, recordedEvents: 0, skippedEvents: 0 });
  });

  it("re-judges retained skips to no_org_context_tree_binding when deleteOrgSetting removes the binding", async () => {
    const app = getApp();
    const seed = await seedContextTreeChat();
    const event = await appendRecordableRead(app, seed);

    // The event's ref points at TREE_REPO while this org is bound to
    // ALT_TREE_REPO, so the first evaluation decides it as a repo mismatch.
    await putOrgSetting(
      app.db,
      seed.organizationId,
      "context_tree",
      { repo: ALT_TREE_REPO, branch: "main" },
      { updatedBy: seed.userId },
    );
    await evaluateContextTreeIoSessionEvents(app.db, { organizationId: seed.organizationId, windowDays: 7 });
    const before = await app.db
      .select({ reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.sourceSessionEventId, event.id));
    expect(before).toEqual([{ reason: "ref_repo_mismatch" }]);

    await deleteOrgSetting(app.db, seed.organizationId, "context_tree");

    // Re-judged inside the settings transaction: without a binding the source
    // stays retained (hidden) with a `no_org_context_tree_binding` skip row
    // for a later initialization.
    const afterDelete = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId, reason: contextTreeIoSkippedEvents.reason })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.organizationId, seed.organizationId));
    expect(afterDelete).toEqual([{ id: event.id, reason: "no_org_context_tree_binding" }]);
    const retained = await app.db
      .select({ id: sessionEvents.id })
      .from(sessionEvents)
      .where(eq(sessionEvents.id, event.id));
    expect(retained).toEqual([{ id: event.id }]);

    const rejudged = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(rejudged).toMatchObject({ evaluatedEvents: 0, recordedEvents: 0, skippedEvents: 0 });
  });
});
