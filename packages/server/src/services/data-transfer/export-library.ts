import {
  type DataExportDocument,
  type DataExportDocumentComment,
  type DataExportDocumentVersion,
  type DataExportSkill,
  dataExportDocumentCommentSchema,
  dataExportDocumentSchema,
  dataExportDocumentVersionSchema,
  dataExportSkillSchema,
  skillResourcePayloadSchema,
} from "@first-tree/shared";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Database } from "../../db/connection.js";
import { docComments, docDocuments, docVersions } from "../../db/schema/index.js";
import { resources } from "../../db/schema/resources.js";
import { createLogger } from "../../observability/index.js";
import { openAttachmentStream } from "../attachment.js";
import type { AttachmentBlobStore } from "../attachment-blob-store.js";
import { buildLegacySkillBundle } from "../skill-bundle.js";

const log = createLogger("data-export");

/** Each document with its versions in order, then its comments, parents first. */
export async function* exportTeamDocuments(
  db: Database,
  organizationId: string,
): AsyncGenerator<DataExportDocument | DataExportDocumentVersion | DataExportDocumentComment> {
  const documents = await db
    .select()
    .from(docDocuments)
    .where(eq(docDocuments.organizationId, organizationId))
    .orderBy(asc(docDocuments.id));
  for (const row of documents) {
    const document = dataExportDocumentSchema.safeParse({
      type: "document",
      id: row.id,
      slug: row.slug,
      title: row.title,
      project: row.project,
      status: row.status,
      createdBy: { kind: row.createdByKind, id: row.createdById, name: row.createdByName },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
    if (!document.success) {
      log.warn({ documentId: row.id, issues: document.error.issues.length }, "document left out of data export");
      continue;
    }
    yield document.data;

    // One version at a time: a version can hold two million characters.
    let exportedVersions = 0;
    for (let number = 1; number <= row.latestVersion; number++) {
      const [version] = await db
        .select()
        .from(docVersions)
        .where(and(eq(docVersions.documentId, row.id), eq(docVersions.number, number)))
        .limit(1);
      const record = dataExportDocumentVersionSchema.safeParse(
        version && {
          type: "documentVersion",
          id: version.id,
          documentId: row.id,
          number,
          content: version.content,
          note: version.note,
          author: { kind: version.authorKind, id: version.authorId, name: version.authorName },
          createdAt: version.createdAt.toISOString(),
        },
      );
      if (!record.success) {
        // Version numbers have no gaps, so the later versions cannot follow.
        log.warn({ documentId: row.id, number }, "document versions left out of data export");
        break;
      }
      exportedVersions = number;
      yield record.data;
    }

    const comments = await db
      .select()
      .from(docComments)
      .where(eq(docComments.documentId, row.id))
      .orderBy(sql`${docComments.parentId} IS NOT NULL`, asc(docComments.id));
    for (const comment of comments) {
      // A comment can arrive on a version that is newer than this export.
      if (comment.versionNumber > exportedVersions) continue;
      const record = dataExportDocumentCommentSchema.safeParse({
        type: "documentComment",
        id: comment.id,
        documentId: row.id,
        versionNumber: comment.versionNumber,
        parentId: comment.parentId,
        author: { kind: comment.authorKind, id: comment.authorId, name: comment.authorName },
        body: comment.body,
        anchor: comment.anchor ?? null,
        status: comment.status,
        createdAt: comment.createdAt.toISOString(),
        updatedAt: comment.updatedAt.toISOString(),
      });
      if (!record.success) {
        log.warn({ commentId: comment.id, issues: record.error.issues.length }, "comment left out of data export");
        continue;
      }
      yield record.data;
    }
  }
}

/** Team skills that are not retired. The Resources page shows the same set. */
export async function* exportTeamSkills(
  db: Database,
  blobStore: AttachmentBlobStore,
  organizationId: string,
): AsyncGenerator<DataExportSkill> {
  const skills = await db
    .select()
    .from(resources)
    .where(
      and(
        eq(resources.organizationId, organizationId),
        eq(resources.type, "skill"),
        eq(resources.scope, "team"),
        ne(resources.status, "retired"),
      ),
    )
    .orderBy(asc(resources.id));
  for (const row of skills) {
    const bundle = row.bundleAttachmentId
      ? await readAttachmentBytes(db, blobStore, row.bundleAttachmentId)
      : buildBundleFromPayload(row.payload);
    const record = dataExportSkillSchema.safeParse({
      type: "skill",
      id: row.id,
      name: row.name,
      defaultEnabled: row.defaultEnabled ?? "available",
      bundle: bundle?.toString("base64"),
    });
    if (!record.success) {
      log.warn({ resourceId: row.id, hasBundle: bundle !== null }, "skill left out of data export");
      continue;
    }
    yield record.data;
  }
}

/** Skills from before bundles existed have only a payload. */
function buildBundleFromPayload(payload: unknown): Buffer | null {
  const parsed = skillResourcePayloadSchema.safeParse(payload);
  return parsed.success ? buildLegacySkillBundle(parsed.data) : null;
}

/** Null when the attachment has no bytes, for example after it expired. */
export async function readAttachmentBytes(
  db: Database,
  blobStore: AttachmentBlobStore,
  id: string,
): Promise<Buffer | null> {
  const stream = await openAttachmentStream(db, blobStore, id);
  if (!stream) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  return bytes.byteLength > 0 ? bytes : null;
}
