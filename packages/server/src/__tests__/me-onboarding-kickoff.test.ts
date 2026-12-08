import crypto from "node:crypto";
import {
  FIRST_CHAT_ORIENTATION_CHAT_STATES,
  FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY,
  readFirstChatOrientationChatState,
} from "@first-tree/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agents } from "../db/schema/agents.js";
import { chats } from "../db/schema/chats.js";
import { clients } from "../db/schema/clients.js";
import { inboxEntries } from "../db/schema/inbox-entries.js";
import { members } from "../db/schema/members.js";
import { messages } from "../db/schema/messages.js";
import { createAgent } from "../services/agents/identity.js";
import { addParticipant, removeParticipant } from "../services/chat/conversation.js";
import { pollInbox } from "../services/chat/inbox.js";
import { sendMessage } from "../services/chat/message.js";
import { createTestAdmin, useTestApp } from "./helpers.js";

/**
 * Create a non-human agent in the admin's own org (managed by the admin) so it
 * is a valid kickoff target — same `managerId` as the admin's human agent, so
 * the chat-create owner-exclusive gate passes.
 */
async function createOrgAgent(
  app: ReturnType<ReturnType<typeof useTestApp>>,
  admin: Awaited<ReturnType<typeof createTestAdmin>>,
) {
  const clientId = `cli-${crypto.randomUUID().slice(0, 8)}`;
  await app.db.insert(clients).values({
    id: clientId,
    userId: admin.userId,
    organizationId: admin.organizationId,
    status: "connected",
  });
  return createAgent(app.db, {
    name: `bootstrap-${crypto.randomUUID().slice(0, 8)}`,
    type: "agent",
    displayName: "Bootstrap Agent",
    managerId: admin.memberId,
    clientId,
  });
}

const KICKOFF_URL = "/api/v1/me/onboarding/kickoff";

describe("POST /me/onboarding/kickoff", () => {
  const getApp = useTestApp({ growthLandingPagesEnabled: true });

  it("creates the chat, sends the bootstrap, and stamps completion", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Reflect these repos.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();
    expect(chatId).toBeTruthy();

    // Chat carries the onboarding-scoped kickoff key.
    const [chat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(chat?.onboardingKickoffKey).toBe(`${admin.humanAgentUuid}:${agent.uuid}:onboarding`);
    expect(chat?.topic).toBe("Get started with First Tree");
    expect(readFirstChatOrientationChatState(chat?.metadata)).toBe(FIRST_CHAT_ORIENTATION_CHAT_STATES.PENDING);

    // Bootstrap message landed.
    const msgs = await app.db.select().from(messages).where(eq(messages.chatId, chatId));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.content).toBe("Reflect these repos.");
    expect(msgs[0]?.metadata).toMatchObject({ firstChatOrientation: { version: 1 } });

    // Completion stamped, with the suppressor + reason (coupled invariant).
    const [member] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    expect(member?.onboardingCompletedAt).not.toBeNull();
    expect(member?.onboardingSuppressedAt).not.toBeNull();
    expect(member?.onboardingSuppressedReason).toBe("completed");
  });

  it("keeps an Orientation bootstrap replayable until the user's next visible turn", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "First Tree is getting Bootstrap Agent up to speed on acme/web.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();

    const [chat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(chat?.onboardingKickoffKey).toBe(`${admin.humanAgentUuid}:${agent.uuid}:onboarding`);
    expect(chat?.topic).toBe("Get started with First Tree");

    const [msg] = await app.db.select().from(messages).where(eq(messages.chatId, chatId)).limit(1);
    expect(msg?.senderId).toBe(admin.humanAgentUuid);
    expect(msg?.source).toBe("api");
    expect(msg?.format).toBe("text");
    expect(msg?.content).toBe("First Tree is getting Bootstrap Agent up to speed on acme/web.");
    expect(msg?.metadata).toEqual({
      firstChatOrientation: { version: 1 },
      mentions: [agent.uuid],
    });

    const deliveries = await app.db
      .select()
      .from(inboxEntries)
      .where(eq(inboxEntries.messageId, msg?.id ?? ""));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.notify).toBe(false);

    // Orientation is the deferred activation instruction, so it must survive
    // beyond the generic 24-hour silent-context replay window.
    await app.db
      .update(inboxEntries)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(inboxEntries.messageId, msg?.id ?? ""));

    const continued = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "I'm ready. Please help me get started with First Tree.",
      metadata: { mentions: [agent.uuid] },
      source: "web",
    });
    const [continuedChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(continuedChat?.metadata)).toBe(
      FIRST_CHAT_ORIENTATION_CHAT_STATES.CONTINUED,
    );
    expect(continued.message.metadata).toMatchObject({
      [FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY]: { version: 1 },
    });
    const inbox = await pollInbox(app.db, agent.inboxId, 10);
    const wake = inbox.find((entry) => entry.messageId === continued.message.id);
    expect(wake?.message.content).toBe("I'm ready. Please help me get started with First Tree.");
    expect(wake?.message.precedingMessages).toEqual([
      expect.objectContaining({
        id: msg?.id,
        content: "First Tree is getting Bootstrap Agent up to speed on acme/web.",
      }),
    ]);
    expect(res.json<{ chatId: string }>().chatId).toBe(chatId);
  });

  it("does not let another participant consume a pending Orientation handoff", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const targetAgent = await createOrgAgent(app, admin);
    const otherAgent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: targetAgent.uuid,
        bootstrap: "First Tree is getting the onboarding agent up to speed.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();
    await addParticipant(app.db, chatId, admin.humanAgentUuid, { agentId: otherAgent.uuid });

    const unrelated = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: `@${otherAgent.name} please handle this separate question.`,
      metadata: { mentions: [otherAgent.uuid] },
      source: "web",
    });
    const [pendingChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(pendingChat?.metadata)).toBe(FIRST_CHAT_ORIENTATION_CHAT_STATES.PENDING);
    expect(unrelated.message.metadata).not.toHaveProperty(FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY);
    const otherWake = (await pollInbox(app.db, otherAgent.inboxId, 10)).find(
      (entry) => entry.messageId === unrelated.message.id,
    );
    expect(otherWake?.message.precedingMessages).toEqual([]);
    expect(await pollInbox(app.db, targetAgent.inboxId, 10)).toEqual([]);

    const continuation = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "I'm ready. Please help me get started with First Tree.",
      metadata: { mentions: [targetAgent.uuid] },
      source: "web",
    });
    expect(continuation.message.metadata).toMatchObject({
      [FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY]: {
        version: 1,
        targetAgentId: targetAgent.uuid,
      },
    });
    const targetWake = (await pollInbox(app.db, targetAgent.inboxId, 10)).find(
      (entry) => entry.messageId === continuation.message.id,
    );
    expect(targetWake?.message.precedingMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: "First Tree is getting the onboarding agent up to speed." }),
      ]),
    );
  });

  it("keeps ordinary messages working after the original Orientation target is removed", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const targetAgent = await createOrgAgent(app, admin);
    const otherAgent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: targetAgent.uuid,
        bootstrap: "First Tree is getting the onboarding agent up to speed.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();
    await addParticipant(app.db, chatId, admin.humanAgentUuid, { agentId: otherAgent.uuid });
    await removeParticipant(app.db, chatId, admin.humanAgentUuid, targetAgent.uuid);

    const unrelated = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: `@${otherAgent.name} please handle this separate question.`,
      metadata: { mentions: [otherAgent.uuid] },
      source: "web",
    });
    const [pendingChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(pendingChat?.metadata)).toBe(FIRST_CHAT_ORIENTATION_CHAT_STATES.PENDING);
    expect(unrelated.message.metadata).not.toHaveProperty(FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY);
    const otherWake = (await pollInbox(app.db, otherAgent.inboxId, 10)).find(
      (entry) => entry.messageId === unrelated.message.id,
    );
    expect(otherWake?.message.precedingMessages).toEqual([]);

    await expect(
      sendMessage(app.db, chatId, admin.humanAgentUuid, {
        format: "text",
        content: "Please continue the onboarding handoff.",
        metadata: { mentions: [targetAgent.uuid] },
        source: "web",
      }),
    ).rejects.toThrow("Sending a message requires an explicit recipient.");
  });

  it("replays a pending Orientation bootstrap only to its original target on a multi-recipient continuation", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const targetAgent = await createOrgAgent(app, admin);
    const otherAgent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: targetAgent.uuid,
        bootstrap: "First Tree is getting the onboarding agent up to speed.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();
    await addParticipant(app.db, chatId, admin.humanAgentUuid, { agentId: otherAgent.uuid });

    const continuation = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "Let's start and keep the other agent informed.",
      metadata: { mentions: [targetAgent.uuid, otherAgent.uuid] },
      source: "web",
    });
    const [continuedChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(continuedChat?.metadata)).toBe(
      FIRST_CHAT_ORIENTATION_CHAT_STATES.CONTINUED,
    );
    expect(continuation.message.metadata).toMatchObject({
      [FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY]: {
        version: 1,
        targetAgentId: targetAgent.uuid,
      },
    });

    const targetWake = (await pollInbox(app.db, targetAgent.inboxId, 10)).find(
      (entry) => entry.messageId === continuation.message.id,
    );
    expect(targetWake?.message.precedingMessages).toEqual([
      expect.objectContaining({ content: "First Tree is getting the onboarding agent up to speed." }),
    ]);
    const otherWake = (await pollInbox(app.db, otherAgent.inboxId, 10)).find(
      (entry) => entry.messageId === continuation.message.id,
    );
    expect(otherWake?.message.precedingMessages).toEqual([]);
  });

  it("does not replay a completed Orientation bootstrap to a later participant outside the normal window", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const laterAgent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "First Tree is getting Bootstrap Agent up to speed on acme/web.",
        topic: "Get started with First Tree",
        orientation: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();

    await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "I'm ready. Please help me get started with First Tree.",
      metadata: { mentions: [agent.uuid] },
      source: "web",
    });
    await addParticipant(app.db, chatId, admin.humanAgentUuid, { agentId: laterAgent.uuid });

    const stale = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await app.db
      .update(inboxEntries)
      .set({ createdAt: stale })
      .where(and(eq(inboxEntries.inboxId, laterAgent.inboxId), eq(inboxEntries.chatId, chatId)));

    const trigger = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: `@${laterAgent.name} please review the current task.`,
      metadata: { mentions: [laterAgent.uuid] },
      source: "web",
    });
    const delivery = (await pollInbox(app.db, laterAgent.inboxId, 10)).find(
      (entry) => entry.messageId === trigger.message.id,
    );
    expect(delivery?.message.precedingMessages).toEqual([]);
  });

  it("preserves the immediate wake contract for clients that do not opt into Orientation", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Please help me get started with First Tree.",
      },
    });
    expect(res.statusCode).toBe(200);

    const { chatId } = res.json<{ chatId: string }>();
    const [msg] = await app.db.select().from(messages).where(eq(messages.chatId, chatId)).limit(1);
    expect(msg?.metadata).not.toHaveProperty("firstChatOrientation");
    const [delivery] = await app.db
      .select()
      .from(inboxEntries)
      .where(eq(inboxEntries.messageId, msg?.id ?? ""))
      .limit(1);
    expect(delivery?.notify).toBe(true);
  });

  it("does not add the Orientation marker to a campaign action with a task already chosen", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Fix the selected production-scan findings.",
        campaignAction: { campaign: "production-scan", repoSlug: "acme/app" },
      },
    });
    expect(res.statusCode).toBe(200);

    const { chatId } = res.json<{ chatId: string }>();
    const [msg] = await app.db.select().from(messages).where(eq(messages.chatId, chatId)).limit(1);
    expect(msg?.metadata).not.toHaveProperty("firstChatOrientation");
  });

  it("can defer completion for multi-chat onboarding until the caller finishes all required chats", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const base = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      complete: false,
    };

    const work = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { ...base, bootstrap: "Start with useful work.", topic: "Get started with First Tree" },
    });
    expect(work.statusCode).toBe(200);

    const [afterWork] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    expect(afterWork?.onboardingCompletedAt).toBeNull();
    expect(afterWork?.onboardingSuppressedAt).toBeNull();
    expect(afterWork?.onboardingSuppressedReason).toBeNull();

    const complete = await app.inject({
      method: "POST",
      url: "/api/v1/me/onboarding-completed",
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { organizationId: admin.organizationId },
    });
    expect(complete.statusCode).toBe(200);

    const [member] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    expect(member?.onboardingCompletedAt).not.toBeNull();
    expect(member?.onboardingSuppressedAt).not.toBeNull();
    expect(member?.onboardingSuppressedReason).toBe("completed");
  });

  it("team-agent start (stamp=invitee_skip) suppresses auto-open without stamping completion", async () => {
    const app = getApp();
    // The agent's manager: an ordinary teammate whose org-visible agent the
    // joining member starts with.
    const owner = await createTestAdmin(app, { username: `owner-${crypto.randomUUID().slice(0, 8)}` });
    const agent = await createOrgAgent(app, owner);
    await app.db.update(agents).set({ visibility: "organization" }).where(eq(agents.uuid, agent.uuid));

    // The joining member: same org (createTestAdmin shares the default org),
    // no personal agent, not the target agent's manager.
    const joiner = await createTestAdmin(app, { username: `joiner-${crypto.randomUUID().slice(0, 8)}` });
    await app.db.update(members).set({ role: "member" }).where(eq(members.id, joiner.memberId));

    const payload = {
      organizationId: joiner.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Bootstrap Agent, hi — I just joined the team.",
      topic: "Get settled on First Tree",
      stamp: "invitee_skip",
    };
    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${joiner.accessToken}` },
      payload,
    });
    expect(res.statusCode).toBe(200);
    const { chatId } = res.json<{ chatId: string }>();

    // The chat is keyed per (joining human, team agent) like any onboarding kickoff.
    const [chat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(chat?.onboardingKickoffKey).toBe(`${joiner.humanAgentUuid}:${agent.uuid}:onboarding`);

    // Suppressor stamped with the invitee_skip reason; completion is not
    // stamped, so personal-agent setup stays resumable.
    const [joinerMember] = await app.db.select().from(members).where(eq(members.id, joiner.memberId)).limit(1);
    expect(joinerMember?.onboardingSuppressedAt).not.toBeNull();
    expect(joinerMember?.onboardingSuppressedReason).toBe("invitee_skip");
    expect(joinerMember?.onboardingCompletedAt).toBeNull();

    // The agent owner's own onboarding state is untouched.
    const [ownerMember] = await app.db.select().from(members).where(eq(members.id, owner.memberId)).limit(1);
    expect(ownerMember?.onboardingSuppressedAt).toBeNull();
    expect(ownerMember?.onboardingCompletedAt).toBeNull();

    // Retry converges: same chat, no duplicate bootstrap, stamps unchanged.
    const retry = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${joiner.accessToken}` },
      payload,
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json<{ chatId: string }>().chatId).toBe(chatId);
    const msgs = await app.db.select().from(messages).where(eq(messages.chatId, chatId));
    expect(msgs).toHaveLength(1);
    const [afterRetry] = await app.db.select().from(members).where(eq(members.id, joiner.memberId)).limit(1);
    expect(afterRetry?.onboardingSuppressedAt?.getTime()).toBe(joinerMember?.onboardingSuppressedAt?.getTime());
    expect(afterRetry?.onboardingCompletedAt).toBeNull();
  });

  it("invitee_skip never overwrites an existing suppressor or downgrades a completed membership", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    // Membership already terminally completed (completion writes both stamps).
    const completedAt = new Date("2026-01-01T00:00:00Z");
    await app.db
      .update(members)
      .set({
        onboardingCompletedAt: completedAt,
        onboardingSuppressedAt: completedAt,
        onboardingSuppressedReason: "completed",
      })
      .where(eq(members.id, admin.memberId));

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Start another chat after completion.",
        topic: "Get settled on First Tree",
        stamp: "invitee_skip",
      },
    });
    expect(res.statusCode).toBe(200);

    const [member] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    expect(member?.onboardingSuppressedReason).toBe("completed");
    expect(member?.onboardingSuppressedAt?.getTime()).toBe(completedAt.getTime());
    expect(member?.onboardingCompletedAt?.getTime()).toBe(completedAt.getTime());
  });

  it("is idempotent — a second call reuses the chat, sends no duplicate, keeps the stamp", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const payload = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Hello team.",
      topic: "Get started with First Tree",
      orientation: 1,
    };

    const first = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload,
    });
    const firstChatId = first.json<{ chatId: string }>().chatId;
    await app.db.update(chats).set({ topic: "Custom kickoff title" }).where(eq(chats.id, firstChatId));
    const [firstMember] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    const firstStamp = firstMember?.onboardingCompletedAt;

    // Advance the clock so a re-stamp would be detectable.
    await new Promise((r) => setTimeout(r, 10));

    const second = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json<{ chatId: string }>().chatId).toBe(firstChatId);

    // Exactly one kickoff chat for this onboarding pair.
    const kickoffChats = await app.db
      .select()
      .from(chats)
      .where(eq(chats.onboardingKickoffKey, `${admin.humanAgentUuid}:${agent.uuid}:onboarding`));
    expect(kickoffChats).toHaveLength(1);
    expect(kickoffChats[0]?.topic).toBe("Custom kickoff title");

    // No duplicate bootstrap.
    const msgs = await app.db.select().from(messages).where(eq(messages.chatId, firstChatId));
    expect(msgs).toHaveLength(1);

    // Original completion stamp preserved (not reset).
    const [secondMember] = await app.db.select().from(members).where(eq(members.id, admin.memberId)).limit(1);
    expect(secondMember?.onboardingCompletedAt?.getTime()).toBe(firstStamp?.getTime());
  });

  it("reconciles an Orientation chat when a legacy client retries without the capability", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const basePayload = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Please help me get started with First Tree.",
      topic: "Get started with First Tree",
    };

    const first = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { ...basePayload, orientation: 1 },
    });
    const chatId = first.json<{ chatId: string }>().chatId;

    const legacyRetry = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: basePayload,
    });
    expect(legacyRetry.statusCode).toBe(200);
    expect(legacyRetry.json<{ chatId: string }>().chatId).toBe(chatId);

    const chatMessages = await app.db.select().from(messages).where(eq(messages.chatId, chatId));
    expect(chatMessages).toHaveLength(1);
    expect(chatMessages[0]?.metadata).toHaveProperty("firstChatOrientation", { version: 1 });

    const [reconciledChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(reconciledChat?.metadata)).toBe(
      FIRST_CHAT_ORIENTATION_CHAT_STATES.LEGACY_STARTED,
    );

    const [delivery] = await app.db
      .select()
      .from(inboxEntries)
      .where(eq(inboxEntries.messageId, chatMessages[0]?.id ?? ""))
      .limit(1);
    expect(delivery?.notify).toBe(true);
    const inbox = await pollInbox(app.db, agent.inboxId, 10);
    expect(inbox).toContainEqual(expect.objectContaining({ messageId: chatMessages[0]?.id }));

    const continued = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "Please inspect /projects/acme.",
      metadata: { mentions: [agent.uuid] },
      source: "web",
    });
    const nextInbox = await pollInbox(app.db, agent.inboxId, 10);
    expect(nextInbox).toContainEqual(
      expect.objectContaining({
        messageId: continued.message.id,
        message: expect.objectContaining({ content: "Please inspect /projects/acme." }),
      }),
    );
  });

  it("does not promote the Orientation bootstrap after a visible continuation owns the wake", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const basePayload = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Please help me get started with First Tree.",
      topic: "Get started with First Tree",
    };

    const first = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { ...basePayload, orientation: 1 },
    });
    const chatId = first.json<{ chatId: string }>().chatId;
    const [bootstrap] = await app.db.select().from(messages).where(eq(messages.chatId, chatId)).limit(1);

    const continued = await sendMessage(app.db, chatId, admin.humanAgentUuid, {
      format: "text",
      content: "I'm ready. Please help me get started with First Tree.",
      metadata: { mentions: [agent.uuid] },
      source: "web",
    });

    const legacyRetry = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: basePayload,
    });
    expect(legacyRetry.statusCode).toBe(200);
    expect(legacyRetry.json<{ chatId: string }>().chatId).toBe(chatId);

    const deliveries = await app.db.select().from(inboxEntries).where(eq(inboxEntries.chatId, chatId));
    expect(deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: bootstrap?.id, notify: false }),
        expect.objectContaining({ messageId: continued.message.id, notify: true }),
      ]),
    );
    expect(deliveries.filter((delivery) => delivery.notify)).toHaveLength(1);

    const [storedBootstrap] = await app.db
      .select()
      .from(messages)
      .where(eq(messages.id, bootstrap?.id ?? ""))
      .limit(1);
    expect(storedBootstrap?.metadata).toHaveProperty("firstChatOrientation", { version: 1 });
  });

  it("serializes a concurrent legacy retry ahead of the first visible continuation", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const basePayload = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Please help me get started with First Tree.",
      topic: "Get started with First Tree",
    };

    const first = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { ...basePayload, orientation: 1 },
    });
    const chatId = first.json<{ chatId: string }>().chatId;
    const [bootstrap] = await app.db.select().from(messages).where(eq(messages.chatId, chatId)).limit(1);

    let releaseContinuation: (() => void) | undefined;
    const continuationReleased = new Promise<void>((resolve) => {
      releaseContinuation = resolve;
    });
    let signalContinuationReady: (() => void) | undefined;
    const continuationReady = new Promise<void>((resolve) => {
      signalContinuationReady = resolve;
    });
    const continuedPromise = sendMessage(
      app.db,
      chatId,
      admin.humanAgentUuid,
      {
        format: "text",
        content: "Please inspect /projects/acme.",
        metadata: { mentions: [agent.uuid] },
        source: "web",
      },
      {
        beforeFirstChatOrientationLockForTest: async () => {
          signalContinuationReady?.();
          await continuationReleased;
        },
      },
    );
    await continuationReady;

    const legacyRetry = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: basePayload,
    });
    expect(legacyRetry.statusCode).toBe(200);
    releaseContinuation?.();
    const continued = await continuedPromise;

    const deliveries = await app.db.select().from(inboxEntries).where(eq(inboxEntries.chatId, chatId));
    expect(deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: bootstrap?.id, notify: false }),
        expect.objectContaining({ messageId: continued.message.id, notify: true }),
      ]),
    );
    expect(deliveries.filter((delivery) => delivery.notify)).toHaveLength(1);

    const inbox = await pollInbox(app.db, agent.inboxId, 10);
    const wake = inbox.find((entry) => entry.messageId === continued.message.id);
    expect(wake?.message.content).toBe("Please inspect /projects/acme.");
    expect(wake?.message.precedingMessages).toEqual([
      expect.objectContaining({ id: bootstrap?.id, content: "Please help me get started with First Tree." }),
    ]);

    const [continuedChat] = await app.db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
    expect(readFirstChatOrientationChatState(continuedChat?.metadata)).toBe(
      FIRST_CHAT_ORIENTATION_CHAT_STATES.CONTINUED,
    );
    expect(bootstrap?.metadata).toHaveProperty("firstChatOrientation", { version: 1 });
  });

  it("concurrent kickoffs converge on a single chat with a single bootstrap", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const payload = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      bootstrap: "Race.",
      topic: "Get started with First Tree",
      orientation: 1,
    };
    const inject = () =>
      app.inject({
        method: "POST",
        url: KICKOFF_URL,
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload,
      });

    const [a, b] = await Promise.all([inject(), inject()]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    const chatId = a.json<{ chatId: string }>().chatId;
    expect(b.json<{ chatId: string }>().chatId).toBe(chatId);

    const kickoffChats = await app.db
      .select()
      .from(chats)
      .where(and(eq(chats.onboardingKickoffKey, `${admin.humanAgentUuid}:${agent.uuid}:onboarding`)));
    expect(kickoffChats).toHaveLength(1);

    // The row-lock guard means exactly one bootstrap, even racing.
    const msgs = await app.db.select().from(messages).where(eq(messages.chatId, chatId));
    expect(msgs).toHaveLength(1);
  });

  it("no longer serves the retired Context Tree setup chat or its status probe", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const setupChat = await app.inject({
      method: "POST",
      url: `/api/v1/orgs/${admin.organizationId}/context-tree/setup-chat`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { agentUuid: agent.uuid },
    });
    expect(setupChat.statusCode).toBe(404);

    const status = await app.inject({
      method: "GET",
      url: `/api/v1/me/onboarding/tree-setup-status?organizationId=${admin.organizationId}`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(status.statusCode).toBe(404);
  });

  it("rejects the obsolete campaign kickoff field", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Welcome - let's scan acme/api.",
        complete: false,
        campaign: "production-scan",
      },
    });

    expect(res.statusCode).toBe(400);
    const rows = await app.db
      .select()
      .from(chats)
      .where(eq(chats.onboardingKickoffKey, `${admin.humanAgentUuid}:${agent.uuid}:quickstart:production-scan`));
    expect(rows).toHaveLength(0);
  });

  it("rejects the obsolete kind field on the first-chat kickoff endpoint", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);

    const res = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {
        organizationId: admin.organizationId,
        agentUuid: agent.uuid,
        bootstrap: "Seed the legacy tree.",
        kind: "tree",
        complete: false,
      },
    });

    expect(res.statusCode).toBe(400);
    const rows = await app.db.select().from(chats).where(eq(chats.organizationId, admin.organizationId));
    expect(rows).toHaveLength(0);
  });

  it("uses the onboarding key for an ordinary kickoff", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const agent = await createOrgAgent(app, admin);
    const base = {
      organizationId: admin.organizationId,
      agentUuid: agent.uuid,
      complete: false,
    };

    const legacy = await app.inject({
      method: "POST",
      url: KICKOFF_URL,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { ...base, bootstrap: "Onboarding kickoff.", topic: "Get started with First Tree" },
    });
    expect(legacy.statusCode).toBe(200);
    const legacyChatId = legacy.json<{ chatId: string }>().chatId;

    const [legacyChat] = await app.db.select().from(chats).where(eq(chats.id, legacyChatId)).limit(1);
    expect(legacyChat?.onboardingKickoffKey).toBe(`${admin.humanAgentUuid}:${agent.uuid}:onboarding`);
  });

  it("does not register the retired tree-setup kickoff route", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/onboarding/tree-setup/kickoff",
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { agentUuid: "stale-agent", bootstrap: "stale bootstrap" },
    });

    expect(res.statusCode).toBe(404);
    expect(await app.db.select().from(chats).where(eq(chats.organizationId, admin.organizationId))).toHaveLength(0);
  });
});
