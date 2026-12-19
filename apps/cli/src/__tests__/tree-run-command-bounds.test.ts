import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCommand } from "../commands/tree/shared.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ft-tree-run-command-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

// The child ignores SIGTERM and sleeps far past the command timeout: only a
// SIGKILL escalation can end it. It exits on its own after 30s so an unbounded
// implementation fails the assertions instead of hanging the runner forever.
const IGNORES_SIGTERM_AND_SLEEPS = [
  "-e",
  "process.on('SIGTERM', () => {}); console.log('started'); console.error('waiting'); setTimeout(() => {}, 30000);",
];

const FLOODS_STDOUT_THEN_EXITS = ["-e", "process.stdout.write('x'.repeat(65536));"];

type RunCommandFailure = Error & {
  code?: string;
  status?: number | null;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
};

function failureOf(error: unknown): RunCommandFailure {
  expect(error).toBeInstanceOf(Error);
  // `expect` cannot narrow the type; the shape mirrors the execFileSync error callers already read.
  return error as RunCommandFailure;
}

describe("tree runCommand bounds", () => {
  it("kills a child that ignores SIGTERM once the command timeout elapses", () => {
    const startedAt = Date.now();

    let failure: RunCommandFailure | undefined;
    try {
      runCommand(process.execPath, IGNORES_SIGTERM_AND_SLEEPS, makeTempDir(), {}, { timeoutMs: 300 });
    } catch (error) {
      failure = failureOf(error);
    }

    const elapsed = Date.now() - startedAt;
    expect(failure?.code).toBe("ETIMEDOUT");
    expect(failure?.message).toContain("timed out");
    expect(failure?.message).toContain(process.execPath);
    expect(failure?.message).toContain("started");
    expect(failure?.stderr).toContain("waiting");
    expect(elapsed).toBeLessThan(10_000);
  });

  it("fails a command whose output exceeds its budget", () => {
    const startedAt = Date.now();

    let failure: RunCommandFailure | undefined;
    try {
      runCommand(process.execPath, FLOODS_STDOUT_THEN_EXITS, makeTempDir(), {}, { maxOutputBytes: 4096 });
    } catch (error) {
      failure = failureOf(error);
    }

    const elapsed = Date.now() - startedAt;
    expect(failure?.code).toBe("ENOBUFS");
    expect(failure?.message).toContain("output budget");
    expect(failure?.message).toContain("4096");
    expect(failure?.message).toContain("xxxx");
    expect(elapsed).toBeLessThan(10_000);
  });

  it("bounds output on the default budget and reports the command and output tail", () => {
    const flood = ["-e", "process.stdout.write('y'.repeat(4 * 1024 * 1024));"];

    let failure: RunCommandFailure | undefined;
    try {
      runCommand(process.execPath, flood, makeTempDir());
    } catch (error) {
      failure = failureOf(error);
    }

    expect(failure?.code).toBe("ENOBUFS");
    expect(failure?.message).toContain(process.execPath);
    expect(failure?.message).toContain("yyyy");
    expect(failure?.message.length).toBeLessThan(16_384);
  });

  it("keeps the synchronous contract for success, non-zero exit, and missing commands", () => {
    const root = makeTempDir();

    expect(runCommand(process.execPath, ["-e", "console.log('  ok  ');"], root)).toBe("ok");

    let failure: RunCommandFailure | undefined;
    try {
      runCommand(
        process.execPath,
        ["-e", "process.stdout.write('partial'); console.error('boom'); process.exit(3);"],
        root,
      );
    } catch (error) {
      failure = failureOf(error);
    }
    expect(failure?.status).toBe(3);
    expect(failure?.stdout).toBe("partial");
    expect(failure?.stderr).toContain("boom");
    expect(failure?.message).toContain("boom");

    let missing: RunCommandFailure | undefined;
    try {
      runCommand("ft-missing-command-for-run-command-bounds", [], root);
    } catch (error) {
      missing = failureOf(error);
    }
    expect(missing?.code).toBe("ENOENT");
  });
});
