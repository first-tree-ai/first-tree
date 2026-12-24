import type {
  DataExportDocument,
  DataExportDocumentComment,
  DataExportDocumentVersion,
  DataImportResult,
  DocAuthor,
} from "@first-tree/shared";
import { and, eq, or, sql } from "drizzle-orm";
import type { Database } from "../../db/connection.js";
import { docComments, docDocuments, docVersions } from "../../db/schema/index.js";
import { BadRequestError } from "../../errors.js";
import { createLogger } from "../../observability/index.js";
import type { OrgScope } from "../../scope/types.js";
import { docAuthorForAgentUuid } from "../document-review/author.js";
import type { ImportIdMapper } from "./id-mapping.js";

const log = createLogger("data-import");

const IMPORTED_AUTHOR_SUFFIX = " (imported)";

type CurrentDocument = {
  sourceId: string;
  id: string;
  /** Set until version 1 arrives. A document without a version is not readable. */
  pending: DataExportDocument | null;
  /** False when the target document is not a continuation of the imported one. */
  writable: boolean;
  importedVersions: number;
  commentIds: Set<string>;
};

/**
 * Add Team documents to the target Team.
 *
 * The slug is unique in a Team. When another document already uses the slug,
 * for example because a teammate imported the same Team before, that document
 * stays as it is. A document from an earlier import by the same member gets its
 * missing versions and comments, unless someone published a different version
 * in the target Team after that import.
 */
export class DocumentImporter {
  private current: CurrentDocument | null = null;
  private importerAuthor: DocAuthor | null = null;

  constructor(
    private readonly db: Database,
    private readonly scope: OrgScope,
    private readonly ids: ImportIdMapper,
    private readonly enabled: boolean,
    private readonly result: DataImportResult["documents"],
  ) {}

  async addDocument(record: DataExportDocument): Promise<void> {
    const id = this.ids.map(record.id);
    this.current = {
      sourceId: record.id,
      id,
      pending: null,
      writable: false,
      importedVersions: 0,
      commentIds: new Set(),
    };
    if (!this.enabled) {
      this.result.disabled++;
      return;
    }
    const existing = await this.db
      .select({ id: docDocuments.id })
      .from(docDocuments)
      .where(
        and(
          eq(docDocuments.organizationId, this.scope.organizationId),
          or(eq(docDocuments.id, id), eq(docDocuments.slug, record.slug)),
        ),
      );
    if (existing.length === 0) {
      this.current.pending = record;
      this.current.writable = true;
      return;
    }
    this.result.skipped++;
    this.current.writable = existing.some((row) => row.id === id);
    if (!this.current.writable) {
      log.info({ memberId: this.scope.memberId, documentId: existing[0]?.id }, "document slug already in use, skipped");
    }
  }

  async addVersion(record: DataExportDocumentVersion): Promise<void> {
    const current = this.requireCurrent(record.documentId);
    if (!current.writable) return;
    const author = await this.importAuthor(record.author);
    const version: typeof docVersions.$inferInsert = {
      id: this.ids.map(record.id),
      documentId: current.id,
      number: record.number,
      content: record.content,
      note: record.note,
      authorKind: author.kind,
      authorId: author.id,
      authorName: author.name,
      createdAt: new Date(record.createdAt),
    };
    const accepted = current.pending
      ? await this.createDocument(current.id, current.pending, version)
      : await this.appendVersion(version);
    current.pending = null;
    if (accepted) {
      current.importedVersions = record.number;
    } else {
      current.writable = false;
      log.info(
        { memberId: this.scope.memberId, documentId: current.id, number: record.number },
        "document differs from the import file, remaining versions skipped",
      );
    }
  }

  async addComment(record: DataExportDocumentComment): Promise<void> {
    const current = this.requireCurrent(record.documentId);
    // Without its version or its parent, a comment has no place to go.
    if (record.versionNumber > current.importedVersions) return;
    const parentId = record.parentId ? this.ids.map(record.parentId) : null;
    if (parentId && !current.commentIds.has(parentId)) return;
    const id = this.ids.map(record.id);
    const author = await this.importAuthor(record.author);
    await this.db
      .insert(docComments)
      .values({
        id,
        documentId: current.id,
        versionNumber: record.versionNumber,
        parentId,
        authorKind: author.kind,
        authorId: author.id,
        authorName: author.name,
        body: record.body,
        anchor: record.anchor,
        status: record.status,
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
      })
      .onConflictDoNothing({ target: docComments.id });
    // Threads are one level deep, so a reply cannot be a parent.
    if (!parentId) current.commentIds.add(id);
  }

  private requireCurrent(sourceId: string): CurrentDocument {
    if (this.current?.sourceId !== sourceId) {
      throw new BadRequestError("The import file has a document version or comment without its document");
    }
    return this.current;
  }

  /** The document and version 1 commit together, so no reader finds an empty document. */
  private async createDocument(
    id: string,
    record: DataExportDocument,
    version: typeof docVersions.$inferInsert,
  ): Promise<boolean> {
    if (version.number !== 1) throw new BadRequestError("The import file has a document without its first version");
    const createdBy = await this.importAuthor(record.createdBy);
    const created = await this.db.transaction(async (tx) => {
      const rows = await tx
        .insert(docDocuments)
        .values({
          id,
          organizationId: this.scope.organizationId,
          slug: record.slug,
          title: record.title,
          project: record.project,
          status: record.status,
          latestVersion: 1,
          createdByKind: createdBy.kind,
          createdById: createdBy.id,
          createdByName: createdBy.name,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        })
        .onConflictDoNothing()
        .returning({ id: docDocuments.id });
      if (rows.length === 0) return false;
      await tx.insert(docVersions).values(version);
      return true;
    });
    this.result[created ? "created" : "skipped"]++;
    return created;
  }

  /** True when the version is in the target document after this call. */
  private async appendVersion(version: typeof docVersions.$inferInsert): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // Same lock as publishDocument, so a concurrent publish waits.
      const [document] = await tx
        .select({ latestVersion: docDocuments.latestVersion })
        .from(docDocuments)
        .where(eq(docDocuments.id, version.documentId))
        .for("update")
        .limit(1);
      if (!document) return false;
      if (version.number <= document.latestVersion) {
        const [existing] = await tx
          .select({ id: docVersions.id })
          .from(docVersions)
          .where(and(eq(docVersions.documentId, version.documentId), eq(docVersions.number, version.number)))
          .limit(1);
        return existing?.id === version.id;
      }
      if (version.number !== document.latestVersion + 1) return false;
      await tx.insert(docVersions).values(version);
      const createdAt = version.createdAt?.toISOString();
      await tx
        .update(docDocuments)
        .set({
          latestVersion: version.number,
          updatedAt: sql`GREATEST(${docDocuments.updatedAt}, ${createdAt}::timestamptz)`,
        })
        .where(eq(docDocuments.id, version.documentId));
      return true;
    });
  }

  /**
   * The whole Team reads documents, and the file is untrusted. The suffix shows
   * that this Server did not verify the name of any author but the importer.
   */
  private async importAuthor(author: DocAuthor): Promise<DocAuthor> {
    const id = this.ids.map(author.id);
    if (id === this.scope.humanAgentId) {
      this.importerAuthor ??= await docAuthorForAgentUuid(this.db, id);
      return this.importerAuthor;
    }
    const name = author.name.endsWith(IMPORTED_AUTHOR_SUFFIX) ? author.name : `${author.name}${IMPORTED_AUTHOR_SUFFIX}`;
    return { kind: author.kind, id, name };
  }
}
