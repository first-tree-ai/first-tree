import type { DataExportSkill, DataImportResult } from "@first-tree/shared";
import type { Database } from "../../db/connection.js";
import { BadRequestError, ConflictError } from "../../errors.js";
import { createLogger } from "../../observability/index.js";
import type { OrgScope } from "../../scope/types.js";
import { assertTeamSkillNameAvailable, type ResourcesService } from "../agents/resources/catalog.js";
import { type AttachmentObjectQuota, createAttachment, deleteAttachmentIfUnreferenced } from "../attachment.js";
import type { AttachmentBlobStore } from "../attachment-blob-store.js";

const log = createLogger("data-import");

type SkillImportDependencies = {
  blobStore: AttachmentBlobStore;
  quota: AttachmentObjectQuota;
  resourcesService: Pick<ResourcesService, "createTeamResource">;
};

/**
 * Add Team skills through the same service as an upload on the Resources page.
 * The service validates the bundle and enforces unique names. A skill whose
 * name already exists is skipped, which also makes a repeated import safe.
 */
export class SkillImporter {
  constructor(
    private readonly db: Database,
    private readonly scope: OrgScope,
    private readonly deps: SkillImportDependencies,
    private readonly result: DataImportResult["skills"],
  ) {}

  async addSkill(record: DataExportSkill): Promise<void> {
    if (this.scope.role !== "admin") {
      this.result.forbidden++;
      return;
    }
    let attachmentId: string | null = null;
    try {
      // Only an early exit. The service checks the name in the bundle under a lock.
      await assertTeamSkillNameAvailable(this.db, this.scope.organizationId, record.name);
      const body = Buffer.from(record.bundle, "base64");
      const attachment = await createAttachment(
        this.db,
        {
          organizationId: this.scope.organizationId,
          mimeType: "application/zip",
          filename: "skill.zip",
          body,
          contentLength: body.byteLength,
          uploadedBy: this.scope.humanAgentId,
        },
        this.deps.quota,
      );
      attachmentId = attachment.id;
      await this.deps.resourcesService.createTeamResource(
        this.scope.organizationId,
        { type: "skill", defaultEnabled: record.defaultEnabled, bundleAttachmentId: attachmentId },
        this.scope.memberId,
      );
      this.result.created++;
    } catch (error) {
      if (attachmentId) await deleteAttachmentIfUnreferenced(this.db, this.deps.blobStore, attachmentId);
      if (error instanceof ConflictError) {
        this.result.skipped++;
        return;
      }
      // One rejected skill must not block the remaining data.
      if (!(error instanceof BadRequestError)) throw error;
      this.result.failed++;
      log.warn({ memberId: this.scope.memberId, reason: error.message }, "skill not imported");
    }
  }
}
