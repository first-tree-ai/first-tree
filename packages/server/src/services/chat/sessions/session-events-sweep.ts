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
 * Re-judgeable skips whose event falls outside the backfill window are
 * abandoned: their skip row and source row are both deleted.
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
  if (scopes.length === 0) {
    return { sessions: 0, prunedSkips: 0, prunedEvents: 0, deletedEvents: 0 };
  }

  const scopePairs = sql.join(
    scopes.map((scope) => sql`(${scope.agentId}, ${scope.chatId})`),
    sql`, `,
  );
  // Re-check `evicted` inside the DELETE so a session reactivated after the
  // scope read is never touched.
  const inScope = sql`(
    EXISTS (
      SELECT 1
      FROM agent_chat_sessions evicted_scope
      WHERE evicted_scope.agent_id = ${sessionEvents.agentId}
        AND evicted_scope.chat_id = ${sessionEvents.chatId}
        AND evicted_scope.state = 'evicted'
    )
    AND (${sessionEvents.agentId}, ${sessionEvents.chatId}) IN (${scopePairs})
  )`;
  const retainedReasons = sql.join(
    RETAINED_SOURCE_SKIP_REASONS.map((reason) => sql`${reason}`),
    sql`, `,
  );

  // 30-day prune: abandoning a re-judgeable skip drops both the skip row and
  // the source session event.
  const [pruned] = await db.execute<{ pruned_skips: number; pruned_events: number }>(sql`
    WITH pruned_skips AS (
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
    pruned_events AS (
      DELETE FROM session_events
      WHERE session_events.id IN (SELECT source_session_event_id FROM pruned_skips)
      RETURNING session_events.id
    )
    SELECT
      (SELECT count(*)::int FROM pruned_skips) AS pruned_skips,
      (SELECT count(*)::int FROM pruned_events) AS pruned_events
  `);

  // One DELETE decides every remaining source row:
  // - retain undecided IO candidates (background tick decides them next);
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
          OR (${contextTreeIoCandidateSql()} AND ${pendingEvaluationSql()})
        )
      RETURNING ${sessionEvents.id}
    )
    SELECT count(*)::int AS deleted_events FROM deleted_events
  `);

  return {
    sessions: scopes.length,
    prunedSkips: pruned?.pruned_skips ?? 0,
    prunedEvents: pruned?.pruned_events ?? 0,
    deletedEvents: deleted?.deleted_events ?? 0,
  };
}
