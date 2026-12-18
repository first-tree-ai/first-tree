import { and, asc, eq, exists, sql } from "drizzle-orm";
import type { Database } from "../../../db/connection.js";
import { agentChatSessions } from "../../../db/schema/agent-chat-sessions.js";
import { sessionEvents } from "../../../db/schema/session-events.js";
import {
  CONTEXT_TREE_IO_BACKFILL_WINDOW_DAYS,
  contextTreeIoCandidateSql,
  pendingEvaluationSql,
  RETAINED_SOURCE_SKIP_REASONS,
} from "../../context-tree/io.js";

const DEFAULT_SWEEP_LIMIT = 50;
/** Max dangling skip rows pruned per call, so one tick stays bounded. */
const DEFAULT_DANGLING_PRUNE_LIMIT = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SweepDecidedEvictedSessionEventsOptions = {
  /** Max evicted sessions visited per call. Defaults to 50. */
  limit?: number;
  /** Clock override for tests; defaults to now. */
  now?: Date;
};

export type SweepDecidedEvictedSessionEventsResult = {
  sessions: number;
  prunedSkips: number;
  prunedDanglingSkips: number;
  prunedEvents: number;
  deletedEvents: number;
};

/**
 * Remove session event rows that an evicted session no longer needs.
 *
 * The archive path keeps every `session_events` row when its Context Tree IO
 * drain cannot finish within budget. This sweep is the follow-up that comes
 * back for those rows: for up to `limit` evicted sessions it deletes source
 * rows that are decided (IO row persisted), terminal skips, and non-candidate
 * events, while retaining undecided IO candidates (the background tick will
 * decide them) and re-judgeable skips (`RETAINED_SOURCE_SKIP_REASONS`).
 *
 * Every retention is bounded by the backfill window, because the background
 * evaluator only ever looks that far back: an undecided candidate older than
 * the window is never decided again, and a re-judgeable skip older than the
 * window is abandoned (its skip row and source row are both deleted).
 * Re-judgeable skip rows whose source row is already gone are dangling
 * leftovers — they are invisible in every skip panel (the shortest window is
 * 30 days) and are pruned by the same rule.
 *
 * Live sessions (any state other than `evicted`) are never touched. The
 * operation is bounded and idempotent.
 */
export async function sweepDecidedEvictedSessionEvents(
  db: Database,
  options: SweepDecidedEvictedSessionEventsOptions = {},
): Promise<SweepDecidedEvictedSessionEventsResult> {
  const limit = Math.max(1, options.limit ?? DEFAULT_SWEEP_LIMIT);
  const cutoff = new Date((options.now ?? new Date()).getTime() - CONTEXT_TREE_IO_BACKFILL_WINDOW_DAYS * DAY_MS);

  // Deterministic, bounded scope: evicted sessions that still have events.
  const scopes = await db
    .select({ agentId: agentChatSessions.agentId, chatId: agentChatSessions.chatId })
    .from(agentChatSessions)
    .where(
      and(
        eq(agentChatSessions.state, "evicted"),
        exists(
          db
            .select({ present: sql`1` })
            .from(sessionEvents)
            .where(
              and(
                eq(sessionEvents.agentId, agentChatSessions.agentId),
                eq(sessionEvents.chatId, agentChatSessions.chatId),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(agentChatSessions.agentId), asc(agentChatSessions.chatId))
    .limit(limit);

  // Re-check `evicted` inside the DELETE so a session reactivated after the
  // scope read is never touched. With no scope the predicate is FALSE: the
  // dangling prune below still runs, but no source row is deleted.
  const inScope =
    scopes.length === 0
      ? sql`FALSE`
      : sql`(
          EXISTS (
            SELECT 1
            FROM agent_chat_sessions evicted_scope
            WHERE evicted_scope.agent_id = ${sessionEvents.agentId}
              AND evicted_scope.chat_id = ${sessionEvents.chatId}
              AND evicted_scope.state = 'evicted'
          )
          AND (${sessionEvents.agentId}, ${sessionEvents.chatId}) IN (${sql.join(
            scopes.map((scope) => sql`(${scope.agentId}, ${scope.chatId})`),
            sql`, `,
          )})
        )`;
  const retainedReasons = sql.join(
    RETAINED_SOURCE_SKIP_REASONS.map((reason) => sql`${reason}`),
    sql`, `,
  );

  // 30-day prune, in one statement:
  // - a re-judgeable skip whose source row is still here drops both rows;
  // - a re-judgeable skip whose source row is already gone is dangling and is
  //   dropped on its own (the skip panels only show a 30-day window, so an
  //   older dangling row is invisible anyway);
  // - a re-judgeable skip whose source row still exists outside this scope
  //   (a live session) is kept.
  const [pruned] = await db.execute<{
    pruned_skips: number;
    pruned_dangling_skips: number;
    pruned_events: number;
  }>(sql`
    WITH pruned_scoped_skips AS (
      DELETE FROM context_tree_io_skipped_events
      WHERE reason IN (${retainedReasons})
        AND event_created_at < ${cutoff.toISOString()}::timestamptz
        AND EXISTS (
          SELECT 1
          FROM session_events
          WHERE session_events.id = context_tree_io_skipped_events.source_session_event_id
            AND ${inScope}
        )
      RETURNING source_session_event_id
    ),
    pruned_dangling_skips AS (
      DELETE FROM context_tree_io_skipped_events
      WHERE source_session_event_id IN (
        SELECT dangling.source_session_event_id
        FROM context_tree_io_skipped_events dangling
        WHERE dangling.reason IN (${retainedReasons})
          AND dangling.event_created_at < ${cutoff.toISOString()}::timestamptz
          AND NOT EXISTS (
            SELECT 1
            FROM session_events dangling_source
            WHERE dangling_source.id = dangling.source_session_event_id
          )
        LIMIT ${DEFAULT_DANGLING_PRUNE_LIMIT}
      )
      RETURNING source_session_event_id
    ),
    pruned_events AS (
      DELETE FROM session_events
      WHERE session_events.id IN (SELECT source_session_event_id FROM pruned_scoped_skips)
      RETURNING session_events.id
    )
    SELECT
      (SELECT count(*)::int FROM pruned_scoped_skips)
        + (SELECT count(*)::int FROM pruned_dangling_skips) AS pruned_skips,
      (SELECT count(*)::int FROM pruned_dangling_skips) AS pruned_dangling_skips,
      (SELECT count(*)::int FROM pruned_events) AS pruned_events
  `);

  if (scopes.length === 0) {
    return {
      sessions: 0,
      prunedSkips: pruned?.pruned_skips ?? 0,
      prunedDanglingSkips: pruned?.pruned_dangling_skips ?? 0,
      prunedEvents: pruned?.pruned_events ?? 0,
      deletedEvents: 0,
    };
  }

  // One DELETE decides every remaining source row:
  // - retain undecided IO candidates inside the backfill window (the
  //   background tick decides them next; an older one is never decided again);
  // - retain re-judgeable skips (stale ones were pruned above);
  // - delete everything else: decided IO, terminal skips, non-candidates.
  const [deleted] = await db.execute<{ deleted_events: number }>(sql`
    WITH deleted_events AS (
      DELETE FROM session_events
      WHERE ${inScope}
        AND NOT (
          EXISTS (
            SELECT 1
            FROM context_tree_io_skipped_events retained_skip
            WHERE retained_skip.source_session_event_id = ${sessionEvents.id}
              AND retained_skip.reason IN (${retainedReasons})
          )
          OR (
            ${contextTreeIoCandidateSql()}
            AND ${pendingEvaluationSql()}
            AND ${sessionEvents.createdAt} >= ${cutoff.toISOString()}::timestamptz
          )
        )
      RETURNING ${sessionEvents.id}
    )
    SELECT count(*)::int AS deleted_events FROM deleted_events
  `);

  return {
    sessions: scopes.length,
    prunedSkips: pruned?.pruned_skips ?? 0,
    prunedDanglingSkips: pruned?.pruned_dangling_skips ?? 0,
    prunedEvents: pruned?.pruned_events ?? 0,
    deletedEvents: deleted?.deleted_events ?? 0,
  };
}
