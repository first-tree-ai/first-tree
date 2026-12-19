import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { agents } from "./agents.js";
import { chats } from "./chats.js";
import { organizations } from "./organizations.js";

/**
 * Durable record of a session event that was evaluated for Context Tree IO
 * and permanently skipped (not recordable as a read/write).
 *
 * `context_tree_io_events` marks events that produced IO rows; this table is
 * its complement so each session event is evaluated at most once. Like
 * `context_tree_io_events`, `source_session_event_id` intentionally has no FK
 * to `session_events` (those rows are cleared on eviction).
 *
 * Rows are deleted per organization when the Context Tree binding changes so
 * events can be re-evaluated against the new binding.
 *
 * `reason` CHECK values mirror `contextTreeIoSkipReasonSchema` in
 * `@first-tree/shared` (hardcoded here because runtime imports of the shared
 * package break `drizzle-kit generate`).
 */
export const contextTreeIoSkippedEvents = pgTable(
  "context_tree_io_skipped_events",
  {
    sourceSessionEventId: text("source_session_event_id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.uuid),
    /**
     * Nullable so an event can be decided once when its chat row is missing
     * or belongs to another organization (`chat_not_in_org`). Keeping it
     * NOT NULL would force those events to stay undecided forever, since
     * `context_tree_io_events` cannot hold them either.
     */
    chatId: text("chat_id").references(() => chats.id),
    runtimeProvider: text("runtime_provider").notNull(),
    toolName: text("tool_name"),
    reason: text("reason").notNull(),
    eventCreatedAt: timestamp("event_created_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_ct_io_skipped_org_recent").on(table.organizationId, table.eventCreatedAt.desc()),
    check(
      "ck_context_tree_io_skipped_reason",
      sql`${table.reason} IN ('no_org_context_tree_binding', 'event_kind_not_io', 'status_not_ok', 'unsupported_tool', 'unsupported_shell_command', 'no_tool_file_refs', 'ref_schema_invalid', 'ref_repo_mismatch', 'ref_path_invalid', 'chat_not_in_org')`,
    ),
  ],
);
