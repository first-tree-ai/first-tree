import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export type RootKind = "git-repo" | "folder";

export type GitHubRemote = {
  host: string;
  owner: string;
  repo: string;
};

export type WorkspaceRepoCandidate = {
  kind: "nested-git-repo";
  name: string;
  relativePath: string;
  root: string;
};

const IGNORED_WORKSPACE_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "dist",
  "build",
  "node_modules",
  ".next",
  ".turbo",
]);

export function ensureTrailingNewline(text: string): string {
  if (text !== "" && !text.endsWith("\n")) {
    return `${text}\n`;
  }

  return text;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function readJson(path: string): unknown | undefined {
  try {
    if (!statSync(path).isFile()) {
      return undefined;
    }
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function parseGitHubRemoteUrl(remoteUrl: string): GitHubRemote | null {
  const trimmed = remoteUrl.trim();

  if (trimmed.length === 0) {
    return null;
  }

  const patterns = [
    /^(?:https?:\/\/)(?<host>[^/]+)\/(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/u,
    /^(?:ssh:\/\/)?git@(?<host>[^/:]+)[:/](?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?$/u,
  ];

  for (const pattern of patterns) {
    const match = trimmed.match(pattern);

    if (!match?.groups) {
      continue;
    }

    return {
      host: match.groups.host,
      owner: match.groups.owner,
      repo: match.groups.repo,
    };
  }

  return null;
}

export function normalizeRemoteForMatch(remoteUrl: string): string {
  const parsed = parseGitHubRemoteUrl(remoteUrl);

  if (parsed !== null) {
    return [parsed.host.toLowerCase(), parsed.owner.toLowerCase(), parsed.repo.toLowerCase()].join("/");
  }

  return remoteUrl.trim().replace(/\.git$/u, "");
}

export function slugifyToken(text: string): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized === "" ? "workspace" : normalized;
}

/** Bytes of the child's stdout or stderr `runCommand` collects before killing it. */
const RUN_COMMAND_OUTPUT_BUDGET_BYTES = 1024 * 1024;
/** Wall-clock budget for one child command. */
const RUN_COMMAND_TIMEOUT_MS = 60_000;
/** Grace period between SIGTERM and SIGKILL when a child overruns a budget. */
const RUN_COMMAND_KILL_GRACE_MS = 2_000;
/** Bytes of the collected output tail quoted in a timeout / over-budget error. */
const RUN_COMMAND_DIAGNOSTIC_TAIL_BYTES = 2_000;
/** Cap on the supervisor's reply so a broken supervisor cannot flood the CLI. */
const RUN_COMMAND_SUPERVISOR_REPLY_BYTES = 8 * 1024 * 1024;

export type RunCommandOptions = {
  timeoutMs?: number;
  maxOutputBytes?: number;
};

/** Git repository-location variables a child command must not inherit from this process. */
const GIT_ENV_KEYS_TO_STRIP = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_WORK_TREE",
] as const;

/**
 * Runs in a supervisor process (see `runCommand`): spawns the real command in
 * its own process group, enforces the wall-clock and output budgets, and writes
 * one JSON result line to fd 1. The whole group is signalled, so an ssh or
 * credential-helper grandchild dies with git instead of holding the pipes open.
 *
 * The script takes no interpolated values; everything arrives through argv.
 */
const RUN_COMMAND_SUPERVISOR_SOURCE = `
const { spawn } = require("node:child_process");
const spec = JSON.parse(process.argv[1]);
const env = { ...process.env };
for (const key of spec.stripEnvKeys) delete env[key];
Object.assign(env, spec.envOverrides, { GIT_TERMINAL_PROMPT: "0" });
const stdoutChunks = [];
const stderrChunks = [];
let collected = 0;
let outcome = null;
let overrun = null;
let pipesClosed = false;
let timer = null;
let killTimer = null;
let hardTimer = null;
let child = null;

function killGroup(signal) {
  if (child === null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {
    // The group is already gone; fall through to the direct kill.
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited.
  }
}

function finish(result) {
  if (outcome !== null) return;
  outcome = result;
  if (timer !== null) clearTimeout(timer);
  if (killTimer !== null) clearTimeout(killTimer);
  if (hardTimer !== null) clearTimeout(hardTimer);
  // An overrun, or a settle that came from "exit" with the pipes still held by
  // a grandchild, must not leave that group running (it can hold a git lock).
  if (overrun !== null || !pipesClosed) killGroup("SIGKILL");
  if (child !== null) {
    child.stdout.destroy();
    child.stderr.destroy();
  }
  const stdout = Buffer.concat(stdoutChunks).toString("utf-8");
  const stderr = Buffer.concat(stderrChunks).toString("utf-8");
  process.stdout.write(JSON.stringify({ ...result, stdout, stderr }) + "\\n", () => process.exit(0));
}

function collect(stream, chunks) {
  stream.on("data", (chunk) => {
    if (outcome !== null) return;
    chunks.push(chunk);
    collected += chunk.length;
    if (collected > spec.maxOutputBytes) {
      overrun = { kind: "over-budget" };
      finish(overrun);
    }
  });
}

child = spawn(spec.command, spec.args, {
  cwd: spec.cwd,
  env,
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
collect(child.stdout, stdoutChunks);
collect(child.stderr, stderrChunks);
child.on("error", (error) => finish({ kind: "spawn-error", message: error.message, code: error.code }));
// "close" means the pipes are drained, so the normal result waits for it; "exit"
// only records the status and starts a short flush window in case a grandchild
// still holds the pipes.
child.on("exit", (code, signal) => {
  setTimeout(() => finish(overrun ?? { kind: "exit", status: code, signal }), 250);
});
child.on("close", (code, signal) => {
  pipesClosed = true;
  finish(overrun ?? { kind: "exit", status: code, signal });
});

// The command has its own process group, so a terminal interrupt reaches the
// supervisor first: pass it on, escalate if the command ignores it, and never
// leave the group running when the supervisor dies unsettled.
function escalate() {
  if (killTimer === null) {
    killTimer = setTimeout(() => killGroup("SIGKILL"), spec.killGraceMs);
  }
}
function forward(signal) {
  killGroup(signal);
  escalate();
}
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));
process.on("exit", () => {
  if (outcome === null) killGroup("SIGKILL");
});

timer = setTimeout(() => {
  overrun = { kind: "timed-out" };
  killGroup("SIGTERM");
  escalate();
}, spec.timeoutMs);

// Backstop: if neither "close" nor "exit" settles (for example a grandchild
// outside the process group holds the pipes), the supervisor answers anyway.
hardTimer = setTimeout(() => finish(overrun ?? { kind: "timed-out" }), spec.timeoutMs + spec.killGraceMs + 1000);
`;

type RunCommandResult = {
  kind: "exit" | "timed-out" | "over-budget" | "spawn-error";
  status?: number | null;
  signal?: string | null;
  message?: string;
  code?: string;
  stdout: string;
  stderr: string;
};

function describeCommand(command: string, args: readonly string[]): string {
  return [command, ...args].join(" ");
}

/** Last bytes of collected output, prefixed by a newline, for an error message. */
function outputTail(stdout: string, stderr: string): string {
  const combined = `${stdout}${stdout.length > 0 && stderr.length > 0 ? "\n" : ""}${stderr}`;
  const tail = combined.slice(-RUN_COMMAND_DIAGNOSTIC_TAIL_BYTES).trim();
  return tail.length > 0 ? `\n${tail}` : "";
}

/** Error shaped like the `execFileSync` failure callers already read (`stderr`, `status`, `signal`). */
function runCommandFailure(
  properties: { message: string; code?: string; status?: number | null; signal?: string | null },
  stdout: string,
  stderr: string,
): Error {
  return Object.assign(new Error(properties.message), {
    ...properties,
    stdout,
    stderr,
  });
}

/** The supervisor process itself failed (not the command): stay bounded and name the real command. */
function supervisorFailure(error: unknown, described: string): Error {
  const detail = isRecord(error) ? error : {};
  const stdout = typeof detail.stdout === "string" ? detail.stdout : "";
  const stderr = typeof detail.stderr === "string" ? detail.stderr : "";
  const code = typeof detail.code === "string" ? detail.code : undefined;
  const reason =
    code ??
    (typeof detail.status === "number" ? `exit ${detail.status}` : undefined) ??
    (typeof detail.message === "string" ? detail.message.slice(0, 300) : "unknown error");
  return runCommandFailure(
    { message: `Command supervisor failed (${reason}): ${described}${outputTail("", stderr)}`, code },
    stdout,
    stderr,
  );
}

function parseSupervisorReply(reply: string): RunCommandResult {
  const line = reply.trim().split("\n").at(-1) ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`Command supervisor returned an unreadable result: ${line.slice(0, 200)}`);
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.kind !== "string" ||
    typeof parsed.stdout !== "string" ||
    typeof parsed.stderr !== "string"
  ) {
    throw new Error(`Command supervisor returned an incomplete result: ${line.slice(0, 200)}`);
  }
  // The supervisor writes this line itself and the checks above are the validation.
  return parsed as RunCommandResult;
}

/**
 * Runs a command and returns its trimmed stdout, or throws an `execFileSync`-shaped
 * error. A child that ignores SIGTERM, or that floods its pipes, is killed and
 * reported instead of hanging the CLI: budgets are enforced in a supervisor
 * process because `execFileSync`/`spawnSync` send SIGTERM once and then wait
 * for the child to exit on its own.
 */
export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  envOverrides: Readonly<Record<string, string>> = {},
  options: RunCommandOptions = {},
): string {
  const timeoutMs = options.timeoutMs ?? RUN_COMMAND_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? RUN_COMMAND_OUTPUT_BUDGET_BYTES;
  const described = describeCommand(command, args);
  const spec = {
    command,
    args,
    cwd,
    envOverrides,
    stripEnvKeys: GIT_ENV_KEYS_TO_STRIP,
    timeoutMs,
    maxOutputBytes,
    killGraceMs: RUN_COMMAND_KILL_GRACE_MS,
  };

  let supervisor: string;
  try {
    supervisor = execFileSync(process.execPath, ["-e", RUN_COMMAND_SUPERVISOR_SOURCE, "--", JSON.stringify(spec)], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      // If the supervisor itself is broken, the CLI still stays bounded. JSON escaping
      // can expand output up to 6x, so the cap follows the output budget.
      timeout: timeoutMs + RUN_COMMAND_KILL_GRACE_MS + 5_000,
      killSignal: "SIGKILL",
      maxBuffer: Math.max(RUN_COMMAND_SUPERVISOR_REPLY_BYTES, maxOutputBytes * 8),
    });
  } catch (error) {
    throw supervisorFailure(error, described);
  }

  let result: RunCommandResult;
  try {
    result = parseSupervisorReply(supervisor);
  } catch (error) {
    throw supervisorFailure(error, described);
  }
  const tail = outputTail(result.stdout, result.stderr);

  if (result.kind === "exit" && result.status === 0) {
    return result.stdout.trim();
  }

  if (result.kind === "spawn-error") {
    const failure = runCommandFailure(
      { message: `spawnSync ${command} ${result.code ?? "UNKNOWN"}`, code: result.code },
      result.stdout,
      result.stderr,
    );
    throw failure;
  }

  if (result.kind === "exit") {
    const failure = runCommandFailure(
      { message: `Command failed: ${described}\n${result.stderr}`, status: result.status, signal: result.signal },
      result.stdout,
      result.stderr,
    );
    throw failure;
  }

  const reason =
    result.kind === "timed-out"
      ? `timed out after ${timeoutMs}ms`
      : `exceeded its output budget of ${maxOutputBytes} bytes`;
  throw runCommandFailure(
    {
      message: `Command ${reason}: ${described}${tail}`,
      code: result.kind === "timed-out" ? "ETIMEDOUT" : "ENOBUFS",
    },
    result.stdout,
    result.stderr,
  );
}

export function isGitRepoRoot(root: string): boolean {
  try {
    const stat = statSync(join(root, ".git"));
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

export function findGitRoot(startDir: string): string | undefined {
  let current = resolve(startDir);

  while (true) {
    if (isGitRepoRoot(current)) {
      return current;
    }

    const parent = dirname(current);

    if (parent === current) {
      return undefined;
    }

    current = parent;
  }
}

export function resolveRepoRoot(startDir: string): string {
  return findGitRoot(startDir) ?? resolve(startDir);
}

export function repoNameForRoot(root: string): string {
  return root.split("/").filter(Boolean).at(-1) ?? "repo";
}

export function readGitRemoteUrl(root: string, remote = "origin"): string | undefined {
  try {
    return runCommand("git", ["remote", "get-url", remote], root);
  } catch {
    return undefined;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function discoverNestedRepos(
  workspaceRoot: string,
  currentDir: string,
  results: Map<string, WorkspaceRepoCandidate>,
): void {
  let entries: string[] = [];

  try {
    entries = readdirSync(currentDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (IGNORED_WORKSPACE_DIRS.has(entry)) {
      continue;
    }

    const child = join(currentDir, entry);

    if (!isDirectory(child)) {
      continue;
    }

    if (isGitRepoRoot(child) && resolve(child) !== resolve(workspaceRoot)) {
      const relativePath = relative(workspaceRoot, child);

      if (!results.has(relativePath)) {
        results.set(relativePath, {
          kind: "nested-git-repo",
          name: repoNameForRoot(child),
          relativePath,
          root: resolve(child),
        });
      }
      continue;
    }

    discoverNestedRepos(workspaceRoot, child, results);
  }
}

export function discoverWorkspaceRepos(root: string): WorkspaceRepoCandidate[] {
  const results = new Map<string, WorkspaceRepoCandidate>();

  if (existsSync(root)) {
    discoverNestedRepos(resolve(root), resolve(root), results);
  }

  return [...results.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}
