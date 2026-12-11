import type {
  TokenUsageEventPayload,
  UsageAgentSummary,
  UsageByAgentRow,
  UsageDailyBucket,
  UsageTurnRow,
  UsageTurnsResponse,
} from "@first-tree/shared";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "../db/connection.js";
import { agents } from "../db/schema/agents.js";
import { chatMembership } from "../db/schema/chat-membership.js";
import { chats } from "../db/schema/chats.js";
import { sessionEvents } from "../db/schema/session-events.js";
import { BadRequestError } from "../errors.js";

/**
 * Token-usage aggregation surface. Reads `token_usage` rows from
 * `session_events` and projects them into the three shapes the web
 * Team / Agent-profile pages need.
 *
 * Backed by the partial index `idx_session_events_token_usage_agent_recent`
 * (migration 0053) — every public function in here filters
 * `kind = 'token_usage'` so the planner can use it.
 *
 * Org isolation is enforced via `agents.organization_id` (the
 * `session_events` row itself has no org column). Chat-name access is
 * gated separately via the optional `viewer` argument — aggregate numbers
 * are org-public, chat names are participant-gated.
 */

const TOKEN_USAGE_KIND = "token_usage";
const ACTIVITY_GRID_DAYS = 90;
const DEFAULT_TURNS_LIMIT = 50;
const MAX_TURNS_LIMIT = 200;

/**
 * Per-bucket JSONB key names — derived from `TokenUsageEventPayload` so a
 * rename in the wire schema (PR #637, shared/schemas/session-event.ts) is a
 * compile error here rather than a silent zero column. `keyof` produces a
 * union of literals; assigning into `Record<keyof TokenUsageEventPayload, ...>`
 * keeps both sides in lockstep.
 */
type TokenPayloadKey = keyof TokenUsageEventPayload;
const TOKEN_FIELDS = {
  inputTokens: "inputTokens",
  cachedInputTokens: "cachedInputTokens",
  outputTokens: "outputTokens",
  provider: "provider",
  model: "model",
} satisfies Record<TokenPayloadKey, TokenPayloadKey>;

function sumBigint(field: "inputTokens" | "cachedInputTokens" | "outputTokens") {
  return sql<string>`coalesce(sum((${sessionEvents.payload}->>${TOKEN_FIELDS[field]})::bigint), 0)`;
}

/** Cursor for paginated turn lookups: the `createdAt` of the last seen row. */
function encodeCursor(createdAt: Date): string {
  return Buffer.from(createdAt.toISOString(), "utf8").toString("base64url");
}

/**
 * Decode an opaque pagination cursor. Throws `BadRequestError` on a corrupt /
 * non-base64url / non-ISO value rather than silently falling back to the first
 * page — a fallback would replay the first page on every request and quietly
 * desync paginated UIs (review nit R3 on PR #660).
 */
function decodeCursor(cursor: string): Date {
  let iso: string;
  try {
    iso = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new BadRequestError("invalid cursor");
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestError("invalid cursor");
  }
  return d;
}

/** Viewer identity for chat-name gating. Aggregate numbers do not need this. */
export type UsageViewer = {
  /** The caller's HUMAN-agent uuid in this org (the chat_membership anchor). */
  humanAgentId: string;
};

/**
 * Per-agent aggregate over the given window for one org. Returns one row per
 * agent in the org with `type = 'agent'`, including agents that produced no
 * `token_usage` events in the window (zeros). Drives the Team page Usage
 * column; callers filter zero rows client-side via the "Show idle agents"
 * toggle.
 */
export async function aggregateByAgent(
  db: Database,
  args: { organizationId: string; from: Date; to: Date },
): Promise<UsageByAgentRow[]> {
  const rows = await db
    .select({
      agentId: agents.uuid,
      inputTokens: sumBigint("inputTokens"),
      cachedInputTokens: sumBigint("cachedInputTokens"),
      outputTokens: sumBigint("outputTokens"),
      turns: sql<number>`count(${sessionEvents.id})::int`,
    })
    .from(agents)
    .leftJoin(
      sessionEvents,
      and(
        eq(sessionEvents.agentId, agents.uuid),
        eq(sessionEvents.kind, TOKEN_USAGE_KIND),
        gte(sessionEvents.createdAt, args.from),
        lt(sessionEvents.createdAt, args.to),
      ),
    )
    .where(and(eq(agents.organizationId, args.organizationId), eq(agents.type, "agent")))
    .groupBy(agents.uuid);

  return rows.map(
    (r: { agentId: string; inputTokens: string; cachedInputTokens: string; outputTokens: string; turns: number }) => ({
      agentId: r.agentId,
      // Drizzle returns `bigint` columns as strings to preserve precision;
      // token counts are well below 2^53 so Number() is safe and the wire
      // schema is `z.number().int().nonnegative()`.
      inputTokens: Number(r.inputTokens),
      cachedInputTokens: Number(r.cachedInputTokens),
      outputTokens: Number(r.outputTokens),
      turns: r.turns,
    }),
  );
}

/**
 * Single-agent summary.
 *
 * Returns:
 *   - `totals` — sums over the requested `[from, to)` window. Drives the KPI
 *     strip and obeys the 7d/30d picker.
 *   - `daily`  — sums grouped by UTC day for the trailing 90 days **relative
 *     to "now"**, independent of `from/to`. The activity grid is a fixed
 *     long-range density visualisation; tying its window to `to` would let a
 *     past `to` value collapse the grid to empty (review nit R2 on PR #660).
 */
export async function summarizeAgent(
  db: Database,
  args: { agentId: string; from: Date; to: Date },
): Promise<UsageAgentSummary> {
  const [totals] = await db
    .select({
      inputTokens: sumBigint("inputTokens"),
      cachedInputTokens: sumBigint("cachedInputTokens"),
      outputTokens: sumBigint("outputTokens"),
      turns: sql<number>`count(${sessionEvents.id})::int`,
      chats: sql<number>`count(distinct ${sessionEvents.chatId})::int`,
      // pg/drizzle returns timestamp aggregates as strings; normalise below.
      lastUsageAt: sql<string | null>`max(${sessionEvents.createdAt})`,
    })
    .from(sessionEvents)
    .where(
      and(
        eq(sessionEvents.agentId, args.agentId),
        eq(sessionEvents.kind, TOKEN_USAGE_KIND),
        gte(sessionEvents.createdAt, args.from),
        lt(sessionEvents.createdAt, args.to),
      ),
    );

  const dailyRows = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${sessionEvents.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`,
      inputTokens: sumBigint("inputTokens"),
      cachedInputTokens: sumBigint("cachedInputTokens"),
      outputTokens: sumBigint("outputTokens"),
      turns: sql<number>`count(${sessionEvents.id})::int`,
    })
    .from(sessionEvents)
    .where(
      and(
        eq(sessionEvents.agentId, args.agentId),
        eq(sessionEvents.kind, TOKEN_USAGE_KIND),
        gte(sessionEvents.createdAt, sql<Date>`now() - ${ACTIVITY_GRID_DAYS} * interval '1 day'`),
        lt(sessionEvents.createdAt, sql<Date>`now()`),
      ),
    )
    .groupBy(sql`date_trunc('day', ${sessionEvents.createdAt} at time zone 'UTC')`)
    .orderBy(sql`date_trunc('day', ${sessionEvents.createdAt} at time zone 'UTC')`);

  const daily: UsageDailyBucket[] = dailyRows.map((r) => ({
    date: r.day,
    inputTokens: Number(r.inputTokens),
    cachedInputTokens: Number(r.cachedInputTokens),
    outputTokens: Number(r.outputTokens),
    turns: r.turns,
  }));

  return {
    agentId: args.agentId,
    from: args.from.toISOString(),
    to: args.to.toISOString(),
    totals: {
      inputTokens: Number(totals?.inputTokens ?? 0),
      cachedInputTokens: Number(totals?.cachedInputTokens ?? 0),
      outputTokens: Number(totals?.outputTokens ?? 0),
      turns: totals?.turns ?? 0,
      chats: totals?.chats ?? 0,
      lastUsageAt: totals?.lastUsageAt ? new Date(totals.lastUsageAt).toISOString() : null,
    },
    daily,
  };
}

/**
 * Paginated list of individual turns for one agent. Each row carries the
 * per-turn tokens and the chat the turn ran in.
 *
 * Chat-name gating — `chatTitle` (and only the title) is masked to `null`
 * when the caller's `humanAgentId` does NOT have a direct `chat_membership`
 * row for that chat. This is **intentionally narrower** than
 * `requireChatAccess`, which also lets a manager see chats their managed
 * agent speaks in. Rationale (PR #660 review nit R4): the audit list is a
 * cross-chat aggregate surface, not a chat detail page — supervisors who
 * want chat content keep clicking through to the chat-detail route, which
 * still uses the broader `requireChatAccess`. Numbers stay visible in
 * either case ("work volume is public, chat content is not").
 */
export async function listAgentTurns(
  db: Database,
  args: {
    agentId: string;
    from: Date;
    to: Date;
    cursor: string | null;
    limit: number;
    viewer: UsageViewer | null;
  },
): Promise<UsageTurnsResponse> {
  const limit = Math.min(Math.max(args.limit, 1), MAX_TURNS_LIMIT);
  const beforeAt = args.cursor ? decodeCursor(args.cursor) : null;

  const conditions = [
    eq(sessionEvents.agentId, args.agentId),
    eq(sessionEvents.kind, TOKEN_USAGE_KIND),
    gte(sessionEvents.createdAt, args.from),
    lt(sessionEvents.createdAt, args.to),
  ];
  if (beforeAt) conditions.push(lt(sessionEvents.createdAt, beforeAt));

  const rawRows = await db
    .select({
      seq: sessionEvents.seq,
      chatId: sessionEvents.chatId,
      createdAt: sessionEvents.createdAt,
      payload: sessionEvents.payload,
    })
    .from(sessionEvents)
    .where(and(...conditions))
    .orderBy(sql`${sessionEvents.createdAt} DESC`)
    .limit(limit + 1);

  const hasMore = rawRows.length > limit;
  const page = hasMore ? rawRows.slice(0, limit) : rawRows;

  // Batch-resolve chat titles + viewer access in two queries.
  const chatIds: string[] = Array.from(new Set(page.map((r) => r.chatId)));
  const titleMap = new Map<string, string | null>();
  const accessible = new Set<string>();
  if (chatIds.length > 0) {
    const chatRows = await db
      .select({ id: chats.id, topic: chats.topic })
      .from(chats)
      .where(inArray(chats.id, chatIds));
    for (const c of chatRows) titleMap.set(c.id, c.topic);

    if (args.viewer) {
      const membershipRows = await db
        .select({ chatId: chatMembership.chatId })
        .from(chatMembership)
        .where(and(inArray(chatMembership.chatId, chatIds), eq(chatMembership.agentId, args.viewer.humanAgentId)));
      for (const m of membershipRows) accessible.add(m.chatId);
    }
  }

  const rows: UsageTurnRow[] = page.map((r) => {
    const canSeeChat = accessible.has(r.chatId);
    const payload = (r.payload ?? {}) as Partial<TokenUsageEventPayload>;
    return {
      seq: r.seq,
      chatId: r.chatId,
      chatTitle: canSeeChat ? (titleMap.get(r.chatId) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      inputTokens: Number(payload[TOKEN_FIELDS.inputTokens] ?? 0),
      cachedInputTokens: Number(payload[TOKEN_FIELDS.cachedInputTokens] ?? 0),
      outputTokens: Number(payload[TOKEN_FIELDS.outputTokens] ?? 0),
      provider: payload[TOKEN_FIELDS.provider] ?? "",
      model: payload[TOKEN_FIELDS.model] ?? "",
    };
  });

  const lastRow = page.at(-1);
  const nextCursor = hasMore && lastRow ? encodeCursor(lastRow.createdAt) : null;

  return {
    agentId: args.agentId,
    from: args.from.toISOString(),
    to: args.to.toISOString(),
    rows,
    nextCursor,
  };
}

/**
 * Bounds for `resolveUsageWindow` (issue #1712, PERF-049).
 *
 * Without bounds, `?from=1970&to=now` makes the aggregation scan the whole
 * usage table. MAX_USAGE_WINDOW_DAYS caps one request at 90 days of rows,
 * which matches the window discussed on the issue. There is deliberately no
 * earliest `from` bound: the issue establishes no retention policy, and a
 * fixed cutoff would reject short historical reads that fit the span budget
 * (review feedback on #2480).
 */
export const MAX_USAGE_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Strict timestamp formats accepted for `?from=&to=` (ISO-8601 only):
 *   - `YYYY-MM-DD` — UTC midnight
 *   - `YYYY-MM-DDTHH:mm:ss[.SSS](Z|±HH:mm)` — seconds and an explicit
 *     timezone are required; a bare local time would depend on the server
 *     timezone.
 * Anything else is rejected, including dates JavaScript would silently
 * rewrite (`2026-02-30` -> Mar 2, `24:00:00` -> next day).
 */
const USAGE_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2}))?$/;

function parseUsageTimestamp(value: string, field: "from" | "to"): Date {
  const match = USAGE_TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    throw new BadRequestError(`invalid '${field}' timestamp: ${value}`);
  }
  const [, y, mo, d, h = "0", mi = "0", s = "0", frac, offset = "Z"] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  const millis = frac ? Number(frac.padEnd(3, "0")) : 0;

  if (year < 1000 || month < 1 || month > 12) {
    throw new BadRequestError(`invalid '${field}' timestamp: ${value}`);
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offsetHour = offset === "Z" ? 0 : Number(offset.slice(1, 3));
  const offsetMinute = offset === "Z" ? 0 : Number(offset.slice(4, 6));
  if (day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    throw new BadRequestError(`invalid '${field}' timestamp: ${value}`);
  }

  const offsetMinutes = offset === "Z" ? 0 : (offset.startsWith("-") ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  const instant = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60_000);
  // Round-trip the wall clock: anything JavaScript normalized is rejected.
  const wallClock = new Date(instant.getTime() + offsetMinutes * 60_000);
  if (
    wallClock.getUTCFullYear() !== year ||
    wallClock.getUTCMonth() !== month - 1 ||
    wallClock.getUTCDate() !== day ||
    wallClock.getUTCHours() !== hour ||
    wallClock.getUTCMinutes() !== minute ||
    wallClock.getUTCSeconds() !== second ||
    wallClock.getUTCMilliseconds() !== millis
  ) {
    throw new BadRequestError(`invalid '${field}' timestamp: ${value}`);
  }
  return instant;
}

/**
 * Resolve `?from=&to=` query strings into a Date pair with sensible defaults.
 * Throws `BadRequestError` (HTTP 400) on a malformed timestamp (see
 * USAGE_TIMESTAMP_PATTERN), a reversed or empty range, or a window wider than
 * MAX_USAGE_WINDOW_DAYS. Reversed ranges used to be accepted silently.
 */
export function resolveUsageWindow(
  q: { from?: string; to?: string },
  defaults: { days: number },
): { from: Date; to: Date } {
  const to = q.to ? parseUsageTimestamp(q.to, "to") : new Date();
  const from = q.from ? parseUsageTimestamp(q.from, "from") : new Date(to.getTime() - defaults.days * DAY_MS);
  if (from.getTime() >= to.getTime()) {
    throw new BadRequestError("from must be earlier than to");
  }
  if (to.getTime() - from.getTime() > MAX_USAGE_WINDOW_DAYS * DAY_MS) {
    throw new BadRequestError(`usage window must not exceed ${MAX_USAGE_WINDOW_DAYS} days`);
  }
  return { from, to };
}

export const DEFAULT_USAGE_TURNS_LIMIT = DEFAULT_TURNS_LIMIT;
