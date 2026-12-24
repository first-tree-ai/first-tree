import { Readable } from "node:stream";
import {
  DATA_EXPORT_FILE_EXTENSION,
  DATA_EXPORT_FORMAT,
  type DataImportResult,
  MAX_DATA_IMPORT_BYTES,
} from "@first-tree/shared";
import type { FastifyInstance } from "fastify";
import { BadRequestError } from "../../errors.js";
import { requireOrgMembership } from "../../scope/require-org.js";
import { exportMemberData } from "../../services/data-transfer/export.js";
import { importMemberData } from "../../services/data-transfer/import.js";

/**
 * Move one member's own history between deployments (Class B, any role).
 *
 *   GET  /api/v1/orgs/:orgId/data-transfer/export   download an NDJSON file
 *   POST /api/v1/orgs/:orgId/data-transfer/import   upload that file (octet-stream)
 *
 * Both directions stream. The response set depends on the membership only, not
 * on the caller's role: an admin does not export other members' chats. The
 * import adds Team skills only for an admin, the same as the resources route.
 */
export async function orgDataTransferRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { orgId: string } }>("/export", async (request, reply) => {
    const scope = await requireOrgMembership(request, app.db);
    const date = new Date().toISOString().slice(0, 10);
    reply
      .header("Content-Type", "application/x-ndjson; charset=utf-8")
      .header(
        "Content-Disposition",
        `attachment; filename="${DATA_EXPORT_FORMAT}-${date}.${DATA_EXPORT_FILE_EXTENSION}"`,
      )
      .header("Cache-Control", "no-store");
    return reply.send(
      Readable.from(exportMemberData(app.db, app.attachmentBlobStore, scope, { docsEnabled: app.config.docs.enabled })),
    );
  });

  app.post<{ Params: { orgId: string } }>(
    "/import",
    { bodyLimit: MAX_DATA_IMPORT_BYTES, config: { otelRecordBody: false } },
    async (request): Promise<DataImportResult> => {
      const scope = await requireOrgMembership(request, app.db);
      const body = request.body;
      if (!(body instanceof Readable)) {
        throw new BadRequestError("Request body must be an application/octet-stream export file");
      }
      const contentLength = Number(request.headers["content-length"] ?? 0);
      if (contentLength > MAX_DATA_IMPORT_BYTES) {
        throw new BadRequestError(`The import file is larger than the limit of ${MAX_DATA_IMPORT_BYTES} bytes`);
      }
      try {
        return await importMemberData(app.db, scope, body, {
          blobStore: app.attachmentBlobStore,
          quota: { maxOrganizationAttachments: app.config.attachments.organizationObjectQuota },
          resourcesService: app.resourcesService,
          docsEnabled: app.config.docs.enabled,
        });
      } catch (error) {
        // Discard the remaining upload. Otherwise the socket closes while the
        // browser still sends, and the user sees a network error, not the reason.
        body.resume();
        throw error;
      }
    },
  );
}
