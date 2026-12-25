import {
  DATA_EXPORT_FILE_EXTENSION,
  DATA_EXPORT_FORMAT,
  type DataExportEnd,
  type DataExportHeader,
  type DataImportResult,
  dataExportEndSchema,
  dataExportHeaderSchema,
  dataImportResultSchema,
  MAX_DATA_IMPORT_BYTES,
} from "@first-tree/shared";
import { apiFetchRaw, withOrgAt } from "./client.js";

/** The header and end records are short. This is far above their real size. */
const EDGE_BYTES = 64 * 1024;

export type ExportFileSummary = { header: DataExportHeader; end: DataExportEnd };

/** Download the export. Rejects a file that the connection cut short. */
export async function downloadDataExport(
  organizationId: string,
): Promise<{ blob: Blob; filename: string; summary: ExportFileSummary }> {
  const response = await apiFetchRaw(withOrgAt(organizationId, "/data-transfer/export"));
  const blob = await response.blob();
  const summary = await readExportSummary(blob);
  const date = summary.header.exportedAt.slice(0, 10);
  return { blob, filename: `${DATA_EXPORT_FORMAT}-${date}.${DATA_EXPORT_FILE_EXTENSION}`, summary };
}

export async function uploadDataImport(organizationId: string, file: Blob): Promise<DataImportResult> {
  const response = await apiFetchRaw(withOrgAt(organizationId, "/data-transfer/import"), {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  return dataImportResultSchema.parse(await response.json());
}

/**
 * Read only the first and last record. The user learns about a wrong or
 * incomplete file before a long upload starts.
 */
export async function readExportSummary(file: Blob): Promise<ExportFileSummary> {
  if (file.size > MAX_DATA_IMPORT_BYTES) {
    throw new Error(`This file is larger than the ${MAX_DATA_IMPORT_BYTES / 1024 ** 3} GB import limit.`);
  }
  const head = await file.slice(0, EDGE_BYTES).text();
  const tail = await file.slice(Math.max(0, file.size - EDGE_BYTES)).text();
  const header = dataExportHeaderSchema.safeParse(parseJson(head.split("\n", 1)[0] ?? ""));
  if (!header.success) throw new Error("This is not a First Tree export file.");
  const end = dataExportEndSchema.safeParse(parseJson(tail.trimEnd().split("\n").at(-1) ?? ""));
  if (!end.success) throw new Error("This export file is incomplete. Export your data again.");
  return { header: header.data, end: end.data };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
