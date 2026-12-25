import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { connectDatabase, type Database } from "../db/connection.js";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { agents } from "../db/schema/agents.js";
import { chats } from "../db/schema/chats.js";
import { contextTreeIoSkippedEvents } from "../db/schema/context-tree-io-skipped-events.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { ConflictError } from "../errors.js";
import * as sessionEventService from "../services/chat/sessions/events.js";
import { archiveAllSessionsForAgent } from "../services/chat/sessions/lifecycle.js";
import { putOrgSetting } from "../services/settings/organization.js";
import { lockOrganizationForSettingsMutation } from "../services/settings/store.js";
import { createTestAgent, useTestApp } from "./helpers.js";

const TREE_REPO = "https://github.com/acme/first-tree-context.git";

const getApp = useTestApp();

async function seedArchiveableAgent(app: ReturnType<typeof getApp>) {
  const seed = await createTestAgent(app);
  await putOrgSetting(
    app.db,
    seed.organizationId,
    "context_tree",
    { repo: TREE_REPO, branch: "main" },
    { updatedBy: seed.userId },
  );
  const chatId = `chat-${randomUUID()}`;
  await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
  await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state: "active" });
  return { ...seed, chatId };
}

async function seedPendingRead(app: ReturnType<typeof getApp>, agentId: string, chatId: string) {
  await app.db.insert(sessionEvents).values({
    id: `ev-read-${randomUUID()}`,
    agentId,
    chatId,
    seq: 1,
    kind: "tool_call",
    payload: {
      toolUseId: `tu-read-${randomUUID()}`,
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

/**
 * Pending shell-write candidates decide as `unsupported_shell_command` skips,
 * so the drain always finishes once every candidate has been looked at.
 */
async function seedPendingShellWrites(app: ReturnType<typeof getApp>, agentId: string, chatId: string, count: number) {
  await app.db.insert(sessionEvents).values(
    Array.from({ length: count }, (_, index) => ({
      id: `ev-drain-${randomUUID()}`,
      agentId,
      chatId,
      seq: index + 1,
      kind: "tool_call",
      payload: {
        toolUseId: `tu-drain-${index}`,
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

async function markCommittedRuntimeSwitch(app: ReturnType<typeof getApp>, agentId: string, claimId: string) {
  await app.db
    .update(agents)
    .set({
      metadata: {
        runtimeSwitch: {
          claimId,
          phase: "committed",
          claimedAt: new Date().toISOString(),
          oldRuntimeProvider: "claude-code",
          targetRuntimeProvider: "codex",
        },
      },
    })
    .where(eq(agents.uuid, agentId));
}

async function readAgentSessionEvents(app: ReturnType<typeof getApp>, agentId: string) {
  return app.db.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.agentId, agentId));
}

async function waitForLockWaiter(observer: Database, holderPid: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const rows = await observer.execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND ${holderPid} = ANY(pg_blocking_pids(pid))
    `);
    if ((rows[0]?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const snap = await observer.execute(sql`
    SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blockers, left(query, 90) AS query
    FROM pg_stat_activity WHERE datname = current_database()
  `);
  throw new Error(`archive never waited for the organization settings lock: ${JSON.stringify(snap)}`);
}

describe("runtime-switch session archive drains Context Tree IO outside its transaction", () => {
  it("drains every bounded slice on `db`, then deletes the agent's session events", async () => {
    const app = getApp();
    const seed = await seedArchiveableAgent(app);
    await seedPendingShellWrites(app, seed.agent.uuid, seed.chatId, 201);
    const claimId = `claim-${randomUUID()}`;
    await markCommittedRuntimeSwitch(app, seed.agent.uuid, claimId);

    const drainSpy = vi.spyOn(sessionEventService, "drainPendingContextTreeIo");
    try {
      await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, {
        runtimeSwitchClaimId: claimId,
      });

      // The drain ran on the root connection, not on a transaction handle.
      expect(drainSpy).toHaveBeenCalledTimes(1);
      expect(drainSpy.mock.calls[0]?.[0]).toBe(app.db);
      expect(drainSpy.mock.calls[0]?.[1]).toMatchObject({ agentId: seed.agent.uuid });
    } finally {
      drainSpy.mockRestore();
    }

    // One bounded slice (200) could not have drained 201, so a retained row
    // here means the drain stopped after a single round.
    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(0);
    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.agentId, seed.agent.uuid));
    expect(decided).toHaveLength(201);
  });

  it("keeps the rows, completes the archive and does not throw when the drain cannot finish", async () => {
    const app = getApp();
    const seed = await seedArchiveableAgent(app);
    await seedPendingShellWrites(app, seed.agent.uuid, seed.chatId, 401);

    // Budget 0 stops after the first bounded slice (200), leaving 201 decided
    // and 201 pending: the archive must still evict and must not throw.
    const result = await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, {
      drainBudgetMs: 0,
    });

    expect(result).toEqual({ chatIds: [seed.chatId], transitioned: 1 });
    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(401);
    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, seed.agent.uuid), eq(agentChatSessions.chatId, seed.chatId)));
    expect(session?.state).toBe("evicted");
  });

  it("keeps the rows when a binding-dependent skip blocks the drain", async () => {
    const app = getApp();
    const seed = await createTestAgent(app);
    const chatId = `chat-${randomUUID()}`;
    await app.db.insert(chats).values({ id: chatId, organizationId: seed.organizationId, type: "direct", topic: "io" });
    await app.db.insert(agentChatSessions).values({ agentId: seed.agent.uuid, chatId, state: "active" });
    await seedPendingRead(app, seed.agent.uuid, chatId);

    // No Context Tree binding: the event decides as a binding-dependent skip,
    // which no further evaluation can drain. The archive still completes and
    // keeps the source row for a later rebind to re-judge.
    const result = await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId);

    expect(result).toEqual({ chatIds: [chatId], transitioned: 1 });
    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(1);
    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, seed.agent.uuid), eq(agentChatSessions.chatId, chatId)));
    expect(session?.state).toBe("evicted");
  });

  it("deletes the retained rows once a later drain finishes the backlog", async () => {
    const app = getApp();
    const seed = await seedArchiveableAgent(app);
    await seedPendingShellWrites(app, seed.agent.uuid, seed.chatId, 401);

    await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, { drainBudgetMs: 0 });
    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(401);

    await archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId);

    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(0);
    const decided = await app.db
      .select({ id: contextTreeIoSkippedEvents.sourceSessionEventId })
      .from(contextTreeIoSkippedEvents)
      .where(eq(contextTreeIoSkippedEvents.agentId, seed.agent.uuid));
    expect(decided).toHaveLength(401);
  });

  it("drains before taking the runtime-switch agent lock", async () => {
    const app = getApp();
    const seed = await seedArchiveableAgent(app);
    await seedPendingShellWrites(app, seed.agent.uuid, seed.chatId, 1);
    const claimId = `claim-${randomUUID()}`;
    await markCommittedRuntimeSwitch(app, seed.agent.uuid, claimId);

    const holder = connectDatabase(process.env.DATABASE_URL ?? "");
    const observer = connectDatabase(process.env.DATABASE_URL ?? "");
    let holderPid: number | undefined;
    let holderReady: () => void = () => {};
    const holderLocked = new Promise<void>((resolve) => {
      holderReady = resolve;
    });
    let releaseHolder: () => void = () => {};
    const holderReleased = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    const holderTransaction = holder.transaction(async (tx) => {
      await lockOrganizationForSettingsMutation(tx as unknown as Database, seed.organizationId);
      const [pid] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      holderPid = pid?.pid;
      holderReady();
      await holderReleased;
    });
    const holderFailure = holderTransaction.catch((error: unknown) => {
      throw error;
    });
    let archive: Promise<{ chatIds: string[]; transitioned: number }> | undefined;
    try {
      await Promise.race([holderLocked, holderFailure]);
      archive = archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, {
        runtimeSwitchClaimId: claimId,
        drainBudgetMs: 60_000,
      });
      await waitForLockWaiter(observer, holderPid ?? 0);

      // While the drain waits for the org lock, the runtime-switch agent row
      // must still be free. A NOWAIT probe turns this into an ordering
      // assertion instead of a test that could pass on a hidden retry.
      const [probe] = await observer
        .select({ uuid: agents.uuid })
        .from(agents)
        .where(eq(agents.uuid, seed.agent.uuid))
        .for("update", { noWait: true });
      expect(probe?.uuid).toBe(seed.agent.uuid);
    } finally {
      releaseHolder();
      await Promise.race([holderTransaction, holderFailure]);
      if (archive) {
        const result = await archive;
        expect(result.transitioned).toBe(1);
      }
      await observer.end();
      await holder.end();
    }

    expect(await readAgentSessionEvents(app, seed.agent.uuid)).toHaveLength(0);
  });

  it("still refuses a runtime-switch claim that is no longer committed", async () => {
    const app = getApp();
    const seed = await seedArchiveableAgent(app);
    const claimId = `claim-${randomUUID()}`;
    await app.db
      .update(agents)
      .set({
        metadata: {
          runtimeSwitch: {
            claimId,
            phase: "claimed",
            claimedAt: new Date().toISOString(),
            oldRuntimeProvider: "claude-code",
          },
        },
      })
      .where(eq(agents.uuid, seed.agent.uuid));

    await expect(
      archiveAllSessionsForAgent(app.db, seed.agent.uuid, seed.organizationId, undefined, {
        runtimeSwitchClaimId: claimId,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    const [session] = await app.db
      .select({ state: agentChatSessions.state })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, seed.agent.uuid), eq(agentChatSessions.chatId, seed.chatId)));
    expect(session?.state).toBe("active");
  });
});
