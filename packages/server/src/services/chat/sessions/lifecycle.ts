import type { SessionState } from "@first-tree/shared";
import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import type { Database } from "../../../db/connection.js";
import { agentChatSessions } from "../../../db/schema/agent-chat-sessions.js";
import { agentPresence } from "../../../db/schema/agent-presence.js";
import { agents } from "../../../db/schema/agents.js";
import { chatMembership } from "../../../db/schema/chat-membership.js";
import { chats } from "../../../db/schema/chats.js";
import { inboxEntries } from "../../../db/schema/inbox-entries.js";
import { messages } from "../../../db/schema/messages.js";
import { sessionEvents } from "../../../db/schema/session-events.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../../errors.js";
import type { Notifier } from "../../notifier.js";
import { agentRouteGuardSql } from "../../runtime/rpc/session-command.js";
import { extractChatSummary } from "../read-model.js";
import * as sessionEventService from "./events.js";

export type SessionListItem = {
  agentId: string;
  chatId: string;
  state: string;
  /**
   * Agent-global `agent_presence.runtime_state` copied onto every session
   * row for the same agent. NOT a per-session axis. Retained because admin
   * / roster views consume the aggregate; for per-(agent, chat) signals
   * read `state` (lifecycle) or `MeChatRow.liveActivity` (live working).
   *
   * @deprecated for per-session UI.
   */
  runtimeState: string | null;
  startedAt: string;
  lastActivityAt: string;
  messageCount: number;
  summary: string | null;
  topic: string | null;
};

export type OrgSessionListViewer = {
  role: "admin" | "member";
  memberId: string;
  humanAgentId: string;
};

export type AgentSessionListViewer = OrgSessionListViewer & {
  isManager: boolean;
  organizationId?: string;
};

export type AgentSessionListQuery = {
  state?: string;
  runtimeState?: string;
  limit?: number;
  cursor?: string;
};

export type SessionListPage = { items: SessionListItem[]; nextCursor: string | null };

const AGENT_SESSION_CURSOR_PREFIX = "v1";

type AgentSessionCursor = { updatedAtText: string; chatId: string };

const POSTGRES_TIMESTAMPTZ_TEXT =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?([+-])(\d{2})(?::(\d{2}))?$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leapYear ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isValidAgentSessionCursorTimestamp(value: string): boolean {
  const match = POSTGRES_TIMESTAMPTZ_TEXT.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[9]);
  const offsetMinute = match[10] === undefined ? 0 : Number(match[10]);

  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHour <= 15 &&
    offsetMinute <= 59
  );
}

function encodeAgentSessionCursor(updatedAtText: string, chatId: string): string {
  return Buffer.from(`${AGENT_SESSION_CURSOR_PREFIX}|${updatedAtText}|${chatId}`, "utf8").toString("base64url");
}

function decodeAgentSessionCursor(cursor: string): AgentSessionCursor {
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new BadRequestError(`Invalid cursor: ${cursor}`);
  }
  const parts = decoded.split("|");
  if (
    parts.length !== 3 ||
    parts[0] !== AGENT_SESSION_CURSOR_PREFIX ||
    !parts[1] ||
    !parts[2] ||
    !isValidAgentSessionCursorTimestamp(parts[1])
  ) {
    throw new BadRequestError(`Invalid cursor: ${cursor}`);
  }
  return { updatedAtText: parts[1], chatId: parts[2] };
}

function agentSessionCursorPredicate(cursor: AgentSessionCursor) {
  return sql`(${agentChatSessions.updatedAt} < ${cursor.updatedAtText}::timestamptz
    OR (${agentChatSessions.updatedAt} = ${cursor.updatedAtText}::timestamptz AND ${agentChatSessions.chatId} < ${cursor.chatId}))`;
}

function agentSessionChatAccessPredicate(viewer: AgentSessionListViewer) {
  return sql`EXISTS (
    SELECT 1
    FROM chat_membership session_cm
    WHERE session_cm.chat_id = ${chats.id}
      AND session_cm.agent_id = ${viewer.humanAgentId}
      AND session_cm.access_mode = 'speaker'
  )`;
}

function chatAccessPredicate(viewer: OrgSessionListViewer) {
  return sql`(
    EXISTS (
      SELECT 1
      FROM chat_membership direct_cm
      WHERE direct_cm.chat_id = ${chats.id}
        AND direct_cm.agent_id = ${viewer.humanAgentId}
    )
    OR EXISTS (
      SELECT 1
      FROM chat_membership managed_cm
      INNER JOIN agents managed_agent ON managed_agent.uuid = managed_cm.agent_id
      WHERE managed_cm.chat_id = ${chats.id}
        AND managed_cm.access_mode = 'speaker'
        AND managed_agent.manager_id = ${viewer.memberId}
    )
  )`;
}

async function accessibleChatIdSet(
  db: Database,
  viewer: OrgSessionListViewer,
  chatIds: string[],
): Promise<Set<string>> {
  const accessible = new Set<string>();
  if (chatIds.length === 0) return accessible;

  const directRows = await db
    .select({ chatId: chatMembership.chatId })
    .from(chatMembership)
    .where(and(inArray(chatMembership.chatId, chatIds), eq(chatMembership.agentId, viewer.humanAgentId)));
  for (const row of directRows) accessible.add(row.chatId);

  const supervisedRows = await db
    .select({ chatId: chatMembership.chatId })
    .from(chatMembership)
    .innerJoin(agents, eq(agents.uuid, chatMembership.agentId))
    .where(
      and(
        inArray(chatMembership.chatId, chatIds),
        eq(chatMembership.accessMode, "speaker"),
        eq(agents.managerId, viewer.memberId),
      ),
    );
  for (const row of supervisedRows) accessible.add(row.chatId);

  return accessible;
}

/** List sessions for a specific agent, with optional state filters. */
export async function listAgentSessionsPage(
  db: Database,
  agentId: string,
  viewer: AgentSessionListViewer,
  query: AgentSessionListQuery = {},
): Promise<SessionListPage> {
  const limit = query.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new BadRequestError("limit must be a positive integer");
  }
  const conditions = [eq(agentChatSessions.agentId, agentId)];
  if (query.state) {
    conditions.push(eq(agentChatSessions.state, query.state));
  } else {
    // Default: hide archived (evicted) rows from listings.
    conditions.push(ne(agentChatSessions.state, "evicted"));
  }
  if (!viewer.isManager && viewer.role !== "admin") {
    conditions.push(agentSessionChatAccessPredicate(viewer));
  }
  if (viewer.organizationId) {
    conditions.push(eq(chats.organizationId, viewer.organizationId));
  }
  if (query.cursor) {
    conditions.push(agentSessionCursorPredicate(decodeAgentSessionCursor(query.cursor)));
  }

  const runtimeState = await getAgentRuntimeState(db, agentId);
  if (query.runtimeState && runtimeState !== query.runtimeState) {
    return { items: [], nextCursor: null };
  }

  const rowsQuery = db
    .select({
      agentId: agentChatSessions.agentId,
      chatId: agentChatSessions.chatId,
      state: agentChatSessions.state,
      updatedAt: agentChatSessions.updatedAt,
      updatedAtText: sql<string>`${agentChatSessions.updatedAt}::text`,
      chatCreatedAt: chats.createdAt,
      chatTopic: chats.topic,
    })
    .from(agentChatSessions)
    .innerJoin(chats, eq(agentChatSessions.chatId, chats.id))
    .where(and(...conditions))
    .orderBy(desc(agentChatSessions.updatedAt), desc(agentChatSessions.chatId));

  const rows = limit === undefined ? await rowsQuery : await rowsQuery.limit(limit + 1);
  const hasMore = limit !== undefined && rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const items = await hydrateSessionRows(db, agentId, pageRows, runtimeState);
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    limit !== undefined && hasMore && last ? encodeAgentSessionCursor(last.updatedAtText, last.chatId) : null;

  return { items, nextCursor };
}

async function getAgentRuntimeState(db: Database, agentId: string): Promise<string | null> {
  const [presence] = await db
    .select({ runtimeState: agentPresence.runtimeState })
    .from(agentPresence)
    .where(eq(agentPresence.agentId, agentId))
    .limit(1);
  return presence?.runtimeState ?? null;
}

async function hydrateSessionRows(
  db: Database,
  agentId: string,
  rows: Array<{
    agentId: string;
    chatId: string;
    state: string;
    updatedAt: Date;
    chatCreatedAt: Date;
    chatTopic: string | null;
  }>,
  runtimeState: string | null,
): Promise<SessionListItem[]> {
  // Get message counts per chat in a single query
  const chatIds = rows.map((r) => r.chatId);
  const messageCounts =
    chatIds.length > 0
      ? await db
          .select({
            chatId: inboxEntries.chatId,
            count: sql<number>`count(*)::int`,
          })
          .from(inboxEntries)
          .where(
            and(
              eq(inboxEntries.inboxId, sql`(SELECT inbox_id FROM agents WHERE uuid = ${agentId})`),
              inArray(inboxEntries.chatId, chatIds),
            ),
          )
          .groupBy(inboxEntries.chatId)
      : [];

  const countMap = new Map(messageCounts.map((r) => [r.chatId, r.count]));

  // Get first message content per chat for summary
  const firstMessages =
    chatIds.length > 0
      ? await db
          .selectDistinctOn([messages.chatId], { chatId: messages.chatId, content: messages.content })
          .from(messages)
          .where(inArray(messages.chatId, chatIds))
          .orderBy(messages.chatId, messages.createdAt)
      : [];

  const summaryMap = new Map<string, string>();
  for (const row of firstMessages) {
    const summary = extractChatSummary(row.content);
    if (summary) {
      summaryMap.set(row.chatId, summary);
    }
  }

  return rows.map((r) => ({
    agentId: r.agentId,
    chatId: r.chatId,
    state: r.state,
    runtimeState,
    startedAt: r.chatCreatedAt.toISOString(),
    lastActivityAt: r.updatedAt.toISOString(),
    messageCount: countMap.get(r.chatId) ?? 0,
    summary: summaryMap.get(r.chatId) ?? null,
    topic: r.chatTopic ?? null,
  }));
}

/**
 * Legacy compatibility only for old tests/callers. Production paths must use
 * {@link listAgentSessionsPage} with a real viewer.
 */
export async function listAgentSessions(
  db: Database,
  agentId: string,
  filters?: { state?: string; runtimeState?: string; limit?: number; cursor?: string },
): Promise<SessionListItem[]> {
  const page = await listAgentSessionsPage(
    db,
    agentId,
    { role: "admin", memberId: "", humanAgentId: "", isManager: true },
    filters,
  );
  return page.items;
}

/** Get a single session's detail. */
export async function getSession(db: Database, agentId: string, chatId: string): Promise<SessionListItem> {
  const [row] = await db
    .select({
      agentId: agentChatSessions.agentId,
      chatId: agentChatSessions.chatId,
      state: agentChatSessions.state,
      updatedAt: agentChatSessions.updatedAt,
      chatCreatedAt: chats.createdAt,
      chatTopic: chats.topic,
    })
    .from(agentChatSessions)
    .innerJoin(chats, eq(agentChatSessions.chatId, chats.id))
    .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)))
    .limit(1);

  if (!row) throw new NotFoundError(`Session (${agentId}, ${chatId}) not found`);

  const [presence] = await db
    .select({ runtimeState: agentPresence.runtimeState })
    .from(agentPresence)
    .where(eq(agentPresence.agentId, agentId))
    .limit(1);

  // Count inbox entries for this session
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(inboxEntries)
    .where(
      and(
        eq(inboxEntries.inboxId, sql`(SELECT inbox_id FROM agents WHERE uuid = ${agentId})`),
        eq(inboxEntries.chatId, chatId),
      ),
    );

  // Get first message for summary
  const firstMsgRows = await db.execute<{ content: unknown }>(
    sql`SELECT content FROM messages WHERE chat_id = ${chatId} ORDER BY created_at ASC LIMIT 1`,
  );
  const firstMsg = firstMsgRows[0];
  const summary = firstMsg ? extractChatSummary(firstMsg.content) : null;

  return {
    agentId: row.agentId,
    chatId: row.chatId,
    state: row.state,
    runtimeState: presence?.runtimeState ?? null,
    startedAt: row.chatCreatedAt.toISOString(),
    lastActivityAt: row.updatedAt.toISOString(),
    messageCount: countRow?.count ?? 0,
    summary,
    topic: row.chatTopic ?? null,
  };
}

/**
 * List all sessions across all agents in one organization, with pagination.
 *
 * `organizationId` is a required positional parameter, not an optional
 * filter: it is the tenant boundary, and an omitted boundary must be a
 * compile error rather than a silently unscoped query.
 */
export async function listAllSessions(
  db: Database,
  organizationId: string,
  viewer: OrgSessionListViewer,
  limit: number,
  cursor?: string,
  filters?: { state?: string; agentId?: string },
): Promise<{ items: SessionListItem[]; nextCursor: string | null }> {
  // The boundary applies to BOTH tenant-owned tables this query exposes:
  // agent_chat_sessions has independent FKs to agents and chats with no DB
  // constraint tying their orgs together, so a stale or malicious client
  // reporting session:state for a foreign chatId could otherwise leak that
  // chat's topic/summary through the unconstrained chats join.
  const conditions = [eq(agents.organizationId, organizationId), eq(chats.organizationId, organizationId)];
  if (viewer.role !== "admin") {
    conditions.push(chatAccessPredicate(viewer));
  }
  if (filters?.state) {
    conditions.push(eq(agentChatSessions.state, filters.state));
  } else {
    // Default: hide archived (evicted) rows from listings.
    conditions.push(ne(agentChatSessions.state, "evicted"));
  }
  if (filters?.agentId) {
    conditions.push(eq(agentChatSessions.agentId, filters.agentId));
  }
  if (cursor) {
    const cursorDate = new Date(cursor);
    if (Number.isNaN(cursorDate.getTime())) {
      // An Invalid Date would otherwise reach Postgres as a malformed
      // timestamp parameter and surface as a 500.
      throw new BadRequestError(`Invalid cursor: ${cursor}`);
    }
    // `lt()` (not a raw sql`` fragment) so the Date goes through the
    // column's driver mapping — postgres-js rejects raw Date parameters.
    conditions.push(lt(agentChatSessions.updatedAt, cursorDate));
  }

  const rows = await db
    .select({
      agentId: agentChatSessions.agentId,
      chatId: agentChatSessions.chatId,
      state: agentChatSessions.state,
      updatedAt: agentChatSessions.updatedAt,
      chatCreatedAt: chats.createdAt,
      chatTopic: chats.topic,
    })
    .from(agentChatSessions)
    .innerJoin(chats, eq(agentChatSessions.chatId, chats.id))
    .innerJoin(agents, eq(agentChatSessions.agentId, agents.uuid))
    .where(and(...conditions))
    .orderBy(desc(agentChatSessions.updatedAt))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  // Batch-fetch runtimeState for all unique agents
  const agentIds = [...new Set(items.map((r) => r.agentId))];
  const presenceRows =
    agentIds.length > 0
      ? await db
          .select({ agentId: agentPresence.agentId, runtimeState: agentPresence.runtimeState })
          .from(agentPresence)
          .where(inArray(agentPresence.agentId, agentIds))
      : [];
  const runtimeMap = new Map(presenceRows.map((r) => [r.agentId, r.runtimeState]));

  // Batch-fetch first message per chat for summary (parity with listAgentSessions)
  const chatIds = [...new Set(items.map((r) => r.chatId))];
  const accessibleChatIds = await accessibleChatIdSet(db, viewer, chatIds);
  const visibleSummaryChatIds = chatIds.filter((chatId) => accessibleChatIds.has(chatId));
  const firstMessages =
    visibleSummaryChatIds.length > 0
      ? await db
          .selectDistinctOn([messages.chatId], { chatId: messages.chatId, content: messages.content })
          .from(messages)
          .where(inArray(messages.chatId, visibleSummaryChatIds))
          .orderBy(messages.chatId, messages.createdAt)
      : [];
  const summaryMap = new Map<string, string>();
  for (const row of firstMessages) {
    const summary = extractChatSummary(row.content);
    if (summary) summaryMap.set(row.chatId, summary);
  }

  const last = items[items.length - 1];
  const nextCursor = hasMore && last ? last.updatedAt.toISOString() : null;

  return {
    items: items.map((r) => {
      const canSeeChat = accessibleChatIds.has(r.chatId);
      return {
        agentId: r.agentId,
        chatId: r.chatId,
        state: r.state,
        runtimeState: runtimeMap.get(r.agentId) ?? null,
        startedAt: r.chatCreatedAt.toISOString(),
        lastActivityAt: r.updatedAt.toISOString(),
        messageCount: 0, // Omit per-session message count in global list for performance
        summary: canSeeChat ? (summaryMap.get(r.chatId) ?? null) : null,
        topic: canSeeChat ? (r.chatTopic ?? null) : null,
      };
    }),
    nextCursor,
  };
}

export type StateTransitionResult = {
  state: SessionState;
  transitioned: boolean;
};

/** Commit `active → suspended`. No-op on suspended/evicted. Throws if row is missing. */
export async function suspendSession(
  db: Database,
  agentId: string,
  chatId: string,
  organizationId: string,
  notifier?: Notifier,
): Promise<StateTransitionResult> {
  return transitionSessionState(db, agentId, chatId, "suspended", ["active"], organizationId, notifier);
}

/**
 * Commit `suspended | errored → evicted` (terminal — listings hide it, revival
 * defense blocks resurrection). `errored` is accepted so a failed chat session
 * can be reset directly; `active` stays excluded on purpose — the terminate
 * route is a no-op there and callers (e.g. the Web Reset flow) must suspend
 * first, keeping a running turn's stop deliberate and sequenced.
 */
export async function archiveSession(
  db: Database,
  agentId: string,
  chatId: string,
  organizationId: string,
  notifier?: Notifier,
): Promise<StateTransitionResult> {
  return transitionSessionState(db, agentId, chatId, "evicted", ["suspended", "errored"], organizationId, notifier);
}

/**
 * Atomically finalize an apply-acked terminate (the Web chat-session Reset
 * path): under the session row lock, re-confirm the row is still stopped
 * (`suspended` | `errored` | already `evicted`), transition it to `evicted`,
 * delete its session events, and refresh presence counts — all in ONE
 * transaction. A cleanup failure rolls the eviction back, so the row stays
 * stopped and the Reset remains retryable after a reload; a row re-activated
 * by a new message while the ack was in flight fails the transition
 * (`state` stays `active`) instead of evicting the fresh session. An
 * already-`evicted` row skips the state write (`transitioned: false`) but
 * still re-clears events — a legacy-path eviction may have lost its cleanup.
 */
export async function finalizeTerminatedSession(
  db: Database,
  agentId: string,
  chatId: string,
  organizationId: string,
  notifier?: Notifier,
  expectedRoute?: { clientId: string; instanceId: string },
): Promise<StateTransitionResult> {
  const now = new Date();
  let finalState: SessionState | null = null;
  let transitioned = false;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ state: agentChatSessions.state, runtimeState: agentChatSessions.runtimeState })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)))
      .for("update");

    if (!existing) return;
    const current = existing.state as SessionState;
    finalState = current;

    // Last-in-transaction route revalidation: the ack was guarded at store
    // time, but the agent may have been rebound while it travelled. Never
    // evict or clear against a route that no longer matches the one the
    // apply-ack was issued for.
    if (expectedRoute) {
      const [routeOk] = await tx
        .select({ agentId: agents.uuid })
        .from(agents)
        .where(
          and(eq(agents.uuid, agentId), agentRouteGuardSql(agentId, expectedRoute.clientId, expectedRoute.instanceId)),
        )
        .limit(1);
      if (!routeOk) {
        throw new ConflictError("The agent's client route changed while the reset was in flight; nothing was reset");
      }
    }

    if (current === "evicted") {
      if (existing.runtimeState !== "idle") {
        await tx
          .update(agentChatSessions)
          .set({ runtimeState: "idle", runtimeStateAt: now, updatedAt: now })
          .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)));
      }
      await sessionEventService.clearEvents(tx as unknown as Database, agentId, chatId);
      return;
    }
    if (current !== "suspended" && current !== "errored") return;

    await tx
      .update(agentChatSessions)
      .set({ state: "evicted", runtimeState: "idle", runtimeStateAt: now, updatedAt: now })
      .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)));

    await sessionEventService.clearEvents(tx as unknown as Database, agentId, chatId);

    const [counts] = await tx
      .select({
        active: sql<number>`count(*) FILTER (WHERE ${agentChatSessions.state} = 'active')::int`,
        total: sql<number>`count(*) FILTER (WHERE ${agentChatSessions.state} != 'evicted')::int`,
      })
      .from(agentChatSessions)
      .where(eq(agentChatSessions.agentId, agentId));

    await tx
      .update(agentPresence)
      .set({
        activeSessions: counts?.active ?? 0,
        totalSessions: counts?.total ?? 0,
        lastSeenAt: now,
      })
      .where(eq(agentPresence.agentId, agentId));

    finalState = "evicted";
    transitioned = true;
  });

  if (finalState === null) {
    throw new NotFoundError(`Session (${agentId}, ${chatId}) not found`);
  }

  // Notify on every evicted outcome — including the idempotent
  // already-evicted path. The eviction is the terminal-cleanup signal other
  // viewers rely on to drop the session's live trace from their event
  // cache; the state itself changing is not the point.
  if (finalState === "evicted" && notifier) {
    notifier.notifySessionStateChange(agentId, chatId, "evicted", organizationId).catch(() => {});
    notifier.notifySessionRuntime(agentId, chatId, "idle", organizationId).catch(() => {});
  }

  return { state: finalState, transitioned };
}

export type ArchiveAgentSessionsResult = {
  chatIds: string[];
  transitioned: number;
};

/**
 * Terminally evict every non-evicted session for an agent. Runtime switches use
 * this after the agent has moved to a new client/runtime so stale local session
 * state from the old handler cannot be resumed under the new provider.
 */
export async function archiveAllSessionsForAgent(
  db: Database,
  agentId: string,
  organizationId: string,
  notifier?: Notifier,
  options: { runtimeSwitchClaimId?: string } = {},
): Promise<ArchiveAgentSessionsResult> {
  const now = new Date();
  const rows = await db.transaction(async (tx) => {
    if (options.runtimeSwitchClaimId) {
      const [claim] = await tx
        .select({ uuid: agents.uuid })
        .from(agents)
        .where(
          and(
            eq(agents.uuid, agentId),
            sql`${agents.metadata}->'runtimeSwitch'->>'claimId' = ${options.runtimeSwitchClaimId}`,
            sql`${agents.metadata}->'runtimeSwitch'->>'phase' = 'committed'`,
          ),
        )
        .for("update")
        .limit(1);
      if (!claim) {
        throw new ConflictError("Runtime switch claim is no longer committed for session archive");
      }
    }

    const transitioned = await tx
      .update(agentChatSessions)
      .set({ state: "evicted", runtimeState: "idle", runtimeStateAt: now, updatedAt: now })
      .where(and(eq(agentChatSessions.agentId, agentId), ne(agentChatSessions.state, "evicted")))
      .returning({ chatId: agentChatSessions.chatId });

    await tx.delete(sessionEvents).where(eq(sessionEvents.agentId, agentId));

    await tx
      .update(agentPresence)
      .set({
        activeSessions: 0,
        totalSessions: 0,
        runtimeState: "idle",
        runtimeUpdatedAt: now,
        lastSeenAt: now,
      })
      .where(eq(agentPresence.agentId, agentId));

    return transitioned;
  });

  if (notifier) {
    for (const row of rows) {
      notifier.notifySessionStateChange(agentId, row.chatId, "evicted", organizationId).catch(() => {});
      notifier.notifySessionRuntime(agentId, row.chatId, "idle", organizationId).catch(() => {});
    }
  }

  return { chatIds: rows.map((row) => row.chatId), transitioned: rows.length };
}

async function transitionSessionState(
  db: Database,
  agentId: string,
  chatId: string,
  target: SessionState,
  from: SessionState[],
  organizationId: string,
  notifier: Notifier | undefined,
): Promise<StateTransitionResult> {
  const now = new Date();
  let finalState: SessionState | null = null;
  let transitioned = false;
  let projectionChanged = false;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ state: agentChatSessions.state, runtimeState: agentChatSessions.runtimeState })
      .from(agentChatSessions)
      .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)))
      .for("update");

    if (!existing) return;
    const current = existing.state as SessionState;
    finalState = current;

    const canTransition = from.includes(current);
    const resolvedState = canTransition ? target : current;
    const mustRevokeRuntime = resolvedState !== "active" && existing.runtimeState !== "idle";
    if (!canTransition && !mustRevokeRuntime) return;

    await tx
      .update(agentChatSessions)
      .set(
        canTransition
          ? { state: target, runtimeState: "idle", runtimeStateAt: now, updatedAt: now }
          : { runtimeState: "idle", runtimeStateAt: now, updatedAt: now },
      )
      .where(and(eq(agentChatSessions.agentId, agentId), eq(agentChatSessions.chatId, chatId)));

    if (canTransition) {
      const [counts] = await tx
        .select({
          active: sql<number>`count(*) FILTER (WHERE ${agentChatSessions.state} = 'active')::int`,
          total: sql<number>`count(*) FILTER (WHERE ${agentChatSessions.state} != 'evicted')::int`,
        })
        .from(agentChatSessions)
        .where(eq(agentChatSessions.agentId, agentId));

      await tx
        .update(agentPresence)
        .set({
          activeSessions: counts?.active ?? 0,
          totalSessions: counts?.total ?? 0,
          lastSeenAt: now,
        })
        .where(eq(agentPresence.agentId, agentId));
    }

    finalState = resolvedState;
    transitioned = canTransition;
    projectionChanged = true;
  });

  if (finalState === null) {
    throw new NotFoundError(`Session (${agentId}, ${chatId}) not found`);
  }

  if (projectionChanged && notifier) {
    notifier.notifySessionStateChange(agentId, chatId, finalState, organizationId).catch(() => {});
    notifier.notifySessionRuntime(agentId, chatId, "idle", organizationId).catch(() => {});
  }

  return { state: finalState, transitioned };
}

/**
 * Filter sessions to only those where the given agent is also a participant in the chat.
 * Used when a non-manager views sessions of an org-visible agent — they should only see
 * sessions for chats they participate in.
 */
export async function filterSessionsByParticipant(
  db: Database,
  sessions: SessionListItem[],
  participantAgentId: string,
): Promise<SessionListItem[]> {
  if (sessions.length === 0) return [];

  const chatIds = sessions.map((s) => s.chatId);
  const participantRows = await db
    .select({ chatId: chatMembership.chatId })
    .from(chatMembership)
    .where(
      and(
        inArray(chatMembership.chatId, chatIds),
        eq(chatMembership.agentId, participantAgentId),
        eq(chatMembership.accessMode, "speaker"),
      ),
    );

  const allowedChatIds = new Set(participantRows.map((r) => r.chatId));
  return sessions.filter((s) => allowedChatIds.has(s.chatId));
}
