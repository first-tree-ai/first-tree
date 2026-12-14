import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { agentChatSessions } from "../db/schema/agent-chat-sessions.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { members } from "../db/schema/members.js";
import { messages } from "../db/schema/messages.js";
import { createAgent } from "../services/agents/identity.js";
import { createAdminContext, seedClient, useTestApp } from "./helpers.js";

vi.mock("../services/chat/read-model.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/chat/read-model.js")>();
  return {
    ...actual,
    extractChatSummary: (content: unknown, maxLen?: number) => {
      const text =
        typeof content === "object" && content !== null && "text" in content
          ? String((content as { text: unknown }).text)
          : "";
      if (text === "POISON") {
        throw new Error("hydrated a session that authorization should have removed");
      }
      return actual.extractChatSummary(content, maxLen);
    },
  };
});

describe("GET /agents/:uuid/sessions — authorization and pagination", () => {
  const getApp = useTestApp();

  type SessionItem = {
    agentId: string;
    chatId: string;
    state: string;
    summary: string | null;
    topic: string | null;
  };
  type ListPage = { items: SessionItem[]; nextCursor: string | null };

  async function seedChat(app: FastifyInstance, organizationId: string, topic: string): Promise<string> {
    const id = `chat-${randomUUID().slice(0, 8)}`;
    await app.db.insert(chats).values({ id, organizationId, type: "group", topic });
    return id;
  }

  async function seedSession(app: FastifyInstance, agentId: string, chatId: string, updatedAt?: Date): Promise<void> {
    await app.db.insert(agentChatSessions).values({
      agentId,
      chatId,
      state: "active",
      ...(updatedAt ? { updatedAt } : {}),
    });
  }

  async function seedSpeaker(app: FastifyInstance, chatId: string, agentId: string): Promise<void> {
    await app.db
      .insert(chatMembership)
      .values({ chatId, agentId, role: "member", accessMode: "speaker" })
      .onConflictDoNothing();
  }

  async function seedFirstMessage(app: FastifyInstance, chatId: string, senderId: string, text: string): Promise<void> {
    await app.db.insert(messages).values({
      id: `msg-${randomUUID().slice(0, 8)}`,
      chatId,
      senderId,
      format: "text",
      content: { text },
      source: "api",
    });
  }

  async function createMember(
    app: FastifyInstance,
    admin: Awaited<ReturnType<typeof createAdminContext>>,
    displayName: string,
  ) {
    const username = `member-${randomUUID().slice(0, 8)}`;
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/orgs/${admin.organizationId}/members`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { username, displayName, role: "member" },
    });
    const created = createRes.json<{ id: string; password: string; agentId: string }>();
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username, password: created.password },
    });
    const { accessToken } = loginRes.json<{ accessToken: string }>();
    const [member] = await app.db
      .select({ userId: members.userId, organizationId: members.organizationId })
      .from(members)
      .where(eq(members.id, created.id))
      .limit(1);
    if (!member) throw new Error("member missing after creation");
    const clientId = await seedClient(app, member.userId, member.organizationId);
    return { memberId: created.id, humanAgentId: created.agentId, accessToken, clientId };
  }

  async function listSessions(
    app: FastifyInstance,
    accessToken: string,
    agentId: string,
    query = "",
  ): Promise<{ statusCode: number; body: ListPage | SessionItem[] }> {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/agents/${agentId}/sessions${query}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return {
      statusCode: res.statusCode,
      body: res.json<ListPage | SessionItem[]>(),
    };
  }

  function encodeCursor(updatedAtText: string, chatId: string): string {
    return Buffer.from(`v1|${updatedAtText}|${chatId}`, "utf8").toString("base64url");
  }

  it("filters unauthorized sessions in SQL before hydrating summaries", async () => {
    const app = getApp();
    const admin = await createAdminContext(app);
    const viewer = await createMember(app, admin, "Session Viewer");
    const outsider = await createMember(app, admin, "Session Outsider");

    const targetAgent = await createAgent(app.db, {
      name: `target-${randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Target Agent",
      managerId: admin.memberId,
      clientId: admin.clientId,
    });

    const visibleChatId = await seedChat(app, admin.organizationId, "visible topic");
    await seedSpeaker(app, visibleChatId, viewer.humanAgentId);
    await seedSpeaker(app, visibleChatId, targetAgent.uuid);
    await seedFirstMessage(app, visibleChatId, viewer.humanAgentId, "visible first message");
    await seedSession(app, targetAgent.uuid, visibleChatId);

    const hiddenChatId = await seedChat(app, admin.organizationId, "hidden topic");
    await seedSpeaker(app, hiddenChatId, outsider.humanAgentId);
    await seedSpeaker(app, hiddenChatId, targetAgent.uuid);
    await seedFirstMessage(app, hiddenChatId, outsider.humanAgentId, "POISON");
    await seedSession(app, targetAgent.uuid, hiddenChatId);

    // Supervision alone does not grant this endpoint's chat access: the
    // viewer's human agent must be a speaker, matching the legacy behavior.
    const supervisedAgent = await createAgent(app.db, {
      name: `supervised-${randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Supervised Agent",
      managerId: viewer.memberId,
      clientId: viewer.clientId,
    });
    const supervisedChatId = await seedChat(app, admin.organizationId, "supervised topic");
    await seedSpeaker(app, supervisedChatId, supervisedAgent.uuid);
    await seedSpeaker(app, supervisedChatId, outsider.humanAgentId);
    await seedFirstMessage(app, supervisedChatId, outsider.humanAgentId, "POISON");
    await seedSession(app, targetAgent.uuid, supervisedChatId);

    const res = await listSessions(app, viewer.accessToken, targetAgent.uuid, "?limit=50");
    expect(res.statusCode).toBe(200);
    if (Array.isArray(res.body)) throw new Error("expected a paginated session page");
    expect(res.body.items.map((item) => item.chatId)).toEqual([visibleChatId]);
    expect(res.body.items[0]).toMatchObject({
      agentId: targetAgent.uuid,
      summary: "visible first message",
      topic: "visible topic",
    });
  });

  it("paginates by (updated_at, chat_id), keeps the legacy array shape, and rejects bad cursors", async () => {
    const app = getApp();
    const admin = await createAdminContext(app);
    const agent = await createAgent(app.db, {
      name: `page-${randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Page Agent",
      managerId: admin.memberId,
      clientId: admin.clientId,
    });

    const rows = [
      { chatId: await seedChat(app, admin.organizationId, "newest"), updatedAt: new Date("2026-01-03T00:00:00Z") },
      { chatId: await seedChat(app, admin.organizationId, "tie a"), updatedAt: new Date("2026-01-02T00:00:00Z") },
      { chatId: await seedChat(app, admin.organizationId, "tie b"), updatedAt: new Date("2026-01-02T00:00:00Z") },
      { chatId: await seedChat(app, admin.organizationId, "oldest"), updatedAt: new Date("2026-01-01T00:00:00Z") },
    ];
    for (const row of rows) {
      await seedSession(app, agent.uuid, row.chatId, row.updatedAt);
    }
    const expected = [...rows]
      .sort(
        (a, b) =>
          b.updatedAt.getTime() - a.updatedAt.getTime() || (a.chatId < b.chatId ? 1 : a.chatId > b.chatId ? -1 : 0),
      )
      .map((row) => row.chatId);

    const page1 = await listSessions(app, admin.accessToken, agent.uuid, "?limit=2");
    expect(page1.statusCode).toBe(200);
    if (Array.isArray(page1.body)) throw new Error("expected a paginated session page");
    expect(page1.body.items.map((item) => item.chatId)).toEqual(expected.slice(0, 2));
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await listSessions(
      app,
      admin.accessToken,
      agent.uuid,
      `?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor ?? "")}`,
    );
    expect(page2.statusCode).toBe(200);
    if (Array.isArray(page2.body)) throw new Error("expected a paginated session page");
    expect(page2.body.items.map((item) => item.chatId)).toEqual(expected.slice(2));
    expect(page2.body.nextCursor).toBeNull();

    const legacy = await listSessions(app, admin.accessToken, agent.uuid);
    expect(legacy.statusCode).toBe(200);
    expect(Array.isArray(legacy.body)).toBe(true);
    if (!Array.isArray(legacy.body)) throw new Error("expected the legacy array response");
    expect(legacy.body.map((item) => item.chatId)).toEqual(expected);

    const badCursor = await listSessions(app, admin.accessToken, agent.uuid, "?limit=2&cursor=not-a-cursor");
    expect(badCursor.statusCode).toBe(400);
  });

  it("rejects calendar-invalid cursor timestamps without reaching PostgreSQL", async () => {
    const app = getApp();
    const admin = await createAdminContext(app);
    const agent = await createAgent(app.db, {
      name: `bad-cursor-${randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Bad Cursor Agent",
      managerId: admin.memberId,
      clientId: admin.clientId,
    });
    const chatId = await seedChat(app, admin.organizationId, "cursor validation");

    const invalidTimestamps = [
      "2026-02-30",
      "2026-02-30 00:00:00+00",
      "2026-02-29 00:00:00+00",
      "2026-13-01 00:00:00+00",
      "2026-01-01 24:00:00+00",
      "2026-01-01 00:00:00+16",
    ];
    for (const timestamp of invalidTimestamps) {
      const cursor = encodeCursor(timestamp, chatId);
      const res = await listSessions(
        app,
        admin.accessToken,
        agent.uuid,
        `?limit=2&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(res.statusCode, timestamp).toBe(400);
    }

    const leapCursor = encodeCursor("2024-02-29 00:00:00+00", chatId);
    const leap = await listSessions(
      app,
      admin.accessToken,
      agent.uuid,
      `?limit=2&cursor=${encodeURIComponent(leapCursor)}`,
    );
    expect(leap.statusCode).toBe(200);
  });

  it("keeps sub-millisecond updated_at rows when paging one row at a time", async () => {
    const app = getApp();
    const admin = await createAdminContext(app);
    const agent = await createAgent(app.db, {
      name: `micro-${randomUUID().slice(0, 6)}`,
      type: "agent",
      displayName: "Microsecond Agent",
      managerId: admin.memberId,
      clientId: admin.clientId,
    });

    const rows = [
      { chatId: await seedChat(app, admin.organizationId, "micro newest"), updatedAt: "2026-01-02 00:00:00.123456+00" },
      { chatId: await seedChat(app, admin.organizationId, "micro middle"), updatedAt: "2026-01-02 00:00:00.123200+00" },
      { chatId: await seedChat(app, admin.organizationId, "micro oldest"), updatedAt: "2026-01-02 00:00:00.100000+00" },
    ];
    for (const row of rows) {
      await seedSession(app, agent.uuid, row.chatId);
      await app.db.execute(
        sql`UPDATE agent_chat_sessions
            SET updated_at = ${row.updatedAt}::timestamptz
            WHERE agent_id = ${agent.uuid} AND chat_id = ${row.chatId}`,
      );
    }
    const expected = rows.map((row) => row.chatId);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
      const query: string = `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await listSessions(app, admin.accessToken, agent.uuid, query);
      expect(page.statusCode).toBe(200);
      if (Array.isArray(page.body)) throw new Error("expected a paginated session page");
      expect(page.body.items).toHaveLength(1);
      seen.push(page.body.items[0]?.chatId ?? "");
      cursor = page.body.nextCursor;
    }

    expect(seen).toEqual(expected);
    expect(cursor).toBeNull();
  });
});
