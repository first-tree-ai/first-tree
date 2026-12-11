import { mkdirSync } from "node:fs";
import { appendFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DocSummary } from "@first-tree/shared";
import type { Command } from "commander";
import { fail, success } from "../../cli/output.js";
import { createSdk, handleSdkError } from "../_shared/local-agent.js";
import { parseDocStatus } from "./_shared.js";

/**
 * Number of getDoc requests in flight at once. Each getDoc is a separate HTTP round trip,
 * so a serial loop spends nearly all its time waiting on the network. 6 is inside the 4-8
 * range from the issue: it hides per-request latency without bursting the server with a
 * whole library of reads at once.
 */
export const EXPORT_CONCURRENCY = 6;

/** listDocs page size. Only one page of summaries is held in memory at a time. */
const PAGE_SIZE = 200;

/** Retries after the first failed getDoc. A document that still fails goes to manifest.failed. */
const FETCH_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 200;

interface ExportOptions {
  project?: string;
  status?: string;
  agent?: string;
}

type Sdk = ReturnType<typeof createSdk>;
type ListOptions = Omit<NonNullable<Parameters<Sdk["listDocs"]>[0]>, "limit" | "cursor">;

type ExportFailure = { id: string; slug: string; title: string; error: string };

function toManifestEntry(s: DocSummary) {
  return {
    slug: s.slug,
    title: s.title,
    project: s.project,
    status: s.status,
    latestVersion: s.latestVersion,
    openCommentCount: s.openCommentCount,
    createdBy: s.createdBy,
    updatedAt: s.updatedAt,
  };
}

/** Walks listDocs page by page, yielding one summary at a time; the cursor advances as pages are consumed. */
async function* iterateSummaries(sdk: Sdk, filters: ListOptions): AsyncGenerator<DocSummary> {
  let cursor: string | undefined;
  do {
    const page = await sdk.listDocs({ ...filters, limit: PAGE_SIZE, cursor });
    for (const item of page.items) yield item;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchContent(sdk: Sdk, id: string): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const full = await sdk.getDoc(id);
      return full.version.content;
    } catch (error) {
      if (attempt >= FETCH_RETRIES) throw error;
      await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }
}

function indentBlock(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
}

/**
 * Writes manifest.json incrementally. Each entry is appended right after its file is on disk, so
 * the manifest never lists a document whose file is missing, and no list of entries is kept in
 * memory. The file is built as manifest.json.partial and renamed into place only when the run
 * finishes, so an interrupted run never leaves a manifest.json that looks complete. Entries are
 * in completion order.
 */
class ManifestWriter {
  private readonly partialPath: string;
  private readonly finalPath: string;
  private count = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.partialPath = join(dir, "manifest.json.partial");
    this.finalPath = join(dir, "manifest.json");
  }

  async open(): Promise<void> {
    await writeFile(this.partialPath, '{\n  "documents": [', "utf8");
  }

  add(entry: ReturnType<typeof toManifestEntry>): Promise<void> {
    const text = (this.count === 0 ? "\n" : ",\n") + indentBlock(JSON.stringify(entry, null, 2), 4);
    this.count += 1;
    this.chain = this.chain.then(() => appendFile(this.partialPath, text, "utf8"));
    return this.chain;
  }

  async finish(failed: ExportFailure[], complete: boolean): Promise<void> {
    await this.chain;
    const failedJson = indentBlock(JSON.stringify(failed, null, 2), 2).trimStart();
    await appendFile(this.partialPath, `\n  ],\n  "failed": ${failedJson},\n  "complete": ${complete}\n}\n`, "utf8");
    await rename(this.partialPath, this.finalPath);
  }
}

/**
 * Exports the library with a bounded pool of EXPORT_CONCURRENCY workers that share one lazy listing.
 * A document that still fails after retries is recorded as failed and skipped; the rest of the export
 * continues. If listing itself fails, in-flight documents still finish, the manifest is finalized with
 * complete: false, and the listing error is rethrown.
 */
async function exportLibrary(
  dir: string,
  sdk: Sdk,
  filters: ListOptions,
): Promise<{ exported: number; failed: ExportFailure[] }> {
  const manifest = new ManifestWriter(dir);
  await manifest.open();
  const summaries = iterateSummaries(sdk, filters);
  const failed: ExportFailure[] = [];
  const listState: { error?: { value: unknown } } = {};
  let exported = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      let next: IteratorResult<DocSummary>;
      try {
        next = await summaries.next();
      } catch (error) {
        listState.error = { value: error };
        return;
      }
      if (next.done) return;
      const summary = next.value;
      try {
        const content = await fetchContent(sdk, summary.id);
        await writeFile(join(dir, `${summary.slug}.md`), content);
      } catch (error) {
        failed.push({
          id: summary.id,
          slug: summary.slug,
          title: summary.title,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      exported += 1;
      await manifest.add(toManifestEntry(summary));
    }
  };

  await Promise.all(Array.from({ length: EXPORT_CONCURRENCY }, () => worker()));
  await manifest.finish(failed, listState.error === undefined);
  if (listState.error) throw listState.error.value;
  return { exported, failed };
}

export function registerDocExportCommand(doc: Command): void {
  doc
    .command("export <dir>")
    .description(
      "Export the org's document library to a directory: one <slug>.md per document (latest version) " +
        "plus manifest.json with the metadata. The library never locks data in — this is the way out.",
    )
    .option("--project <project>", "Only export documents with this project label")
    .option("--status <status>", "Only export documents in this status")
    .option("--agent <name>", "Agent name on the First Tree server (default: first configured on this client)")
    .action(async (dir: string, options: ExportOptions) => {
      const status = options.status === undefined ? undefined : parseDocStatus(options.status);

      try {
        mkdirSync(dir, { recursive: true });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        fail("DIR_UNWRITABLE", `Cannot create directory "${dir}": ${msg}`, 2);
      }

      try {
        const sdk = createSdk(options.agent);
        const { exported, failed } = await exportLibrary(dir, sdk, { project: options.project, status });
        success({ exported, failed: failed.length, dir });
      } catch (error) {
        handleSdkError(error);
      }
    });
}
