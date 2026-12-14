import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { chatMembership } from "../db/schema/chat-membership.js";
import { createAgent } from "../services/agents/identity.js";
import { recomputeWatchersForChats } from "../services/chat/membership/watcher.js";
import { createMeChat } from "../services/chat/workspace/me-chat.js";
import { createTestAdmin, createTestAgent, useTestApp } from "./helpers.js";

// PERF-056 (#1719): a member transfer can surface the same chat id several
// times (one entry per transferred agent speaking in that chat). The
// recompute fan-out must deduplicate the chat set — every chat is fenced and
// recomputed exactly once, and the resulting watcher rows are identical to a
// single-chat recompute.
describe("recomputeWatchersForChats", () => {
  const getApp = useTestApp();

  it("deduplicates repeated chat ids and preserves watcher semantics", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const first = await createAgent(app.db, {
      name: `mng-dedupe-a-${crypto.randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Mng Dedupe A",
      managerId: admin.memberId,
      organizationId: admin.organizationId,
      clientId: undefined,
    });
    const second = await createAgent(app.db, {
      name: `mng-dedupe-b-${crypto.randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Mng Dedupe B",
      managerId: admin.memberId,
      organizationId: admin.organizationId,
      clientId: undefined,
    });
    const peer = await createTestAgent(app, { name: `peer-dedupe-${crypto.randomUUID().slice(0, 6)}` });

    // Both managed agents speak in the SAME chat, so a per-agent fan-out
    // naturally produces the duplicated chat id the transfer loop used to
    // re-process; the second chat exercises the multi-chat path.
    const { chatId: sharedChatId } = await createMeChat(app.db, peer.agent.uuid, peer.organizationId, {
      participantIds: [first.uuid, second.uuid],
    });
    const { chatId: soloChatId } = await createMeChat(app.db, peer.agent.uuid, peer.organizationId, {
      participantIds: [first.uuid],
    });
    await app.db
      .delete(chatMembership)
      .where(
        and(
          inArray(chatMembership.chatId, [sharedChatId, soloChatId]),
          eq(chatMembership.agentId, admin.humanAgentUuid),
        ),
      );

    // Simulate the transfer fan-out: the shared chat id appears once per
    // speaking managed agent, duplicated inside a single call.
    await recomputeWatchersForChats(app.db, [sharedChatId, sharedChatId, soloChatId]);

    const rows = await app.db
      .select({ chatId: chatMembership.chatId, accessMode: chatMembership.accessMode })
      .from(chatMembership)
      .where(
        and(
          inArray(chatMembership.chatId, [sharedChatId, soloChatId]),
          eq(chatMembership.agentId, admin.humanAgentUuid),
        ),
      );
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.accessMode).toBe("watcher");

    // Idempotent: re-running the duplicated set leaves the projection
    // byte-identical (still exactly one watcher row per chat).
    await recomputeWatchersForChats(app.db, [sharedChatId, sharedChatId, soloChatId]);
    const rerunRows = await app.db
      .select({ chatId: chatMembership.chatId })
      .from(chatMembership)
      .where(
        and(
          inArray(chatMembership.chatId, [sharedChatId, soloChatId]),
          eq(chatMembership.agentId, admin.humanAgentUuid),
        ),
      );
    expect(rerunRows).toHaveLength(2);
  });
});
