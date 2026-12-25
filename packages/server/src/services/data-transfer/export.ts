import {
  AGENT_STATUSES,
  AGENT_TYPES,
  agentRuntimeConfigPayloadSchema,
  attachmentRefsFromMetadata,
  CHAT_ENGAGEMENT_STATUSES,
  DATA_EXPORT_FORMAT,
  DATA_EXPORT_ID_REGEX,
  DATA_EXPORT_VERSION,
  type DataExportAgent,
  type DataExportRecord,
  dataExportChatOriginSchema,
  dataExportRecordSchema,
} from "@first-tree/shared";
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "../../db/connection.js";
import { agentConfigs } from "../../db/schema/agent-configs.js";
import { agentResourceBindings } from "../../db/schema/agent-resource-bindings.js";
import { agents } from "../../db/schema/agents.js";
import { chatMembership } from "../../db/schema/chat-membership.js";
import { chatUserState } from "../../db/schema/chat-user-state.js";
import { chats } from "../../db/schema/chats.js";
import { messages } from "../../db/schema/messages.js";
import { organizations } from "../../db/schema/organizations.js";
import { createLogger } from "../../observability/index.js";
import type { OrgScope } from "../../scope/types.js";
import { loadAttachmentMeta } from "../attachment.js";
import type { AttachmentBlobStore } from "../attachment-blob-store.js";
import { exportTeamDocuments, exportTeamSkills, readAttachmentBytes } from "./export-library.js";

const log = createLogger("data-export");

const MESSAGE_PAGE_SIZE = 500;
const AGENT_PAGE_SIZE = 500;

/**
 * Stream the caller's own history in one Team as NDJSON lines.
 *
 * Scope: chats where the caller is a speaker or a watcher (the same set that
 * the Workspace lists), the messages and attachments of those chats, and the
 * agents that the caller manages. Team documents and skills are also included,
 * because each member can read them. The caller's Team role has no effect.
 */
export async function* exportMemberData(
  db: Database,
  blobStore: AttachmentBlobStore,
  scope: OrgScope,
  options: { docsEnabled: boolean },
): AsyncGenerator<string> {
  const startedAt = Date.now();
  const counts = { agents: 0, chats: 0, messages: 0, attachments: 0, documents: 0, skills: 0 };
  log.info({ organizationId: scope.organizationId, memberId: scope.memberId }, "data export started");

  const [organization] = await db
    .select({ displayName: organizations.displayName })
    .from(organizations)
    .where(eq(organizations.id, scope.organizationId))
    .limit(1);
  yield toLine({
    type: "header",
    format: DATA_EXPORT_FORMAT,
    version: DATA_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    source: {
      organizationId: scope.organizationId,
      organizationName: organization?.displayName ?? "",
      humanAgentId: scope.humanAgentId,
    },
  });

  const chatRows = await listExportableChats(db, scope);
  const chatIds = chatRows.map((row) => row.chat.id);

  for await (const agent of exportAgents(db, scope, chatIds)) {
    counts.agents++;
    yield toLine(agent);
  }

  const attachmentIds = new Set<string>();
  for (const { chat, engagementStatus, pinnedAt, openRequestCount } of chatRows) {
    const speakers = await db
      .select({ agentId: chatMembership.agentId, role: chatMembership.role })
      .from(chatMembership)
      .where(and(eq(chatMembership.chatId, chat.id), eq(chatMembership.accessMode, "speaker")))
      .orderBy(asc(chatMembership.agentId));
    const origin = dataExportChatOriginSchema.safeParse(chat.metadata);
    counts.chats++;
    yield toLine({
      type: "chat",
      id: chat.id,
      chatType: chat.type === "direct" ? "direct" : "group",
      topic: chat.topic,
      description: chat.description,
      descriptionUpdatedAt: chat.descriptionUpdatedAt?.toISOString() ?? null,
      origin: origin.success ? origin.data : null,
      lastMessageAt: chat.lastMessageAt?.toISOString() ?? null,
      lastMessagePreview: chat.lastMessagePreview,
      activityAt: chat.activityAt.toISOString(),
      createdAt: chat.createdAt.toISOString(),
      speakers: speakers.map((row) => ({ agentId: row.agentId, role: row.role === "owner" ? "owner" : "member" })),
      engagementStatus: engagementStatus === CHAT_ENGAGEMENT_STATUSES.ARCHIVED ? "archived" : "active",
      pinnedAt: pinnedAt?.toISOString() ?? null,
      openRequestCount: openRequestCount ?? 0,
    });

    let cursor: string | null = null;
    while (true) {
      // The id is an exact keyset cursor. `created_at` is not: a JS Date drops
      // the microseconds, so a page border could skip or repeat a row.
      const page: (typeof messages.$inferSelect)[] = await db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, chat.id), cursor === null ? undefined : gt(messages.id, cursor)))
        .orderBy(asc(messages.id))
        .limit(MESSAGE_PAGE_SIZE);
      for (const message of page) {
        const record = dataExportRecordSchema.safeParse({
          type: "message",
          id: message.id,
          chatId: message.chatId,
          senderId: message.senderId,
          senderKind: message.senderKind,
          format: message.format,
          content: message.content,
          metadata: message.metadata,
          inReplyTo: message.inReplyTo,
          source: message.source,
          createdAt: message.createdAt.toISOString(),
        });
        if (!record.success) {
          // The importer would reject the complete file because of this row.
          log.warn({ messageId: message.id, issues: record.error.issues.length }, "message left out of data export");
          continue;
        }
        for (const id of referencedAttachmentIds(message.content, message.metadata)) attachmentIds.add(id);
        counts.messages++;
        yield toLine(record.data);
      }
      cursor = page.at(-1)?.id ?? null;
      if (page.length < MESSAGE_PAGE_SIZE) break;
    }
  }

  if (options.docsEnabled) {
    for await (const record of exportTeamDocuments(db, scope.organizationId)) {
      if (record.type === "document") counts.documents++;
      yield toLine(record);
    }
  }
  for await (const record of exportTeamSkills(db, blobStore, scope.organizationId)) {
    counts.skills++;
    yield toLine(record);
  }

  for (const id of attachmentIds) {
    const meta = await loadAttachmentMeta(db, id);
    // Expired attachments have no bytes. An attachment of another Team is not
    // the caller's data, even when a message quotes its id.
    if (!meta || (meta.organizationId !== null && meta.organizationId !== scope.organizationId)) continue;
    const bytes = await readAttachmentBytes(db, blobStore, id);
    if (!bytes) continue;
    counts.attachments++;
    yield toLine({
      type: "attachment",
      id,
      mimeType: meta.mimeType,
      filename: meta.filename,
      data: bytes.toString("base64"),
    });
  }

  yield toLine({ type: "end", counts });
  log.info(
    { organizationId: scope.organizationId, memberId: scope.memberId, ...counts, durationMs: Date.now() - startedAt },
    "data export completed",
  );
}

function toLine(record: DataExportRecord): string {
  return `${JSON.stringify(record)}\n`;
}

async function listExportableChats(db: Database, scope: OrgScope) {
  return db
    .select({
      chat: chats,
      engagementStatus: chatUserState.engagementStatus,
      pinnedAt: chatUserState.pinnedAt,
      openRequestCount: chatUserState.openRequestCount,
    })
    .from(chats)
    .innerJoin(chatMembership, and(eq(chatMembership.chatId, chats.id), eq(chatMembership.agentId, scope.humanAgentId)))
    .leftJoin(chatUserState, and(eq(chatUserState.chatId, chats.id), eq(chatUserState.agentId, scope.humanAgentId)))
    .where(
      and(
        eq(chats.organizationId, scope.organizationId),
        isNull(chats.parentChatId),
        or(
          isNull(chatUserState.engagementStatus),
          ne(chatUserState.engagementStatus, CHAT_ENGAGEMENT_STATUSES.DELETED),
        ),
      ),
    )
    .orderBy(asc(chats.id));
}

async function* exportAgents(db: Database, scope: OrgScope, chatIds: string[]): AsyncGenerator<DataExportAgent> {
  const ids = new Set<string>();
  const managed = await db
    .select({ id: agents.uuid })
    .from(agents)
    .where(
      and(
        eq(agents.managerId, scope.memberId),
        eq(agents.organizationId, scope.organizationId),
        eq(agents.type, AGENT_TYPES.AGENT),
        ne(agents.status, AGENT_STATUSES.DELETED),
      ),
    );
  for (const row of managed) ids.add(row.id);
  // Senders can leave a chat, so the speaker list alone is not sufficient.
  for (let offset = 0; offset < chatIds.length; offset += AGENT_PAGE_SIZE) {
    const page = chatIds.slice(offset, offset + AGENT_PAGE_SIZE);
    const [speakers, senders] = await Promise.all([
      db
        .selectDistinct({ id: chatMembership.agentId })
        .from(chatMembership)
        .where(and(inArray(chatMembership.chatId, page), eq(chatMembership.accessMode, "speaker"))),
      db
        .selectDistinct({ id: messages.senderId })
        .from(messages)
        .where(and(inArray(messages.chatId, page), eq(messages.senderKind, "member"))),
    ]);
    for (const row of [...speakers, ...senders]) ids.add(row.id);
  }
  ids.delete(scope.humanAgentId);

  const sortedIds = [...ids].sort();
  for (let offset = 0; offset < sortedIds.length; offset += AGENT_PAGE_SIZE) {
    const page = sortedIds.slice(offset, offset + AGENT_PAGE_SIZE);
    const rows = await db
      .select({
        id: agents.uuid,
        name: agents.name,
        type: agents.type,
        status: agents.status,
        displayName: agents.displayName,
        avatarColorToken: agents.avatarColorToken,
        managerId: agents.managerId,
        runtimeProvider: agents.runtimeProvider,
        payload: agentConfigs.payload,
      })
      .from(agents)
      .leftJoin(agentConfigs, eq(agentConfigs.agentId, agents.uuid))
      .where(and(inArray(agents.uuid, page), eq(agents.organizationId, scope.organizationId)))
      .orderBy(asc(agents.uuid));
    for (const row of rows) {
      const isManaged =
        row.managerId === scope.memberId && row.type === AGENT_TYPES.AGENT && row.status !== AGENT_STATUSES.DELETED;
      const record = dataExportRecordSchema.parse({
        type: "agent",
        id: row.id,
        agentType: row.type === AGENT_TYPES.HUMAN ? "human" : "agent",
        displayName: row.displayName || "Unnamed Agent",
        avatarColorToken: row.avatarColorToken,
        managed: isManaged ? await exportManagedConfig(db, row) : null,
      });
      if (record.type === "agent") yield record;
    }
  }
}

/** Only the listed fields leave the Server. Env, MCP servers, and repos stay. */
async function exportManagedConfig(
  db: Database,
  row: { id: string; name: string | null; status: string; runtimeProvider: string; payload: unknown },
): Promise<NonNullable<DataExportAgent["managed"]>> {
  const payload = agentRuntimeConfigPayloadSchema.safeParse(row.payload);
  const prompts = await db
    .select({ body: agentResourceBindings.inlinePromptBody })
    .from(agentResourceBindings)
    .where(
      and(
        eq(agentResourceBindings.agentId, row.id),
        eq(agentResourceBindings.type, "prompt"),
        sql`${agentResourceBindings.inlinePromptBody} IS NOT NULL`,
      ),
    )
    .orderBy(asc(agentResourceBindings.order), asc(agentResourceBindings.id));
  const config = payload.success ? payload.data : null;
  const boundPrompt = prompts.flatMap((prompt) => (prompt.body ? [prompt.body] : [])).join("\n\n");
  return {
    name: row.name,
    suspended: row.status === AGENT_STATUSES.SUSPENDED,
    runtimeProvider: row.runtimeProvider,
    model: config?.model ?? "",
    ...(config && "reasoningEffort" in config ? { reasoningEffort: config.reasoningEffort } : {}),
    ...(config && "serviceTier" in config ? { serviceTier: config.serviceTier } : {}),
    prompt: boundPrompt || (config?.prompt.append ?? ""),
  };
}

/** The four message shapes that refer to an attachment (see services/attachment.ts). */
function referencedAttachmentIds(content: unknown, metadata: Record<string, unknown>): string[] {
  const ids = attachmentRefsFromMetadata(metadata).map((ref) => ref.attachmentId);
  if (typeof content === "object" && content !== null) {
    ids.push(...idFields(content));
    const nested: unknown = Reflect.get(content, "attachments");
    if (Array.isArray(nested)) ids.push(...nested.flatMap(idFields));
  }
  return ids;
}

function idFields(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const candidates: unknown[] = [Reflect.get(value, "imageId"), Reflect.get(value, "attachmentId")];
  return candidates.filter((id): id is string => typeof id === "string" && DATA_EXPORT_ID_REGEX.test(id));
}
