import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_ROOT, "src/cli/index.ts");
const TSX_IMPORT = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop() as string, { recursive: true, force: true });
  }
});

function runCli(args: string[], stdin?: string): { status: number | null; stderr: string; stdout: string } {
  const result = spawnSync(process.execPath, ["--import", TSX_IMPORT, CLI_ENTRY, ...args], {
    cwd: CLI_ROOT,
    encoding: "utf-8",
    input: stdin,
    timeout: 30_000,
  });
  return { status: result.status, stderr: result.stderr ?? "", stdout: result.stdout ?? "" };
}

describe("real CLI prompt input limits", () => {
  it("exits 2 with a JSON PROMPT_TOO_LARGE error for oversized file and stdin input", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "ft-cli-prompt-limit-"));
    tempRoots.push(tempRoot);
    const file = join(tempRoot, "oversized.md");
    writeFileSync(file, Buffer.alloc(32 * 1024 + 1, 0x61));

    for (const result of [
      runCli(["agent", "config", "prompt", "set", "agent", "--file", file]),
      runCli(["agent", "config", "prompt", "set", "agent"], "b".repeat(32 * 1024 + 1)),
      runCli(["agent", "config", "append-prompt", "agent", "--file", file]),
    ].map((result, index) => ({
      label: ["prompt set file", "prompt set stdin", "append-prompt file"][index],
      ...result,
    }))) {
      expect(result).toMatchObject({ status: 2 });
      expect(result.stderr).toContain("PROMPT_TOO_LARGE");
      expect(result.stderr).not.toContain("Error:");
    }
  });
});
