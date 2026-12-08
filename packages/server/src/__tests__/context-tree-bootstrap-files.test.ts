import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONTEXT_TREE_ROOT_NODE_PATH,
  CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT,
  CONTEXT_TREE_VALIDATE_WORKFLOW_PATH,
  contextTreeRootNode,
} from "../services/context-tree/bootstrap-files.js";

const execFileAsync = promisify(execFile);

/** Resolve the CLI entry of the pinned @first-tree-ai/context-tree package. */
async function contextTreeCli(): Promise<string> {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve("@first-tree-ai/context-tree/package.json");
  const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const bin =
    typeof manifest === "object" && manifest !== null && "bin" in manifest ? Reflect.get(manifest, "bin") : null;
  const entry =
    typeof bin === "string" ? bin : typeof bin === "object" && bin ? Reflect.get(bin, "context-tree") : null;
  if (typeof entry !== "string") throw new Error("@first-tree-ai/context-tree declares no context-tree bin");
  return join(dirname(manifestPath), entry);
}

async function writeBootstrapTree(teamName: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "context-tree-bootstrap-"));
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  await writeFile(join(root, CONTEXT_TREE_ROOT_NODE_PATH), contextTreeRootNode(teamName));
  await mkdir(join(root, dirname(CONTEXT_TREE_VALIDATE_WORKFLOW_PATH)), { recursive: true });
  await writeFile(join(root, CONTEXT_TREE_VALIDATE_WORKFLOW_PATH), CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT);
  return root;
}

describe("one-click Context Tree bootstrap files", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("writes a root node in the context-tree format without owners", () => {
    const node = contextTreeRootNode("Acme Labs");
    expect(node.startsWith('---\nschemaVersion: 1\ntitle: "Acme Labs Context Tree"\n')).toBe(true);
    expect(node).not.toContain("owners:");
    expect(node.split("\n---\n")[1]?.trim()).not.toBe("");
  });

  it("runs the package's verify command on the same triggers", () => {
    expect(CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT).toContain(
      "run: npx -y @first-tree-ai/context-tree verify --tree-path .",
    );
    expect(CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT).toContain("on:\n  pull_request:\n  push:\n    branches: [main]");
    expect(CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT).not.toContain("first-tree tree");
  });

  it.each([
    ["a plain team name", "Acme Labs"],
    ["a team name that needs YAML escaping", 'Acme "Labs": #1 \\ team\nsecond line'],
  ])("passes the bundled context-tree verify for %s", async (_label, teamName) => {
    const root = await writeBootstrapTree(teamName);
    roots.push(root);
    const { stdout } = await execFileAsync(process.execPath, [
      await contextTreeCli(),
      "verify",
      "--tree-path",
      root,
      "--json",
    ]);
    const result: unknown = JSON.parse(stdout);
    expect(result).toMatchObject({ ok: true });
  });
});
