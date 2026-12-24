import { z } from "zod";
import { avatarColorTokenSchema } from "./agent.js";
import { githubEntityTypeSchema } from "./chat-metadata.js";
import { messageFormatSchema, messageSourceSchema } from "./message.js";

/**
 * Portable export file for one member's history in one Team.
 *
 * The file is NDJSON: one JSON record per line, in this order:
 *
 *   header, agent*, chat (message*)*, attachment*, end
 *
 * One record per line lets the Server write and read the file as a stream, so
 * memory use depends on the largest record and not on the file size. The `end`
 * record proves that the file is complete.
 */
export const DATA_EXPORT_FORMAT = "first-tree-export";
export const DATA_EXPORT_VERSION = 1;
export const DATA_EXPORT_FILE_EXTENSION = "ndjson";

/** Largest import file that the Server accepts. */
export const MAX_DATA_IMPORT_BYTES = 1024 * 1024 * 1024;

/**
 * Loose UUID shape. Zod's strict `uuid()` rejects some historical ids, and an
 * export must not fail because of one old row.
 */
export const DATA_EXPORT_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idSchema = z.string().min(1).max(200);
const timestampSchema = z.string().datetime();

export const dataExportHeaderSchema = z.object({
  type: z.literal("header"),
  format: z.literal(DATA_EXPORT_FORMAT),
  version: z.literal(DATA_EXPORT_VERSION),
  exportedAt: timestampSchema,
  source: z.object({
    organizationId: idSchema,
    organizationName: z.string(),
    /** Human agent of the exporting member. An import maps it to the importing member. */
    humanAgentId: idSchema,
  }),
});
export type DataExportHeader = z.infer<typeof dataExportHeaderSchema>;

export const dataExportAgentSchema = z.object({
  type: z.literal("agent"),
  id: idSchema,
  agentType: z.enum(["human", "agent"]),
  displayName: z.string().min(1),
  avatarColorToken: avatarColorTokenSchema.nullable().catch(null),
  /**
   * Set only for agents that the exporting member manages. Other participants
   * carry a display name only. Credentials, env values, and MCP servers are
   * never part of an export.
   */
  managed: z
    .object({
      name: z.string().nullable(),
      suspended: z.boolean(),
      runtimeProvider: z.string(),
      model: z.string(),
      reasoningEffort: z.string().optional(),
      serviceTier: z.string().optional(),
      prompt: z.string(),
    })
    .nullable(),
});
export type DataExportAgent = z.infer<typeof dataExportAgentSchema>;

/** Origin tag of a chat. Server-owned chat metadata does not travel. */
export const dataExportChatOriginSchema = z.object({
  source: z.enum(["github", "gitlab", "agent"]),
  entityType: githubEntityTypeSchema.optional().catch(undefined),
  entityKey: z.string().min(1).optional(),
  entityUrl: z
    .string()
    .regex(/^https?:\/\//i)
    .optional()
    .catch(undefined),
});
export type DataExportChatOrigin = z.infer<typeof dataExportChatOriginSchema>;

export const dataExportChatSchema = z.object({
  type: z.literal("chat"),
  id: idSchema,
  chatType: z.enum(["direct", "group"]),
  topic: z.string().nullable(),
  description: z.string().nullable(),
  descriptionUpdatedAt: timestampSchema.nullable(),
  origin: dataExportChatOriginSchema.nullable(),
  lastMessageAt: timestampSchema.nullable(),
  lastMessagePreview: z.string().nullable(),
  activityAt: timestampSchema,
  createdAt: timestampSchema,
  /** Speakers only. The import derives watchers again. */
  speakers: z.array(z.object({ agentId: idSchema, role: z.enum(["owner", "member"]) })),
  engagementStatus: z.enum(["active", "archived"]),
  pinnedAt: timestampSchema.nullable(),
  openRequestCount: z.number().int().nonnegative(),
});
export type DataExportChat = z.infer<typeof dataExportChatSchema>;

export const dataExportMessageSchema = z.object({
  type: z.literal("message"),
  id: idSchema,
  chatId: idSchema,
  senderId: idSchema,
  senderKind: z.enum(["member", "integration"]),
  format: messageFormatSchema,
  content: z.unknown().refine((value) => value !== undefined && value !== null, "content is required"),
  metadata: z.record(z.string(), z.unknown()),
  inReplyTo: idSchema.nullable(),
  source: messageSourceSchema,
  createdAt: timestampSchema,
});
export type DataExportMessage = z.infer<typeof dataExportMessageSchema>;

export const dataExportAttachmentSchema = z.object({
  type: z.literal("attachment"),
  id: idSchema,
  mimeType: z.string().min(1),
  filename: z.string().min(1),
  /** Base64 bytes. */
  data: z.string().min(1),
});
export type DataExportAttachment = z.infer<typeof dataExportAttachmentSchema>;

export const dataExportEndSchema = z.object({
  type: z.literal("end"),
  counts: z.object({
    agents: z.number().int().nonnegative(),
    chats: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(),
  }),
});
export type DataExportEnd = z.infer<typeof dataExportEndSchema>;

export const dataExportRecordSchema = z.discriminatedUnion("type", [
  dataExportHeaderSchema,
  dataExportAgentSchema,
  dataExportChatSchema,
  dataExportMessageSchema,
  dataExportAttachmentSchema,
  dataExportEndSchema,
]);
export type DataExportRecord = z.infer<typeof dataExportRecordSchema>;

const importCountSchema = z.object({
  created: z.number().int().nonnegative(),
  /** Already present from an earlier import of the same data. */
  skipped: z.number().int().nonnegative(),
});

export const dataImportResultSchema = z.object({
  agents: importCountSchema,
  chats: importCountSchema,
  messages: importCountSchema,
  /** `failed`: rejected by the attachment size or Team quota limits. */
  attachments: importCountSchema.extend({ failed: z.number().int().nonnegative() }),
});
export type DataImportResult = z.infer<typeof dataImportResultSchema>;
