import type { DataImportResult } from "@first-tree/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { type ChangeEvent, type ReactNode, useRef, useState } from "react";
import { Link } from "react-router";
import {
  downloadDataExport,
  type ExportFileSummary,
  readExportSummary,
  uploadDataImport,
} from "../../api/data-transfer.js";
import { useAuth } from "../../auth/auth-context.js";
import { Button } from "../../components/ui/button.js";
import { Section } from "../../components/ui/section.js";

type SelectedFile = { file: File; summary: ExportFileSummary };

/** Settings → Import & Export. Moves one member's own history between servers. */
export function SettingsDataPage() {
  const { organizationId, teamDisplayName } = useAuth();
  const teamName = teamDisplayName ?? "the current team";
  if (!organizationId) return null;
  // The key resets the file selection and results when the user switches Team.
  return (
    <div
      key={organizationId}
      className="flex w-full max-w-3xl flex-col"
      style={{ gap: "var(--sp-7)", padding: "var(--sp-2) var(--sp-5) var(--sp-7)" }}
    >
      <ExportSection organizationId={organizationId} teamName={teamName} />
      <ImportSection organizationId={organizationId} teamName={teamName} />
    </div>
  );
}

function ExportSection({ organizationId, teamName }: { organizationId: string; teamName: string }) {
  const exportMutation = useMutation({
    mutationFn: () => downloadDataExport(organizationId),
    onSuccess: ({ blob, filename }) => saveBlob(blob, filename),
  });
  const counts = exportMutation.data?.summary.end.counts;

  return (
    <Section title="Export" description={`Download your data in ${teamName} as one file.`}>
      <div className="flex flex-col items-start gap-4 pt-4">
        <dl className="m-0 grid gap-3 text-body sm:grid-cols-[auto_1fr] sm:gap-x-6">
          <Term label="Included">
            Chats you take part in or watch, with all messages and available attachments. Agents you manage, with their
            instructions and model. Team documents with their versions and comments, and team skills.
          </Term>
          <Term label="Not included">
            Environment variables, MCP servers, and other credentials. Team repositories, shared prompts, and scheduled
            jobs. Chats you deleted.
          </Term>
        </dl>
        <p className="m-0 text-body text-fg-2">
          The file contains your messages in plain text. Keep it private. If you belong to more than one team, switch
          team and export each one.
        </p>
        <Button type="button" onClick={() => exportMutation.mutate()} disabled={exportMutation.isPending}>
          <Download aria-hidden="true" className="h-4 w-4" />
          {exportMutation.isPending ? "Exporting…" : "Export data"}
        </Button>
        {exportMutation.isError ? <Callout kind="error">{errorMessage(exportMutation.error)}</Callout> : null}
        {counts ? (
          <Callout kind="success">
            Exported {plural(counts.chats, "chat")}, {plural(counts.messages, "message")},{" "}
            {plural(counts.attachments, "attachment")}, {plural(counts.documents, "document")},{" "}
            {plural(counts.skills, "skill")}, and{" "}
            {plural(counts.agents, "agent or participant", "agents and participants")}.
          </Callout>
        ) : null}
      </div>
    </Section>
  );
}

function ImportSection({ organizationId, teamName }: { organizationId: string; teamName: string }) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<SelectedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const importMutation = useMutation({
    mutationFn: (file: File) => uploadDataImport(organizationId, file),
    // A failed import can still have added chats, so refresh in both cases.
    onSettled: () => queryClient.invalidateQueries(),
    onSuccess: () => setSelected(null),
  });

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    // Clear the input so that the same file can be chosen again.
    event.target.value = "";
    if (!file) return;
    importMutation.reset();
    setSelected(null);
    setFileError(null);
    try {
      const summary = await readExportSummary(file);
      if (summary.header.source.organizationId === organizationId) {
        setFileError("This file was exported from the current team, which already has this data.");
        return;
      }
      setSelected({ file, summary });
    } catch (error) {
      setFileError(errorMessage(error));
    }
  };

  return (
    <Section title="Import" description={`Add an export file from another First Tree server to ${teamName}.`}>
      <div className="flex flex-col items-start gap-4 pt-4">
        <p className="m-0 text-body text-fg-2">
          Imported chats are visible only to you. Your agents arrive without a computer; connect one to continue working
          with them. You can import the same file again without creating duplicates.
        </p>
        <p className="m-0 text-body text-fg-2">
          Documents and skills are shared with everyone in {teamName}. Only a team admin can import skills. If the team
          already has a document or skill with the same name, it is kept.
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".ndjson,application/x-ndjson"
          className="sr-only"
          tabIndex={-1}
          aria-label="Export file"
          onChange={(event) => void chooseFile(event)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={selected ? "outline" : "default"}
            onClick={() => inputRef.current?.click()}
            disabled={importMutation.isPending}
          >
            <Upload aria-hidden="true" className="h-4 w-4" />
            {selected ? "Choose another file" : "Choose export file"}
          </Button>
          {selected ? (
            <Button
              type="button"
              onClick={() => importMutation.mutate(selected.file)}
              disabled={importMutation.isPending}
            >
              {importMutation.isPending ? "Importing…" : "Import data"}
            </Button>
          ) : null}
        </div>
        {selected ? (
          <p className="m-0 break-words text-body text-fg-2">
            {selected.file.name}: {plural(selected.summary.end.counts.chats, "chat")},{" "}
            {plural(selected.summary.end.counts.messages, "message")},{" "}
            {plural(selected.summary.end.counts.documents, "document")}, and{" "}
            {plural(selected.summary.end.counts.skills, "skill")} from{" "}
            {selected.summary.header.source.organizationName || "an unnamed team"}, exported on{" "}
            {new Date(selected.summary.header.exportedAt).toLocaleDateString("en-US", { dateStyle: "long" })}.
          </p>
        ) : null}
        {importMutation.isPending ? (
          <p role="status" className="m-0 text-body text-fg-2">
            Keep this page open until the import is complete.
          </p>
        ) : null}
        {fileError ? <Callout kind="error">{fileError}</Callout> : null}
        {importMutation.isError ? (
          <Callout kind="error">{errorMessage(importMutation.error)} You can safely try the import again.</Callout>
        ) : null}
        {importMutation.data ? <ImportSummary result={importMutation.data} /> : null}
      </div>
    </Section>
  );
}

function ImportSummary({ result }: { result: DataImportResult }) {
  const skipped = Object.values(result).reduce((total, count) => total + count.skipped, 0);
  return (
    <Callout kind="success">
      Imported {plural(result.chats.created, "chat")}, {plural(result.messages.created, "message")},{" "}
      {plural(result.attachments.created, "attachment")}, {plural(result.documents.created, "document")}, and{" "}
      {plural(result.skills.created, "skill")}.
      {skipped > 0 ? ` Skipped ${plural(skipped, "item")} already in this team.` : ""}
      {result.attachments.failed > 0
        ? ` ${plural(result.attachments.failed, "attachment")} did not fit the size or storage limit of this server.`
        : ""}
      {result.documents.disabled > 0
        ? ` ${plural(result.documents.disabled, "document")} not imported: set FIRST_TREE_DOCS_ENABLED=true on this server, then import the file again.`
        : ""}
      {result.skills.forbidden > 0
        ? ` ${plural(result.skills.forbidden, "skill")} not imported: ask a team admin to import skills.`
        : ""}
      {result.skills.failed > 0
        ? ` ${plural(result.skills.failed, "skill")} not imported: this server rejected the skill package or has no storage left for it.`
        : ""}{" "}
      <Link to="/" className="font-medium underline underline-offset-2">
        Open workspace
      </Link>
    </Callout>
  );
}

function Term({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="font-medium text-foreground">{label}</dt>
      <dd className="m-0 text-fg-2">{children}</dd>
    </>
  );
}

function Callout({ kind, children }: { kind: "error" | "success"; children: ReactNode }) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className="text-body"
      style={{
        padding: "var(--sp-2_5) var(--sp-3)",
        borderRadius: "var(--radius-panel)",
        color: `var(--color-${kind})`,
        background: `var(--color-${kind}-soft)`,
      }}
    >
      {children}
    </div>
  );
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Some browsers read the URL after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : pluralForm}`;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : "Something went wrong";
  return /[.!?]$/.test(message) ? message : `${message}.`;
}
