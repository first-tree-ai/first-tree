import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { readEvents } from "../events.js";
import { createRunPaths } from "../paths.js";
import { createFirstTreeShim } from "../shims/first-tree.js";

describe("first-tree eval shim", () => {
  it("records the exact chat body supplied through the safe file transport", () => {
    const repoRoot = mkdtempSync(join(tmpdir(), "skill-evals-first-tree-shim-chat-body-"));
    try {
      const packageRoot = join(repoRoot, "packages", "skill-evals");
      mkdirSync(packageRoot, { recursive: true });
      const paths = createRunPaths({
        caseId: "first-tree-shim-chat-body",
        packageRoot,
        startedAt: "2026-08-04T00:00:00.000Z",
      });
      const bodyPath = join(paths.workspacePath, "question.md");
      writeFileSync(bodyPath, "I read `src/auth/session.ts`.\n\nChoose one task.\n", "utf8");
      createFirstTreeShim(paths);

      const result = spawnSync(join(paths.binDir, "first-tree"), ["chat", "ask", "baixiaohang", "-F", bodyPath], {
        cwd: paths.workspacePath,
        encoding: "utf8",
        env: {
          ...process.env,
          FIRST_TREE_EVAL_EVENTS: paths.eventsPath,
          FIRST_TREE_EVAL_PHASE: "model",
        },
      });

      expect(result.status).toBe(0);
      expect(readEvents(paths.eventsPath)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            argv: ["chat", "ask", "baixiaohang", "-F", bodyPath],
            body: "I read `src/auth/session.ts`.\n\nChoose one task.\n",
            type: "first_tree_call",
          }),
        ]),
      );

      const currentState = "Current state remains visible while work continues.";
      const updateArgv = ["chat", "update", "--description", "-"];
      const update = spawnSync(join(paths.binDir, "first-tree"), updateArgv, {
        cwd: paths.workspacePath,
        encoding: "utf8",
        env: {
          ...process.env,
          FIRST_TREE_EVAL_EVENTS: paths.eventsPath,
          FIRST_TREE_EVAL_PHASE: "model",
        },
        input: currentState,
      });

      expect(update.status).toBe(0);
      expect(readEvents(paths.eventsPath)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            argv: updateArgv,
            body: currentState,
            type: "first_tree_call",
          }),
        ]),
      );
    } finally {
      rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("uses the built CLI entry when a command is not handled by the shim", () => {
    const repoRoot = mkdtempSync(join(tmpdir(), "skill-evals-first-tree-shim-test-"));
    try {
      const packageRoot = join(repoRoot, "packages", "skill-evals");
      const distCliDir = join(repoRoot, "apps", "cli", "dist", "cli");
      const tsxBinDir = join(packageRoot, "node_modules", ".bin");
      mkdirSync(distCliDir, { recursive: true });
      mkdirSync(tsxBinDir, { recursive: true });
      writeFileSync(
        join(distCliDir, "index.mjs"),
        "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n');\n",
        "utf8",
      );
      const tsxBin = join(tsxBinDir, "tsx");
      writeFileSync(tsxBin, "#!/bin/sh\nexit 88\n", "utf8");
      chmodSync(tsxBin, 0o755);

      const paths = createRunPaths({
        caseId: "first-tree-shim-dist-test",
        packageRoot,
        startedAt: "2026-06-30T00:00:00.000Z",
      });
      createFirstTreeShim(paths);

      const result = spawnSync(join(paths.binDir, "first-tree"), ["version"], {
        cwd: paths.workspacePath,
        encoding: "utf8",
        env: {
          ...process.env,
          FIRST_TREE_EVAL_EVENTS: paths.eventsPath,
          FIRST_TREE_EVAL_PHASE: "model",
        },
      });

      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe(JSON.stringify(["version"]));
      expect(readEvents(paths.eventsPath)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            argv: ["version"],
            exitCode: 0,
            type: "first_tree_result",
          }),
        ]),
      );
    } finally {
      rmSync(repoRoot, { force: true, recursive: true });
    }
  });
});
