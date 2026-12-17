import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agents } from "../db/schema/agents.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoEvents } from "../db/schema/context-tree-io-events.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";

import { organizations } from "../db/schema/organizations.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { appendEvent } from "../services/chat/sessions/events.js";
import {
  buildContextTreeIoSummary,
  evaluateContextTreeIoSessionEvents,
  recordFromSessionEvent,
  summarizeContextTreeIoSkippedEvents,
} from "../services/context-tree/io.js";
import { putOrgSetting } from "../services/settings/organization.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";
const ALT_TREE_REPO = "https://github.com/acme/alternate-context.git";

const getApp = useTestApp();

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

  it("re-evaluates the organization's events after the binding changes", async () => {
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

    // A real rebind to the ref's repository clears the org's skip rows in the
    // same transaction, so the event is judged again and becomes real IO.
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

    const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
      organizationId: seed.organizationId,
      windowDays: 7,
    });
    expect(evaluated).toMatchObject({ evaluatedEvents: 1, recordedEvents: 1, skippedEvents: 0 });
    const ioRows = await app.db
      .select({ id: contextTreeIoEvents.sourceSessionEventId })
      .from(contextTreeIoEvents)
      .where(eq(contextTreeIoEvents.sourceSessionEventId, event.id));
    expect(ioRows).toHaveLength(1);
  });
});
