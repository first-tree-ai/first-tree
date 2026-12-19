import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  AGENT_BRIEFING_GENERATED_MARKER,
  type AgentRuntimeConfigPayload,
  type PromptSection,
} from "@first-tree/shared";
import type * as ejs from "ejs";
import type { PredeclaredSourceRepo } from "./bootstrap.js";
import { getCliBinding } from "./cli-binding.js";
import type { ContextSourceKind } from "./context-source.js";
import type { AgentIdentity } from "./handler.js";

// EJS is published as CommonJS at runtime even though its types expose named
// exports, so native ESM cannot import `render` directly. Load lazily so
// `provider-support/index` can re-export preparation without forcing EJS (and
// so capability tests that mock `createRequire` can still import binaries).
let ejsRuntime: typeof ejs | null = null;

function getEjsRuntime(): typeof ejs {
  if (!ejsRuntime) {
    ejsRuntime = createRequire(import.meta.url)("ejs") as typeof ejs;
  }
  return ejsRuntime;
}
const AGENT_BRIEFING_TEMPLATE_FILENAME = "agent-briefing.ejs";
const TEMPLATE_CANDIDATE_URLS = [
  // Source execution and root-level client/CLI chunks keep templates beside
  // this module.
  new URL(`./templates/${AGENT_BRIEFING_TEMPLATE_FILENAME}`, import.meta.url),
  // The shipped CLI entry lives in dist/cli/ (portable: app/cli/) while its
  // copied runtime assets remain at the dist/app root.
  new URL(`../templates/${AGENT_BRIEFING_TEMPLATE_FILENAME}`, import.meta.url),
] as const;
type CachedTemplate = {
  filename: string;
  source: string;
};

type NamedPromptRow = Readonly<{
  name: string;
  body: string;
}>;

type PromptBodyRow = Readonly<{
  body: string;
}>;

type SourceRepositoryRow = Readonly<{
  absolutePath: string;
  url: string;
  ref: string | null;
  branch: string | null;
}>;

type ContextTreeRenderModel = Readonly<{
  /** `external`: connected through the `context-tree` CLI; `none`: no tree. */
  source: "none" | "external";
  /** GitHub OWNER/REPO when connected; null otherwise. */
  repository: string | null;
  /**
   * Branch the Team binding pins, when it pins one. Rendered so a ref-only
   * change alters the briefing, which admission compares byte-for-byte.
   */
  ref: string | null;
}>;

export type TeamSkillBriefingRow = Readonly<{
  name: string;
  description: string;
}>;

type AgentBriefingRenderModel = Readonly<{
  bin: string;
  generatedMarker: string;
  identityName: string;
  identityKind: string;
  agentId: string;
  teamPromptRows: ReadonlyArray<NamedPromptRow>;
  agentPromptRows: ReadonlyArray<PromptBodyRow>;
  agentPromptOverrideRows: ReadonlyArray<NamedPromptRow>;
  legacyPrompt: string | null;
  workspacePath: string;
  sourceRepositoryRows: ReadonlyArray<SourceRepositoryRow>;
  exampleSourcePath: string;
  readWorktreePath: string;
  taskWorktreePath: string;
  contextTree: ContextTreeRenderModel;
  resourceSkillRows: ReadonlyArray<TeamSkillBriefingRow>;
}>;

let templateCache: CachedTemplate | null = null;

/** Wrap a runtime value in canonical POSIX-safe single quotes. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export type BuildAgentBriefingOptions = {
  identity: AgentIdentity;
  payload: AgentRuntimeConfigPayload | null;
  workspacePath: string;
  sourceRepos: ReadonlyArray<PredeclaredSourceRepo>;
  /** Successful current-provider rows from the same reconcile result. */
  teamSkills?: ReadonlyArray<TeamSkillBriefingRow>;
  contextSourceKind?: ContextSourceKind;
  /** GitHub OWNER/REPO the workspace is connected to through the `context-tree` CLI. */
  contextTreeRepository?: string | null;
  /** Branch the Team binding pins; null when config or the default branch decides. */
  contextTreeRef?: string | null;
};

/** Build the unified agent-level briefing materialized as `AGENTS.md`. */
export function buildAgentBriefing(opts: BuildAgentBriefingOptions): string {
  return renderAgentBriefingTemplate(buildAgentBriefingRenderModel(opts));
}

function buildAgentBriefingRenderModel(opts: BuildAgentBriefingOptions): AgentBriefingRenderModel {
  const { binName: bin } = getCliBinding();
  const promptSections = opts.payload?.prompt.sections ?? [];
  const teamPromptRows = buildNamedPromptRows(
    promptSections.filter((section) => section.scope === "team"),
    "Team prompt",
  );
  const agentPromptRows = promptSections
    .filter((section) => section.scope === "agent" && section.editable === true && section.body.trim().length > 0)
    .map((section) => ({ body: section.body.trim() }));
  const agentPromptOverrideRows = buildNamedPromptRows(
    promptSections.filter((section) => section.scope === "agent" && section.editable !== true),
    "Agent prompt override",
  );
  const hasStructuredPrompt =
    teamPromptRows.length > 0 || agentPromptRows.length > 0 || agentPromptOverrideRows.length > 0;
  const legacyPrompt = hasStructuredPrompt ? null : opts.payload?.prompt.append?.trim() || null;

  const sourceRepositoryRows = opts.sourceRepos.map((repo) => ({
    absolutePath: repo.absolutePath,
    url: repo.url,
    ref: repo.ref ?? null,
    branch: repo.branch ?? null,
  }));
  const quotedWorkspacePath = shellQuote(opts.workspacePath);
  const exampleSourcePath = sourceRepositoryRows[0]
    ? shellQuote(sourceRepositoryRows[0].absolutePath)
    : `${quotedWorkspacePath}/source-repos/<source-repo>`;

  return {
    bin,
    generatedMarker: AGENT_BRIEFING_GENERATED_MARKER,
    identityName: opts.identity.displayName ?? opts.identity.agentId,
    identityKind: opts.identity.visibility === "private" ? "a personal assistant agent" : "an autonomous agent",
    agentId: opts.identity.agentId,
    teamPromptRows,
    agentPromptRows,
    agentPromptOverrideRows,
    legacyPrompt,
    workspacePath: opts.workspacePath,
    sourceRepositoryRows,
    exampleSourcePath,
    readWorktreePath: shellQuote(`${opts.workspacePath}/worktrees/<name>-read`),
    taskWorktreePath: shellQuote(`${opts.workspacePath}/worktrees/<task-name>`),
    contextTree: buildContextTreeRenderModel(
      opts.contextSourceKind,
      opts.contextTreeRepository ?? null,
      opts.contextTreeRef ?? null,
    ),
    resourceSkillRows: (opts.teamSkills ?? []).map((skill) => ({
      name: skill.name,
      description: skill.description,
    })),
  };
}

function buildNamedPromptRows(promptSections: ReadonlyArray<PromptSection>, fallbackName: string): NamedPromptRow[] {
  return promptSections
    .filter((section) => section.body.trim().length > 0)
    .map((section) => ({
      name: section.name.trim() || fallbackName,
      body: section.body.trim(),
    }));
}

function buildContextTreeRenderModel(
  sourceKind: ContextSourceKind | undefined,
  repository: string | null,
  ref: string | null,
): ContextTreeRenderModel {
  if (sourceKind === "external" && repository !== null) return { source: "external", repository, ref };
  return { source: "none", repository: null, ref: null };
}

function renderAgentBriefingTemplate(model: AgentBriefingRenderModel): string {
  const template = readAgentBriefingTemplate();
  return getEjsRuntime().render(template.source, model, { filename: template.filename });
}

function readAgentBriefingTemplate(): CachedTemplate {
  if (templateCache) return templateCache;
  const filename = resolveAgentBriefingTemplatePath();
  templateCache = {
    filename,
    source: readFileSync(filename, "utf8"),
  };
  return templateCache;
}

export function resolveAgentBriefingTemplatePath(): string {
  for (const url of TEMPLATE_CANDIDATE_URLS) {
    const filename = fileURLToPath(url);
    if (existsSync(filename)) return filename;
  }
  throw new Error(
    `Agent briefing EJS template is missing. Expected ${AGENT_BRIEFING_TEMPLATE_FILENAME} in the client runtime templates assets.`,
  );
}

/** Names of the First Tree skills listed by both routing tables. */
export const FIRST_TREE_FAMILY_SKILL_NAMES = ["first-tree-welcome", "first-tree-file-bug", "first-tree-qa"] as const;
