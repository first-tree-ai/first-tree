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

/** Retries after the first failed getDoc. A document that still fails ends the run with a non-zero exit. */
const FETCH_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 200;

/**
 * Backoff before a retry, in milliseconds. Base is a mutable field so tests injecting large
 * failure volumes can zero it; production code never writes to it.
 */
export const retryBackoff = { baseMs: RETRY_BASE_DELAY_MS };

function retryDelayMs(attempt: number): number {
  return retryBackoff.baseMs * 2 ** attempt;
}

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
      await sleep(retryDelayMs(attempt));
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
 * Writes manifest.json incrementally as a JSON array, one entry per file successfully written.
 * The file is built as manifest.json.partial and renamed into place only when the run finishes,
 * so an interrupted run never leaves a manifest that looks complete. Entries are in completion order.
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
    await writeFile(this.partialPath, "[\n", "utf8");
  }

  add(entry: ReturnType<typeof toManifestEntry>): Promise<void> {
    const text = (this.count === 0 ? "" : ",\n") + indentBlock(JSON.stringify(entry, null, 2), 2);
    this.count += 1;
    this.chain = this.chain.then(() => appendFile(this.partialPath, text, "utf8"));
    return this.chain;
  }

  /**
   * Closes the partial file without publishing it. The canonical manifest.json only appears via
   * publish(), which must be called after the failures sidecar is in place, so a consumer never
   * sees a manifest.json for an incomplete export.
   */
  async finish(): Promise<void> {
    await this.chain;
    await appendFile(this.partialPath, "\n]\n", "utf8");
  }

  async publish(): Promise<void> {
    await rename(this.partialPath, this.finalPath);
  }
}

/**
 * Streams failure records into a separate file so manifest.json stays a backwards-compatible array.
 * Same incremental pattern as ManifestWriter: one add() per failure appended to the .partial file,
 * so memory holds only a counter no matter how many documents fail.
 */
class FailureWriter {
  private readonly partialPath: string;
  private readonly finalPath: string;
  private count = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.partialPath = join(dir, "manifest.failures.json.partial");
    this.finalPath = join(dir, "manifest.failures.json");
  }

  async open(): Promise<void> {
    await writeFile(this.partialPath, "[\n", "utf8");
  }

  add(failure: ExportFailure): Promise<void> {
    const text = (this.count === 0 ? "" : ",\n") + indentBlock(JSON.stringify(failure, null, 2), 2);
    this.count += 1;
    this.chain = this.chain.then(() => appendFile(this.partialPath, text, "utf8"));
    return this.chain;
  }

  async finish(publish: boolean): Promise<void> {
    await this.chain;
    await appendFile(this.partialPath, this.count === 0 ? "]\n" : "\n]\n", "utf8");
    if (publish) {
      await rename(this.partialPath, this.finalPath);
    }
  }

  get size(): number {
    return this.count;
  }
}

/**
 * Exports the library with a bounded pool of EXPORT_CONCURRENCY workers that share one lazy listing.
 * A complete export (zero failures, listing finished) publishes manifest.json plus
 * manifest.failures.json; an incomplete one keeps both under their .partial names so no file looks
 * authoritative, and the caller reports a non-zero exit.
 */
async function exportLibrary(
  dir: string,
  sdk: Sdk,
  filters: ListOptions,
): Promise<{ exported: number; failedCount: number; complete: boolean; listingError?: unknown }> {
  const manifest = new ManifestWriter(dir);
  const failureWriter = new FailureWriter(dir);
  await manifest.open();
  await failureWriter.open();
  const summaries = iterateSummaries(sdk, filters);
  let listingError: unknown;
  let listingFailed = false;
  let exported = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      let next: IteratorResult<DocSummary>;
      try {
        next = await summaries.next();
      } catch (error) {
        listingError = error;
        listingFailed = true;
        return;
      }
      if (next.done) return;
      const summary = next.value;
      try {
        const content = await fetchContent(sdk, summary.id);
        await writeFile(join(dir, `${summary.slug}.md`), content);
      } catch (error) {
        await failureWriter.add({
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
  // The canonical files only exist together and only for a complete export: the failures sidecar
  // is published first, the manifest last, so an interrupted publish leaves no authoritative
  // manifest.json and never a manifest without its matching failure metadata.
  const complete = failureWriter.size === 0 && !listingFailed;
  await manifest.finish();
  await failureWriter.finish(complete);
  if (complete) {
    await manifest.publish();
  }
  return {
    exported,
    failedCount: failureWriter.size,
    complete,
    listingError: listingFailed ? listingError : undefined,
  };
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

      let failedCount = 0;
      let exported = 0;
      let complete = false;
      try {
        const sdk = createSdk(options.agent);
        const result = await exportLibrary(dir, sdk, { project: options.project, status });
        failedCount = result.failedCount;
        exported = result.exported;
        complete = result.complete;
        if (result.listingError !== undefined) {
          handleSdkError(result.listingError);
        }
        // Only a fully clean run prints the success envelope; stdout must never say ok:true for a failed export.
        if (failedCount === 0) {
          success({ exported, failed: 0, dir });
        }
      } catch (error) {
        handleSdkError(error);
      }

      // Called outside the try/catch: fail() exits the process and must not be reinterpreted as an SDK error.
      if (failedCount > 0) {
        const sidecar = complete ? "manifest.failures.json" : "manifest.failures.json.partial";
        fail(
          "DOC_EXPORT_FAILED",
          `${failedCount} document(s) could not be exported, ${exported} written; see ${sidecar}`,
          1,
        );
      }
    });
}
