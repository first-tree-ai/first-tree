// Drift guard for the retired `first-tree tree` and `first-tree context`
// namespaces.
//
// PR #848 retired most of `first-tree tree` (2026-06); the built-in Context
// Tree was later removed outright in favour of the packaged
// `@first-tree-ai/context-tree` CLI and its `context-tree-*` Skills, taking the
// rest of `first-tree tree` and the whole `first-tree context` namespace with
// it. Agents pick up CLI instructions from two places at session start:
//
//   1. The runtime briefing emitted by `buildAgentBriefing()` —
//      materialised at `<workspace>/AGENTS.md` (and `<workspace>/CLAUDE.md`
//      as a symlink to it). Advertising a retired command causes the agent
//      to burn a turn on `unknown command`.
//
//   2. The shipped First Tree skill payloads under `skills/<name>/` —
//      copied into `<workspace>/.agents/skills/` by the inline installer
//      on every session start. Bash code blocks in these markdown files are
//      commands the agent is told to run.
//
// This test fails fast on either path if any `first-tree tree <x>` or
// `first-tree context <x>` command comes back. In skill payloads only fenced
// ```bash blocks are scanned (prose describing the removal stays allowed); the
// briefing is scanned whole, since every command it names is an instruction.
//
// To reintroduce a subcommand, register it in the CLI first and then narrow
// `RETIRED_NAMESPACE_COMMAND` below.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildAgentBriefing } from "../runtime/agent-briefing.js";

const repoRoot = (() => {
  // packages/client/src/__tests__/<this file>  →  walk up to repo root.
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dir !== "/") {
    if (
      readdirSync(dir, { withFileTypes: true }).some((entry) => entry.isFile() && entry.name === "pnpm-workspace.yaml")
    ) {
      return dir;
    }
    dir = dirname(dir);
  }
  throw new Error("Could not locate repo root from drift-guard test");
})();

const SHIPPED_SKILLS = ["first-tree-welcome", "first-tree-file-bug", "first-tree-qa"];

/**
 * Any subcommand of the retired namespaces, under the production binary, a
 * channel-suffixed binary (`first-tree-staging`, `first-tree-dev`), or `ft`.
 */
const RETIRED_NAMESPACE_COMMAND =
  /(?<![A-Za-z0-9-])(?:first-tree(?:-[a-z]+)?|ft)\s+(tree|context)\s+([a-z][a-z0-9-]*)/gu;

function retiredCommandHits(text: string): Array<{ namespace: string; subcommand: string }> {
  return [...text.matchAll(RETIRED_NAMESPACE_COMMAND)].map((match) => ({
    namespace: match[1] ?? "",
    subcommand: match[2] ?? "",
  }));
}

function listMarkdownFiles(root: string): string[] {
  const out: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && (entry.name.endsWith(".md") || entry.name.endsWith(".txt"))) {
        out.push(full);
      }
    }
  }
  walk(root);
  return out;
}

type BashCodeBlock = {
  file: string;
  line: number;
  content: string;
};

function extractBashBlocks(file: string): BashCodeBlock[] {
  const text = readFileSync(file, "utf-8");
  const lines = text.split("\n");
  const blocks: BashCodeBlock[] = [];
  let inside = false;
  let startLine = 0;
  let buffer: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!inside) {
      // Match ```bash / ```sh / ```shell, optionally with extra info string.
      if (/^\s*```(?:bash|sh|shell)\b/u.test(line)) {
        inside = true;
        startLine = i + 1;
        buffer = [];
      }
    } else {
      if (/^\s*```\s*$/u.test(line)) {
        blocks.push({ file, line: startLine + 1, content: buffer.join("\n") });
        inside = false;
        buffer = [];
      } else {
        buffer.push(line);
      }
    }
  }
  return blocks;
}

function findRetiredHitsInBash(file: string): Array<{ command: string; line: number; snippet: string }> {
  const hits: Array<{ command: string; line: number; snippet: string }> = [];
  for (const block of extractBashBlocks(file)) {
    const blockLines = block.content.split("\n");
    for (let i = 0; i < blockLines.length; i += 1) {
      const ln = blockLines[i] ?? "";
      // Strip leading shell prompt + indentation.
      const stripped = ln.replace(/^\s*\$?\s*/u, "");
      for (const hit of retiredCommandHits(stripped)) {
        hits.push({ command: `${hit.namespace} ${hit.subcommand}`, line: block.line + i, snippet: stripped });
      }
    }
  }
  return hits;
}

/**
 * The built-in Context Tree Skills, retired for the packaged `context-tree-*`
 * family from `@first-tree-ai/context-tree`.
 */
const RETIRED_CONTEXT_TREE_SKILL_NAMES = [
  "first-tree-read",
  "first-tree-write",
  "first-tree-seed",
  "context-tree-review",
  "context-tree-audit",
] as const;

/**
 * Skill metadata files (composer UI prompts, agent default prompts) live
 * under `skills/<name>/agents/*.yaml` and `skills/<name>/agents/*.yml`.
 * They are NOT bash blocks but they tell composer / runtime what to
 * route an agent at. PR #848 review (baixiaohang R2) caught a stale
 * routing line in a retired skill's `agents/openai.yaml` that
 * the markdown-only scan missed — this list of retired skill names is
 * the drift-guard contract for those files.
 */
const RETIRED_SKILL_NAMES = [
  "first-tree",
  "first-tree-context",
  "first-tree-sync",
  "first-tree-github",
  "first-tree-gitlab",
  "first-tree-guide",
  "first-tree-onboarding",
  "first-tree-kickoff",
  "first-tree-github-scan",
  "first-tree-cloud",
  ...RETIRED_CONTEXT_TREE_SKILL_NAMES,
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function listAgentMetadataFiles(skillsRoot: string): string[] {
  const out: string[] = [];
  function walk(dir: string): void {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
      } else if (stat.isFile() && (name.endsWith(".yaml") || name.endsWith(".yml"))) {
        out.push(full);
      }
    }
  }
  // Only scan `agents/` subtrees — that's the composer-facing metadata
  // surface. Other YAML in the repo (CI workflows, vitest configs) isn't
  // about skill routing.
  for (const name of SHIPPED_SKILLS) {
    walk(join(skillsRoot, name, "agents"));
  }
  return out;
}

function renderBriefing(source: { contextSourceKind?: "external" | "none"; contextTreeRepository?: string | null }) {
  return buildAgentBriefing({
    identity: {
      agentId: "drift-guard",
      inboxId: "drift-guard-inbox",
      displayName: "Drift Guard",
      type: "agent",
      visibility: "organization",
      delegateMention: null,
      metadata: {},
    },
    payload: null,
    workspacePath: "/tmp/drift-guard",
    sourceRepos: [],
    ...source,
  });
}

const BRIEFING_VARIANTS = [
  ["no Context Tree", {}],
  ["an external Context Tree", { contextSourceKind: "external", contextTreeRepository: "acme/context-tree" }],
] as const;

describe("retired tree and context namespace drift guard", () => {
  it("guards against every subcommand of both retired namespaces", () => {
    // Self-test the matcher so a regex regression cannot silently pass the scans.
    for (const command of [
      "first-tree tree verify",
      "first-tree tree read --team acme",
      "first-tree-staging tree write",
      "ft tree tree",
      "first-tree context status",
      "first-tree-dev context enable",
    ]) {
      expect(retiredCommandHits(command), command).toHaveLength(1);
    }
    for (const allowed of [
      "context-tree read",
      "first-tree chat send",
      "the first-tree tree. Done",
      "First Tree tree",
    ]) {
      expect(retiredCommandHits(allowed), allowed).toEqual([]);
    }
  });

  it("no shipped skill bash block tells an agent to run a retired `tree` or `context` command", () => {
    const skillsRoot = join(repoRoot, "skills");
    const failures: Array<{ file: string; command: string; line: number; snippet: string }> = [];
    let scanned = 0;
    for (const name of SHIPPED_SKILLS) {
      const skillDir = join(skillsRoot, name);
      expect(statSync(skillDir).isDirectory(), `${name} must ship under skills/`).toBe(true);
      for (const md of listMarkdownFiles(skillDir)) {
        scanned += 1;
        for (const hit of findRetiredHitsInBash(md)) {
          failures.push({ file: relative(repoRoot, md), ...hit });
        }
      }
    }
    expect(scanned).toBeGreaterThan(0);
    if (failures.length > 0) {
      const detail = failures
        .map((f) => `  ${f.file}:${f.line}: \`first-tree ${f.command}\` — ${f.snippet}`)
        .join("\n");
      throw new Error(
        `Retired \`first-tree tree\` / \`first-tree context\` command resurfaced in shipped skill bash blocks (will fail with "unknown command"):\n${detail}\n\nContext Tree work goes through the \`context-tree-*\` Skills and their \`context-tree\` CLI.`,
      );
    }
  });

  it.each(BRIEFING_VARIANTS)("the briefing for %s names no retired command or Skill", (_label, source) => {
    const briefing = renderBriefing(source);
    expect(briefing).toContain("## CLI Overview");
    expect(retiredCommandHits(briefing)).toEqual([]);
    // `first-tree` itself is the CLI binary, so only the Skill-shaped names apply.
    for (const skill of RETIRED_CONTEXT_TREE_SKILL_NAMES) {
      const re = new RegExp(`(^|[^A-Za-z0-9-])${escapeRegExp(skill)}($|[^A-Za-z0-9-])`, "u");
      expect(briefing, `briefing must not route at retired Skill \`${skill}\``).not.toMatch(re);
    }
  });

  it("no shipped skill agent metadata YAML routes to a retired skill", () => {
    // Composer reads `skills/<name>/agents/*.yaml` to render the
    // composer UI's "Resources" pickers and to seed the default agent
    // prompt. Any reference to a retired skill name (e.g. the previous
    // `first-tree-onboarding` payload) routes users at something that
    // is no longer on disk; PR #848 review (baixiaohang R2) flagged
    // exactly this class of drift in retired skill metadata. The
    // repo-root markdown / bash drift guard above missed it because the
    // file is YAML, not markdown.
    const skillsRoot = join(repoRoot, "skills");
    const failures: Array<{ file: string; skill: string; line: number; snippet: string }> = [];
    for (const yamlPath of listAgentMetadataFiles(skillsRoot)) {
      const lines = readFileSync(yamlPath, "utf-8").split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        for (const skill of RETIRED_SKILL_NAMES) {
          // Treat hyphen as part of the token boundary so retired
          // `first-tree` does not false-positive on current
          // `first-tree-write`.
          const re = new RegExp(`(^|[^A-Za-z0-9-])${escapeRegExp(skill)}($|[^A-Za-z0-9-])`, "u");
          if (re.test(line)) {
            failures.push({ file: relative(repoRoot, yamlPath), skill, line: i + 1, snippet: line.trim() });
          }
        }
      }
    }
    if (failures.length > 0) {
      const detail = failures.map((f) => `  ${f.file}:${f.line}: \`${f.skill}\` — ${f.snippet}`).join("\n");
      throw new Error(
        `Retired skill name resurfaced in shipped agent-metadata YAML (composer will route at a skill that is not on disk):\n${detail}\n\nRewrite to use a surviving skill (\`first-tree-welcome\`, \`first-tree-file-bug\`, \`first-tree-qa\`, or a packaged \`context-tree-*\` Skill) or to the operator-handoff phrasing, or extend RETIRED_SKILL_NAMES if a skill is intentionally being un-retired.`,
      );
    }
  });
});
