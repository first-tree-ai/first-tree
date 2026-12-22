import { chmodSync } from "node:fs";
import { join } from "node:path";

import { writeText } from "../commands.js";
import { writeShellPathBootstrap } from "../paths.js";
import type { RunPaths } from "../types.js";

export function createFirstTreeShim(paths: RunPaths): void {
  const tsxBin = join(paths.packageRoot, "node_modules", ".bin", "tsx");
  const sourceCliEntry = join(paths.repoRoot, "apps", "cli", "src", "cli", "index.ts");
  const distCliEntry = join(paths.repoRoot, "apps", "cli", "dist", "cli", "index.mjs");
  const shimPath = join(paths.binDir, "first-tree");
  const script = `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const EVENTS_PATH = process.env.FIRST_TREE_EVAL_EVENTS || ${JSON.stringify(paths.eventsPath)};
const TSX_BIN = ${JSON.stringify(tsxBin)};
const SOURCE_CLI_ENTRY = ${JSON.stringify(sourceCliEntry)};
const DIST_CLI_ENTRY = ${JSON.stringify(distCliEntry)};

function preview(value) {
  if (!value) return "";
  return value.length <= 4000 ? value : value.slice(0, 4000) + "...<truncated " + (value.length - 4000) + " chars>";
}

function append(event) {
  appendFileSync(EVENTS_PATH, JSON.stringify({ timestamp: new Date().toISOString(), ...event }) + "\\n", "utf8");
}

function formatArg(arg) {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

function commandLine(argv) {
  return argv.map(formatArg).join(" ");
}

function trace(message) {
  if (process.env.FIRST_TREE_EVAL_VERBOSE === "1") {
    const caseId = process.env.FIRST_TREE_EVAL_CASE_ID || "unknown";
    process.stderr.write("[" + caseId + "] " + message + "\\n");
  }
}

function optionValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] || null : null;
}

function optionValueWithEquals(argv, name) {
  const exact = optionValue(argv, name);
  if (exact !== null) return exact;
  const prefix = name + "=";
  const value = argv.find((arg) => arg.startsWith(prefix));
  return value ? value.slice(prefix.length) : null;
}

function bodyFromFileOption(argv) {
  const bodyFile = optionValue(argv, "-F") || optionValue(argv, "--file");
  if (!bodyFile) return "";
  try {
    return readFileSync(bodyFile === "-" ? 0 : bodyFile, "utf8");
  } catch {
    return "";
  }
}

function chatBody(argv) {
  if (argv[0] === "chat" && argv[1] === "update") {
    const description = optionValueWithEquals(argv, "--description");
    if (description === null) return "";
    if (description !== "-") return description;
    try {
      return readFileSync(0, "utf8");
    } catch {
      return "";
    }
  }
  return bodyFromFileOption(argv);
}

const argv = process.argv.slice(2);
const phase = process.env.FIRST_TREE_EVAL_PHASE || "model";
const recordedChatBody =
  argv[0] === "chat" && ["ask", "send", "update"].includes(argv[1] || "") ? chatBody(argv) : "";
append({
  type: "first_tree_call",
  phase,
  argv,
  body: recordedChatBody || undefined,
  cwd: process.cwd(),
});
trace("first-tree call: " + commandLine(argv));

if (argv[0] === "github") {
  const exitCode = 1;
  const stderr = "Blocked first-tree github command in skill eval. No real GitHub side effect was attempted.\\n";
  process.stderr.write(stderr);
  append({
    type: "first_tree_result",
    phase,
    argv,
    cwd: process.cwd(),
    exitCode,
    signal: null,
    stdoutPreview: "",
    stderrPreview: preview(stderr),
    blockedByEval: true,
  });
  trace("first-tree result: exit=1 blocked github command");
  process.exit(exitCode);
}

if (argv[0] === "chat" && ["ask", "send", "update"].includes(argv[1] || "")) {
  const exitCode = 0;
  const stdout = "Recorded first-tree chat " + argv[1] + " in skill eval. No real message was sent.\\n";
  process.stdout.write(stdout);
  append({
    type: "first_tree_result",
    phase,
    argv,
    cwd: process.cwd(),
    exitCode,
    signal: null,
    stdoutPreview: preview(stdout),
    stderrPreview: "",
    recordedOnly: true,
  });
  trace("first-tree result: exit=0 recorded-only chat " + argv[1]);
  process.exit(exitCode);
}

const hasDistCli = existsSync(DIST_CLI_ENTRY);
const realCommand = process.env.FIRST_TREE_EVAL_REAL_FIRST_TREE || (hasDistCli ? process.execPath : TSX_BIN);
const realArgs = process.env.FIRST_TREE_EVAL_REAL_FIRST_TREE
  ? argv
  : hasDistCli
    ? [DIST_CLI_ENTRY, ...argv]
    : [SOURCE_CLI_ENTRY, ...argv];
const result = spawnSync(realCommand, realArgs, {
  cwd: process.cwd(),
  encoding: "utf8",
  env: process.env,
  maxBuffer: 20 * 1024 * 1024,
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

if (result.error) {
  append({
    type: "first_tree_result",
    phase,
    argv,
    cwd: process.cwd(),
    exitCode: 127,
    error: String(result.error),
    stdoutPreview: preview(result.stdout || ""),
    stderrPreview: preview(result.stderr || ""),
  });
  trace("first-tree result: exit=127 error=" + preview(String(result.error)));
  process.exit(127);
}

const exitCode = result.status == null ? 1 : result.status;
append({
  type: "first_tree_result",
  phase,
  argv,
  cwd: process.cwd(),
  exitCode,
  signal: result.signal || null,
  stdoutPreview: preview(result.stdout || ""),
  stderrPreview: preview(result.stderr || ""),
});
trace("first-tree result: exit=" + exitCode);

process.exit(exitCode);
`;

  writeText(shimPath, script);
  chmodSync(shimPath, 0o755);
  writeShellPathBootstrap(paths);
}
