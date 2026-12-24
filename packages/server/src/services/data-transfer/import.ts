import type { Readable } from "node:stream";
import {
  AGENT_NAME_REGEX,
  AGENT_STATUSES,
  AGENT_TYPES,
  AGENT_VISIBILITY,
  type AgentRuntimeConfigPayload,
  agentRuntimeConfigPayloadSchema,
  CONTEXT_DECISION_METADATA_KEY,
  CRON_TRIGGER_METADATA_KEY,
  type DataExportAgent,
  type DataExportAttachment,
  type DataExportChat,
  type DataExportMessage,
  type DataImportResult,
  DEFAULT_RUNTIME_PROVIDER,
  dataExportRecordSchema,
  defaultRuntimeConfigPayload,
  FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY,
  FIRST_CHAT_ORIENTATION_METADATA_KEY,
  isReservedAgentName,
  isRuntimeProviderEnabled,
  MAX_ATTACHMENT_BYTES,
  MAX_DATA_IMPORT_BYTES,
  type RuntimeProvider,
  runtimeProviderSchema,
  TEAM_SKILL_INVOCATION_METADATA_KEY,
} from "@first-tree/shared";
import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../../db/connection.js";
import { agentConfigs } from "../../db/schema/agent-configs.js";
import { agentResourceBindings } from "../../db/schema/agent-resource-bindings.js";
import { agents } from "../../db/schema/agents.js";
import { attachments } from "../../db/schema/attachments.js";
import { chatMembership } from "../../db/schema/chat-membership.js";
import { chatUserState } from "../../db/schema/chat-user-state.js";
import { chats } from "../../db/schema/chats.js";
import { members } from "../../db/schema/members.js";
import { messages } from "../../db/schema/messages.js";
import { organizations } from "../../db/schema/organizations.js";
import { BadRequestError, ForbiddenError } from "../../errors.js";
import { createLogger } from "../../observability/index.js";
import type { OrgScope } from "../../scope/types.js";
import { uuidv7 } from "../../uuid.js";
import type { ResourcesService } from "../agents/resources/catalog.js";
import { type AttachmentObjectQuota, createAttachment } from "../attachment.js";
import type { AttachmentBlobStore } from "../attachment-blob-store.js";
import { lockWatcherProjectionMemberMutation } from "../chat/membership/lock.js";
import { recomputeChatWatchers } from "../chat/membership/watcher.js";
import { ImportIdMapper } from "./id-mapping.js";
import { DocumentImporter } from "./import-documents.js";
import { SkillImporter } from "./import-skills.js";
import { readNdjson } from "./ndjson.js";

const log = createLogger("data-import");

const MESSAGE_BATCH_ROWS = 200;
const MESSAGE_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_NAME_ATTEMPTS = 50;
const FEISHU_SENDER_ID = "integration:feishu";
/** One base64 attachment at the size limit, plus its JSON envelope. */
const MAX_LINE_BYTES = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 64 * 1024;

/**
 * Message metadata that grants authority or feeds Team metrics. Only the
 * Server can write it, so an import file must not supply it.
 */
const SERVER_OWNED_METADATA_KEYS: ReadonlySet<string> = new Set([
  "contextTreeReviewer",
  "teamAgentTask",
  CONTEXT_DECISION_METADATA_KEY,
  CRON_TRIGGER_METADATA_KEY,
  FIRST_CHAT_ORIENTATION_METADATA_KEY,
  FIRST_CHAT_ORIENTATION_CONTINUATION_METADATA_KEY,
  TEAM_SKILL_INVOCATION_METADATA_KEY,
]);
const SERVER_OWNED_METADATA_PREFIXES = ["contextReview", "githubTask"] as const;

export type DataImportDependencies = {
  blobStore: AttachmentBlobStore;
  quota: AttachmentObjectQuota;
  resourcesService: Pick<ResourcesService, "createTeamResource">;
  docsEnabled: boolean;
};

/**
 * Import one export file into the caller's membership.
 *
 * Rows commit in small batches instead of one long transaction, because the
 * file arrives at network speed. Ids are deterministic for each member, so the
 * caller can repeat an interrupted import safely.
 *
 * The import writes rows directly and does not go through message dispatch.
 * Therefore historical messages never wake an agent or send a notification.
 */
export async function importMemberData(
  db: Database,
  scope: OrgScope,
  body: Readable,
  deps: DataImportDependencies,
): Promise<DataImportResult> {
  const startedAt = Date.now();
  const context = { organizationId: scope.organizationId, memberId: scope.memberId };
  log.info(context, "data import started");

  let session: ImportSession | null = null;
  let complete = false;
  for await (const { lineNumber, value } of readNdjson(body, {
    maxBytes: MAX_DATA_IMPORT_BYTES,
    maxLineBytes: MAX_LINE_BYTES,
  })) {
    const parsed = dataExportRecordSchema.safeParse(value);
    if (!parsed.success) {
      log.warn({ ...context, lineNumber, issues: parsed.error.issues.length }, "data import record rejected");
      throw new BadRequestError(
        lineNumber === 1
          ? "This file is not a First Tree export, or its version is not supported"
          : `Line ${lineNumber} of the import file is not a valid export record`,
      );
    }
    const record = parsed.data;
    if (complete) throw new BadRequestError("The import file has data after its end record");
    if (!session) {
      if (record.type !== "header") throw new BadRequestError("The import file has no header record");
      if (record.source.organizationId === scope.organizationId) {
        throw new BadRequestError("This export comes from the current Team, which already has this data");
      }
      session = new ImportSession(db, scope, new ImportIdMapper(scope, record.source.humanAgentId), deps);
      continue;
    }
    switch (record.type) {
      case "header":
        throw new BadRequestError("The import file has more than one header record");
      case "agent":
        await session.addAgent(record);
        break;
      case "chat":
        await session.addChat(record);
        break;
      case "message":
        await session.addMessage(record);
        break;
      case "document":
        await session.flushMessages();
        await session.documents.addDocument(record);
        break;
      case "documentVersion":
        await session.documents.addVersion(record);
        break;
      case "documentComment":
        await session.documents.addComment(record);
        break;
      case "skill":
        await session.flushMessages();
        await session.skills.addSkill(record);
        break;
      case "attachment":
        await session.addAttachment(record);
        break;
      case "end":
        await session.flushMessages();
        complete = true;
        break;
    }
  }
  if (!session) throw new BadRequestError("The import file is empty");
  if (!complete) {
    await session.flushMessages();
    log.warn({ ...context, ...session.result }, "data import file has no end record");
    throw new BadRequestError(
      "The import file is incomplete. The data before the cut was imported. Export again, then import the new file.",
    );
  }
  log.info({ ...context, ...session.result, durationMs: Date.now() - startedAt }, "data import completed");
  return session.result;
}

type MessageRow = typeof messages.$inferInsert;

class ImportSession {
  readonly result: DataImportResult = {
    agents: { created: 0, skipped: 0 },
    chats: { created: 0, skipped: 0 },
    messages: { created: 0, skipped: 0 },
    attachments: { created: 0, skipped: 0, failed: 0 },
    documents: { created: 0, skipped: 0, disabled: 0 },
    skills: { created: 0, skipped: 0, failed: 0, forbidden: 0 },
  };
  readonly documents: DocumentImporter;
  readonly skills: SkillImporter;
  private readonly chatIds = new Set<string>();
  private messageBatch: MessageRow[] = [];
  private messageBatchBytes = 0;

  constructor(
    private readonly db: Database,
    private readonly scope: OrgScope,
    private readonly ids: ImportIdMapper,
    private readonly deps: DataImportDependencies,
  ) {
    this.documents = new DocumentImporter(db, scope, ids, deps.docsEnabled, this.result.documents);
    this.skills = new SkillImporter(db, scope, deps, this.result.skills);
  }

  async addAgent(record: DataExportAgent): Promise<void> {
    const uuid = this.ids.map(record.id);
    if (uuid === this.scope.humanAgentId) return;
    const created =
      record.managed && record.agentType === "agent"
        ? await this.createManagedAgent(uuid, record, record.managed)
        : await this.createPlaceholder(uuid, record);
    this.result.agents[created ? "created" : "skipped"]++;
  }

  /**
   * Another person's identity becomes a deleted-status row. It gives old
   * messages a name, but it cannot sign in, receive work, or use agent quota.
   */
  private async createPlaceholder(uuid: string, record: DataExportAgent): Promise<boolean> {
    const rows = await this.db
      .insert(agents)
      .values({
        uuid,
        name: null,
        organizationId: this.scope.organizationId,
        type: record.agentType === "human" ? AGENT_TYPES.HUMAN : AGENT_TYPES.AGENT,
        displayName: record.displayName,
        inboxId: `inbox_${uuid}`,
        status: AGENT_STATUSES.DELETED,
        visibility: AGENT_VISIBILITY.PRIVATE,
        managerId: this.scope.memberId,
        avatarColorToken: record.avatarColorToken,
      })
      .onConflictDoNothing({ target: agents.uuid })
      .returning({ uuid: agents.uuid });
    return rows.length > 0;
  }

  /** The agent starts private and without a computer. The member connects one later. */
  private async createManagedAgent(
    uuid: string,
    record: DataExportAgent,
    managed: NonNullable<DataExportAgent["managed"]>,
  ): Promise<boolean> {
    const { organizationId, memberId } = this.scope;
    const { provider, payload } = resolveRuntimeConfig(managed);
    return this.db.transaction(async (tx) => {
      // Same fence as createAgent: a member who leaves now must not keep a new agent.
      await lockWatcherProjectionMemberMutation(tx, [memberId]);
      const [member] = await tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.id, memberId), eq(members.status, "active")))
        .for("update")
        .limit(1);
      if (!member) throw new ForbiddenError("Not an active member of this organization");

      const [existing] = await tx.select({ uuid: agents.uuid }).from(agents).where(eq(agents.uuid, uuid)).limit(1);
      if (existing) return false;

      const [organization] = await tx
        .select({ maxAgents: organizations.maxAgents })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);
      if (organization && organization.maxAgents > 0) {
        const [usage] = await tx
          .select({ value: count() })
          .from(agents)
          .where(and(eq(agents.organizationId, organizationId), ne(agents.status, AGENT_STATUSES.DELETED)));
        if ((usage?.value ?? 0) >= organization.maxAgents) {
          throw new ForbiddenError(`This Team has reached its agent limit (${organization.maxAgents})`);
        }
      }

      const candidates = nameCandidates(managed.name);
      const taken =
        candidates.length === 0
          ? []
          : await tx
              .select({ name: agents.name })
              .from(agents)
              .where(and(eq(agents.organizationId, organizationId), inArray(agents.name, candidates)));
      const takenNames = new Set(taken.map((row) => row.name));
      const name = candidates.find((candidate) => !takenNames.has(candidate)) ?? null;

      await tx.insert(agents).values({
        uuid,
        name,
        organizationId,
        type: AGENT_TYPES.AGENT,
        displayName: record.displayName,
        inboxId: `inbox_${uuid}`,
        status: managed.suspended ? AGENT_STATUSES.SUSPENDED : AGENT_STATUSES.ACTIVE,
        visibility: AGENT_VISIBILITY.PRIVATE,
        managerId: memberId,
        clientId: null,
        runtimeProvider: provider,
        avatarColorToken: record.avatarColorToken,
      });
      await tx.insert(agentConfigs).values({ agentId: uuid, version: 1, payload, updatedBy: memberId });
      const prompt = managed.prompt.trim();
      if (prompt.length > 0) {
        await tx.insert(agentResourceBindings).values({
          id: uuidv7(),
          organizationId,
          agentId: uuid,
          type: "prompt",
          mode: "include",
          inlinePromptBody: prompt,
          createdBy: memberId,
          updatedBy: memberId,
        });
      }
      return true;
    });
  }

  async addChat(record: DataExportChat): Promise<void> {
    await this.flushMessages();
    const chatId = this.ids.map(record.id);
    const { humanAgentId, organizationId } = this.scope;
    const lastMessageAt = record.lastMessageAt ? new Date(record.lastMessageAt) : null;
    const activityAt = new Date(record.activityAt);

    const speakers = new Map(record.speakers.map((speaker) => [this.ids.map(speaker.agentId), speaker.role] as const));
    // A chat without the importing member would be unreachable. Watchers of an
    // agent speaker are derived below; in all other cases the member speaks.
    if (!speakers.has(humanAgentId) && !(await this.hasAgentSpeaker([...speakers.keys()]))) {
      speakers.set(humanAgentId, "member");
    }

    const created = await this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(chats)
        .values({
          id: chatId,
          organizationId,
          type: record.chatType,
          topic: record.topic,
          description: record.description,
          descriptionUpdatedAt: record.descriptionUpdatedAt ? new Date(record.descriptionUpdatedAt) : null,
          metadata: record.origin ?? {},
          lastMessageAt,
          lastMessagePreview: record.lastMessagePreview,
          activityAt,
          createdAt: new Date(record.createdAt),
        })
        .onConflictDoNothing({ target: chats.id })
        .returning({ id: chats.id });
      if (inserted.length === 0) {
        // A later export of the same chat: move the list position forward, and
        // keep each change that the member made after the first import.
        await tx
          .update(chats)
          .set({ lastMessageAt, lastMessagePreview: record.lastMessagePreview, activityAt })
          .where(and(eq(chats.id, chatId), sql`${chats.activityAt} < ${activityAt.toISOString()}::timestamptz`));
        return false;
      }
      if (speakers.size > 0) {
        await tx.insert(chatMembership).values(
          [...speakers].map(([agentId, role]) => ({
            chatId,
            agentId,
            role,
            accessMode: "speaker",
            mode: "mention_only",
          })),
        );
      }
      await recomputeChatWatchers(tx, chatId);
      await tx.insert(chatUserState).values({
        chatId,
        agentId: humanAgentId,
        lastReadAt: new Date(),
        openRequestCount: record.openRequestCount,
        engagementStatus: record.engagementStatus,
        pinnedAt: record.pinnedAt ? new Date(record.pinnedAt) : null,
      });
      return true;
    });
    this.chatIds.add(chatId);
    this.result.chats[created ? "created" : "skipped"]++;
  }

  private async hasAgentSpeaker(agentIds: string[]): Promise<boolean> {
    if (agentIds.length === 0) return false;
    const [row] = await this.db
      .select({ uuid: agents.uuid })
      .from(agents)
      .where(
        and(
          inArray(agents.uuid, agentIds),
          eq(agents.managerId, this.scope.memberId),
          ne(agents.type, AGENT_TYPES.HUMAN),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async addMessage(record: DataExportMessage): Promise<void> {
    const chatId = this.ids.map(record.chatId);
    if (!this.chatIds.has(chatId)) throw new BadRequestError("The import file has a message without its chat");
    const isIntegration = record.senderKind === "integration";
    const row: MessageRow = {
      id: this.ids.map(record.id),
      chatId,
      senderId: isIntegration ? FEISHU_SENDER_ID : this.ids.map(record.senderId),
      senderKind: record.senderKind,
      senderProvider: isIntegration ? "feishu" : null,
      format: record.format,
      // A plain string body is user text, even when it looks like an id.
      content: typeof record.content === "string" ? record.content : this.ids.mapDeep(record.content),
      metadata: this.importMetadata(record.metadata),
      inReplyTo: record.inReplyTo ? this.ids.map(record.inReplyTo) : null,
      source: record.source,
      createdAt: new Date(record.createdAt),
    };
    this.messageBatch.push(row);
    this.messageBatchBytes += JSON.stringify(row.content).length + JSON.stringify(row.metadata).length;
    if (this.messageBatch.length >= MESSAGE_BATCH_ROWS || this.messageBatchBytes >= MESSAGE_BATCH_BYTES) {
      await this.flushMessages();
    }
  }

  private importMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(metadata)
        .filter(
          ([key]) =>
            !SERVER_OWNED_METADATA_KEYS.has(key) &&
            !SERVER_OWNED_METADATA_PREFIXES.some((prefix) => key.startsWith(prefix)),
        )
        .map(([key, value]) => [key, this.ids.mapDeep(value)]),
    );
  }

  async flushMessages(): Promise<void> {
    if (this.messageBatch.length === 0) return;
    const batch = this.messageBatch;
    this.messageBatch = [];
    this.messageBatchBytes = 0;
    const inserted = await this.db.insert(messages).values(batch).onConflictDoNothing().returning({ id: messages.id });
    this.result.messages.created += inserted.length;
    this.result.messages.skipped += batch.length - inserted.length;
    log.debug({ memberId: this.scope.memberId, rows: batch.length, inserted: inserted.length }, "messages imported");
  }

  async addAttachment(record: DataExportAttachment): Promise<void> {
    await this.flushMessages();
    const id = this.ids.map(record.id);
    const [existing] = await this.db
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.id, id))
      .limit(1);
    if (existing) {
      this.result.attachments.skipped++;
      return;
    }
    const bytes = Buffer.from(record.data, "base64");
    try {
      await createAttachment(
        this.db,
        {
          id,
          organizationId: this.scope.organizationId,
          mimeType: record.mimeType,
          filename: record.filename,
          body: bytes,
          contentLength: bytes.byteLength,
          uploadedBy: this.scope.humanAgentId,
        },
        this.deps.quota,
      );
      this.result.attachments.created++;
    } catch (error) {
      // A size or quota limit must not block the remaining history.
      if (!(error instanceof BadRequestError)) throw error;
      this.result.attachments.failed++;
      log.warn({ memberId: this.scope.memberId, attachmentId: id, reason: error.message }, "attachment not imported");
    }
  }
}

function nameCandidates(name: string | null): string[] {
  if (!name || !AGENT_NAME_REGEX.test(name) || isReservedAgentName(name)) return [];
  // The name limit is 64 characters. Keep space for the suffix.
  const base = name.slice(0, 60);
  return [name, ...Array.from({ length: MAX_NAME_ATTEMPTS - 1 }, (_, index) => `${base}-${index + 2}`)];
}

/** Fall back to provider defaults when this Server does not accept the exported values. */
function resolveRuntimeConfig(managed: NonNullable<DataExportAgent["managed"]>): {
  provider: RuntimeProvider;
  payload: AgentRuntimeConfigPayload;
} {
  const parsedProvider = runtimeProviderSchema.safeParse(managed.runtimeProvider);
  if (!parsedProvider.success || !isRuntimeProviderEnabled(parsedProvider.data)) {
    return { provider: DEFAULT_RUNTIME_PROVIDER, payload: defaultRuntimeConfigPayload(DEFAULT_RUNTIME_PROVIDER) };
  }
  const provider = parsedProvider.data;
  const defaults = defaultRuntimeConfigPayload(provider);
  const payload = agentRuntimeConfigPayloadSchema.safeParse({
    ...defaults,
    model: managed.model,
    ...(managed.reasoningEffort !== undefined ? { reasoningEffort: managed.reasoningEffort } : {}),
    ...(managed.serviceTier !== undefined ? { serviceTier: managed.serviceTier } : {}),
  });
  return { provider, payload: payload.success ? payload.data : defaults };
}
