import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const outputMocks = vi.hoisted(() => ({
  fail: vi.fn((code: string, message: string, exitCode: number) => {
    throw new Error(`${code}:${message}:${exitCode}`);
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

describe("doc export streaming", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "cli-doc-export-stream-"));
    localAgentMocks.createSdk.mockReset();
    outputMocks.success.mockReset();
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

  it("writes every document and a manifest that matches the files on disk", async () => {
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

    const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.complete).toBe(true);
    expect(manifest.failed).toEqual([]);
    expect(manifest.documents.map((doc: { slug: string }) => doc.slug).sort()).toEqual(markdown);
    expect(outputMocks.success).toHaveBeenLastCalledWith({ exported: 25, failed: 0, dir: outDir });
  });

  it("retries a transient fetch failure and keeps the document", async () => {
    const { sdk } = makeSdk(5, 5, { shouldFail: (id, attempt) => id === "doc_3" && attempt === 1 });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await runExport(outDir);

    expect(await readFile(join(outDir, "doc-3.md"), "utf8")).toBe("# doc_3\n");
    const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.failed).toEqual([]);
    expect(manifest.documents).toHaveLength(5);
    expect(outputMocks.success).toHaveBeenLastCalledWith({ exported: 5, failed: 0, dir: outDir });
  });

  it("records a document that keeps failing and finishes the rest", async () => {
    const { sdk, attempts } = makeSdk(5, 5, { shouldFail: (id) => id === "doc_2" });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await runExport(outDir);

    expect(attempts.get("doc_2")).toBe(3);
    const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.failed).toHaveLength(1);
    expect(manifest.failed[0]).toMatchObject({ id: "doc_2", slug: "doc-2" });
    expect(manifest.failed[0].error).toContain("boom doc_2");
    expect(manifest.documents.map((doc: { slug: string }) => doc.slug).sort()).toEqual([
      "doc-0",
      "doc-1",
      "doc-3",
      "doc-4",
    ]);
    expect(manifest.complete).toBe(true);
    await expect(readFile(join(outDir, "doc-2.md"), "utf8")).rejects.toThrow();
    expect(outputMocks.success).toHaveBeenLastCalledWith({ exported: 4, failed: 1, dir: outDir });
  });

  it("keeps the progress already written when listing fails partway", async () => {
    const { sdk } = makeSdk(25, 10, { failListCursor: "10" });
    localAgentMocks.createSdk.mockReturnValue(sdk);
    const outDir = join(base, "out");

    await expect(runExport(outDir)).rejects.toThrow("list down");

    const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.complete).toBe(false);
    expect(manifest.documents).toHaveLength(10);
    const files = (await readdir(outDir)).filter((name) => name.endsWith(".md"));
    expect(files).toHaveLength(10);
  });
});
