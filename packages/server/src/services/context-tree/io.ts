import { posix } from "node:path";
import {
  type AgentContextTreeIoEvent,
  type ContextTreeIoAction,
  type ContextTreeIoBucket,
  type ContextTreeIoEvent,
  type ContextTreeIoSkipBreakdown,
  type ContextTreeIoSkipReason,
  type ContextTreeIoSkipSummary,
  type ContextTreeIoSource,
  type ContextTreeIoSummary,
  type ContextTreeIoTargetKind,
  type ContextTreeWriteEvent,
  canonicalGitRepoUrl,
  classifyShellCommandIo,
  contextTreeIoSkipReasonSchema,
  contextTreeIoSourceSchema,
  type SessionEvent,
  sessionEventSchema,
  type ToolFileRef,
  toolFileRefSchema,
} from "@first-tree/shared";
import { and, desc, eq, gt, gte, inArray, lt, lte, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../../db/connection.js";
import { agentChatSessions } from "../../db/schema/agent-chat-sessions.js";
import { agents } from "../../db/schema/agents.js";
import { chatMembership } from "../../db/schema/chat-membership.js";
import { chats } from "../../db/schema/chats.js";
import { contextTreeIoEvents } from "../../db/schema/context-tree-io-events.js";
import { contextTreeIoSkippedEvents } from "../../db/schema/context-tree-io-skipped-events.js";
import { sessionEvents } from "../../db/schema/session-events.js";
import { BadRequestError } from "../../errors.js";
import { createLogger } from "../../observability/index.js";
import { type TimingSink, timeWithSink } from "../../observability/timing.js";
import { lockOrganizationForSettingsMutation } from "../settings/store.js";
import { getOrgContextTreeBinding } from "./settings.js";

const CONTEXT_TREE_IO_FEED_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * JSONB key stamped on source rows retained by Reset cleanup. The read filter
 * hides these rows permanently, even after the session is reactivated, until
 * a rebind consumes them. No schema change is needed: `session_events.payload`
 * is already a JSONB column.
 */
export const RETAINED_SOURCE_HIDDEN_KEY = "_retainedSourceHidden";

function jsonbExtractTextSql(value: SQL | typeof sessionEvents.payload, key: string): SQL {
  return sql`COALESCE(jsonb_extract_path_text(${value}, ${key}::text), '')`;
}

export function retainedSourceHiddenFilterSql(payload: SQL | typeof sessionEvents.payload): SQL {
  return sql`${jsonbExtractTextSql(payload, RETAINED_SOURCE_HIDDEN_KEY)} = 'true'`;
}
/** Max snapshot window; background evaluation never looks further back. */
export const CONTEXT_TREE_IO_BACKFILL_WINDOW_DAYS = 30;
const CONTEXT_TREE_IO_BACKFILL_BATCH_SIZE = 100;
const CONTEXT_TREE_IO_BACKFILL_MAX_BATCHES_PER_ORGANIZATION = 2;
const CONTEXT_TREE_IO_BACKFILL_MAX_ORGANIZATIONS_PER_RUN = 5;
const CONTEXT_TREE_IO_BACKFILL_MAX_EVENTS_PER_RUN = 500;
const PG_FOREIGN_KEY_VIOLATION = "23503";
const SKIPPED_CHAT_FK = "context_tree_io_skipped_events_chat_id_chats_id_fk";
/**
 * Skip reasons a later Context Tree binding change can overturn. Cleanup
 * retains these source session events so a rebind's skip-row invalidation can
 * re-evaluate them; other skip reasons are final and their sources can be
 * deleted with the session.
 */
const BINDING_DEPENDENT_SKIP_REASONS: ContextTreeIoSkipReason[] = [
  "no_org_context_tree_binding",
  "ref_repo_mismatch",
  "chat_not_in_org",
];

/**
 * Skip reasons whose source session event must be kept for a later re-judge
 * when the Context Tree binding is initialized or changed. Unlike
 * `BINDING_DEPENDENT_SKIP_REASONS`, `chat_not_in_org` is terminal here: no
 * binding change can make an event from another organization recordable.
 */
export const RETAINED_SOURCE_SKIP_REASONS: ContextTreeIoSkipReason[] = [
  "no_org_context_tree_binding",
  "ref_repo_mismatch",
];

// Grep/Glob count as reads at the granularity their refs carry: the client
// emits one directory-level ref for the explicit search root, never one ref
// per matched file (see the client's TREE_SEARCH_TOOL_NAMES).
const CLAUDE_READ_TOOLS = new Set(["Read", "NotebookRead", "Grep", "Glob"]);
const CLAUDE_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// Cursor's handler-emitted tool names. Interpreted ONLY when
// `runtimeProvider === "cursor"` — the lowercase names deliberately do not
// collide with claude's capitalized tools or codex's `command`/`file_change`.
const CURSOR_READ_TOOLS = new Set(["read"]);
const CURSOR_WRITE_TOOLS = new Set(["edit", "write"]);
// Grok Build's handler-emitted tool names (ACP tool_call titles are the raw
// tool ids). Interpreted ONLY when `runtimeProvider === "grok"` — same
// no-collision reasoning as cursor's lowercase names above.
const GROK_READ_TOOLS = new Set(["read_file"]);
const GROK_WRITE_TOOLS = new Set(["write", "search_replace"]);
const KIMI_READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const KIMI_WRITE_TOOLS = new Set(["Write", "Edit"]);
const OPENCODE_READ_TOOLS = new Set(["read", "grep", "glob"]);
const OPENCODE_WRITE_TOOLS = new Set(["edit", "write", "patch"]);
const PI_READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
const PI_WRITE_TOOLS = new Set(["write", "edit"]);
export const CONTEXT_TREE_IO_TOOL_NAMES = [
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Read",
  "Write",
  "command",
  "edit",
  "file_change",
  "read",
  "read_file",
  "run_terminal_cmd",
  "search_replace",
  "shell",
  "write",
  "bash",
  "patch",
];
const log = createLogger("ContextTreeIo");
const GIT_STATUS_DELTA_REF_ORIGIN = "git_status_delta";
const GIT_STATUS_DELTA_DERIVATION: EventIoDerivation = { action: "write", source: "git_status_delta" };

export type ContextTreeIoViewer = {
  humanAgentId: string;
  memberId: string;
};

export type ContextTreeIoBinding = {
  repo?: string | null;
  branch?: string | null;
};

export type ContextTreeIoSummaryOptions = {
  timing?: TimingSink;
  /**
   * Evaluate undecided events in this window before reading (direct callers
   * and tests). Snapshot GETs pass `false` and rely on the background task
   * instead, so their read path stays side-effect free.
   */
  backfillSessionEvents?: boolean;
  contextTreeBinding?: ContextTreeIoBinding;
};

export type RecordContextTreeIoInput = {
  organizationId: string;
  agentId: string;
  chatId: string;
  runtimeProvider: string;
  sessionEvent: {
    id: string;
    kind: string;
    payload: unknown;
    createdAt: string;
  };
};

type FileRefRecord = {
  ref: ToolFileRef;
  sourceIndex: number;
};

type EventIoDerivation = {
  action: ContextTreeIoAction;
  source: ContextTreeIoSource;
};

type NormalizedFileRef = {
  treeRepoUrl: string;
  treeBranch: string;
  targetKind: ContextTreeIoTargetKind;
  targetPath: string;
  metadata: Record<string, unknown>;
};

type NormalizedFileRefRecord = {
  normalized: NormalizedFileRef;
  sourceIndex: number;
  derivation: EventIoDerivation;
};

export type ContextTreeIoDecision =
  | {
      recordable: true;
    }
  | {
      recordable: false;
      reason: ContextTreeIoSkipReason;
    };

export type ExplainContextTreeIoDecisionInput = {
  runtimeProvider: string;
  sessionEvent: {
    kind: string;
    payload: unknown;
  };
  bindingRepo: string | null | undefined;
  bindingBranch?: string | null;
  chatInOrg?: boolean;
};

type InternalContextTreeIoDecision =
  | {
      recordable: true;
      derivation: EventIoDerivation;
      refs: NormalizedFileRefRecord[];
    }
  | {
      recordable: false;
      reason: ContextTreeIoSkipReason;
    };

function normalizeTargetPath(rawPath: string, targetKind: ContextTreeIoTargetKind): string | null {
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  if (trimmed.length === 0 || trimmed.includes("\0")) return null;
  if (targetKind === "repo" && (trimmed === "/" || trimmed === ".")) return "/";
  if (trimmed.startsWith("/")) return null;

  const normalized = posix.normalize(trimmed);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) return null;
  if (normalized.length === 0) return null;
  return normalized;
}

function isClaudeRuntime(runtimeProvider: string): boolean {
  return runtimeProvider === "claude-code" || runtimeProvider === "claude-code-tui";
}

function shellCommandArg(event: SessionEvent): string | null {
  if (event.kind !== "tool_call") return null;
  const args = event.payload.args;
  if (!args || typeof args !== "object") return null;
  const command = (args as { command?: unknown }).command;
  return typeof command === "string" ? command : null;
}

function shellToolCanRead(event: SessionEvent): boolean {
  const command = shellCommandArg(event);
  if (command === null) return false;
  const classification = classifyShellCommandIo(command);
  return classification.supported && classification.action === "read";
}

function isShellTool(runtimeProvider: string, toolName: string): boolean {
  return (
    (runtimeProvider === "codex" && toolName === "command") ||
    (runtimeProvider === "cursor" && toolName === "shell") ||
    (runtimeProvider === "grok" && toolName === "run_terminal_cmd") ||
    (runtimeProvider === "kimi-code" && toolName === "Bash") ||
    (runtimeProvider === "opencode" && toolName === "bash") ||
    (runtimeProvider === "pi" && toolName === "bash") ||
    (isClaudeRuntime(runtimeProvider) && toolName === "Bash")
  );
}

function recordFromUnknown(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * JS mirror of the SQL candidate predicate below. Context Tree IO only ever
 * evaluates `context_tree_usage` rows and completed tool calls that either
 * name a known IO tool or carry file refs. Live writes use this so they don't
 * persist skip rows for unrelated events (`assistant_text`, `TodoWrite`, ...).
 */
function isContextTreeIoCandidate(kind: string, payload: unknown): boolean {
  if (kind === "context_tree_usage") return true;
  if (kind !== "tool_call") return false;
  const record = recordFromUnknown(payload);
  if (!record || record.status !== "ok") return false;
  if (typeof record.name === "string" && CONTEXT_TREE_IO_TOOL_NAMES.includes(record.name)) return true;
  return Array.isArray(record.toolFileRefs) && record.toolFileRefs.length > 0;
}

export function contextTreeIoCandidateSql(): SQL {
  return sql`(
    ${sessionEvents.kind} = 'context_tree_usage'
    OR (
      ${sessionEvents.kind} = 'tool_call'
      AND ${sessionEvents.payload}->>'status' = 'ok'
      AND (
        ${inArray(sql<string>`${sessionEvents.payload}->>'name'`, CONTEXT_TREE_IO_TOOL_NAMES)}
        OR CASE
          WHEN jsonb_typeof(${sessionEvents.payload}->'toolFileRefs') = 'array'
          THEN jsonb_array_length(${sessionEvents.payload}->'toolFileRefs')
          ELSE 0
        END > 0
      )
    )
  )`;
}

/** An event is decided once: it has an `io_events` row or a skipped row. */
export function pendingEvaluationSql(): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM context_tree_io_events existing
    WHERE existing.source_session_event_id = ${sessionEvents.id}
  ) AND NOT EXISTS (
    SELECT 1 FROM context_tree_io_skipped_events skipped
    WHERE skipped.source_session_event_id = ${sessionEvents.id}
  )`;
}

function retainedPendingIoExistsSql(eventId: SQL | typeof sessionEvents.id): SQL {
  return sql`EXISTS (
    SELECT 1
    FROM ${contextTreeIoSkippedEvents}
    WHERE ${contextTreeIoSkippedEvents.sourceSessionEventId} = ${eventId}
      AND ${inArray(contextTreeIoSkippedEvents.reason, RETAINED_SOURCE_SKIP_REASONS)}
  )`;
}

/**
 * The session `(agentId, chatId)` is evicted. Shared by the read filter and
 * the binding-change re-judge split so "retained rows" has one definition:
 * only evicted sessions hide and consume retained sources.
 */
function evictedSessionExistsSql(
  agentId: SQL | typeof sessionEvents.agentId,
  chatId: SQL | typeof sessionEvents.chatId,
): SQL {
  return sql`EXISTS (
    SELECT 1
    FROM ${agentChatSessions}
    WHERE ${agentChatSessions.agentId} = ${agentId}
      AND ${agentChatSessions.chatId} = ${chatId}
      AND ${agentChatSessions.state} = 'evicted'
  )`;
}

/**
 * Read-side filter: an evicted session's `session_events` row backed by a
 * re-judgeable skip is retained for a later re-judge, but must stay invisible
 * on every read surface (events, speaker feed, Context Tree usage) so Reset
 * never leaves old history visible. Live sessions keep every row visible.
 */
export function retainedPendingIoFilterSql(
  eventId: SQL | typeof sessionEvents.id = sessionEvents.id,
  agentId: SQL | typeof sessionEvents.agentId = sessionEvents.agentId,
  chatId: SQL | typeof sessionEvents.chatId = sessionEvents.chatId,
  payload: SQL | typeof sessionEvents.payload = sessionEvents.payload,
): SQL {
  return sql`NOT (
    ${retainedSourceHiddenFilterSql(payload)}
    OR (
      ${retainedPendingIoExistsSql(eventId)}
      AND ${evictedSessionExistsSql(agentId, chatId)}
    )
  )`;
}

/**
 * Cleanup-side predicate: the same re-judgeable-skip check used by
 * `retainedPendingIoFilterSql`, without the evicted-session gate because
 * cleanup itself only runs on evicted sessions.
 */
export function retainedPendingIoRetentionSql(eventId: SQL | typeof sessionEvents.id = sessionEvents.id): SQL {
  return retainedPendingIoExistsSql(eventId);
}

function buildContextTreeIoEventRows(input: {
  organizationId: string;
  agentId: string;
  chatId: string;
  runtimeProvider: string;
  sessionEventId: string;
  createdAt: Date;
  decision: Extract<InternalContextTreeIoDecision, { recordable: true }>;
}): Array<typeof contextTreeIoEvents.$inferInsert> {
  return input.decision.refs.map(({ normalized, sourceIndex, derivation }) => ({
    id: `${input.sessionEventId}:${sourceIndex}`,
    organizationId: input.organizationId,
    agentId: input.agentId,
    chatId: input.chatId,
    sourceSessionEventId: input.sessionEventId,
    sourceIndex,
    runtimeProvider: input.runtimeProvider,
    action: derivation.action,
    source: derivation.source,
    treeRepoUrl: normalized.treeRepoUrl,
    treeBranch: normalized.treeBranch,
    targetKind: normalized.targetKind,
    targetPath: normalized.targetPath,
    metadata: normalized.metadata,
    createdAt: input.createdAt,
  }));
}

function buildContextTreeIoSkippedRow(input: {
  organizationId: string;
  agentId: string;
  chatId: string | null;
  runtimeProvider: string;
  sessionEventId: string;
  createdAt: Date;
  reason: ContextTreeIoSkipReason;
  toolName: string | null;
  decidedAt?: Date;
}): typeof contextTreeIoSkippedEvents.$inferInsert {
  return {
    sourceSessionEventId: input.sessionEventId,
    organizationId: input.organizationId,
    agentId: input.agentId,
    chatId: input.chatId,
    runtimeProvider: input.runtimeProvider,
    toolName: input.toolName,
    reason: input.reason,
    eventCreatedAt: input.createdAt,
    ...(input.decidedAt ? { decidedAt: input.decidedAt } : {}),
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function postgresErrorField(error: unknown, field: "code" | "constraint" | "constraint_name"): string | undefined {
  // postgres-js surfaces `code`/`constraint_name` on the error, but a driver
  // or wrapper change could nest it under `cause`; walk the chain like the
  // existing identity services do.
  const visited = new Set<object>();
  let current: unknown = error;
  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const value = Reflect.get(current, field);
    if (typeof value === "string") return value;
    current = Reflect.get(current, "cause");
  }
  return undefined;
}

/**
 * True only for the skipped table's dangling `chat_id` FK violation. Other
 * 23503s (e.g. a removed agent) must keep propagating.
 */
function isSkippedChatForeignKeyViolation(error: unknown): boolean {
  if (postgresErrorField(error, "code") !== PG_FOREIGN_KEY_VIOLATION) return false;
  return (postgresErrorField(error, "constraint_name") ?? postgresErrorField(error, "constraint")) === SKIPPED_CHAT_FK;
}

/**
 * Persist one skipped decision on the live write path.
 *
 * The live hot path cannot pre-check the chat row: that would restore the
 * per-event chat query PERF-031 removed, for every event, to serve a case that
 * only occurs when a chat is deleted mid-session. Instead the insert is
 * attempted optimistically and, if and only if it fails on the `chat_id`
 * foreign key, retried once without the reference — mirroring what the
 * background evaluator already does with `existingChats`. Any other error
 * propagates to the caller's non-fatal warn path.
 */
async function insertSkippedRowDroppingMissingChat(
  db: Database,
  row: typeof contextTreeIoSkippedEvents.$inferInsert,
): Promise<void> {
  if (row.chatId === null) {
    await db
      .insert(contextTreeIoSkippedEvents)
      .values(row)
      .onConflictDoNothing({ target: contextTreeIoSkippedEvents.sourceSessionEventId });
    return;
  }
  try {
    // A nested transaction is a savepoint when `db` is already a transaction:
    // a dangling-chat FK violation rolls back only this insert so the
    // enclosing binding-lock transaction stays usable.
    await db.transaction(async (savepoint) => {
      await savepoint
        .insert(contextTreeIoSkippedEvents)
        .values(row)
        .onConflictDoNothing({ target: contextTreeIoSkippedEvents.sourceSessionEventId });
    });
  } catch (error) {
    if (!isSkippedChatForeignKeyViolation(error)) throw error;
    await db
      .insert(contextTreeIoSkippedEvents)
      .values({ ...row, chatId: null })
      .onConflictDoNothing({ target: contextTreeIoSkippedEvents.sourceSessionEventId });
  }
}

function deriveEventIo(event: SessionEvent, runtimeProvider: string): EventIoDerivation | ContextTreeIoSkipReason {
  if (event.kind === "context_tree_usage") return { action: "read", source: "legacy_context_tree_usage" };
  if (event.kind !== "tool_call") return "event_kind_not_io";
  if (event.payload.status !== "ok") return "status_not_ok";

  const toolName = event.payload.name;
  if (runtimeProvider === "codex" && toolName === "file_change") {
    return { action: "write", source: "codex_file_change" };
  }
  if (runtimeProvider === "cursor" && CURSOR_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "cursor_read_tool" };
  }
  if (runtimeProvider === "cursor" && CURSOR_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "cursor_write_tool" };
  }
  if (runtimeProvider === "grok" && GROK_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "grok_read_tool" };
  }
  if (runtimeProvider === "grok" && GROK_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "grok_write_tool" };
  }
  if (runtimeProvider === "kimi-code" && KIMI_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "kimi_read_tool" };
  }
  if (runtimeProvider === "kimi-code" && KIMI_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "kimi_write_tool" };
  }
  if (runtimeProvider === "opencode" && OPENCODE_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "opencode_read_tool" };
  }
  if (runtimeProvider === "opencode" && OPENCODE_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "opencode_write_tool" };
  }
  if (runtimeProvider === "pi" && PI_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "pi_read_tool" };
  }
  if (runtimeProvider === "pi" && PI_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "pi_write_tool" };
  }
  if (isClaudeRuntime(runtimeProvider) && CLAUDE_READ_TOOLS.has(toolName)) {
    return { action: "read", source: "claude_read_tool" };
  }
  if (isClaudeRuntime(runtimeProvider) && CLAUDE_WRITE_TOOLS.has(toolName)) {
    return { action: "write", source: "claude_write_tool" };
  }
  if (isShellTool(runtimeProvider, toolName)) {
    return shellToolCanRead(event) ? { action: "read", source: "shell_command" } : "unsupported_shell_command";
  }

  return "unsupported_tool";
}

function legacyFileRef(event: SessionEvent, bindingRepo: string, bindingBranch: string): ToolFileRef | null {
  if (event.kind !== "context_tree_usage") return null;
  const nodePath = event.payload.nodePath;
  return {
    origin: "runtime_metadata",
    repoUrl: event.payload.treeRepoUrl ?? bindingRepo,
    repoBranch: bindingBranch,
    repoRelativePath: nodePath ?? "/",
    pathKind: nodePath ? "file" : "repo",
  };
}

function extractFileRefs(event: SessionEvent, bindingRepo: string, bindingBranch: string): FileRefRecord[] {
  const legacy = legacyFileRef(event, bindingRepo, bindingBranch);
  if (legacy) return [{ ref: legacy, sourceIndex: 0 }];

  if (event.kind !== "tool_call" || event.payload.status !== "ok") return [];
  const refs = event.payload.toolFileRefs ?? [];
  const records: FileRefRecord[] = [];
  for (let index = 0; index < refs.length; index++) {
    const ref = refs[index];
    if (ref) records.push({ ref, sourceIndex: index });
  }
  return records;
}

function normalizeFileRef(
  ref: ToolFileRef,
  bindingRepo: string,
  bindingBranch: string,
  includeRepoHeadCommit: boolean,
): { ok: true; normalized: NormalizedFileRef } | { ok: false; reason: ContextTreeIoSkipReason } {
  const parsed = toolFileRefSchema.safeParse(ref);
  if (!parsed.success) return { ok: false, reason: "ref_schema_invalid" };

  const expectedRepo = canonicalGitRepoUrl(bindingRepo);
  const reportedRepo = canonicalGitRepoUrl(parsed.data.repoUrl);
  if (!expectedRepo || !reportedRepo || expectedRepo !== reportedRepo) {
    return { ok: false, reason: "ref_repo_mismatch" };
  }

  const targetKind = parsed.data.pathKind ?? "file";
  if (!parsed.data.repoRelativePath) return { ok: false, reason: "ref_path_invalid" };
  const targetPath = normalizeTargetPath(parsed.data.repoRelativePath, targetKind);
  if (!targetPath) return { ok: false, reason: "ref_path_invalid" };
  const refMetadata = { ...(parsed.data.metadata ?? {}) };
  // Reserved provenance must come only from the validated top-level field.
  // Never let caller-controlled generic metadata smuggle it onto writes.
  delete refMetadata.repoHeadCommit;

  return {
    ok: true,
    normalized: {
      treeRepoUrl: bindingRepo,
      treeBranch: parsed.data.repoBranch ?? bindingBranch,
      targetKind,
      targetPath,
      metadata: {
        ...refMetadata,
        origin: parsed.data.origin,
        ...(parsed.data.localPath ? { localPath: parsed.data.localPath } : {}),
        ...(includeRepoHeadCommit && parsed.data.repoHeadCommit
          ? { repoHeadCommit: parsed.data.repoHeadCommit.toLowerCase() }
          : {}),
      },
    },
  };
}

function buildContextTreeIoDecision(input: {
  event: SessionEvent;
  runtimeProvider: string;
  bindingRepo: string | null | undefined;
  bindingBranch: string;
  chatInOrg?: boolean;
}): InternalContextTreeIoDecision {
  if (!input.bindingRepo) return { recordable: false, reason: "no_org_context_tree_binding" };

  const refs = extractFileRefs(input.event, input.bindingRepo, input.bindingBranch);
  const hasGitStatusDeltaRef = refs.some(({ ref }) => ref.origin === GIT_STATUS_DELTA_REF_ORIGIN);
  const derivation = deriveEventIo(input.event, input.runtimeProvider);
  const baseDerivation = typeof derivation === "string" ? null : derivation;
  const derivationSkipReason = typeof derivation === "string" ? derivation : null;
  if (!baseDerivation && !hasGitStatusDeltaRef) {
    return { recordable: false, reason: derivationSkipReason ?? "unsupported_tool" };
  }
  if (refs.length === 0) return { recordable: false, reason: "no_tool_file_refs" };

  const normalizedRefs: NormalizedFileRefRecord[] = [];
  let firstRejectedReason: ContextTreeIoSkipReason | null = null;
  for (const { ref, sourceIndex } of refs) {
    const refDerivation = ref.origin === GIT_STATUS_DELTA_REF_ORIGIN ? GIT_STATUS_DELTA_DERIVATION : baseDerivation;
    if (!refDerivation) continue;
    const normalized = normalizeFileRef(ref, input.bindingRepo, input.bindingBranch, refDerivation.action === "read");
    if (!normalized.ok) {
      firstRejectedReason ??= normalized.reason;
      continue;
    }
    normalizedRefs.push({ normalized: normalized.normalized, sourceIndex, derivation: refDerivation });
  }

  if (normalizedRefs.length === 0) {
    return { recordable: false, reason: firstRejectedReason ?? "ref_schema_invalid" };
  }
  if (input.chatInOrg === false) return { recordable: false, reason: "chat_not_in_org" };

  return { recordable: true, derivation: baseDerivation ?? GIT_STATUS_DELTA_DERIVATION, refs: normalizedRefs };
}

function toolNameOf(event: SessionEvent): string | null {
  return event.kind === "tool_call" ? event.payload.name : null;
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function sortedCountEntries(
  map: Map<string, number>,
  keyName: "runtimeProvider" | "toolName",
): Array<{ runtimeProvider: string; eventCount: number } | { toolName: string; eventCount: number }> {
  return [...map.entries()]
    .sort(([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount || leftKey.localeCompare(rightKey))
    .map(([key, eventCount]) => ({ [keyName]: key, eventCount })) as Array<
    { runtimeProvider: string; eventCount: number } | { toolName: string; eventCount: number }
  >;
}

export function explainContextTreeIoDecision(input: ExplainContextTreeIoDecisionInput): ContextTreeIoDecision {
  const parsed = sessionEventSchema.safeParse({
    kind: input.sessionEvent.kind,
    payload: input.sessionEvent.payload,
  });
  if (!parsed.success) return { recordable: false, reason: "event_kind_not_io" };

  const decision = buildContextTreeIoDecision({
    event: parsed.data,
    runtimeProvider: input.runtimeProvider,
    bindingRepo: input.bindingRepo,
    bindingBranch: input.bindingBranch ?? "main",
    chatInOrg: input.chatInOrg,
  });
  return decision.recordable ? { recordable: true } : { recordable: false, reason: decision.reason };
}

export async function summarizeContextTreeIoSkippedEvents(
  db: Database,
  organizationId: string,
  windowDays: number,
  options: ContextTreeIoSummaryOptions = {},
): Promise<ContextTreeIoSkipSummary> {
  // Read-only: skipped decisions are persisted by the background evaluator
  // (`evaluateContextTreeIoSessionEvents`). This never scans session_events.
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const rows = await timeWithSink(options.timing, "io_skipped_rows_query", () =>
    db
      .select({
        reason: contextTreeIoSkippedEvents.reason,
        agentId: contextTreeIoSkippedEvents.agentId,
        runtimeProvider: contextTreeIoSkippedEvents.runtimeProvider,
        toolName: contextTreeIoSkippedEvents.toolName,
      })
      .from(contextTreeIoSkippedEvents)
      .where(
        and(
          eq(contextTreeIoSkippedEvents.organizationId, organizationId),
          gte(contextTreeIoSkippedEvents.eventCreatedAt, since),
        ),
      ),
  );
  options.timing?.("io_skipped_rows", 0, { rowCount: rows.length });

  const byReason = new Map<
    ContextTreeIoSkipReason,
    {
      eventCount: number;
      agentIds: Set<string>;
      runtimeProviders: Map<string, number>;
      toolNames: Map<string, number>;
    }
  >();
  for (const row of rows) {
    const reason = contextTreeIoSkipReasonSchema.parse(row.reason);
    const bucket = byReason.get(reason) ?? {
      eventCount: 0,
      agentIds: new Set<string>(),
      runtimeProviders: new Map<string, number>(),
      toolNames: new Map<string, number>(),
    };
    bucket.eventCount += 1;
    bucket.agentIds.add(row.agentId);
    incrementCount(bucket.runtimeProviders, row.runtimeProvider);
    if (row.toolName) incrementCount(bucket.toolNames, row.toolName);
    byReason.set(reason, bucket);
  }

  const reasons = [...byReason.entries()]
    .sort(
      ([leftReason, left], [rightReason, right]) =>
        right.eventCount - left.eventCount || leftReason.localeCompare(rightReason),
    )
    .map(
      ([reason, bucket]): ContextTreeIoSkipBreakdown => ({
        reason,
        eventCount: bucket.eventCount,
        agentCount: bucket.agentIds.size,
        runtimeProviders: sortedCountEntries(bucket.runtimeProviders, "runtimeProvider") as Array<{
          runtimeProvider: string;
          eventCount: number;
        }>,
        toolNames: sortedCountEntries(bucket.toolNames, "toolName") as Array<{ toolName: string; eventCount: number }>,
      }),
    );

  return {
    windowDays,
    totalEventCount: reasons.reduce((sum, row) => sum + row.eventCount, 0),
    reasons,
  };
}

/**
 * Persist Context Tree IO decisions under the organization settings lock.
 * Reads the current binding once inside the lock. When `binding` is supplied
 * (a caller-preloaded value) it is compared against the current binding and
 * the write is dropped if the binding moved; binding mutations take the same
 * lock and clear the org's skip rows, so a stale decision cannot land after
 * a rebind commits.
 */
async function writeUnderContextTreeBindingLock(
  db: Database,
  organizationId: string,
  binding: ContextTreeIoBinding | null,
  write: (txDb: Database, currentBinding: ContextTreeIoBinding) => Promise<void>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    await lockOrganizationForSettingsMutation(txDb, organizationId);
    const currentBinding: ContextTreeIoBinding = (await getOrgContextTreeBinding(txDb, organizationId)) ?? {};
    if (binding !== null && !sameContextTreeIoBinding(binding, currentBinding)) return false;
    await write(txDb, currentBinding);
    return true;
  });
}

/**
 * Evaluate one session event for Context Tree IO and persist the decision:
 * `context_tree_io_events` rows when recordable, one skipped row otherwise.
 *
 * Non-candidates return before taking the org lock or reading settings. For
 * candidates the binding is read exactly once, inside the write transaction;
 * a caller-supplied `contextTreeBinding` is compared against that current
 * value and the write is dropped if the binding moved.
 */
export async function recordFromSessionEvent(
  db: Database,
  input: RecordContextTreeIoInput & { contextTreeBinding?: ContextTreeIoBinding },
): Promise<void> {
  if (!isContextTreeIoCandidate(input.sessionEvent.kind, input.sessionEvent.payload)) return;

  const parsed = sessionEventSchema.safeParse({ kind: input.sessionEvent.kind, payload: input.sessionEvent.payload });
  const event = parsed.success ? parsed.data : null;
  const toolName = event ? toolNameOf(event) : null;
  const createdAt = new Date(input.sessionEvent.createdAt);

  let skipReason: ContextTreeIoSkipReason | null = null;
  const persisted = await writeUnderContextTreeBindingLock(
    db,
    input.organizationId,
    input.contextTreeBinding ?? null,
    async (txDb, currentBinding) => {
      const decisionBinding = input.contextTreeBinding ?? currentBinding;
      const bindingBranch = decisionBinding.branch ?? "main";
      const decision: InternalContextTreeIoDecision = event
        ? buildContextTreeIoDecision({
            event,
            runtimeProvider: input.runtimeProvider,
            bindingRepo: decisionBinding.repo,
            bindingBranch,
          })
        : { recordable: false, reason: "event_kind_not_io" };

      if (!decision.recordable) {
        skipReason = decision.reason;
        await insertSkippedRowDroppingMissingChat(
          txDb,
          buildContextTreeIoSkippedRow({
            organizationId: input.organizationId,
            agentId: input.agentId,
            chatId: input.chatId,
            runtimeProvider: input.runtimeProvider,
            sessionEventId: input.sessionEvent.id,
            createdAt,
            reason: decision.reason,
            toolName,
          }),
        );
        return;
      }

      const [chat] = await txDb
        .select({ id: chats.id })
        .from(chats)
        .where(and(eq(chats.id, input.chatId), eq(chats.organizationId, input.organizationId)))
        .limit(1);
      if (!chat) {
        // The chat is gone or belongs to another organization. Persist the
        // decision without a chat reference so the event is decided once and
        // stops being re-evaluated; `io_events.chat_id` cannot hold it.
        await insertSkippedRowDroppingMissingChat(
          txDb,
          buildContextTreeIoSkippedRow({
            organizationId: input.organizationId,
            agentId: input.agentId,
            chatId: null,
            runtimeProvider: input.runtimeProvider,
            sessionEventId: input.sessionEvent.id,
            createdAt,
            reason: "chat_not_in_org",
            toolName,
          }),
        );
        return;
      }

      const rows = buildContextTreeIoEventRows({
        organizationId: input.organizationId,
        agentId: input.agentId,
        chatId: input.chatId,
        runtimeProvider: input.runtimeProvider,
        sessionEventId: input.sessionEvent.id,
        createdAt,
        decision,
      });
      if (rows.length === 0) return;
      await txDb
        .insert(contextTreeIoEvents)
        .values(rows)
        .onConflictDoNothing({
          target: [contextTreeIoEvents.sourceSessionEventId, contextTreeIoEvents.sourceIndex],
        });
    },
  );

  if (persisted && skipReason) {
    log.debug(
      {
        reason: skipReason,
        organizationId: input.organizationId,
        agentId: input.agentId,
        chatId: input.chatId,
        sessionEventId: input.sessionEvent.id,
        runtimeProvider: input.runtimeProvider,
        eventKind: input.sessionEvent.kind,
        toolName,
      },
      "context tree io event skipped",
    );
  }
}

export type ContextTreeIoEvaluationResult = {
  /** Organizations the run visited (bounded by `maxOrganizations`). */
  organizationsVisited: number;
  evaluatedEvents: number;
  recordedEvents: number;
  skippedEvents: number;
  /** True when a bound stopped the run before every visited org was drained. */
  truncated: boolean;
  /**
   * Where the next run should resume organization discovery; `null` means the
   * candidate list was exhausted. Fairness only — never correctness.
   */
  nextOrganizationPageAfter: string | null;
};

type ContextTreeIoEvaluationCandidate = {
  id: string;
  agentId: string;
  chatId: string;
  createdAt: Date;
  runtimeProvider: string;
  /** Parsed row; null when the stored payload violates sessionEventSchema. */
  event: SessionEvent | null;
};

/**
 * Bounded, resumable Context Tree IO evaluation — replaces the per-GET
 * backfill. Every tick starts from durable, undecided state (events that have
 * neither an `io_events` row nor a skipped row), so it needs no cursor and is
 * safe to run on every server instance: `ON CONFLICT DO NOTHING` on both
 * inserts makes a duplicate evaluation across instances a no-op.
 *
 * Bounds: at most `maxOrganizations` (default 5) organizations, `maxEvents`
 * (default 500) events per run, and `maxBatchesPerOrganization` (default 2)
 * batches of `batchSize` (default 100) inside one organization, yielding to
 * the event loop between batches. Hitting a bound returns; the next tick
 * continues from whatever is still undecided in the database.
 *
 * Every session_events read is bounded: `windowDays` (default 30, the largest
 * snapshot window) plus `LIMIT batchSize` per organization. Organization
 * discovery never reads session_events at all.
 */
export async function evaluateContextTreeIoSessionEvents(
  db: Database,
  options: {
    batchSize?: number;
    maxBatchesPerOrganization?: number;
    maxOrganizations?: number;
    maxEvents?: number;
    windowDays?: number;
    /** Restrict the run to one organization (direct callers, tests). */
    organizationId?: string;
    /**
     * Resume candidate-organization discovery after this organization id (the
     * previous run's `nextOrganizationPageAfter`). `null` starts from the
     * beginning. Fairness only: pending work is always re-derived from the
     * database, so a lost or duplicated cursor cannot lose a decision.
     */
    organizationPageAfter?: string | null;
    /**
     * Binding to decide against instead of re-reading settings. Direct
     * callers that already resolved a binding pass it so decisions match the
     * read they are about to perform.
     */
    contextTreeBinding?: ContextTreeIoBinding;
    /** Restrict candidate selection to one agent (session cleanup path). */
    agentId?: string;
    /** Restrict candidate selection to one chat (session cleanup path). */
    chatId?: string;
    /**
     * Classify candidates with this provider instead of
     * `agents.runtime_provider` (runtime-switch cleanup evaluates events
     * emitted by the old provider after the agent row already switched).
     */
    runtimeProvider?: string;
    now?: Date;
    timing?: TimingSink;
  } = {},
): Promise<ContextTreeIoEvaluationResult> {
  const batchSize = Math.max(1, options.batchSize ?? CONTEXT_TREE_IO_BACKFILL_BATCH_SIZE);
  const maxBatchesPerOrganization = Math.max(
    1,
    options.maxBatchesPerOrganization ?? CONTEXT_TREE_IO_BACKFILL_MAX_BATCHES_PER_ORGANIZATION,
  );
  const maxOrganizations = Math.max(0, options.maxOrganizations ?? CONTEXT_TREE_IO_BACKFILL_MAX_ORGANIZATIONS_PER_RUN);
  const maxEvents = Math.max(0, options.maxEvents ?? CONTEXT_TREE_IO_BACKFILL_MAX_EVENTS_PER_RUN);
  const windowDays = options.windowDays ?? CONTEXT_TREE_IO_BACKFILL_WINDOW_DAYS;
  const since = new Date((options.now ?? new Date()).getTime() - windowDays * DAY_MS);
  const result: ContextTreeIoEvaluationResult = {
    organizationsVisited: 0,
    evaluatedEvents: 0,
    recordedEvents: 0,
    skippedEvents: 0,
    truncated: false,
    nextOrganizationPageAfter: null,
  };
  if (maxEvents <= 0 || maxOrganizations <= 0) return result;

  const organizationPage = options.organizationId
    ? { organizationIds: [options.organizationId], nextCursor: null }
    : await selectCandidateOrganizationPage(
        db,
        options.organizationPageAfter ?? null,
        maxOrganizations,
        options.timing,
      );
  const pendingOrganizations = organizationPage.organizationIds;
  const pageHasMoreOrganizations = organizationPage.nextCursor !== null;
  // Resume after the last organization this run actually looked at while
  // there are still later organizations (or a next page) to visit, so a run
  // cut short inside one org's backlog does not starve them. When the last
  // organization of a terminal page is cut short there is nothing later to
  // visit: returning its own ID would make the next tick fetch an empty page
  // and waste a full interval, so restart from the top instead.
  let resumeAfter: string | null = null;

  if (pageHasMoreOrganizations) {
    // A full page means candidate organizations are left for the next tick.
    result.truncated = true;
  }
  for (let index = 0; index < pendingOrganizations.length; index++) {
    const organizationId = pendingOrganizations[index];
    if (!organizationId) continue;
    const hasLaterOrganizations = index + 1 < pendingOrganizations.length || pageHasMoreOrganizations;
    result.organizationsVisited += 1;
    resumeAfter = organizationId;
    const binding: ContextTreeIoBinding =
      options.contextTreeBinding ?? (await getOrgContextTreeBinding(db, organizationId)) ?? {};
    for (let batch = 0; batch < maxBatchesPerOrganization; batch++) {
      const remaining = maxEvents - result.evaluatedEvents;
      if (remaining <= 0) {
        result.truncated = true;
        result.nextOrganizationPageAfter = hasLaterOrganizations ? organizationId : null;
        return result;
      }
      const limit = Math.min(batchSize, remaining);
      const candidates = await selectPendingCandidates(db, organizationId, since, limit, options.timing, {
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(options.chatId ? { chatId: options.chatId } : {}),
        ...(options.runtimeProvider ? { runtimeProvider: options.runtimeProvider } : {}),
      });
      if (candidates.length === 0) break;
      // Yield before the writes so a backlog never monopolizes one tick.
      await yieldToEventLoop();
      const evaluated = await evaluateCandidateBatch(db, organizationId, binding, candidates, options.now);
      if (evaluated.discarded) break;
      result.evaluatedEvents += candidates.length;
      result.recordedEvents += evaluated.recordedEvents;
      result.skippedEvents += evaluated.skippedEvents;
      if (candidates.length < limit) break;
      if (batch + 1 >= maxBatchesPerOrganization) {
        result.truncated = true;
        result.nextOrganizationPageAfter = hasLaterOrganizations ? organizationId : null;
        return result;
      }
    }
  }
  result.nextOrganizationPageAfter = pageHasMoreOrganizations ? resumeAfter : null;
  return result;
}

/**
 * One page of candidate organizations, discovered without reading
 * session_events.
 *
 * Discovery reads `agents` (one small, org-indexed table) with keyset
 * pagination on `organization_id`, instead of running a whole-window
 * `SELECT DISTINCT organization_id FROM session_events` join. The old shape
 * made every 30s tick scan all IO candidates of the last 30 days — exactly the
 * unbounded long run PERF-031 exists to remove. Whether an organization
 * actually has pending work is decided afterwards by the per-organization
 * bounded candidate query (`LIMIT batchSize`), so an org with nothing pending
 * costs one indexed LIMIT query and no writes.
 *
 * The returned cursor is page-local: it only decides where the next tick
 * starts. Correctness never depends on it (pending work is always re-derived
 * from the database), so a restart or several instances only affect fairness.
 */
async function selectCandidateOrganizationPage(
  db: Database,
  afterOrganizationId: string | null,
  limit: number,
  timing: TimingSink | undefined,
): Promise<{ organizationIds: string[]; nextCursor: string | null }> {
  const run = () =>
    db
      .select({ organizationId: agents.organizationId })
      .from(agents)
      .where(afterOrganizationId === null ? undefined : gt(agents.organizationId, afterOrganizationId))
      .groupBy(agents.organizationId)
      .orderBy(agents.organizationId)
      .limit(limit + 1);
  const rows = await timeWithSink(timing, "io_eval_orgs", run);
  const hasMore = rows.length > limit;
  const organizationIds = rows.slice(0, limit).map((row) => row.organizationId);
  return {
    organizationIds,
    nextCursor: hasMore ? (organizationIds.at(-1) ?? null) : null,
  };
}

async function selectPendingCandidates(
  db: Database,
  organizationId: string,
  since: Date,
  limit: number,
  timing: TimingSink | undefined,
  scope: { agentId?: string; chatId?: string; runtimeProvider?: string } = {},
): Promise<ContextTreeIoEvaluationCandidate[]> {
  const filters = [
    eq(agents.organizationId, organizationId),
    gte(sessionEvents.createdAt, since),
    contextTreeIoCandidateSql(),
    pendingEvaluationSql(),
  ];
  if (scope.agentId) filters.push(eq(sessionEvents.agentId, scope.agentId));
  if (scope.chatId) filters.push(eq(sessionEvents.chatId, scope.chatId));
  const run = () =>
    db
      .select({
        id: sessionEvents.id,
        agentId: sessionEvents.agentId,
        chatId: sessionEvents.chatId,
        kind: sessionEvents.kind,
        payload: sessionEvents.payload,
        createdAt: sessionEvents.createdAt,
        runtimeProvider: agents.runtimeProvider,
      })
      .from(sessionEvents)
      .innerJoin(agents, eq(agents.uuid, sessionEvents.agentId))
      .where(and(...filters))
      // Oldest first so a long backlog drains forward instead of ping-ponging
      // between the newest events.
      .orderBy(sessionEvents.createdAt, sessionEvents.id)
      .limit(limit);
  const rows = await timeWithSink(timing, "io_eval_scan", run, { organizationId });
  timing?.("io_eval_rows", 0, { rowCount: rows.length, organizationId });
  return rows.map((row) => {
    const parsed = sessionEventSchema.safeParse({ kind: row.kind, payload: row.payload });
    return {
      id: row.id,
      agentId: row.agentId,
      chatId: row.chatId,
      createdAt: row.createdAt,
      runtimeProvider: scope.runtimeProvider ?? row.runtimeProvider,
      event: parsed.success ? parsed.data : null,
    };
  });
}

async function evaluateCandidateBatch(
  db: Database,
  organizationId: string,
  binding: ContextTreeIoBinding,
  candidates: ContextTreeIoEvaluationCandidate[],
  now: Date | undefined,
): Promise<{ recordedEvents: number; skippedEvents: number; discarded: boolean }> {
  const bindingBranch = binding.branch ?? "main";
  const chatIds = [...new Set(candidates.map((row) => row.chatId))];
  const existingChats = new Set(
    (await db.select({ id: chats.id }).from(chats).where(inArray(chats.id, chatIds))).map((row) => row.id),
  );
  const inOrgChats = new Set(
    (
      await db
        .select({ id: chats.id })
        .from(chats)
        .where(and(eq(chats.organizationId, organizationId), inArray(chats.id, chatIds)))
    ).map((row) => row.id),
  );

  const ioRows: Array<typeof contextTreeIoEvents.$inferInsert> = [];
  const skippedRows: Array<typeof contextTreeIoSkippedEvents.$inferInsert> = [];
  const decidedAt = now;
  for (const row of candidates) {
    const event = row.event;
    const toolName = event ? toolNameOf(event) : null;
    let reason: ContextTreeIoSkipReason | null = null;
    let decision: InternalContextTreeIoDecision;
    if (!event) {
      decision = { recordable: false, reason: "event_kind_not_io" };
    } else {
      decision = buildContextTreeIoDecision({
        event,
        runtimeProvider: row.runtimeProvider,
        bindingRepo: binding.repo,
        bindingBranch,
        chatInOrg: inOrgChats.has(row.chatId),
      });
    }
    if (!decision.recordable) {
      reason = decision.reason;
      skippedRows.push(
        buildContextTreeIoSkippedRow({
          organizationId,
          agentId: row.agentId,
          // A vanished chat has no row to reference; the decision is still
          // persisted so the event never comes back for re-evaluation.
          chatId: existingChats.has(row.chatId) ? row.chatId : null,
          runtimeProvider: row.runtimeProvider,
          sessionEventId: row.id,
          createdAt: row.createdAt,
          reason,
          toolName,
          decidedAt,
        }),
      );
      continue;
    }
    ioRows.push(
      ...buildContextTreeIoEventRows({
        organizationId,
        agentId: row.agentId,
        chatId: row.chatId,
        runtimeProvider: row.runtimeProvider,
        sessionEventId: row.id,
        createdAt: row.createdAt,
        decision,
      }),
    );
  }

  if (skippedRows.length === 0 && ioRows.length === 0) {
    return { recordedEvents: 0, skippedEvents: 0, discarded: false };
  }

  // Serialize with every settings mutation (putOrgSetting, initialize,
  // delete) on the same organization lock. A rebind that committed after
  // we loaded `binding` would have cleared the org's skip rows; letting this
  // batch insert skips decided against the stale binding would mark those
  // events decided forever. Re-read under the lock and drop the whole batch
  // if the binding moved, so the events stay pending for the next tick.
  const persisted = await writeUnderContextTreeBindingLock(db, organizationId, binding, async (txDb) => {
    if (skippedRows.length > 0) {
      await txDb
        .insert(contextTreeIoSkippedEvents)
        .values(skippedRows)
        .onConflictDoNothing({ target: contextTreeIoSkippedEvents.sourceSessionEventId });
    }
    if (ioRows.length > 0) {
      await txDb
        .insert(contextTreeIoEvents)
        .values(ioRows)
        .onConflictDoNothing({
          target: [contextTreeIoEvents.sourceSessionEventId, contextTreeIoEvents.sourceIndex],
        });
    }
  });
  if (!persisted) {
    return { recordedEvents: 0, skippedEvents: 0, discarded: true };
  }
  return { recordedEvents: ioRows.length, skippedEvents: skippedRows.length, discarded: false };
}

function sameContextTreeIoBinding(left: ContextTreeIoBinding, right: ContextTreeIoBinding): boolean {
  const leftRepo = left.repo ? (canonicalGitRepoUrl(left.repo) ?? left.repo) : null;
  const rightRepo = right.repo ? (canonicalGitRepoUrl(right.repo) ?? right.repo) : null;
  return leftRepo === rightRepo && (left.branch ?? "main") === (right.branch ?? "main");
}

export type ContextTreeIoCleanupEvaluation = {
  /** Nothing in the cleanup scope is undecided and no binding-dependent skip blocks the delete. */
  drained: boolean;
  /** Candidates decided (io rows or skip rows persisted) by this evaluation round. */
  decidedEvents: number;
  /** A binding-dependent skip row still blocks cleanup until a rebind re-judges it. */
  bindingDependentSkip: boolean;
};

/**
 * Decide one bounded slice of pending Context Tree IO candidates for one agent
 * (optionally one chat) before session cleanup deletes their `session_events`
 * rows. The evaluation is bounded by the same per-run defaults as the
 * background tick, so callers that must drain a backlog loop on the result:
 * `decidedEvents > 0` means the round made progress, `drained` means nothing
 * is left to decide, and `bindingDependentSkip` means no amount of further
 * evaluation can help until the Context Tree binding changes.
 */
export async function evaluatePendingContextTreeIoBeforeCleanup(
  db: Database,
  input: { agentId: string; organizationId?: string; chatId?: string; runtimeProvider?: string },
): Promise<ContextTreeIoCleanupEvaluation> {
  let organizationId = input.organizationId;
  if (!organizationId) {
    const [agent] = await db
      .select({ organizationId: agents.organizationId })
      .from(agents)
      .where(eq(agents.uuid, input.agentId))
      .limit(1);
    if (!agent) return { drained: true, decidedEvents: 0, bindingDependentSkip: false };
    organizationId = agent.organizationId;
  }
  const now = new Date();
  const since = new Date(now.getTime() - CONTEXT_TREE_IO_BACKFILL_WINDOW_DAYS * DAY_MS);
  const scope = {
    agentId: input.agentId,
    ...(input.chatId ? { chatId: input.chatId } : {}),
  };
  const hasPending = async (target: Database) =>
    (await selectPendingCandidates(target, organizationId, since, 1, undefined, scope)).length > 0;
  const hasBindingDependentSkip = async (target: Database) =>
    (
      await target
        .select({ sourceSessionEventId: contextTreeIoSkippedEvents.sourceSessionEventId })
        .from(contextTreeIoSkippedEvents)
        .where(
          and(
            eq(contextTreeIoSkippedEvents.organizationId, organizationId),
            eq(contextTreeIoSkippedEvents.agentId, input.agentId),
            ...(input.chatId ? [eq(contextTreeIoSkippedEvents.chatId, input.chatId)] : []),
            inArray(contextTreeIoSkippedEvents.reason, BINDING_DEPENDENT_SKIP_REASONS),
          ),
        )
        .limit(1)
    ).length > 0;
  if (!(await hasPending(db))) {
    const bindingDependentSkip = await hasBindingDependentSkip(db);
    return { drained: !bindingDependentSkip, decidedEvents: 0, bindingDependentSkip };
  }
  const evaluated = await evaluateContextTreeIoSessionEvents(db, {
    organizationId,
    ...scope,
    now,
    ...(input.runtimeProvider ? { runtimeProvider: input.runtimeProvider } : {}),
  });
  const pending = await hasPending(db);
  const bindingDependentSkip = await hasBindingDependentSkip(db);
  return {
    drained: !pending && !bindingDependentSkip,
    decidedEvents: evaluated.evaluatedEvents,
    bindingDependentSkip,
  };
}

export type RejudgeRetainedContextTreeIoResult = {
  /** Retained skip rows whose source event was still present. */
  rejudged: number;
  /** Source events recorded as Context Tree IO and consumed. */
  recorded: number;
  /** Source events that stayed on a re-judgeable skip for a later rebind. */
  retained: number;
  /** Source events re-judged to a terminal skip and consumed. */
  terminal: number;
  /** Retained skip rows dropped because their source event was already gone. */
  droppedDangling: number;
};

/**
 * Re-judge every re-judgeable skip row of one organization against a new
 * Context Tree binding, inside the caller's settings transaction.
 *
 * A source event that is still in `session_events` is re-classified with the
 * same decision logic as the live/background paths:
 * - recordable, evicted session: write `context_tree_io_events`, consume the
 *   source and skip rows (visibility never returns);
 * - recordable, live session: write `context_tree_io_events`, drop the skip
 *   row, keep the source row and its visibility;
 * - re-judgeable skip: update the skip reason and keep the source row hidden;
 * - terminal skip: update the skip reason; consume the source row only for an
 *   evicted session (a live session keeps its history).
 * Retained skip rows whose source row is gone can never be re-judged and are
 * dropped.
 */
export async function rejudgeRetainedContextTreeIoForOrganization(
  db: Database,
  organizationId: string,
  binding: ContextTreeIoBinding | null,
  options: { now?: Date } = {},
): Promise<RejudgeRetainedContextTreeIoResult> {
  const now = options.now ?? new Date();
  const result: RejudgeRetainedContextTreeIoResult = {
    rejudged: 0,
    recorded: 0,
    retained: 0,
    terminal: 0,
    droppedDangling: 0,
  };

  const rows = await db
    .select({
      sourceSessionEventId: contextTreeIoSkippedEvents.sourceSessionEventId,
      runtimeProvider: contextTreeIoSkippedEvents.runtimeProvider,
      agentId: sessionEvents.agentId,
      chatId: sessionEvents.chatId,
      kind: sessionEvents.kind,
      payload: sessionEvents.payload,
      createdAt: sessionEvents.createdAt,
      sessionEvicted: sql<boolean>`${evictedSessionExistsSql(
        sql`${sessionEvents.agentId}`,
        sql`${sessionEvents.chatId}`,
      )}`,
    })
    .from(contextTreeIoSkippedEvents)
    .innerJoin(sessionEvents, eq(sessionEvents.id, contextTreeIoSkippedEvents.sourceSessionEventId))
    .where(
      and(
        eq(contextTreeIoSkippedEvents.organizationId, organizationId),
        inArray(contextTreeIoSkippedEvents.reason, RETAINED_SOURCE_SKIP_REASONS),
      ),
    );

  const dangling = await db
    .delete(contextTreeIoSkippedEvents)
    .where(
      and(
        eq(contextTreeIoSkippedEvents.organizationId, organizationId),
        inArray(contextTreeIoSkippedEvents.reason, RETAINED_SOURCE_SKIP_REASONS),
        sql`NOT EXISTS (
          SELECT 1 FROM ${sessionEvents}
          WHERE ${sessionEvents.id} = ${contextTreeIoSkippedEvents.sourceSessionEventId}
        )`,
      ),
    )
    .returning({ sourceSessionEventId: contextTreeIoSkippedEvents.sourceSessionEventId });
  result.droppedDangling = dangling.length;

  if (rows.length === 0) return result;

  const chatIds = [...new Set(rows.map((row) => row.chatId))];
  const chatRows = await db
    .select({ id: chats.id, organizationId: chats.organizationId })
    .from(chats)
    .where(inArray(chats.id, chatIds));
  const inOrgChatIds = new Set(chatRows.filter((row) => row.organizationId === organizationId).map((row) => row.id));
  const bindingBranch = binding?.branch ?? "main";

  const ioRows: Array<typeof contextTreeIoEvents.$inferInsert> = [];
  const consumedSourceIds: string[] = [];
  const consumedSkipIds: string[] = [];
  const skipUpdates: Array<{ sourceSessionEventId: string; reason: ContextTreeIoSkipReason; toolName: string | null }> =
    [];

  for (const row of rows) {
    result.rejudged += 1;
    const sessionEvicted = row.sessionEvicted === true;
    const parsed = sessionEventSchema.safeParse({ kind: row.kind, payload: row.payload });
    const event = parsed.success ? parsed.data : null;
    const toolName = event ? toolNameOf(event) : null;
    const decision: InternalContextTreeIoDecision = event
      ? buildContextTreeIoDecision({
          event,
          runtimeProvider: row.runtimeProvider,
          bindingRepo: binding?.repo,
          bindingBranch,
          chatInOrg: inOrgChatIds.has(row.chatId),
        })
      : { recordable: false, reason: "event_kind_not_io" };

    if (!decision.recordable) {
      const stillRetained = RETAINED_SOURCE_SKIP_REASONS.includes(decision.reason);
      if (stillRetained) result.retained += 1;
      else result.terminal += 1;
      skipUpdates.push({ sourceSessionEventId: row.sourceSessionEventId, reason: decision.reason, toolName });
      if (!stillRetained && sessionEvicted) consumedSourceIds.push(row.sourceSessionEventId);
      continue;
    }

    result.recorded += 1;
    ioRows.push(
      ...buildContextTreeIoEventRows({
        organizationId,
        agentId: row.agentId,
        chatId: row.chatId,
        runtimeProvider: row.runtimeProvider,
        sessionEventId: row.sourceSessionEventId,
        createdAt: row.createdAt,
        decision,
      }),
    );
    if (sessionEvicted) consumedSourceIds.push(row.sourceSessionEventId);
    consumedSkipIds.push(row.sourceSessionEventId);
  }

  if (ioRows.length > 0) {
    await db
      .insert(contextTreeIoEvents)
      .values(ioRows)
      .onConflictDoNothing({
        target: [contextTreeIoEvents.sourceSessionEventId, contextTreeIoEvents.sourceIndex],
      });
  }

  if (skipUpdates.length > 0) {
    const values = sql.join(
      skipUpdates.map(
        (update) =>
          sql`(${update.sourceSessionEventId}::text, ${update.reason}::text, ${update.toolName}::text, ${now.toISOString()}::timestamptz)`,
      ),
      sql`, `,
    );
    await db.execute(sql`
      UPDATE context_tree_io_skipped_events AS skipped
         SET reason = update_row.reason,
             tool_name = COALESCE(update_row.tool_name, skipped.tool_name),
             decided_at = update_row.decided_at
        FROM (VALUES ${values}) AS update_row(source_session_event_id, reason, tool_name, decided_at)
       WHERE skipped.source_session_event_id = update_row.source_session_event_id
    `);
  }

  if (consumedSkipIds.length > 0) {
    await db
      .delete(contextTreeIoSkippedEvents)
      .where(inArray(contextTreeIoSkippedEvents.sourceSessionEventId, consumedSkipIds));
  }

  if (consumedSourceIds.length > 0) {
    await db.delete(sessionEvents).where(inArray(sessionEvents.id, consumedSourceIds));
  }

  const terminalSourceIds = rows
    .filter((row) => {
      if (consumedSourceIds.includes(row.sourceSessionEventId)) return false;
      const update = skipUpdates.find((item) => item.sourceSessionEventId === row.sourceSessionEventId);
      return update ? !RETAINED_SOURCE_SKIP_REASONS.includes(update.reason) : true;
    })
    .map((row) => row.sourceSessionEventId);
  if (terminalSourceIds.length > 0) {
    await db.execute(sql`
      UPDATE session_events
         SET payload = payload - '${sql.raw(RETAINED_SOURCE_HIDDEN_KEY)}'
       WHERE id IN ${terminalSourceIds}
    `);
  }

  return result;
}

function allEventsSql(organizationId: string, sinceIso: string) {
  return sql`
    WITH all_events AS (
      SELECT
        e.id,
        e.agent_id,
        a.display_name AS agent_name,
        a.avatar_color_token AS agent_avatar_color_token,
        e.runtime_provider,
        e.action,
        e.source,
        e.target_kind,
        e.target_path,
        e.metadata,
        e.chat_id,
        e.created_at
      FROM context_tree_io_events e
      INNER JOIN agents a ON a.uuid = e.agent_id
      WHERE e.organization_id = ${organizationId}
        AND e.created_at >= ${sinceIso}::timestamptz
    )
  `;
}

function emptyBucket(): ContextTreeIoBucket {
  return { agentCount: 0, eventCount: 0, targetCount: 0 };
}

function numberFrom(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function isoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Chats this viewer may actually open — the same membership rule
 * `requireChatAccess` enforces (speaker or watcher, or manages a speaker).
 * Shared with the influence summary so the two Context tab feeds cannot drift
 * into different answers about who gets a clickable chat link.
 */
export async function accessibleChatIdSet(
  db: Database,
  viewer: ContextTreeIoViewer,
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

type ReconcileTelemetryWrite = {
  agentId: string;
  agentName: string;
  agentAvatarColorToken: string | null;
  createdAtMs: number;
  createdAtIso: string;
  // Human-facing node path (case preserved) for telemetry-only rows.
  displayPath: string;
};

// Sentinel key for the root node. The root's git node path is "" and its file
// path is "NODE.md"; both must collapse to the SAME key (root is the tree's
// highest-signal node, so a root edit must reconcile, not split into two rows).
// A non-empty sentinel also keeps root out of the "skip empty key" path.
const ROOT_NODE_KEY = "<root>";

// Human-facing node path: strip a leading slash, the `.md` suffix, and a
// trailing `NODE` segment (so `members/x/NODE.md` → `members/x`, `NODE.md` and
// `/` → "" for root). Case preserved — used for display, not matching.
function displayNodePath(path: string | null): string {
  if (!path) return "";
  return path
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.md$/i, "")
    .replace(/(^|\/)NODE$/i, "");
}

// Normalize a tree path to a stable per-node key so git paths and telemetry
// paths compare equal: `system/x.md`, `/system/x`, `system/x/NODE.md` all map
// to `system/x`; `NODE.md`, ``, and `/` all map to ROOT_NODE_KEY.
function normalizeNodeKey(path: string | null): string {
  const display = displayNodePath(path);
  return display === "" ? ROOT_NODE_KEY : display.toLowerCase();
}

function titleFromNodePath(path: string): string {
  const last = path.split("/").filter(Boolean).at(-1);
  if (!last) return "Context Tree";
  return last.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function writeSortKey(event: ContextTreeWriteEvent): number {
  if (!event.createdAt) return 0;
  const parsed = Date.parse(event.createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Reconcile git-derived writes (complete, including PR merges, but lacking
 * agent identity — git only knows the committer) with session write telemetry
 * (which carries the agent that authored the change). Produces one row per
 * changed node for the window:
 *
 *   - git write + matching telemetry → agent-attributed, with commit / PR / risk
 *   - git write, no telemetry match   → honest git author + commit / PR (a human
 *     or a GitHub merge identity; we do not invent an agent)
 *   - telemetry write, no git commit  → in-flight agent write (no commit / PR)
 *
 * Dedupe key is the normalized node path within the window, so a worktree edit
 * and the PR merge that lands it collapse into a single row instead of double-
 * counting. Reuses the already-computed git `writes`; the only added cost is
 * one indexed telemetry query, so the snapshot's git cache stays untouched.
 */
export async function reconcileContextTreeWrites(
  db: Database,
  organizationId: string,
  windowDays: number,
  gitWrites: ContextTreeWriteEvent[],
  options: ContextTreeIoSummaryOptions = {},
): Promise<ContextTreeWriteEvent[]> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const sinceIso = since.toISOString();
  if (options.backfillSessionEvents !== false) {
    await evaluateContextTreeIoSessionEvents(db, {
      organizationId,
      windowDays,
      timing: options.timing,
      ...(options.contextTreeBinding ? { contextTreeBinding: options.contextTreeBinding } : {}),
    });
  }

  const writeRows = await timeWithSink(options.timing, "write_reconcile_query", () =>
    db.execute<{
      agent_id: string;
      agent_name: string;
      agent_avatar_color_token: string | null;
      target_path: string;
      created_at: Date | string;
    }>(sql`
      ${allEventsSql(organizationId, sinceIso)}
      SELECT
        all_events.agent_id,
        all_events.agent_name,
        all_events.agent_avatar_color_token,
        all_events.target_path,
        all_events.created_at
      FROM all_events
      WHERE all_events.action = 'write'
      ORDER BY all_events.created_at ASC
    `),
  );
  options.timing?.("write_reconcile_rows", 0, { rowCount: writeRows.length, gitWriteCount: gitWrites.length });

  const telemetryByKey = new Map<string, ReconcileTelemetryWrite[]>();
  for (const row of writeRows) {
    const key = normalizeNodeKey(row.target_path);
    const iso = isoOrNull(row.created_at);
    const createdAtMs = iso ? Date.parse(iso) : Number.NaN;
    const list = telemetryByKey.get(key) ?? [];
    list.push({
      agentId: row.agent_id,
      agentName: row.agent_name,
      agentAvatarColorToken: row.agent_avatar_color_token,
      createdAtMs: Number.isNaN(createdAtMs) ? 0 : createdAtMs,
      createdAtIso: iso ?? new Date().toISOString(),
      displayPath: displayNodePath(row.target_path),
    });
    telemetryByKey.set(key, list);
  }

  const reconciled: ContextTreeWriteEvent[] = [];
  // Process git writes oldest-first so each landed commit consumes only the
  // telemetry that preceded IT; a later in-flight edit on the same node stays
  // available for the telemetry-only pass instead of being attached to (and
  // then hidden behind) an older commit.
  const gitWritesOldestFirst = [...gitWrites].sort((a, b) => writeSortKey(a) - writeSortKey(b));
  for (const write of gitWritesOldestFirst) {
    const key = normalizeNodeKey(write.nodePath);
    const rows = telemetryByKey.get(key) ?? [];
    const commitMs = write.createdAt ? Date.parse(write.createdAt) : Number.NaN;
    // Only telemetry at or before the landing commit can be the edit that
    // commit captured. When the git timestamp is missing, treat every row as a
    // candidate (we can't order them). A write with no qualifying telemetry
    // keeps its honest git author and consumes nothing.
    const matched = Number.isNaN(commitMs) ? rows : rows.filter((r) => r.createdAtMs <= commitMs);
    if (matched.length === 0) {
      reconciled.push(write);
      continue;
    }
    const attribution = matched.reduce((best, c) => (c.createdAtMs >= best.createdAtMs ? c : best));
    reconciled.push({
      ...write,
      agentId: attribution.agentId,
      agentName: attribution.agentName,
      agentAvatarColorToken: attribution.agentAvatarColorToken,
    });
    // Leave later (post-commit) telemetry for the telemetry-only pass.
    telemetryByKey.set(key, Number.isNaN(commitMs) ? [] : rows.filter((r) => r.createdAtMs > commitMs));
  }

  // Telemetry-only writes: a node an agent wrote that has no matching landed
  // commit in the window (typically an in-flight worktree edit). One row per
  // node, attributed, with no commit / PR.
  for (const rows of telemetryByKey.values()) {
    if (rows.length === 0) continue;
    const latest = rows.reduce((best, c) => (c.createdAtMs >= best.createdAtMs ? c : best));
    reconciled.push({
      id: `telemetry:${latest.displayPath}:${latest.createdAtIso}`,
      nodeId: null,
      nodePath: latest.displayPath,
      title: titleFromNodePath(latest.displayPath),
      changeType: "edited",
      summary: null,
      riskLevel: "low",
      authorName: null,
      agentId: latest.agentId,
      agentName: latest.agentName,
      agentAvatarColorToken: latest.agentAvatarColorToken,
      commit: null,
      prNumber: null,
      createdAt: latest.createdAtIso,
    });
  }

  reconciled.sort((a, b) => writeSortKey(b) - writeSortKey(a));
  return reconciled;
}

export async function summarizeContextTreeIo(
  db: Database,
  organizationId: string,
  windowDays: number,
  viewer?: ContextTreeIoViewer,
  options: ContextTreeIoSummaryOptions = {},
): Promise<ContextTreeIoSummary> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const sinceIso = since.toISOString();
  if (options.backfillSessionEvents !== false) {
    await evaluateContextTreeIoSessionEvents(db, {
      organizationId,
      windowDays,
      timing: options.timing,
      ...(options.contextTreeBinding ? { contextTreeBinding: options.contextTreeBinding } : {}),
    });
  }

  const countRows = await timeWithSink(options.timing, "io_counts", () =>
    db.execute<{
      action: string;
      agent_count: number;
      event_count: number;
      target_count: number;
    }>(sql`
      ${allEventsSql(organizationId, sinceIso)}
      SELECT
        action,
        count(DISTINCT agent_id)::int AS agent_count,
        count(*)::int AS event_count,
        count(DISTINCT target_path)::int AS target_count
      FROM all_events
      GROUP BY action
    `),
  );

  const summary = {
    read: emptyBucket(),
    write: emptyBucket(),
  };
  for (const row of countRows) {
    if (row.action !== "read" && row.action !== "write") continue;
    summary[row.action] = {
      agentCount: numberFrom(row.agent_count),
      eventCount: numberFrom(row.event_count),
      targetCount: numberFrom(row.target_count),
    };
  }

  const agentRows = await timeWithSink(options.timing, "io_agents", () =>
    db.execute<{
      agent_id: string;
      agent_name: string;
      agent_avatar_color_token: string | null;
      runtime_provider: string;
      read_count: number;
      write_count: number;
      last_read_at: Date | string | null;
      last_write_at: Date | string | null;
      last_event_at: Date | string;
    }>(sql`
      ${allEventsSql(organizationId, sinceIso)}
      SELECT
        agent_id,
        agent_name,
        agent_avatar_color_token,
        runtime_provider,
        count(*) FILTER (WHERE action = 'read')::int AS read_count,
        count(*) FILTER (WHERE action = 'write')::int AS write_count,
        max(created_at) FILTER (WHERE action = 'read') AS last_read_at,
        max(created_at) FILTER (WHERE action = 'write') AS last_write_at,
        max(created_at) AS last_event_at
      FROM all_events
      GROUP BY agent_id, agent_name, agent_avatar_color_token, runtime_provider
      ORDER BY last_event_at DESC
    `),
  );

  const recentRows = await timeWithSink(options.timing, "io_recent_reads", () =>
    db.execute<{
      id: string;
      agent_id: string;
      agent_name: string;
      agent_avatar_color_token: string | null;
      runtime_provider: string;
      action: string;
      source: string;
      target_kind: string;
      target_path: string;
      tree_head_commit: string | null;
      raw_chat_id: string;
      joined_chat_id: string | null;
      chat_topic: string | null;
      created_at: Date | string;
    }>(sql`
      ${allEventsSql(organizationId, sinceIso)}
      SELECT
        all_events.id,
        all_events.agent_id,
        all_events.agent_name,
        all_events.agent_avatar_color_token,
        all_events.runtime_provider,
        all_events.action,
        all_events.source,
        all_events.target_kind,
        all_events.target_path,
        all_events.metadata->>'repoHeadCommit' AS tree_head_commit,
        all_events.chat_id AS raw_chat_id,
        c.id AS joined_chat_id,
        c.topic AS chat_topic,
        all_events.created_at
      FROM all_events
      LEFT JOIN chats c ON c.id = all_events.chat_id AND c.organization_id = ${organizationId}
      WHERE all_events.action = 'read'
      ORDER BY all_events.created_at DESC
      LIMIT ${CONTEXT_TREE_IO_FEED_LIMIT}
    `),
  );

  const inOrgChatIds = [
    ...new Set(recentRows.filter((row) => row.joined_chat_id !== null).map((row) => row.raw_chat_id)),
  ];
  const accessibleChatIds = viewer
    ? await timeWithSink(options.timing, "io_accessible_chats", () => accessibleChatIdSet(db, viewer, inOrgChatIds), {
        chatCount: inOrgChatIds.length,
      })
    : new Set<string>();

  const recentEvents: ContextTreeIoEvent[] = recentRows.map((row) => {
    const sameOrgChat = row.joined_chat_id !== null;
    return {
      id: row.id,
      agentId: row.agent_id,
      agentName: row.agent_name,
      agentAvatarColorToken: row.agent_avatar_color_token,
      runtimeProvider: row.runtime_provider,
      action: row.action === "write" ? "write" : "read",
      source: contextTreeIoSourceSchema.parse(row.source),
      targetKind: row.target_kind === "directory" || row.target_kind === "repo" ? row.target_kind : "file",
      targetPath: row.target_path,
      treeHeadCommit: row.tree_head_commit && /^[0-9a-f]{40}$/.test(row.tree_head_commit) ? row.tree_head_commit : null,
      chatId: sameOrgChat ? row.raw_chat_id : null,
      chatTitle: sameOrgChat ? row.chat_topic : null,
      viewerCanAccess: sameOrgChat && accessibleChatIds.has(row.raw_chat_id),
      createdAt: isoOrNull(row.created_at) ?? new Date().toISOString(),
    };
  });
  const skipped = await timeWithSink(options.timing, "io_skipped", () =>
    summarizeContextTreeIoSkippedEvents(db, organizationId, windowDays, options),
  );

  return {
    windowDays,
    summary,
    agents: agentRows.map((row) => ({
      agentId: row.agent_id,
      agentName: row.agent_name,
      agentAvatarColorToken: row.agent_avatar_color_token,
      runtimeProvider: row.runtime_provider,
      readCount: numberFrom(row.read_count),
      writeCount: numberFrom(row.write_count),
      lastReadAt: isoOrNull(row.last_read_at),
      lastWriteAt: isoOrNull(row.last_write_at),
    })),
    recentEvents,
    // Writes are git-derived, not telemetry-derived. This service owns reads +
    // the summary buckets + the per-agent table; `buildContextTreeIoSummary`
    // fills `writes` via reconcileContextTreeWrites against the git history.
    writes: [],
    writesTotal: 0,
    skipped,
  };
}

/**
 * Full IO summary for a snapshot route: telemetry-sourced reads / summary /
 * agents / skipped, plus git-derived writes (the snapshot's `io.writes`)
 * reconciled against write telemetry for agent attribution. Both the org-scoped
 * and the user-primary-org snapshot routes go through here so the write feed
 * never silently empties on one of them.
 */
export async function buildContextTreeIoSummary(
  db: Database,
  organizationId: string,
  windowDays: number,
  gitWrites: ContextTreeWriteEvent[],
  viewer?: ContextTreeIoViewer,
  options: ContextTreeIoSummaryOptions = {},
): Promise<ContextTreeIoSummary> {
  // Read-only by contract: evaluation runs in the background task, never on
  // a snapshot GET. See `evaluateContextTreeIoSessionEvents`.
  const downstreamOptions: ContextTreeIoSummaryOptions = { ...options, backfillSessionEvents: false };
  const io = await summarizeContextTreeIo(db, organizationId, windowDays, viewer, downstreamOptions);
  const writes = await timeWithSink(options.timing, "write_reconcile", () =>
    reconcileContextTreeWrites(db, organizationId, windowDays, gitWrites, downstreamOptions),
  );
  return { ...io, writes, writesTotal: writes.length };
}

/**
 * Agent-scoped Context Tree IO feed.
 *
 * Returns only the calling agent's own durable IO facts, newest first. This is
 * the read path a value audit uses instead of scanning local runtime
 * transcripts: `context_tree_io_events` outlives `session_events` (which are
 * dropped on session terminate / runtime switch), so historical exposure stays
 * answerable even when the surrounding decision stream is gone.
 *
 * Org-wide aggregation deliberately stays on the member-authenticated snapshot
 * endpoint — a runtime agent may read its own IO, never another agent's.
 */
export type AgentContextTreeIoListOptions = {
  organizationId: string;
  agentId: string;
  chatId?: string;
  action?: ContextTreeIoAction;
  since?: Date;
  until?: Date;
  limit: number;
  cursor?: string;
};

type AgentContextTreeIoCursor = { createdAt: Date; id: string };

function encodeIoCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeIoCursor(cursor: string): AgentContextTreeIoCursor {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const separator = raw.indexOf("|");
  if (separator <= 0) throw new BadRequestError("Invalid Context Tree IO cursor");
  const createdAt = new Date(raw.slice(0, separator));
  const id = raw.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || id.length === 0) {
    throw new BadRequestError("Invalid Context Tree IO cursor");
  }
  return { createdAt, id };
}

export async function listAgentContextTreeIoEvents(
  db: Database,
  options: AgentContextTreeIoListOptions,
): Promise<{ items: AgentContextTreeIoEvent[]; nextCursor: string | null }> {
  const filters = [
    eq(contextTreeIoEvents.organizationId, options.organizationId),
    eq(contextTreeIoEvents.agentId, options.agentId),
  ];
  if (options.chatId) filters.push(eq(contextTreeIoEvents.chatId, options.chatId));
  if (options.action) filters.push(eq(contextTreeIoEvents.action, options.action));
  if (options.since) filters.push(gte(contextTreeIoEvents.createdAt, options.since));
  if (options.until) filters.push(lte(contextTreeIoEvents.createdAt, options.until));
  if (options.cursor) {
    // Keyset pagination over the same (created_at DESC, id DESC) order the
    // query sorts by, so a row inserted mid-scan can never shift a page.
    const cursor = decodeIoCursor(options.cursor);
    filters.push(
      or(
        lt(contextTreeIoEvents.createdAt, cursor.createdAt),
        and(eq(contextTreeIoEvents.createdAt, cursor.createdAt), lt(contextTreeIoEvents.id, cursor.id)),
      ) as SQL,
    );
  }

  const rows = await db
    .select({
      id: contextTreeIoEvents.id,
      chatId: contextTreeIoEvents.chatId,
      action: contextTreeIoEvents.action,
      source: contextTreeIoEvents.source,
      runtimeProvider: contextTreeIoEvents.runtimeProvider,
      targetKind: contextTreeIoEvents.targetKind,
      targetPath: contextTreeIoEvents.targetPath,
      treeRepoUrl: contextTreeIoEvents.treeRepoUrl,
      treeBranch: contextTreeIoEvents.treeBranch,
      metadata: contextTreeIoEvents.metadata,
      createdAt: contextTreeIoEvents.createdAt,
    })
    .from(contextTreeIoEvents)
    .where(and(...filters))
    .orderBy(desc(contextTreeIoEvents.createdAt), desc(contextTreeIoEvents.id))
    .limit(options.limit + 1);

  const hasMore = rows.length > options.limit;
  const page = hasMore ? rows.slice(0, options.limit) : rows;
  const last = page[page.length - 1];
  return {
    items: page.map((row) => {
      const headCommit = row.metadata?.repoHeadCommit;
      return {
        id: row.id,
        chatId: row.chatId,
        action: row.action as ContextTreeIoAction,
        source: row.source as ContextTreeIoSource,
        runtimeProvider: row.runtimeProvider,
        targetKind: row.targetKind as ContextTreeIoTargetKind,
        targetPath: row.targetPath,
        treeRepoUrl: row.treeRepoUrl,
        treeBranch: row.treeBranch,
        treeHeadCommit: typeof headCommit === "string" && /^[0-9a-f]{40}$/.test(headCommit) ? headCommit : null,
        createdAt: row.createdAt.toISOString(),
      };
    }),
    nextCursor: hasMore && last ? encodeIoCursor(last) : null,
  };
}
