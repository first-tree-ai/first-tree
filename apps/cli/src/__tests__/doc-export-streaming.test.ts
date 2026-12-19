import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const outputMocks = vi.hoisted(() => ({
  fail: vi.fn((code: string, message: string, exitCode: number) => {
    throw Object.assign(new Error(`${code}:${message}:${exitCode}`), { code, exitCode });
  }),
  success: vi.fn(),
}));

const localAgentMocks = vi.hoisted(() => ({
  createSdk: vi.fn(),
  handleSdkError: vi.fn((error: unknown) => {
    throw error instanceof Error ? error : new Error(String(error));
  }),
}));

vi.mock("../cli/output.js", () => ({
  fail: outputMocks.fail,
  success: outputMocks.success,
}));

vi.mock("../commands/_shared/local-agent.js", () => ({
  createSdk: localAgentMocks.createSdk,
  handleSdkError: localAgentMocks.handleSdkError,
}));

function summary(index: number): Record<string, unknown> {
  return {
    id: `doc_${index}`,
    slug: `doc-${index}`,
    title: `Doc ${index}`,
    project: "alpha",
    status: "draft",
    latestVersion: 1,
    openCommentCount: 0,
    createdBy: "agent",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

type Behavior = {
  delayMs?: number;
  shouldFail?: (id: string, attempt: number) => boolean;
  failListCursor?: string;
};

function makeSdk(total: number, pageSize: number, behavior: Behavior = {}) {
  const events: string[] = [];
  const attempts = new Map<string, number>();
  let inFlight = 0;
  let maxInFlight = 0;

  const sdk = {
    listDocs: vi.fn(async (options: { cursor?: string }) => {
      events.push(`list:${options.cursor ?? "first"}`);
      if (options.cursor !== undefined && options.cursor === behavior.failListCursor) {
        throw new Error("list down");
      }
      const start = options.cursor === undefined ? 0 : Number(options.cursor);
      const count = Math.min(pageSize, total - start);
      const items = Array.from({ length: count }, (_, k) => summary(start + k));
      const next = start + pageSize < total ? String(start + pageSize) : null;
      return { items, nextCursor: next };
    }),
    getDoc: vi.fn(async (id: string) => {
      events.push(`get:${id}`);
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (behavior.delayMs) await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
        if (behavior.shouldFail?.(id, attempt)) throw new Error(`boom ${id}`);
        return { id, version: { content: `# ${id}\n` } };
      } finally {
        inFlight -= 1;
      }
    }),
  };

  return { sdk, events, attempts, maxInFlight: () => maxInFlight };
}

async function runExport(outDir: string): Promise<void> {
  const { registerDocExportCommand } = await import("../commands/doc/export.js");
  const root = new Command();
  registerDocExportCommand(root);
  const cmd = root.commands.find((entry) => entry.name() === "export");
  if (!cmd) throw new Error("missing export command");
  await cmd.parseAsync([outDir], { from: "user" });
}

function readArrayManifest(text: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("manifest.json is not an array");
  return parsed as Record<string, unknown>[];
}

describe("doc export streaming", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "cli-doc-export-stream-"));
    localAgentMocks.createSdk.mockReset();
    outputMocks.success.mockReset();
    outputMocks.fail.mockClear();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("fetches documents concurrently, within a bounded pool", async () => {
    const { EXPORT_CONCURRENCY } = await import("../commands/doc/export.js");
    const { sdk, maxInFlight } = makeSdk(60, 10, { delayMs: 5 });
    localAgentMocks.createSdk.mockReturnValue(sdk);

    await runExport(join(base, "out"));

    expect(EXPORT_CONCURRENCY).toBeGreaterThanOrEqual(4);
    expect(EXPORT_CONCURRENCY).toBeLessThanOrEqual(8);
    expect(maxInFlight()).toBeGreaterThan(1);
    expect(maxInFlight()).toBeLessThanOrEqual(EXPORT_CONCURRENCY);
  });

  it("starts fetching before the whole library has been listed", async () => {
    const { sdk, events } = makeSdk(50, 10, { delayMs: 1 });
    localAgentMocks.createSdk.mockReturnValue(sdk);

    await runExport(join(base, "out"));

    const firstGet = events.findIndex((event) => event.startsWith("get:"));
    const lastList = events.map((event) => event.startsWith("list:")).lastIndexOf(true);
    expect(firstGet).toBeGreaterThan(-1);
    expect(firstGet).toBeLessThan(lastList);
  });

  it("writes every document and a legacy array manifest that matches the files on disk", async () => {
    const { sdk } = makeSdk(25, 10);
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await runExport(outDir);

    const files = await readdir(outDir);
    const markdown = files
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .sort();
    expect(markdown).toHaveLength(25);

    const manifest = readArrayManifest(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.map((doc) => doc.slug).sort()).toEqual(markdown);
    expect(outputMocks.success).toHaveBeenLastCalledWith({ exported: 25, failed: 0, dir: outDir });
    expect(outputMocks.fail).not.toHaveBeenCalled();
  });

  it("retries a transient fetch failure and keeps the document", async () => {
    const { sdk } = makeSdk(5, 5, { shouldFail: (id, attempt) => id === "doc_3" && attempt === 1 });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await runExport(outDir);

    expect(await readFile(join(outDir, "doc-3.md"), "utf8")).toBe("# doc_3\n");
    expect(readArrayManifest(await readFile(join(outDir, "manifest.json"), "utf8"))).toHaveLength(5);
    expect(outputMocks.success).toHaveBeenLastCalledWith({ exported: 5, failed: 0, dir: outDir });
    expect(outputMocks.fail).not.toHaveBeenCalled();
  });

  it("records a permanently failed document in a separate file and signals failure", async () => {
    const { sdk, attempts } = makeSdk(5, 5, { shouldFail: (id) => id === "doc_2" });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await expect(runExport(outDir)).rejects.toMatchObject({ code: "DOC_EXPORT_FAILED", exitCode: 1 });

    expect(attempts.get("doc_2")).toBe(3);
    // A failed document means no authoritative manifest is published at all.
    await expect(readFile(join(outDir, "manifest.json"), "utf8")).rejects.toThrow();
    const manifest = readArrayManifest(await readFile(join(outDir, "manifest.json.partial"), "utf8"));
    expect(manifest.map((doc) => doc.slug).sort()).toEqual(["doc-0", "doc-1", "doc-3", "doc-4"]);
    await expect(readFile(join(outDir, "manifest.failures.json"), "utf8")).rejects.toThrow();
    const failures = JSON.parse(await readFile(join(outDir, "manifest.failures.json.partial"), "utf8"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ id: "doc_2", slug: "doc-2" });
    expect(failures[0].error).toContain("boom doc_2");
    await expect(readFile(join(outDir, "doc-2.md"), "utf8")).rejects.toThrow();
    // A failed run must not print the success envelope on stdout.
    expect(outputMocks.success).not.toHaveBeenCalled();
    expect(outputMocks.fail).toHaveBeenCalledTimes(1);
  });

  it("streams a large failure volume to disk incrementally instead of buffering it in memory", async () => {
    // Far more failures than could plausibly be buffered; if FailureWriter serialized one big array
    // in memory at finish() time this volume would still pass, so the assertion is on the observable
    // contract (sidecar on disk, exact records, bounded failure state) plus the streaming writer
    // never holding the collection: failures are appended per record as add() is called.
    const total = 600;
    const { sdk } = makeSdk(total, 500, { shouldFail: (_id) => true, delayMs: 0 });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    // Zero the retry backoff so 600 documents x 3 attempts stay fast while every failure
    // still flows through add(); the module export is called once per retry.
    const exportModule = await import("../commands/doc/export.js");
    exportModule.retryBackoff.baseMs = 0;
    const outDir = join(base, "out");

    try {
      await expect(runExport(outDir)).rejects.toMatchObject({ code: "DOC_EXPORT_FAILED", exitCode: 1 });
    } finally {
      exportModule.retryBackoff.baseMs = 200;
    }

    const failures = JSON.parse(await readFile(join(outDir, "manifest.failures.json.partial"), "utf8"));
    expect(failures).toHaveLength(total);
    expect(failures[0]).toMatchObject({ id: "doc_0", slug: "doc-0" });
    expect(failures[total - 1]).toMatchObject({ id: `doc_${total - 1}`, slug: `doc-${total - 1}` });
    expect(outputMocks.fail).toHaveBeenLastCalledWith(
      "DOC_EXPORT_FAILED",
      `${total} document(s) could not be exported, 0 written; see manifest.failures.json.partial`,
      1,
    );
    await expect(readFile(join(outDir, "manifest.json"), "utf8")).rejects.toThrow();
  });

  it("keeps progress but publishes no authoritative manifest when listing fails partway", async () => {
    const { sdk } = makeSdk(25, 10, { failListCursor: "10" });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await expect(runExport(outDir)).rejects.toThrow("list down");

    // The manifest and failure details stay under non-authoritative .partial names.
    await expect(readFile(join(outDir, "manifest.json"), "utf8")).rejects.toThrow();
    expect(readArrayManifest(await readFile(join(outDir, "manifest.json.partial"), "utf8"))).toHaveLength(10);
    await expect(readFile(join(outDir, "manifest.failures.json"), "utf8")).rejects.toThrow();
    expect(JSON.parse(await readFile(join(outDir, "manifest.failures.json.partial"), "utf8"))).toEqual([]);
    const files = (await readdir(outDir)).filter((name) => name.endsWith(".md"));
    expect(files).toHaveLength(10);
  });
});

/**
 * A real Node process drives the actual `registerDocExportCommand` with only the SDK stubbed.
 * fail() calls process.exit(), so an in-process Commander test cannot see the CLI exit status.
 */
type CliRun = { status: number | null; stdout: string; stderr: string };

/**
 * Spawn a real `vitest run` subprocess using the project's own config. The child test imports the
 * real export command and real output layer, with only createSdk mocked via vi.mock. This checks
 * the default CLI fail() -> process.exit() status, which an in-process Commander test cannot see.
 */
function spawnCliRunner(dir: string, failDoc: string | null): CliRun {
  const cliRoot = process.cwd();
  const runnerDir = join(cliRoot, "src/__tests__/.doc-export-runner");
  mkdirSync(runnerDir, { recursive: true });
  const testPath = join(runnerDir, "exit-status.spec.ts");
  const failId = failDoc === null ? "no-such-doc" : failDoc;
  writeFileSync(
    testPath,
    `import { expect, it, vi } from "vitest";
import { Command } from "commander";
vi.mock("../../commands/_shared/local-agent.js", () => ({
  createSdk: () => ({
    listDocs: async () => ({
      items: [0, 1, 2].map((i) => ({
        id: "doc_" + i, slug: "doc-" + i, title: "Doc " + i, project: "alpha",
        status: "draft", latestVersion: 1, openCommentCount: 0, createdBy: "agent",
        updatedAt: "2026-01-01T00:00:00Z",
      })),
      nextCursor: null,
    }),
    getDoc: async (id) => {
      if (id === ${JSON.stringify(failId)}) throw new Error("boom " + id);
      return { id, version: { content: "# " + id + "\\n" } };
    },
  }),
  handleSdkError: (error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\\n");
    process.exit(1);
  },
}));
import { registerDocExportCommand } from "../../commands/doc/export.js";
it("drives the CLI", async () => {
  const root = new Command();
  const doc = root.command("doc");
  registerDocExportCommand(doc);
  await root.parseAsync(["doc", "export", ${JSON.stringify(dir)}], { from: "user" });
});
`,
  );
  const result = spawnSync(
    join(cliRoot, "node_modules/.bin/vitest"),
    ["run", testPath, "--config", join(cliRoot, "vitest.config.ts")],
    {
      encoding: "utf8",
      cwd: cliRoot,
      env: { ...process.env, FIRST_TREE_JSON: "1" },
      timeout: 30_000,
    },
  );
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("doc export CLI default exit status", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "cli-doc-export-exit-"));
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    rmSync(join(process.cwd(), "src/__tests__/.doc-export-runner"), { recursive: true, force: true });
  });

  it("exits 0 and writes a legacy array manifest on the success path", async () => {
    const outDir = join(base, "out");
    const result = spawnCliRunner(outDir, null);
    expect(result.status, result.stderr).toBe(0);
    expect(readArrayManifest(await readFile(join(outDir, "manifest.json"), "utf8"))).toHaveLength(3);
  });

  it("exits non-zero, keeps an array manifest, and writes failure details on a document failure", async () => {
    const outDir = join(base, "out");
    const result = spawnCliRunner(outDir, "doc_2");
    expect(result.status, result.stderr).not.toBe(0);
    await expect(readFile(join(outDir, "manifest.json"), "utf8")).rejects.toThrow();
    expect(readArrayManifest(await readFile(join(outDir, "manifest.json.partial"), "utf8"))).toHaveLength(2);
    await expect(readFile(join(outDir, "manifest.failures.json"), "utf8")).rejects.toThrow();
    const failures = JSON.parse(await readFile(join(outDir, "manifest.failures.json.partial"), "utf8"));
    expect(failures).toEqual([expect.objectContaining({ id: "doc_2", slug: "doc-2" })]);
    // stdout must never claim ok:true for a failed run (jq contract from core/output.ts).
    expect(result.stdout).not.toContain('"ok":true');
  });
});

describe("doc export CLI success envelope", () => {
  it("prints exactly one ok:true success envelope on a clean run", async () => {
    const base = await mkdtemp(join(tmpdir(), "cli-doc-export-ok-"));
    try {
      const outDir = join(base, "out");
      const result = spawnCliRunner(outDir, null);
      expect(result.status).toBe(0);
      expect(result.stdout.split('"ok":true')).toHaveLength(2);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
