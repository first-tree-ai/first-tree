import { randomUUID } from "node:crypto";
import { type DataExportRecord, dataExportRecordSchema } from "@first-tree/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { agentConfigs } from "../db/schema/agent-configs.js";
import { agentResourceBindings } from "../db/schema/agent-resource-bindings.js";
import { agents } from "../db/schema/agents.js";
import { attachments } from "../db/schema/attachments.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { inboxEntries } from "../db/schema/inbox-entries.js";
import { members } from "../db/schema/members.js";
import { messages } from "../db/schema/messages.js";
import { organizations } from "../db/schema/organizations.js";
import { createAgent } from "../services/agents/identity.js";
import { createAttachment } from "../services/attachment.js";
import { uuidv7 } from "../uuid.js";
import { createTestAdmin, useTestApp } from "./helpers.js";

type Admin = Awaited<ReturnType<typeof createTestAdmin>>;
type Target = { organizationId: string; memberId: string; humanAgentId: string };

const SECRET = "do-not-export-this-value";

/** A second Team for the same user stands in for the self-hosted deployment. */
async function createTargetTeam(app: FastifyInstance, userId: string, maxAgents = 0): Promise<Target> {
  const organizationId = uuidv7();
  const memberId = uuidv7();
  await app.db
    .insert(organizations)
    .values({ id: organizationId, name: `target-${randomUUID().slice(0, 8)}`, displayName: "Target", maxAgents });
  const human = await app.db.transaction(async (tx) => {
    const created = await createAgent(tx as unknown as typeof app.db, {
      name: "target-owner",
      type: "human",
      displayName: "Target Owner",
      managerId: memberId,
      organizationId,
    });
    await tx.insert(members).values({ id: memberId, userId, organizationId, agentId: created.uuid, role: "member" });
    return created;
  });
  return { organizationId, memberId, humanAgentId: human.uuid };
}

async function seedHistory(app: FastifyInstance, admin: Admin, other: Admin) {
  const agentName = `helper-${randomUUID().slice(0, 8)}`;
  const agent = await createAgent(app.db, {
    name: agentName,
    type: "agent",
    displayName: "Helper",
    managerId: admin.memberId,
  });
  const [config] = await app.db.select().from(agentConfigs).where(eq(agentConfigs.agentId, agent.uuid));
  if (!config) throw new Error("config missing");
  await app.db
    .update(agentConfigs)
    .set({ payload: { ...config.payload, env: [{ key: "TOKEN", value: SECRET, sensitive: true }] } })
    .where(eq(agentConfigs.agentId, agent.uuid));
  await app.db.insert(agentResourceBindings).values({
    id: uuidv7(),
    organizationId: admin.organizationId,
    agentId: agent.uuid,
    type: "prompt",
    mode: "include",
    inlinePromptBody: "Always answer briefly.",
    createdBy: admin.memberId,
    updatedBy: admin.memberId,
  });
  const image = await createAttachment(
    app.db,
    {
      organizationId: admin.organizationId,
      mimeType: "image/png",
      filename: "shot.png",
      body: Buffer.from("image-bytes"),
      uploadedBy: admin.humanAgentUuid,
    },
    { maxOrganizationAttachments: 10_000 },
  );

  const chatId = uuidv7();
  const activityAt = new Date("2026-01-02T03:04:05.000Z");
  await app.db.insert(chats).values({
    id: chatId,
    organizationId: admin.organizationId,
    type: "group",
    topic: "Release plan",
    metadata: { source: "github", entityType: "issue", entityKey: "o/r#1", contextTreeReviewer: true },
    lastMessageAt: activityAt,
    lastMessagePreview: "done",
    activityAt,
  });
  await app.db.insert(chatMembership).values(
    [admin.humanAgentUuid, agent.uuid, other.humanAgentUuid].map((agentId, index) => ({
      chatId,
      agentId,
      role: index === 0 ? "owner" : "member",
      accessMode: "speaker",
    })),
  );
  const questionId = uuidv7();
  await app.db.insert(messages).values([
    {
      id: questionId,
      chatId,
      senderId: admin.humanAgentUuid,
      format: "text",
      content: "hello",
      metadata: { mentions: [agent.uuid], cronTrigger: { jobId: "x" }, contextReviewRunId: "y" },
      source: "web",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
    {
      id: uuidv7(),
      chatId,
      senderId: agent.uuid,
      format: "file",
      content: { imageId: image.id, mimeType: "image/png", filename: "shot.png" },
      inReplyTo: questionId,
      source: "api",
      createdAt: new Date("2026-01-01T00:00:01.000Z"),
    },
    { id: uuidv7(), chatId, senderId: other.humanAgentUuid, format: "text", content: "done", source: "web" },
  ]);

  // A chat of the other member only. It must never leave with this export.
  const privateChatId = uuidv7();
  await app.db.insert(chats).values({ id: privateChatId, organizationId: admin.organizationId, topic: "Private" });
  await app.db
    .insert(chatMembership)
    .values({ chatId: privateChatId, agentId: other.humanAgentUuid, role: "owner", accessMode: "speaker" });
  await app.db.insert(messages).values({
    id: uuidv7(),
    chatId: privateChatId,
    senderId: other.humanAgentUuid,
    format: "text",
    content: "private words",
    source: "web",
  });
  return { agent, agentName, chatId, imageId: image.id };
}

function exportData(app: FastifyInstance, caller: Admin, orgId = caller.organizationId) {
  return app.inject({
    method: "GET",
    url: `/api/v1/orgs/${orgId}/data-transfer/export`,
    headers: { authorization: `Bearer ${caller.accessToken}` },
  });
}

function importData(app: FastifyInstance, caller: Admin, orgId: string, payload: string) {
  return app.inject({
    method: "POST",
    url: `/api/v1/orgs/${orgId}/data-transfer/import`,
    headers: { authorization: `Bearer ${caller.accessToken}`, "content-type": "application/octet-stream" },
    payload: Buffer.from(payload),
  });
}

function parseRecords(body: string): DataExportRecord[] {
  return body
    .trimEnd()
    .split("\n")
    .map((line) => dataExportRecordSchema.parse(JSON.parse(line)));
}

function toFile(records: unknown[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}

describe("data transfer", () => {
  const getApp = useTestApp();

  it("exports only the caller's history, without secrets", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const other = await createTestAdmin(app);
    const seeded = await seedHistory(app, admin, other);

    const res = await exportData(app, admin);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="first-tree-export-.*\.ndjson"/);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toContain("private words");

    const records = parseRecords(res.body);
    expect(records[0]?.type).toBe("header");
    expect(records.at(-1)).toEqual({
      type: "end",
      counts: { agents: 2, chats: 1, messages: 3, attachments: 1, documents: 0, skills: 0 },
    });
    const helper = records.find((record) => record.type === "agent" && record.id === seeded.agent.uuid);
    expect(helper).toMatchObject({ managed: { name: seeded.agentName, prompt: "Always answer briefly." } });
    const otherHuman = records.find((record) => record.type === "agent" && record.id === other.humanAgentUuid);
    expect(otherHuman).toMatchObject({ agentType: "human", managed: null });
  });

  it("imports into another Team, keeps references, and is safe to repeat", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const other = await createTestAdmin(app);
    const seeded = await seedHistory(app, admin, other);
    const file = (await exportData(app, admin)).body;
    const target = await createTargetTeam(app, admin.userId);

    const first = await importData(app, admin, target.organizationId, file);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({
      agents: { created: 2, skipped: 0 },
      chats: { created: 1, skipped: 0 },
      messages: { created: 3, skipped: 0 },
      attachments: { created: 1, skipped: 0, failed: 0 },
      documents: { created: 0, skipped: 0, disabled: 0 },
      skills: { created: 0, skipped: 0, failed: 0, forbidden: 0 },
    });

    const [chat] = await app.db.select().from(chats).where(eq(chats.organizationId, target.organizationId));
    if (!chat) throw new Error("imported chat missing");
    expect(chat.id).not.toBe(seeded.chatId);
    expect(chat.topic).toBe("Release plan");
    expect(chat.metadata).toEqual({ source: "github", entityType: "issue", entityKey: "o/r#1" });

    const [helper] = await app.db
      .select()
      .from(agents)
      .where(and(eq(agents.organizationId, target.organizationId), eq(agents.name, seeded.agentName)));
    if (!helper) throw new Error("imported agent missing");
    expect(helper).toMatchObject({
      status: "active",
      visibility: "private",
      managerId: target.memberId,
      clientId: null,
    });
    const [binding] = await app.db
      .select()
      .from(agentResourceBindings)
      .where(eq(agentResourceBindings.agentId, helper.uuid));
    expect(binding?.inlinePromptBody).toBe("Always answer briefly.");

    const rows = await app.db.select().from(messages).where(eq(messages.chatId, chat.id)).orderBy(messages.createdAt);
    expect(rows).toHaveLength(3);
    const [question, picture, closing] = rows;
    expect(question).toMatchObject({ senderId: target.humanAgentId, content: "hello" });
    // The mention follows the agent; server-owned markers do not travel.
    expect(question?.metadata).toEqual({ mentions: [helper.uuid] });
    expect(picture).toMatchObject({ senderId: helper.uuid, inReplyTo: question?.id });
    const [placeholder] = await app.db
      .select()
      .from(agents)
      .where(eq(agents.uuid, closing?.senderId ?? ""));
    expect(placeholder).toMatchObject({ status: "deleted", organizationId: target.organizationId, name: null });

    const [image] = await app.db
      .select()
      .from(attachments)
      .where(eq(attachments.organizationId, target.organizationId));
    expect(image?.data?.toString()).toBe("image-bytes");
    expect(picture?.content).toMatchObject({ imageId: image?.id });
    // History must not wake an agent.
    expect(await app.db.select().from(inboxEntries).where(eq(inboxEntries.chatId, chat.id))).toHaveLength(0);

    const visible = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${target.organizationId}/chats`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(visible.statusCode).toBe(200);
    expect(visible.body).toContain(chat.id);

    // The member can continue the conversation.
    const sent = await app.inject({
      method: "POST",
      url: `/api/v1/chats/${chat.id}/messages`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { format: "text", content: "next step", metadata: { mentions: [helper.uuid] } },
    });
    expect(sent.statusCode, sent.body).toBe(201);

    const second = await importData(app, admin, target.organizationId, file);
    expect(second.json()).toEqual({
      agents: { created: 0, skipped: 2 },
      chats: { created: 0, skipped: 1 },
      messages: { created: 0, skipped: 3 },
      attachments: { created: 0, skipped: 1, failed: 0 },
      documents: { created: 0, skipped: 0, disabled: 0 },
      skills: { created: 0, skipped: 0, failed: 0, forbidden: 0 },
    });
  });

  it("keeps the name unique when the target Team already uses it", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const other = await createTestAdmin(app);
    const seeded = await seedHistory(app, admin, other);
    const file = (await exportData(app, admin)).body;
    const target = await createTargetTeam(app, admin.userId);
    await createAgent(app.db, {
      name: seeded.agentName,
      type: "agent",
      displayName: "Taken",
      managerId: target.memberId,
    });

    expect((await importData(app, admin, target.organizationId, file)).statusCode).toBe(200);
    const names = await app.db
      .select({ name: agents.name })
      .from(agents)
      .where(and(eq(agents.organizationId, target.organizationId), eq(agents.displayName, "Helper")));
    expect(names).toEqual([{ name: `${seeded.agentName}-2` }]);
  });

  it("enforces the Team agent limit", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    await seedHistory(app, admin, await createTestAdmin(app));
    const file = (await exportData(app, admin)).body;
    const target = await createTargetTeam(app, admin.userId, 1);
    const res = await importData(app, admin, target.organizationId, file);
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("agent limit");
  });

  it("never writes to rows that a crafted file names", async () => {
    const app = getApp();
    const attacker = await createTestAdmin(app);
    const victim = await createTestAdmin(app);
    const seeded = await seedHistory(app, victim, attacker);
    const target = await createTargetTeam(app, attacker.userId);
    const now = new Date().toISOString();
    const messageId = uuidv7();
    const before = await app.db.select().from(messages).where(eq(messages.chatId, seeded.chatId));

    const res = await importData(
      app,
      attacker,
      target.organizationId,
      toFile([
        {
          type: "header",
          format: "first-tree-export",
          version: 1,
          exportedAt: now,
          source: { organizationId: "elsewhere", organizationName: "", humanAgentId: uuidv7() },
        },
        {
          type: "chat",
          id: seeded.chatId,
          chatType: "group",
          topic: "taken over",
          description: null,
          descriptionUpdatedAt: null,
          origin: null,
          lastMessageAt: null,
          lastMessagePreview: null,
          activityAt: "2099-01-01T00:00:00.000Z",
          createdAt: now,
          speakers: [{ agentId: victim.humanAgentUuid, role: "owner" }],
          engagementStatus: "active",
          pinnedAt: null,
          openRequestCount: 0,
        },
        {
          type: "message",
          id: messageId,
          chatId: seeded.chatId,
          senderId: victim.humanAgentUuid,
          senderKind: "member",
          format: "text",
          content: "forged\u0000",
          metadata: {},
          inReplyTo: null,
          source: "web",
          createdAt: now,
        },
        { type: "end", counts: { agents: 0, chats: 1, messages: 1, attachments: 0 } },
      ]),
    );
    expect(res.statusCode, res.body).toBe(200);

    const [original] = await app.db.select().from(chats).where(eq(chats.id, seeded.chatId));
    expect(original?.topic).toBe("Release plan");
    expect(await app.db.select().from(messages).where(eq(messages.chatId, seeded.chatId))).toHaveLength(before.length);
    const targetChats = await app.db
      .select({ id: chats.id })
      .from(chats)
      .where(eq(chats.organizationId, target.organizationId));
    const forged = await app.db
      .select()
      .from(messages)
      .where(
        inArray(
          messages.chatId,
          targetChats.map((row) => row.id),
        ),
      );
    expect(forged).toHaveLength(1);
    expect(forged[0]?.content).toBe("forged");
    expect(forged[0]?.senderId).not.toBe(victim.humanAgentUuid);
  });

  it("rejects wrong, incomplete, and same-Team files", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    await seedHistory(app, admin, await createTestAdmin(app));
    const file = (await exportData(app, admin)).body;
    const target = await createTargetTeam(app, admin.userId);

    const cases: [string, string, string][] = [
      [target.organizationId, "not json\n", "not valid JSON"],
      [target.organizationId, '{"hello":"world"}\n', "not a First Tree export"],
      [target.organizationId, file.trimEnd().split("\n").slice(0, -1).join("\n"), "incomplete"],
      [admin.organizationId, file, "current Team"],
    ];
    for (const [orgId, payload, reason] of cases) {
      const res = await importData(app, admin, orgId, payload);
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain(reason);
    }
    // The interrupted import can continue with the complete file.
    expect((await importData(app, admin, target.organizationId, file)).statusCode).toBe(200);
  });

  it("denies callers who are not members of the Team", async () => {
    const app = getApp();
    const admin = await createTestAdmin(app);
    const outsider = await createTestAdmin(app);
    const target = await createTargetTeam(app, admin.userId);
    expect((await exportData(app, outsider, target.organizationId)).statusCode).toBe(403);
    expect((await importData(app, outsider, target.organizationId, "x\n")).statusCode).toBe(403);
  });
});

describe("sunset notice config", () => {
  const getApp = useTestApp({ sunsetAt: "2026-12-31T00:00:00Z" });

  it("publishes the shutdown time without authentication", async () => {
    const res = await getApp().inject({ method: "GET", url: "/api/v1/bootstrap/config" });
    expect(res.json()).toMatchObject({ sunsetAt: "2026-12-31T00:00:00Z" });
  });
});
