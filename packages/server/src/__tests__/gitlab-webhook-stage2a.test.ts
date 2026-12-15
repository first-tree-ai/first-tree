import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { formatHttpSpanName } from "../app.js";
import { agents } from "../db/schema/agents.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { gitlabConnections } from "../db/schema/gitlab-connections.js";
import { gitlabEntityChatMappings } from "../db/schema/gitlab-entity-chat-mappings.js";
import { gitlabIdentityLinks } from "../db/schema/gitlab-identity-links.js";
import { members } from "../db/schema/members.js";
import { messages } from "../db/schema/messages.js";
import { organizationSettings } from "../db/schema/organization-settings.js";
import { processedEvents } from "../db/schema/processed-events.js";
import { createAgent } from "../services/agents/identity.js";
import {
  createGitlabConnection,
  deleteGitlabConnection,
  findActiveGitlabEndpoint,
  getGitlabConnectionSummary,
  hashGitlabUrlBearer,
  markGitlabInboundSeen,
  regenerateGitlabConnectionBearer,
  replaceGitlabConnection,
  withCurrentGitlabConnectionFence,
  withGitlabIngressFence,
} from "../services/scm/gitlab/connections.js";
import * as gitlabEntityFollowService from "../services/scm/gitlab/entity-follow.js";
import * as scmCardDelivery from "../services/scm/shared/card-delivery.js";
import { lockGitlabEntityAttention } from "../services/scm/shared/entity-attention-lock.js";
import { getTeamSetupCapabilities } from "../services/setup-capabilities.js";
import { createOrganization } from "../services/team/organization.js";
import { createTestAdmin, createTestAgent, useTestApp } from "./helpers.js";

const {
  declareGitlabEntityFollow: declareGitlabEntityFollowRaw,
  observeGitlabEntityAndResolveFollowers,
  removeGitlabEntityFollow,
} = gitlabEntityFollowService;

type App = ReturnType<ReturnType<typeof useTestApp>>;

function issuePayload(iid = 42, input: { projectId?: number; projectPath?: string } = {}) {
  const projectId = input.projectId ?? 501;
  const projectPath = input.projectPath ?? "Acme/API";
  return {
    event_name: "issue",
    object_kind: "issue",
    project: {
      id: projectId,
      path_with_namespace: projectPath,
      web_url: `https://gitlab.internal/${projectPath}`,
    },
    user: { username: "alice" },
    object_attributes: {
      iid,
      action: "open",
      title: "Webhook issue",
      description: "Please investigate",
      url: `https://gitlab.internal/${projectPath}/-/issues/${iid}`,
      state: "opened",
    },
  };
}

function mergeRequestPayload(
  iid = 52,
  input: {
    action?: "open" | "update" | "merge";
    state?: "opened" | "merged";
    projectId?: number;
    projectPath?: string;
    updatedAt?: string;
    oldrev?: string;
    changes?: Record<string, unknown>;
  } = {},
) {
  const projectId = input.projectId ?? 501;
  const projectPath = input.projectPath ?? "Acme/API";
  return {
    object_kind: "merge_request",
    project: {
      id: projectId,
      path_with_namespace: projectPath,
      web_url: `https://gitlab.internal/${projectPath}`,
    },
    user: { username: "alice" },
    reviewers: [],
    ...(input.changes ? { changes: input.changes } : {}),
    object_attributes: {
      iid,
      action: input.action ?? "open",
      title: "System Hook MR",
      description: "",
      url: `https://gitlab.internal/${projectPath}/-/merge_requests/${iid}`,
      state: input.state ?? "opened",
      updated_at: input.updatedAt ?? "2026-07-28T10:00:00.000Z",
      ...(input.oldrev ? { oldrev: input.oldrev } : {}),
    },
  };
}

function mergeRequestNotePayload(iid = 52) {
  return {
    event_name: "note",
    object_kind: "note",
    project: {
      id: 501,
      path_with_namespace: "Acme/API",
      web_url: "https://gitlab.internal/Acme/API",
    },
    user: { username: "alice" },
    object_attributes: {
      noteable_type: "MergeRequest",
      note: "System Hook note",
      action: "create",
    },
    merge_request: {
      iid,
      title: "System Hook MR",
      url: `https://gitlab.internal/Acme/API/-/merge_requests/${iid}`,
    },
  };
}

async function postWebhook(
  app: App,
  bearer: string,
  body: object,
  options: {
    event?: string;
    stableId?: string;
    webhookId?: string;
    webhookUuid?: string;
    remoteAddress?: string;
  } = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/v1/webhooks/gitlab/${bearer}`,
    headers: {
      "content-type": "application/json",
      "x-gitlab-event": options.event ?? "System Hook",
      ...(options.stableId ? { "idempotency-key": options.stableId } : {}),
      ...(options.webhookId ? { "webhook-id": options.webhookId } : {}),
      ...(options.webhookUuid ? { "x-gitlab-webhook-uuid": options.webhookUuid } : {}),
    },
    payload: JSON.stringify(body),
    ...(options.remoteAddress ? { remoteAddress: options.remoteAddress } : {}),
  });
}

describe("GitLab Stage 2A backend", () => {
  const getApp = useTestApp();

  async function seedSameOrgAgent(app: App, organizationId: string, memberId: string, name: string): Promise<string> {
    const agentId = randomUUID();
    await app.db.insert(agents).values({
      uuid: agentId,
      name,
      displayName: name,
      organizationId,
      type: "agent",
      inboxId: `inbox_${agentId}`,
      managerId: memberId,
      status: "active",
    });
    return agentId;
  }

  async function declareGitlabEntityFollow(
    db: Parameters<typeof declareGitlabEntityFollowRaw>[0],
    input: Parameters<typeof declareGitlabEntityFollowRaw>[1],
  ): ReturnType<typeof declareGitlabEntityFollowRaw> {
    await db
      .insert(chatMembership)
      .values([
        { chatId: input.chatId, agentId: input.humanAgentId, role: "owner", accessMode: "speaker" },
        { chatId: input.chatId, agentId: input.delegateAgentId, role: "member", accessMode: "speaker" },
      ])
      .onConflictDoNothing();
    return declareGitlabEntityFollowRaw(db, input);
  }

  async function connection(app: App, options: { isolatedOrg?: boolean } = {}) {
    let admin = await createTestAdmin(app, { username: `gitlab-${randomUUID().slice(0, 8)}` });
    if (options.isolatedOrg) {
      const organization = await createOrganization(app.db, {
        name: `gitlab-${randomUUID().slice(0, 8)}`,
        displayName: "Isolated GitLab team",
      });
      await app.db.transaction(async (tx) => {
        await tx.update(agents).set({ organizationId: organization.id }).where(eq(agents.uuid, admin.humanAgentUuid));
        await tx.update(members).set({ organizationId: organization.id }).where(eq(members.id, admin.memberId));
      });
      admin = { ...admin, organizationId: organization.id };
    }
    const created = await createGitlabConnection(app.db, {
      organizationId: admin.organizationId,
      memberId: admin.memberId,
      displayName: "Private GitLab",
      instanceOrigin: "https://gitlab.internal",
    });
    const followAgentId = await seedSameOrgAgent(
      app,
      admin.organizationId,
      admin.memberId,
      `gitlab-follow-${randomUUID().slice(0, 8)}`,
    );
    return { admin, followAgentId, ...created };
  }

  it("stores only one bearer hash per org and atomically replaces the binding", async () => {
    const app = getApp();
    const first = await connection(app);
    const [persisted] = await app.db
      .select()
      .from(gitlabConnections)
      .where(eq(gitlabConnections.id, first.connectionId));
    expect(JSON.stringify(persisted)).not.toContain(first.bearer);
    expect(JSON.stringify(await getGitlabConnectionSummary(app.db, first.connectionId))).not.toContain(first.bearer);

    const observed = await postWebhook(app, first.bearer, mergeRequestPayload(), {
      stableId: `before-regeneration-${randomUUID()}`,
    });
    expect(observed.statusCode).toBe(200);
    const duplicateProjectHook = await postWebhook(app, first.bearer, mergeRequestPayload(), {
      event: "Merge Request Hook",
    });
    expect(duplicateProjectHook.statusCode).toBe(200);
    expect(duplicateProjectHook.json()).toMatchObject({ outcome: "cross_hook_duplicate" });
    expect(await getGitlabConnectionSummary(app.db, first.connectionId)).toMatchObject({
      endpointSeen: true,
      stableDeliveryObserved: true,
      health: {
        lastValidInboundAt: expect.any(String),
        lastSystemHookInboundAt: expect.any(String),
        lastProjectHookInboundAt: expect.any(String),
        lastSystemHookMergeRequestInboundAt: expect.any(String),
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      },
    });

    const regenerated = await regenerateGitlabConnectionBearer(app.db, first.connectionId, first.admin.memberId);
    expect(await findActiveGitlabEndpoint(app.db, first.bearer)).toBeNull();
    expect(await findActiveGitlabEndpoint(app.db, regenerated.bearer)).not.toBeNull();
    expect(await getGitlabConnectionSummary(app.db, first.connectionId)).toMatchObject({
      endpointSeen: false,
      stableDeliveryObserved: false,
      health: {
        lastValidInboundAt: null,
        lastSystemHookInboundAt: null,
        lastProjectHookInboundAt: null,
        lastSystemHookMergeRequestInboundAt: null,
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      },
    });
    const test = await postWebhook(app, regenerated.bearer, { event_name: "test" });
    expect(test.statusCode).toBe(200);
    expect(await getGitlabConnectionSummary(app.db, first.connectionId)).toMatchObject({
      endpointSeen: true,
      stableDeliveryObserved: false,
      health: {
        lastValidInboundAt: expect.any(String),
        lastSystemHookInboundAt: expect.any(String),
        lastProjectHookInboundAt: null,
        lastSystemHookMergeRequestInboundAt: null,
        lastProcessingFailureAt: null,
      },
    });

    const followedChatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: followedChatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values({
      chatId: followedChatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId: followedChatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
    });
    const replaced = await replaceGitlabConnection(app.db, {
      expectedConnectionId: first.connectionId,
      organizationId: first.admin.organizationId,
      memberId: first.admin.memberId,
      displayName: "Replacement GitLab",
      instanceOrigin: "https://gitlab.replacement",
    });
    expect(replaced.connectionId).not.toBe(first.connectionId);
    expect(await findActiveGitlabEndpoint(app.db, regenerated.bearer)).toBeNull();
    await expect(getGitlabConnectionSummary(app.db, first.connectionId)).rejects.toThrow("not found");
    expect(
      await app.db
        .select()
        .from(gitlabEntityChatMappings)
        .where(eq(gitlabEntityChatMappings.connectionId, first.connectionId)),
    ).toHaveLength(0);
  });

  it("exposes a one-time secret to admins while member reads remain redacted and mutations stay admin-only", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app, { username: `gitlab-api-${randomUUID().slice(0, 8)}` });
    const create = await app.inject({
      method: "POST",
      url: `/api/v1/orgs/${admin.organizationId}/gitlab-connections`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { displayName: "Customer GitLab", instanceOrigin: "https://gitlab.customer" },
    });
    expect(create.statusCode).toBe(201);
    const created = create.json() as { connection: { id: string }; webhookUrl: string };
    expect(created.webhookUrl).toMatch(/\/api\/v1\/webhooks\/gitlab\/[A-Za-z0-9_-]{43}$/);

    const duplicate = await app.inject({
      method: "POST",
      url: `/api/v1/orgs/${admin.organizationId}/gitlab-connections`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { displayName: "Duplicate", instanceOrigin: "https://gitlab.duplicate" },
    });
    expect(duplicate.statusCode).toBe(409);

    const regenerated = await app.inject({
      method: "POST",
      url: `/api/v1/gitlab-connections/${created.connection.id}/regenerate`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(regenerated.statusCode).toBe(200);
    expect(regenerated.body).not.toContain(created.webhookUrl);

    const replacedResponse = await app.inject({
      method: "POST",
      url: `/api/v1/gitlab-connections/${created.connection.id}/replace`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { displayName: "Replacement", instanceOrigin: "https://gitlab.replacement" },
    });
    expect(replacedResponse.statusCode).toBe(200);
    const replaced = replacedResponse.json() as { connection: { id: string }; webhookUrl: string };
    expect(replaced.connection.id).not.toBe(created.connection.id);
    expect(replaced.webhookUrl).toMatch(/\/api\/v1\/webhooks\/gitlab\/[A-Za-z0-9_-]{43}$/);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/v1/gitlab-connections/${created.connection.id}`,
          headers: { authorization: `Bearer ${admin.accessToken}` },
        })
      ).statusCode,
    ).toBe(404);

    await app.db.update(members).set({ role: "member" }).where(eq(members.id, admin.memberId));
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/gitlab-connections/${replaced.connection.id}`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(read.statusCode).toBe(200);
    expect(read.body).not.toContain(created.webhookUrl);
    const regenerate = await app.inject({
      method: "POST",
      url: `/api/v1/gitlab-connections/${replaced.connection.id}/regenerate`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(regenerate.statusCode).toBe(404);
    await app.db.update(members).set({ role: "admin" }).where(eq(members.id, admin.memberId));
    const removed = await app.inject({
      method: "DELETE",
      url: `/api/v1/gitlab-connections/${replaced.connection.id}`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(removed.statusCode).toBe(204);
  });

  it("keeps connection reads isolated to the endpoint-derived organization", async () => {
    const app = getApp();
    const owner = await connection(app);
    const outsider = await createTestAdmin(app, { username: `gitlab-other-${randomUUID().slice(0, 8)}` });
    const otherOrg = await createOrganization(app.db, {
      name: `other-${randomUUID().slice(0, 8)}`,
      displayName: "Other team",
    });
    await app.db.transaction(async (tx) => {
      await tx.update(agents).set({ organizationId: otherOrg.id }).where(eq(agents.uuid, outsider.humanAgentUuid));
      await tx.update(members).set({ organizationId: otherOrg.id }).where(eq(members.id, outsider.memberId));
    });
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/gitlab-connections/${owner.connectionId}`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(response.statusCode).toBe(404);
  });

  it("uses a connection-scoped stable claim and skips claims when the provider has no stable id", async () => {
    const app = getApp();
    const first = await connection(app);
    const second = await connection(app, { isolatedOrg: true });
    const stableId = `shared-${randomUUID()}`;
    expect((await postWebhook(app, first.bearer, mergeRequestPayload(), { stableId })).statusCode).toBe(200);
    expect((await postWebhook(app, second.bearer, mergeRequestPayload(), { stableId })).statusCode).toBe(200);
    const claimed = await app.db
      .select()
      .from(processedEvents)
      .where(and(eq(processedEvents.platform, "gitlab")));
    expect(claimed.filter((row) => row.eventId.startsWith(first.connectionId))).toHaveLength(1);
    expect(claimed.filter((row) => row.eventId.startsWith(second.connectionId))).toHaveLength(1);

    const before = claimed.length;
    expect(
      (
        await postWebhook(app, first.bearer, mergeRequestPayload(53), {
          webhookUuid: `request-${randomUUID()}`,
        })
      ).statusCode,
    ).toBe(200);
    const after = await app.db.select().from(processedEvents).where(eq(processedEvents.platform, "gitlab"));
    expect(after).toHaveLength(before);

    const webhookStableId = `standard-${randomUUID()}`;
    expect(
      (await postWebhook(app, first.bearer, mergeRequestPayload(54), { webhookId: webhookStableId })).statusCode,
    ).toBe(200);
    const afterWebhookId = await app.db.select().from(processedEvents).where(eq(processedEvents.platform, "gitlab"));
    expect(afterWebhookId).toHaveLength(before + 1);
  });

  it("deduplicates matching MR events only across System and Project Hook sources", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db
      .insert(chats)
      .values({ id: chatId, organizationId: first.admin.organizationId, type: "group", metadata: {} });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    for (const iid of [91, 92, 93]) {
      await declareGitlabEntityFollow(app.db, {
        organizationId: first.admin.organizationId,
        connectionId: first.connectionId,
        chatId,
        declaredByAgentId: first.followAgentId,
        humanAgentId: first.admin.humanAgentUuid,
        delegateAgentId: first.followAgentId,
        entityUrl: `https://gitlab.internal/Acme/API/-/merge_requests/${iid}`,
      });
    }

    const projectFirst = await postWebhook(app, first.bearer, mergeRequestPayload(91), {
      event: "Merge Request Hook",
    });
    expect(projectFirst.json()).toMatchObject({ outcome: "delivered" });
    const systemDuplicate = await postWebhook(app, first.bearer, mergeRequestPayload(91));
    expect(systemDuplicate.json()).toMatchObject({ outcome: "cross_hook_duplicate" });

    const systemFirst = await postWebhook(app, first.bearer, mergeRequestPayload(92));
    expect(systemFirst.json()).toMatchObject({ outcome: "delivered" });
    const projectDuplicate = await postWebhook(app, first.bearer, mergeRequestPayload(92), {
      event: "Merge Request Hook",
    });
    expect(projectDuplicate.json()).toMatchObject({ outcome: "cross_hook_duplicate" });

    const distinctUpdate = await postWebhook(
      app,
      first.bearer,
      mergeRequestPayload(92, {
        action: "update",
        updatedAt: "2026-07-28T10:01:00.000Z",
        changes: { title: { previous: "System Hook MR", current: "Updated MR" } },
      }),
      { event: "Merge Request Hook" },
    );
    expect(distinctUpdate.json()).toMatchObject({ outcome: "delivered" });

    const concurrent = await Promise.all([
      postWebhook(app, first.bearer, mergeRequestPayload(93)),
      postWebhook(app, first.bearer, mergeRequestPayload(93), { event: "Merge Request Hook" }),
    ]);
    expect(concurrent.map((response) => response.json().outcome).sort()).toEqual(["cross_hook_duplicate", "delivered"]);

    expect(
      await app.db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.source, "gitlab"))),
    ).toHaveLength(4);
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      readiness: "routing_verified",
      lastSystemHookMergeRequestInboundAt: expect.any(String),
      lastProcessingFailureAt: null,
      lastProcessingFailureCode: null,
    });

    const capabilityObservedAt = new Date();
    await app.db.insert(organizationSettings).values([
      {
        organizationId: first.admin.organizationId,
        namespace: "context_tree",
        value: {
          provider: "gitlab",
          repo: "https://gitlab.internal/acme/context-tree.git",
          branch: "main",
        },
        version: 1,
        updatedBy: first.admin.userId,
      },
    ]);

    for (const [event, objectKind] of [
      ["Merge Request Hook", "merge_request"],
      ["Issue Hook", "issue"],
      ["Note Hook", "note"],
    ] as const) {
      const malformedProjectHook = await postWebhook(app, first.bearer, { object_kind: objectKind }, { event });
      expect(malformedProjectHook.statusCode).toBe(400);
    }
    const invalidProjectJson = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${first.bearer}`,
      headers: { "content-type": "application/json", "x-gitlab-event": "Note Hook" },
      payload: "{",
    });
    expect(invalidProjectJson.statusCode).toBe(400);
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      readiness: "routing_verified",
      lastSystemHookMergeRequestInboundAt: expect.any(String),
      lastProcessingFailureAt: null,
      lastProcessingFailureCode: null,
    });
    const capabilities = await getTeamSetupCapabilities(app.db, first.admin.organizationId, {
      now: () => capabilityObservedAt,
    });
    expect(capabilities.repositoryAutomation.providers).toContainEqual(
      expect.objectContaining({ provider: "gitlab", health: "ready", blockers: [] }),
    );
    expect(capabilities.contextTree).toEqual({
      binding: {
        state: "bound",
        provider: "gitlab",
        repo: "https://gitlab.internal/acme/context-tree.git",
        branch: "main",
      },
      blockers: [],
    });
  });

  it("resolves a pending follow and delivers one basic card per chat with wake and no outbound fetch", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db
      .insert(chats)
      .values({ id: chatId, organizationId: first.admin.organizationId, type: "group", metadata: {} });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(200);
      expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(200);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
    const repeated = await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
    });
    expect(repeated?.projectId).toBe(501);
    const follows = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.chatId, chatId));
    expect(follows).toHaveLength(1);
    const cards = await app.db
      .select()
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.source, "gitlab")));
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ format: "card", senderId: first.admin.humanAgentUuid });
    expect(cards[0]?.content).toMatchObject({ type: "gitlab_event", project: "Acme/API" });
    expect(cards[0]?.metadata).toMatchObject({ source: "gitlab", systemSender: "gitlab" });
    expect(cards[0]?.metadata).toMatchObject({ mentions: [first.followAgentId] });

    const stableId = `dedup-${randomUUID()}`;
    expect((await postWebhook(app, first.bearer, mergeRequestPayload(), { stableId })).json()).toMatchObject({
      outcome: "delivered",
    });
    expect((await postWebhook(app, first.bearer, mergeRequestPayload(), { stableId })).json()).toMatchObject({
      outcome: "duplicate",
    });
    const after = await app.db
      .select()
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.source, "gitlab")));
    expect(after).toHaveLength(3);
  });

  it("applies a terminal MR observation and routes a later Project Hook note", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db
      .insert(chats)
      .values({ id: chatId, organizationId: first.admin.organizationId, type: "group", metadata: {} });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
    });
    expect((await postWebhook(app, first.bearer, mergeRequestPayload())).json()).toMatchObject({
      outcome: "delivered",
    });
    expect(
      (await postWebhook(app, first.bearer, mergeRequestPayload(52, { action: "merge", state: "merged" }))).json(),
    ).toMatchObject({ outcome: "provider_only" });
    expect(
      await app.db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.source, "gitlab"))),
    ).toHaveLength(1);
    const note = {
      object_kind: "note",
      project: {
        id: 501,
        path_with_namespace: "Acme/API",
        web_url: "https://gitlab.internal/Acme/API",
      },
      user: { username: "alice" },
      object_attributes: {
        noteable_type: "MergeRequest",
        note: "post-merge note",
        action: "create",
      },
      merge_request: {
        iid: 52,
        title: "Lifecycle MR",
        url: "https://gitlab.internal/Acme/API/-/merge_requests/52",
      },
    };
    const noteResponse = await postWebhook(app, first.bearer, note, { event: "Note Hook" });
    expect(noteResponse.statusCode).toBe(200);
    expect(noteResponse.json()).toMatchObject({ outcome: "delivered" });
    expect(
      await app.db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.source, "gitlab"))),
    ).toHaveLength(2);
    const [mapping] = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.chatId, chatId));
    expect(mapping?.entityState).toBe("merged");
  });

  it("rejects malformed or mismatched payloads before claiming", async () => {
    const app = getApp();
    const first = await connection(app);
    const stableId = `malformed-${randomUUID()}`;
    const before = await app.db.select().from(processedEvents).where(eq(processedEvents.platform, "gitlab"));
    const response = await postWebhook(app, first.bearer, { object_kind: "merge_request" }, { stableId });
    expect(response.statusCode).toBe(400);
    const after = await app.db.select().from(processedEvents).where(eq(processedEvents.platform, "gitlab"));
    expect(after).toHaveLength(before.length);
  });

  it("applies content/body guards while accepting valid unsupported events as no-ops", async () => {
    const app = getApp();
    const first = await connection(app);
    const repositoryUpdate = await postWebhook(app, first.bearer, {
      event_name: "repository_update",
      project_id: 5,
      project: {
        id: 5,
        path_with_namespace: "Acme/Context",
        web_url: "https://gitlab.internal/Acme/Context",
      },
      changes: [
        {
          before: "0".repeat(40),
          after: "1".repeat(40),
          ref: "refs/heads/main",
        },
      ],
    });
    expect(repositoryUpdate.statusCode).toBe(200);
    expect(repositoryUpdate.json()).toMatchObject({ outcome: "provider_only" });
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).endpointSeen).toBe(true);

    const unsupported = await postWebhook(app, first.bearer, { event_name: "push" });
    expect(unsupported.statusCode).toBe(200);
    expect(unsupported.json()).toMatchObject({ outcome: "provider_only" });

    const projectHook = await postWebhook(app, first.bearer, mergeRequestPayload(62), { event: "Merge Request Hook" });
    expect(projectHook.statusCode).toBe(200);
    expect(projectHook.json()).toMatchObject({ outcome: "audience_empty" });

    const wrongType = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${first.bearer}`,
      headers: { "content-type": "text/plain", "x-gitlab-event": "System Hook" },
      payload: JSON.stringify(issuePayload()),
    });
    expect(wrongType.statusCode).toBeGreaterThanOrEqual(400);

    const oversized = await postWebhook(app, first.bearer, {
      ...issuePayload(),
      padding: "x".repeat(513 * 1024),
    });
    expect(oversized.statusCode).toBe(413);
  });

  it("separates transport from System Hook MR processing and readiness evidence", async () => {
    const app = getApp();
    const first = await connection(app);
    const projectMergeRequest = await postWebhook(app, first.bearer, mergeRequestPayload(61), {
      event: "Merge Request Hook",
    });
    expect(projectMergeRequest.statusCode).toBe(200);
    expect(projectMergeRequest.json()).toMatchObject({ outcome: "audience_empty" });

    const projectIssue = await postWebhook(app, first.bearer, issuePayload(), { event: "Issue Hook" });
    expect(projectIssue.statusCode).toBe(200);
    expect(projectIssue.json()).toMatchObject({ outcome: "audience_empty" });

    const projectNote = await postWebhook(app, first.bearer, mergeRequestNotePayload(), { event: "Note Hook" });
    expect(projectNote.statusCode).toBe(200);
    expect(projectNote.json()).toMatchObject({ outcome: "audience_empty" });
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      lastProjectHookInboundAt: expect.any(String),
      lastSystemHookInboundAt: null,
      lastSystemHookMergeRequestInboundAt: null,
    });

    for (const body of [
      { event_name: "push" },
      { event_name: "test" },
      { event_name: "project_create" },
      { object_kind: "gitlab_subscription_member_approval", action: "enqueue" },
      issuePayload(),
    ]) {
      const response = await postWebhook(app, first.bearer, body);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ outcome: "provider_only" });
    }
    expect(
      await app.db
        .select()
        .from(gitlabEntityChatMappings)
        .where(eq(gitlabEntityChatMappings.connectionId, first.connectionId)),
    ).toHaveLength(0);
    expect(await getGitlabConnectionSummary(app.db, first.connectionId)).toMatchObject({
      endpointSeen: true,
      health: {
        readiness: "transport_received",
        lastValidInboundAt: expect.any(String),
        lastSystemHookInboundAt: expect.any(String),
        lastProjectHookInboundAt: expect.any(String),
        lastSystemHookMergeRequestInboundAt: null,
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      },
    });

    const noteOnMr = await postWebhook(app, first.bearer, mergeRequestNotePayload());
    expect(noteOnMr.statusCode).toBe(200);
    expect(await getGitlabConnectionSummary(app.db, first.connectionId)).toMatchObject({
      health: {
        lastSystemHookMergeRequestInboundAt: null,
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      },
    });

    const malformedMr = await postWebhook(app, first.bearer, { object_kind: "merge_request" });
    expect(malformedMr.statusCode).toBe(400);
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      lastSystemHookMergeRequestInboundAt: null,
      lastProcessingFailureAt: expect.any(String),
      lastProcessingFailureCode: "malformed_payload",
    });

    const contradictoryEventType = await postWebhook(app, first.bearer, {
      ...mergeRequestPayload(64),
      event_type: "push",
    });
    expect(contradictoryEventType.statusCode).toBe(400);
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      lastSystemHookMergeRequestInboundAt: null,
      lastProcessingFailureAt: expect.any(String),
      lastProcessingFailureCode: "malformed_payload",
    });

    const terminalMr = await postWebhook(
      app,
      first.bearer,
      mergeRequestPayload(63, { action: "merge", state: "merged" }),
    );
    expect(terminalMr.statusCode).toBe(200);
    expect(terminalMr.json()).toMatchObject({ outcome: "provider_only" });
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      readiness: "routing_verified",
      lastSystemHookInboundAt: expect.any(String),
      lastProjectHookInboundAt: expect.any(String),
      lastSystemHookMergeRequestInboundAt: expect.any(String),
      lastProcessingFailureAt: null,
      lastProcessingFailureCode: null,
    });
  });

  it("records observation failure against stale or missing MR evidence and recovers on a later MR", async () => {
    const app = getApp();
    const readyConnection = await connection(app);
    const firstReady = await postWebhook(app, readyConnection.bearer, mergeRequestPayload(71), {
      stableId: `ready-before-observation-failure-${randomUUID()}`,
    });
    expect(firstReady.statusCode).toBe(200);
    const readyBeforeFailure = await getGitlabConnectionSummary(app.db, readyConnection.connectionId);
    expect(readyBeforeFailure.health).toMatchObject({
      readiness: "routing_verified",
      lastSystemHookMergeRequestInboundAt: expect.any(String),
      lastProcessingFailureAt: null,
    });

    const observationSpy = vi.spyOn(gitlabEntityFollowService, "observeGitlabEntityAndResolveFollowers");
    try {
      observationSpy.mockRejectedValueOnce(new Error("entity observation unavailable"));
      const failedDeliveryId = `ready-observation-failure-${randomUUID()}`;
      const failedAfterReady = await postWebhook(app, readyConnection.bearer, mergeRequestPayload(72), {
        stableId: failedDeliveryId,
      });
      expect(failedAfterReady.statusCode).toBe(200);
      expect(failedAfterReady.json()).toMatchObject({ outcome: "audience_empty" });
      expect(await getGitlabConnectionSummary(app.db, readyConnection.connectionId)).toMatchObject({
        health: {
          readiness: "needs_attention",
          lastSystemHookMergeRequestInboundAt: readyBeforeFailure.health.lastSystemHookMergeRequestInboundAt,
          lastProcessingFailureAt: expect.any(String),
          lastProcessingFailureCode: "processing_failed",
        },
      });

      const oppositeSourceRecovery = await postWebhook(app, readyConnection.bearer, mergeRequestPayload(72), {
        event: "Merge Request Hook",
        stableId: `project-recovery-${randomUUID()}`,
      });
      expect(oppositeSourceRecovery.statusCode).toBe(200);
      expect(oppositeSourceRecovery.json()).toMatchObject({ outcome: "audience_empty" });

      const duplicate = await postWebhook(app, readyConnection.bearer, mergeRequestPayload(72), {
        stableId: failedDeliveryId,
      });
      expect(duplicate.statusCode).toBe(200);
      expect(duplicate.json()).toMatchObject({ outcome: "duplicate" });

      const freshConnection = await connection(app, { isolatedOrg: true });
      observationSpy.mockRejectedValueOnce(new Error("first entity observation unavailable"));
      const failedFirstMr = await postWebhook(app, freshConnection.bearer, mergeRequestPayload(73), {
        stableId: `fresh-observation-failure-${randomUUID()}`,
      });
      expect(failedFirstMr.statusCode).toBe(200);
      expect(await getGitlabConnectionSummary(app.db, freshConnection.connectionId)).toMatchObject({
        health: {
          readiness: "needs_attention",
          lastSystemHookMergeRequestInboundAt: null,
          lastProcessingFailureAt: expect.any(String),
          lastProcessingFailureCode: "processing_failed",
        },
      });

      const recoveredReady = await postWebhook(app, readyConnection.bearer, mergeRequestPayload(74), {
        stableId: `ready-recovery-${randomUUID()}`,
      });
      const recoveredFresh = await postWebhook(app, freshConnection.bearer, mergeRequestPayload(75), {
        stableId: `fresh-recovery-${randomUUID()}`,
      });
      expect(recoveredReady.statusCode).toBe(200);
      expect(recoveredFresh.statusCode).toBe(200);
      expect((await getGitlabConnectionSummary(app.db, readyConnection.connectionId)).health).toMatchObject({
        readiness: "routing_verified",
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      });
      expect((await getGitlabConnectionSummary(app.db, freshConnection.connectionId)).health).toMatchObject({
        readiness: "routing_verified",
        lastProcessingFailureAt: null,
        lastProcessingFailureCode: null,
      });
    } finally {
      observationSpy.mockRestore();
    }
  });

  it("allows one chat to follow the same type and IID in two numeric projects", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db
      .insert(chats)
      .values({ id: chatId, organizationId: first.admin.organizationId, type: "group", metadata: {} });
    for (const projectPath of ["Acme/API", "Other/API"]) {
      await declareGitlabEntityFollow(app.db, {
        organizationId: first.admin.organizationId,
        connectionId: first.connectionId,
        chatId,
        declaredByAgentId: first.followAgentId,
        humanAgentId: first.admin.humanAgentUuid,
        delegateAgentId: first.followAgentId,
        entityUrl: `https://gitlab.internal/${projectPath}/-/merge_requests/42`,
      });
    }
    const identity = (projectId: number, projectPath: string) => ({
      entityType: "pull_request" as const,
      entityIid: 42,
      projectId,
      projectPath,
      entityUrl: `https://gitlab.internal/${projectPath}/-/merge_requests/42`,
      title: "Webhook merge request",
      entityState: "open" as const,
    });
    expect(
      await observeGitlabEntityAndResolveFollowers(app.db, first.connectionId, identity(501, "Acme/API")),
    ).toHaveLength(1);
    expect(
      await observeGitlabEntityAndResolveFollowers(app.db, first.connectionId, identity(502, "Other/API")),
    ).toHaveLength(1);
    const secondProjectRepeat = await observeGitlabEntityAndResolveFollowers(
      app.db,
      first.connectionId,
      identity(502, "Other/API"),
    );
    expect(secondProjectRepeat).toHaveLength(1);
    expect(secondProjectRepeat[0]).toMatchObject({
      chatId,
      projectId: 502,
      entityType: "pull_request",
      entityIid: 42,
    });
    const stored = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(
        and(
          eq(gitlabEntityChatMappings.connectionId, first.connectionId),
          eq(gitlabEntityChatMappings.chatId, chatId),
          eq(gitlabEntityChatMappings.entityType, "pull_request"),
          eq(gitlabEntityChatMappings.entityIid, 42),
        ),
      );
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: 501 }),
        expect.objectContaining({ projectId: 502 }),
      ]),
    );
  });

  it("rejects stale replacement after a newer replace or delete", async () => {
    const app = getApp();
    const replacedOrg = await connection(app, { isolatedOrg: true });
    const replacement = await replaceGitlabConnection(app.db, {
      expectedConnectionId: replacedOrg.connectionId,
      organizationId: replacedOrg.admin.organizationId,
      memberId: replacedOrg.admin.memberId,
      displayName: "Current replacement",
      instanceOrigin: "https://gitlab.current",
    });

    await expect(
      replaceGitlabConnection(app.db, {
        expectedConnectionId: replacedOrg.connectionId,
        organizationId: replacedOrg.admin.organizationId,
        memberId: replacedOrg.admin.memberId,
        displayName: "Stale replacement",
        instanceOrigin: "https://gitlab.stale",
      }),
    ).rejects.toThrow("changed or was removed");
    expect((await getGitlabConnectionSummary(app.db, replacement.connectionId)).displayName).toBe(
      "Current replacement",
    );
    expect(await findActiveGitlabEndpoint(app.db, replacement.bearer)).not.toBeNull();

    const deletedOrg = await connection(app, { isolatedOrg: true });
    await deleteGitlabConnection(app.db, deletedOrg.connectionId);
    await expect(
      replaceGitlabConnection(app.db, {
        expectedConnectionId: deletedOrg.connectionId,
        organizationId: deletedOrg.admin.organizationId,
        memberId: deletedOrg.admin.memberId,
        displayName: "Resurrected binding",
        instanceOrigin: "https://gitlab.resurrected",
      }),
    ).rejects.toThrow("changed or was removed");
    const remaining = await app.db
      .select({ id: gitlabConnections.id })
      .from(gitlabConnections)
      .where(eq(gitlabConnections.organizationId, deletedOrg.admin.organizationId));
    expect(remaining).toHaveLength(0);
  });

  it("does not resurrect a connection when delete holds the row before replace", async () => {
    const app = getApp();
    const first = await connection(app, { isolatedOrg: true });
    let enterDelete!: () => void;
    let releaseDelete!: () => void;
    const deleteEntered = new Promise<void>((resolve) => {
      enterDelete = resolve;
    });
    const deleteRelease = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const deleting = app.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: gitlabConnections.id })
        .from(gitlabConnections)
        .where(eq(gitlabConnections.id, first.connectionId))
        .for("update")
        .limit(1);
      if (!locked) throw new Error("GitLab connection missing before concurrent delete");
      enterDelete();
      await deleteRelease;
      await tx.delete(gitlabConnections).where(eq(gitlabConnections.id, first.connectionId));
    });
    await deleteEntered;

    let replaceSettled = false;
    const replacing = replaceGitlabConnection(app.db, {
      expectedConnectionId: first.connectionId,
      organizationId: first.admin.organizationId,
      memberId: first.admin.memberId,
      displayName: "Must not resurrect",
      instanceOrigin: "https://gitlab.resurrected",
    }).then(
      (value) => {
        replaceSettled = true;
        return { ok: true as const, value };
      },
      (error: unknown) => {
        replaceSettled = true;
        return { ok: false as const, error };
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(replaceSettled).toBe(false);

    releaseDelete();
    await deleting;
    const result = await replacing;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Concurrent replace unexpectedly succeeded");
    expect(result.error).toMatchObject({ message: expect.stringContaining("changed or was removed") });
    const remaining = await app.db
      .select({ id: gitlabConnections.id })
      .from(gitlabConnections)
      .where(eq(gitlabConnections.organizationId, first.admin.organizationId));
    expect(remaining).toHaveLength(0);
  });

  it("serializes replacement against in-flight ingress and queued follow declarations", async () => {
    const app = getApp();
    const first = await connection(app);
    const endpoint = await findActiveGitlabEndpoint(app.db, first.bearer);
    if (!endpoint) throw new Error("endpoint missing");
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });

    let enterFence!: () => void;
    let releaseFence!: () => void;
    const entered = new Promise<void>((resolve) => {
      enterFence = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFence = resolve;
    });
    const inFlight = withGitlabIngressFence(app.db, first.connectionId, endpoint.connection.tokenHash, async (tx) => {
      enterFence();
      await release;
      await markGitlabInboundSeen(tx, first.connectionId, endpoint.connection.tokenHash, "system");
    });
    await entered;
    let replaced = false;
    const replacing = replaceGitlabConnection(app.db, {
      expectedConnectionId: first.connectionId,
      organizationId: first.admin.organizationId,
      memberId: first.admin.memberId,
      displayName: "Replacement",
      instanceOrigin: "https://gitlab.replacement",
    }).then(() => {
      replaced = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(replaced).toBe(false);
    const declaring = declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
    });
    releaseFence();
    await inFlight;
    await replacing;
    await expect(declaring).rejects.toThrow("not found");
    expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(404);
  });

  it("serializes replacement behind the organization-first fence used by follow declarations", async () => {
    const app = getApp();
    const first = await connection(app, { isolatedOrg: true });
    let enterFence!: () => void;
    let releaseFence!: () => void;
    const entered = new Promise<void>((resolve) => {
      enterFence = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFence = resolve;
    });
    const followFence = withCurrentGitlabConnectionFence(
      app.db,
      { organizationId: first.admin.organizationId, expectedConnectionId: first.connectionId },
      async () => {
        enterFence();
        await release;
      },
    );
    await entered;

    let replaceSettled = false;
    const replacing = replaceGitlabConnection(app.db, {
      expectedConnectionId: first.connectionId,
      organizationId: first.admin.organizationId,
      memberId: first.admin.memberId,
      displayName: "Replacement after follow fence",
      instanceOrigin: "https://gitlab.replacement",
    }).then((value) => {
      replaceSettled = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(replaceSettled).toBe(false);

    releaseFence();
    await followFence;
    const replacement = await replacing;
    expect(replacement.connectionId).not.toBe(first.connectionId);
  });

  it("rejects a human-issued GitLab follow when the delegate changes behind the entity fence", async () => {
    const app = getApp();
    const first = await connection(app);
    const replacementAgentId = await seedSameOrgAgent(
      app,
      first.admin.organizationId,
      first.admin.memberId,
      `gitlab-replacement-${randomUUID().slice(0, 8)}`,
    );
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values([
      { chatId, agentId: first.admin.humanAgentUuid, role: "owner", accessMode: "speaker" },
      { chatId, agentId: first.followAgentId, role: "member", accessMode: "speaker" },
      { chatId, agentId: replacementAgentId, role: "member", accessMode: "speaker" },
    ]);
    await app.db
      .update(agents)
      .set({ delegateMention: first.followAgentId })
      .where(eq(agents.uuid, first.admin.humanAgentUuid));

    let entityLocked!: () => void;
    let releaseEntity!: () => void;
    const locked = new Promise<void>((resolve) => {
      entityLocked = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseEntity = resolve;
    });
    const holding = app.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as typeof app.db;
      await lockGitlabEntityAttention(tx, {
        connectionId: first.connectionId,
        projectPathNormalized: "acme/api",
        entityType: "pull_request",
        entityIid: 81,
      });
      entityLocked();
      await release;
    });
    await locked;

    const following = declareGitlabEntityFollowRaw(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.admin.humanAgentUuid,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      boundVia: "human_declared",
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/81",
    });
    await app.db
      .update(agents)
      .set({ delegateMention: replacementAgentId })
      .where(eq(agents.uuid, first.admin.humanAgentUuid));
    releaseEntity();
    await holding;
    await expect(following).rejects.toThrow("authority changed");
    expect(
      await app.db.select().from(gitlabEntityChatMappings).where(eq(gitlabEntityChatMappings.entityIid, 81)),
    ).toHaveLength(0);
  });

  it("rejects GitLab rebind when the wake agent leaves the destination chat behind the entity fence", async () => {
    const app = getApp();
    const first = await connection(app);
    const originalChatId = `chat_${randomUUID()}`;
    const destinationChatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values([
      { id: originalChatId, organizationId: first.admin.organizationId, type: "group", metadata: {} },
      { id: destinationChatId, organizationId: first.admin.organizationId, type: "group", metadata: {} },
    ]);
    for (const chatId of [originalChatId, destinationChatId]) {
      await app.db.insert(chatMembership).values([
        { chatId, agentId: first.admin.humanAgentUuid, role: "owner", accessMode: "speaker" },
        { chatId, agentId: first.followAgentId, role: "member", accessMode: "speaker" },
      ]);
    }
    await declareGitlabEntityFollowRaw(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId: originalChatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/82",
    });

    let entityLocked!: () => void;
    let releaseEntity!: () => void;
    const locked = new Promise<void>((resolve) => {
      entityLocked = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseEntity = resolve;
    });
    const holding = app.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as typeof app.db;
      await lockGitlabEntityAttention(tx, {
        connectionId: first.connectionId,
        projectPathNormalized: "acme/api",
        entityType: "pull_request",
        entityIid: 82,
      });
      entityLocked();
      await release;
    });
    await locked;

    const rebinding = declareGitlabEntityFollowRaw(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId: destinationChatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/82",
      rebind: true,
    });
    await app.db
      .delete(chatMembership)
      .where(and(eq(chatMembership.chatId, destinationChatId), eq(chatMembership.agentId, first.followAgentId)));
    releaseEntity();
    await holding;
    await expect(rebinding).rejects.toThrow("authority changed");
    expect(
      await app.db
        .select({ chatId: gitlabEntityChatMappings.chatId })
        .from(gitlabEntityChatMappings)
        .where(eq(gitlabEntityChatMappings.entityIid, 82)),
    ).toEqual([{ chatId: originalChatId }]);
  });

  it("does not persist an unfollowed webhook and resolves later pending follows on the next event", async () => {
    const app = getApp();
    const first = await connection(app);
    expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(200);
    const unseen = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.connectionId, first.connectionId));
    expect(unseen).toHaveLength(0);

    for (const suffix of ["a", "b"]) {
      const routeAgentId = await seedSameOrgAgent(
        app,
        first.admin.organizationId,
        first.admin.memberId,
        `pending-${suffix}-${randomUUID().slice(0, 8)}`,
      );
      const chatId = `chat_${suffix}_${randomUUID()}`;
      await app.db.insert(chats).values({
        id: chatId,
        organizationId: first.admin.organizationId,
        type: "group",
        metadata: {},
      });
      await app.db.insert(chatMembership).values({
        chatId,
        agentId: first.admin.humanAgentUuid,
        role: "owner",
        accessMode: "speaker",
      });
      const follow = await declareGitlabEntityFollow(app.db, {
        organizationId: first.admin.organizationId,
        connectionId: first.connectionId,
        chatId,
        declaredByAgentId: routeAgentId,
        humanAgentId: first.admin.humanAgentUuid,
        delegateAgentId: routeAgentId,
        entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
      });
      expect(follow).toMatchObject({ projectId: null });
    }
    expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(200);
    const observed = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.connectionId, first.connectionId));
    expect(observed).toHaveLength(2);
    expect(observed.every((row) => row.projectId === 501)).toBe(true);
  });

  it("collapses a renamed-path pending follow into the stable numeric observed mapping", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    expect(
      (
        await declareGitlabEntityFollow(app.db, {
          organizationId: first.admin.organizationId,
          connectionId: first.connectionId,
          chatId,
          declaredByAgentId: first.followAgentId,
          humanAgentId: first.admin.humanAgentUuid,
          delegateAgentId: first.followAgentId,
          entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
        })
      )?.projectId,
    ).toBeNull();
    expect((await postWebhook(app, first.bearer, mergeRequestPayload())).statusCode).toBe(200);
    expect(
      (
        await declareGitlabEntityFollow(app.db, {
          organizationId: first.admin.organizationId,
          connectionId: first.connectionId,
          chatId,
          declaredByAgentId: first.followAgentId,
          humanAgentId: first.admin.humanAgentUuid,
          delegateAgentId: first.followAgentId,
          entityUrl: "https://gitlab.internal/Acme/Renamed/-/merge_requests/52",
        })
      )?.projectId,
    ).toBeNull();
    expect(
      (await postWebhook(app, first.bearer, mergeRequestPayload(52, { projectPath: "Acme/Renamed" }))).statusCode,
    ).toBe(200);
    const mappings = await app.db
      .select()
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.chatId, chatId));
    expect(mappings).toHaveLength(1);
    expect(mappings[0]).toMatchObject({ projectId: 501, projectPath: "Acme/Renamed" });
  });

  it("serializes old-path unfollow with a renamed observed entity by numeric project identity", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: first.admin.humanAgentUuid,
      role: "owner",
      accessMode: "speaker",
    });
    const mapping = await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/62",
    });
    await observeGitlabEntityAndResolveFollowers(app.db, first.connectionId, {
      entityType: "pull_request",
      entityIid: 62,
      projectId: 501,
      projectPath: "Acme/API",
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/62",
      title: "Before rename",
      entityState: "open",
    });

    let renameLocked!: () => void;
    let releaseRename!: () => void;
    const renameLock = new Promise<void>((resolve) => {
      renameLocked = resolve;
    });
    const renameRelease = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });
    const renaming = app.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as App["db"];
      await lockGitlabEntityAttention(tx, {
        connectionId: first.connectionId,
        projectPathNormalized: "acme/renamed",
        projectIds: [501],
        entityType: "pull_request",
        entityIid: 62,
      });
      renameLocked();
      await renameRelease;
      return observeGitlabEntityAndResolveFollowers(tx, first.connectionId, {
        entityType: "pull_request",
        entityIid: 62,
        projectId: 501,
        projectPath: "Acme/Renamed",
        entityUrl: "https://gitlab.internal/Acme/Renamed/-/merge_requests/62",
        title: "After rename",
        entityState: "open",
      });
    });
    await renameLock;

    let unfollowSettled = false;
    const unfollowing = removeGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      chatId,
      mappingId: mapping.id,
    }).finally(() => {
      unfollowSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(unfollowSettled).toBe(false);

    releaseRename();
    await renaming;
    await expect(unfollowing).resolves.toBe(1);
    expect(
      await app.db
        .select({ id: gitlabEntityChatMappings.id })
        .from(gitlabEntityChatMappings)
        .where(eq(gitlabEntityChatMappings.id, mapping.id)),
    ).toHaveLength(0);
  });

  it("isolates per-chat delivery failure and retains the whole-request stable claim", async () => {
    const app = getApp();
    const first = await connection(app);
    expect((await postWebhook(app, first.bearer, mergeRequestPayload(53))).statusCode).toBe(200);
    for (const suffix of ["a", "b"]) {
      const routeAgentId = await seedSameOrgAgent(
        app,
        first.admin.organizationId,
        first.admin.memberId,
        `failure-${suffix}-${randomUUID().slice(0, 8)}`,
      );
      const chatId = `chat_${suffix}_${randomUUID()}`;
      await app.db.insert(chats).values({
        id: chatId,
        organizationId: first.admin.organizationId,
        type: "group",
        metadata: {},
      });
      await app.db.insert(chatMembership).values({
        chatId,
        agentId: first.admin.humanAgentUuid,
        role: "owner",
        accessMode: "speaker",
      });
      await declareGitlabEntityFollow(app.db, {
        organizationId: first.admin.organizationId,
        connectionId: first.connectionId,
        chatId,
        declaredByAgentId: routeAgentId,
        humanAgentId: first.admin.humanAgentUuid,
        delegateAgentId: routeAgentId,
        entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/52",
      });
    }
    const before = await app.db.select().from(messages).where(eq(messages.source, "gitlab"));
    const sendSpy = vi.spyOn(scmCardDelivery, "sendScmSystemCard").mockRejectedValueOnce(new Error("chat down"));
    const stableId = `partial-${randomUUID()}`;
    const firstDelivery = await postWebhook(app, first.bearer, mergeRequestPayload(), {
      event: "Merge Request Hook",
      stableId,
    });
    sendSpy.mockRestore();
    expect(firstDelivery.statusCode).toBe(200);
    expect(firstDelivery.json()).toMatchObject({ outcome: "delivered" });
    const after = await app.db.select().from(messages).where(eq(messages.source, "gitlab"));
    expect(after).toHaveLength(before.length + 1);
    expect(
      (
        await postWebhook(app, first.bearer, mergeRequestPayload(), {
          event: "Merge Request Hook",
          stableId,
        })
      ).json(),
    ).toMatchObject({ outcome: "duplicate" });
    expect((await getGitlabConnectionSummary(app.db, first.connectionId)).health).toMatchObject({
      readiness: "routing_verified",
      lastSystemHookMergeRequestInboundAt: expect.any(String),
      lastProcessingFailureAt: null,
      lastProcessingFailureCode: null,
    });
  });

  it("defers SCM card kicks and inbox notifications until the outer transaction commits", async () => {
    const app = getApp();
    const first = await connection(app);
    const recipient = await createAgent(app.db, {
      name: `gitlab-recipient-${randomUUID().slice(0, 8)}`,
      type: "agent",
      displayName: "GitLab Recipient",
      managerId: first.admin.memberId,
    });
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values([
      {
        chatId,
        agentId: first.admin.humanAgentUuid,
        role: "owner",
        accessMode: "speaker",
      },
      { chatId, agentId: recipient.uuid, role: "member", accessMode: "speaker" },
    ]);
    const kickSpy = vi.spyOn(app.notifier, "notifyChatMessage").mockResolvedValue();
    const inboxSpy = vi.spyOn(app.notifier, "notify").mockResolvedValue();
    const cardInput = {
      chatId,
      senderId: first.admin.humanAgentUuid,
      provider: "gitlab" as const,
      content: { type: "gitlab_event" },
      metadata: { mentions: [recipient.uuid] },
    };

    const committed = await app.db.transaction(async (tx) => {
      const sent = await scmCardDelivery.sendScmSystemCard(app, {
        ...cardInput,
        database: tx as unknown as typeof app.db,
        deferPostCommitEffects: true,
      });
      expect(kickSpy).not.toHaveBeenCalled();
      expect(inboxSpy).not.toHaveBeenCalled();
      if (!sent.deferredPostCommitEffects) throw new Error("missing deferred effects");
      return sent;
    });
    expect(await app.db.select().from(messages).where(eq(messages.id, committed.message.id))).toHaveLength(1);
    const committedEffects = committed.deferredPostCommitEffects;
    if (!committedEffects) throw new Error("missing committed effects");
    await scmCardDelivery.runDeferredScmCardPostCommitEffects(app, committedEffects);
    expect(kickSpy).toHaveBeenCalledWith(chatId, committed.message.id);
    expect(inboxSpy).toHaveBeenCalledWith(recipient.inboxId, committed.message.id);

    kickSpy.mockClear();
    inboxSpy.mockClear();
    let rolledBackMessageId: string | undefined;
    await expect(
      app.db.transaction(async (tx) => {
        const sent = await scmCardDelivery.sendScmSystemCard(app, {
          ...cardInput,
          database: tx as unknown as typeof app.db,
          deferPostCommitEffects: true,
        });
        rolledBackMessageId = sent.message.id;
        throw new Error("force outer rollback");
      }),
    ).rejects.toThrow("force outer rollback");
    expect(kickSpy).not.toHaveBeenCalled();
    expect(inboxSpy).not.toHaveBeenCalled();
    if (!rolledBackMessageId) throw new Error("missing rolled-back message id");
    expect(await app.db.select().from(messages).where(eq(messages.id, rolledBackMessageId))).toHaveLength(0);
    kickSpy.mockRestore();
    inboxSpy.mockRestore();
  });

  it("rejects malformed JSON and rate-limits each current connection", async () => {
    const app = getApp();
    const malformedConnection = await connection(app);
    const malformed = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${malformedConnection.bearer}`,
      headers: { "content-type": "application/json", "x-gitlab-event": "System Hook" },
      payload: '{"object_kind":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(
      (await getGitlabConnectionSummary(app.db, malformedConnection.connectionId)).health.lastProcessingFailureCode,
    ).toBe("request_rejected");

    const limited = await connection(app, { isolatedOrg: true });
    for (let index = 0; index < 119; index += 1) {
      const response = await postWebhook(app, limited.bearer, { event_name: "test" });
      expect(response.statusCode).toBe(200);
    }
    const missingEventHeader = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${limited.bearer}`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ event_name: "test" }),
    });
    expect(missingEventHeader.statusCode).toBe(400);
    expect((await postWebhook(app, limited.bearer, { event_name: "test" })).statusCode).toBe(429);
    const rateLimitedBeforeJsonParsing = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${limited.bearer}`,
      headers: { "content-type": "application/json", "x-gitlab-event": "System Hook" },
      payload: '{"object_kind":',
    });
    expect(rateLimitedBeforeJsonParsing.statusCode).toBe(429);
    expect(
      (await getGitlabConnectionSummary(app.db, limited.connectionId)).health.lastProcessingFailureCode,
    ).toBeNull();
    expect((await postWebhook(app, malformedConnection.bearer, { event_name: "test" })).statusCode).toBe(200);

    const unknownSourceIp = "203.0.113.77";
    for (let index = 0; index < 119; index += 1) {
      const unknown = await app.inject({
        method: "POST",
        url: `/api/v1/webhooks/gitlab/invalid-${index}`,
        remoteAddress: unknownSourceIp,
      });
      expect(unknown.statusCode).toBe(404);
    }
    const unknownWellFormed = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/gitlab/${"x".repeat(43)}`,
      remoteAddress: unknownSourceIp,
    });
    expect(unknownWellFormed.statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/webhooks/gitlab/invalid-over-limit",
          remoteAddress: unknownSourceIp,
        })
      ).statusCode,
    ).toBe(429);
    expect(
      (
        await postWebhook(
          app,
          malformedConnection.bearer,
          { event_name: "test" },
          {
            remoteAddress: unknownSourceIp,
          },
        )
      ).statusCode,
    ).toBe(200);
  }, 30_000);

  it("redacts unmatched webhook bearer span names and requires direct human membership for follow writes", async () => {
    expect(
      formatHttpSpanName({
        method: "POST",
        url: "/api/v1/webhooks/gitlab/sensitive-bearer/extra?token=also-sensitive",
      }),
    ).toBe("POST /api/v1/webhooks/gitlab/***/extra");

    const app = getApp();
    const manager = await createTestAgent(app, { name: `managed-${randomUUID().slice(0, 8)}` });
    const created = await createGitlabConnection(app.db, {
      organizationId: manager.organizationId,
      memberId: manager.memberId,
      displayName: "Managed GitLab",
      instanceOrigin: "https://gitlab.internal",
    });
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: manager.organizationId,
      type: "group",
      metadata: {},
    });
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: manager.agent.uuid,
      role: "member",
      accessMode: "speaker",
    });
    const follow = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/chats/${chatId}/gitlab-entities`,
        headers: { authorization: `Bearer ${manager.accessToken}` },
        payload: {
          connectionId: created.connectionId,
          entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/42",
        },
      });
    expect((await follow()).statusCode).toBe(404);
    await app.db.insert(chatMembership).values({
      chatId,
      agentId: manager.humanAgentUuid,
      role: "member",
      accessMode: "speaker",
    });
    await app.db
      .update(agents)
      .set({ delegateMention: manager.agent.uuid })
      .where(eq(agents.uuid, manager.humanAgentUuid));
    const directFollow = await follow();
    expect(directFollow.statusCode).toBe(201);
    const malformedEncoding = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chatId}/gitlab-entities`,
      headers: { authorization: `Bearer ${manager.accessToken}` },
      payload: {
        connectionId: created.connectionId,
        entityUrl: "https://gitlab.internal/Acme/%E0%A4/-/merge_requests/43",
      },
    });
    expect(malformedEncoding.statusCode).toBe(400);
    expect(JSON.stringify(directFollow.json())).not.toMatch(
      /connectionId|organizationId|declaredByAgentId|humanAgentId|delegateAgentId|identityLinkId|mappingId/,
    );
    const compatibleList = await app.inject({
      method: "GET",
      url: `/api/v1/chats/${chatId}/gitlab-entities`,
      headers: { authorization: `Bearer ${manager.accessToken}` },
    });
    expect(compatibleList.statusCode).toBe(200);
    expect(compatibleList.json()).toMatchObject({
      entities: [
        {
          id: expect.any(String),
          organizationId: manager.organizationId,
          connectionId: created.connectionId,
          entityIid: 42,
        },
      ],
      items: [{ entityIid: 42, entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/42" }],
    });
    expect(JSON.stringify(compatibleList.json().items)).not.toMatch(
      /connectionId|organizationId|declaredByAgentId|humanAgentId|delegateAgentId|identityLinkId|mappingId/,
    );
    const canonicalDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/chats/${chatId}/gitlab-entities?entity=${encodeURIComponent(
        "https://gitlab.internal/Acme/API/-/merge_requests/42",
      )}`,
      headers: { authorization: `Bearer ${manager.accessToken}` },
    });
    expect(canonicalDelete.statusCode).toBe(200);
    expect(canonicalDelete.json()).toEqual({ removed: 1 });

    const followLegacyAlias = async (iid: number) =>
      app.inject({
        method: "POST",
        url: `/api/v1/chats/${chatId}/gitlab-entities`,
        headers: { authorization: `Bearer ${manager.accessToken}` },
        payload: {
          connectionId: created.connectionId,
          entityUrl: `https://gitlab.internal/Acme/API/-/merge_requests/${iid}`,
        },
      });
    expect((await followLegacyAlias(44)).statusCode).toBe(201);
    const [mapping] = await app.db
      .select({ id: gitlabEntityChatMappings.id })
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.chatId, chatId));
    if (!mapping) throw new Error("GitLab mapping missing");
    const legacyDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/chats/${chatId}/gitlab-entities?mappingId=${mapping.id}`,
      headers: { authorization: `Bearer ${manager.accessToken}` },
    });
    expect(legacyDelete.statusCode).toBe(200);
    expect(legacyDelete.json()).toEqual({ removed: 1 });

    expect((await followLegacyAlias(45)).statusCode).toBe(201);
    const [protectedMapping] = await app.db
      .select({ id: gitlabEntityChatMappings.id })
      .from(gitlabEntityChatMappings)
      .where(eq(gitlabEntityChatMappings.chatId, chatId));
    if (!protectedMapping) throw new Error("GitLab protected mapping missing");
    await app.db
      .delete(chatMembership)
      .where(and(eq(chatMembership.chatId, chatId), eq(chatMembership.agentId, manager.humanAgentUuid)));
    const supervisorDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/chats/${chatId}/gitlab-entities?mappingId=${protectedMapping.id}`,
      headers: { authorization: `Bearer ${manager.accessToken}` },
    });
    expect(supervisorDelete.statusCode).toBe(404);
  });

  it("serializes legacy mapping-id unfollow with pending activation", async () => {
    const app = getApp();
    const first = await connection(app);
    const chatId = `chat_${randomUUID()}`;
    await app.db.insert(chats).values({
      id: chatId,
      organizationId: first.admin.organizationId,
      type: "group",
      metadata: {},
    });
    const pending = await declareGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/47",
    });
    if (!pending) throw new Error("pending GitLab mapping missing");
    const identityLinkId = `identity-${randomUUID()}`;
    await app.db.insert(gitlabIdentityLinks).values({
      id: identityLinkId,
      organizationId: first.admin.organizationId,
      membershipId: first.admin.memberId,
      connectionId: first.connectionId,
      displayUsername: "reviewer.one",
      normalizedUsername: "reviewer.one",
      state: "active",
    });
    await app.db.insert(gitlabEntityChatMappings).values({
      id: `identity-route-${randomUUID()}`,
      organizationId: first.admin.organizationId,
      connectionId: first.connectionId,
      chatId,
      boundVia: "identity_target",
      identityLinkId,
      declaredByAgentId: first.followAgentId,
      humanAgentId: first.admin.humanAgentUuid,
      delegateAgentId: first.followAgentId,
      attentionMode: "paired",
      attentionBackfillVersion: 1,
      active: true,
      entityType: "pull_request",
      entityIid: 47,
      projectId: 501,
      projectPath: "Acme/API",
      projectPathNormalized: "acme/api",
      entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/47",
      title: "Personnel route",
      entityState: "open",
    });

    let ingressLocked!: () => void;
    let releaseIngress!: () => void;
    const ingressLock = new Promise<void>((resolve) => {
      ingressLocked = resolve;
    });
    const ingressRelease = new Promise<void>((resolve) => {
      releaseIngress = resolve;
    });
    const activating = withGitlabIngressFence(
      app.db,
      first.connectionId,
      hashGitlabUrlBearer(first.bearer),
      async (tx) => {
        ingressLocked();
        await ingressRelease;
        return observeGitlabEntityAndResolveFollowers(tx, first.connectionId, {
          entityType: "pull_request",
          entityIid: 47,
          projectId: 501,
          projectPath: "Acme/API",
          entityUrl: "https://gitlab.internal/Acme/API/-/merge_requests/47",
          title: "Activated while unfollowing",
          entityState: "open",
        });
      },
    );
    await ingressLock;

    let unfollowSettled = false;
    const unfollowing = removeGitlabEntityFollow(app.db, {
      organizationId: first.admin.organizationId,
      chatId,
      mappingId: pending.id,
    }).finally(() => {
      unfollowSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(unfollowSettled).toBe(false);

    releaseIngress();
    await activating;
    await expect(unfollowing).resolves.toBe(1);
    const active = await app.db
      .select({ id: gitlabEntityChatMappings.id, boundVia: gitlabEntityChatMappings.boundVia })
      .from(gitlabEntityChatMappings)
      .where(
        and(
          eq(gitlabEntityChatMappings.chatId, chatId),
          eq(gitlabEntityChatMappings.entityIid, 47),
          eq(gitlabEntityChatMappings.active, true),
        ),
      );
    expect(active).toEqual([expect.objectContaining({ boundVia: "identity_target" })]);
  });
});
