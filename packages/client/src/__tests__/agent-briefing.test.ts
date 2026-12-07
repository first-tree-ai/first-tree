import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type BuildAgentBriefingOptions,
  buildAgentBriefing,
  FIRST_TREE_FAMILY_SKILL_NAMES,
  resolveAgentBriefingTemplatePath,
} from "../runtime/agent-briefing.js";
import type { PredeclaredSourceRepo } from "../runtime/bootstrap.js";
import { setCliBinding } from "../runtime/cli-binding.js";
import type { AgentIdentity } from "../runtime/handler.js";

beforeAll(() => {
  setCliBinding({ binName: "first-tree", packageName: "first-tree" });
});

const AGENT_HOME = "/var/lib/agent-hub/workspaces/test-agent";

function makeIdentity(overrides?: Partial<AgentIdentity>): AgentIdentity {
  return {
    agentId: "test-agent",
    inboxId: "inbox-test-agent",
    displayName: "Test Agent",
    type: "agent",
    visibility: "organization",
    delegateMention: null,
    metadata: {},
    ...overrides,
  };
}

function makeOpts(overrides?: Partial<BuildAgentBriefingOptions>): BuildAgentBriefingOptions {
  return {
    identity: makeIdentity(),
    payload: null,
    workspacePath: AGENT_HOME,
    sourceRepos: [],
    ...overrides,
  };
}

/** A workspace whose Context Tree is served by the packaged context-tree CLI. */
const EXTERNAL = { contextSourceKind: "external", contextTreeRepository: "acme/context" } as const;

/** Both Context Tree states a briefing can render. */
const TREE_STATES = [
  ["no Context Tree", {}],
  ["an external Context Tree", EXTERNAL],
] as const;

function topLevelSection(briefing: string, heading: string): string {
  const marker = `\n${heading}\n`;
  const start = briefing.indexOf(marker);
  expect(start, `missing section ${heading}`).toBeGreaterThanOrEqual(0);
  const contentStart = start + 1;
  const searchStart = contentStart + heading.length + 1;
  const knownHeadings = [
    "# Identity",
    "# Team Prompt (team-shared — read-only for agents)",
    "# Agent Prompt (this agent only — editable)",
    "# Agent Prompt Overrides (this agent only — managed via resource bindings)",
    "# Agent Prompt (legacy merged — may include team-shared content)",
    "# Working in First Tree (First Tree Managed)",
    "# Context Tree (First Tree Managed)",
    "# Skills (First Tree Managed)",
  ];
  const nextStarts = knownHeadings
    .map((candidate) => briefing.indexOf(`\n${candidate}\n`, searchStart))
    .filter((candidateStart) => candidateStart >= 0);
  if (nextStarts.length === 0) return briefing.slice(contentStart);
  return briefing.slice(contentStart, Math.min(...nextStarts));
}

function lineCount(text: string): number {
  return text.split(/\r?\n/u).length;
}

describe("buildAgentBriefing — generated skeleton", () => {
  it("renders through the checked-in EJS template and ends with a newline", () => {
    const templatePath = resolveAgentBriefingTemplatePath();

    expect(templatePath).toBe(
      resolve(dirname(fileURLToPath(import.meta.url)), "..", "runtime", "templates", "agent-briefing.ejs"),
    );

    const briefing = buildAgentBriefing(makeOpts());
    expect(briefing).toContain("# Identity\n\nYou are Test Agent, an autonomous agent.");
    expect(briefing.endsWith("\n")).toBe(true);
    expect(briefing.endsWith("\n\n")).toBe(false);
  });

  it("keeps managed prose in EJS, not in the runtime renderer", () => {
    const templatePath = resolveAgentBriefingTemplatePath();
    const templateSource = readFileSync(templatePath, "utf8");
    const runtimeSource = readFileSync(resolve(dirname(templatePath), "..", "agent-briefing.ts"), "utf8");

    for (const marker of [
      "You are running inside **First Tree**",
      "A question never rides inside plain `chat send`",
      "## GitLab Working Posture",
      "# Skills (First Tree Managed)",
      "# Context Tree (First Tree Managed)",
    ]) {
      expect(templateSource).toContain(marker);
      expect(runtimeSource).not.toContain(marker);
    }
    // The canonical policy and write-routing assets are gone with the built-in
    // Context Tree; the packaged `context-tree-*` Skills own that guidance.
    expect(templateSource).not.toContain("contextTreePolicy");
    expect(templateSource).not.toContain("contextTreeWriteRouting");
    expect(runtimeSource).not.toContain("context-tree-policy.md");
    expect(runtimeSource).not.toContain("context-tree-write-routing.md");

    expect(runtimeSource).not.toContain("requiredReadingBlock");
    expect(runtimeSource).not.toContain("function generatedBannerSection(");
    expect(runtimeSource).not.toContain("function workingInFirstTreeSection(");
    expect(runtimeSource).not.toContain("function contextTreeSection(");
    expect(runtimeSource.match(/getCliBinding\(\)/gu)).toHaveLength(1);
  });

  it("keeps top-level section order stable and excludes per-chat Current Chat Context", () => {
    const briefing = buildAgentBriefing(makeOpts(EXTERNAL));
    const expectedOrder = [
      "# Identity",
      "# Working in First Tree (First Tree Managed)",
      "# Context Tree (First Tree Managed)",
      "# Skills (First Tree Managed)",
    ];

    let last = -1;
    for (const heading of expectedOrder) {
      const idx = briefing.indexOf(`\n${heading}\n`, Math.max(last, 0));
      expect(idx, `${heading} missing or out of order`).toBeGreaterThan(last);
      last = idx;
    }

    expect(briefing).not.toContain("## Current Chat Context");
    expect(briefing).not.toContain("Chat ID:");
    expect(briefing).not.toContain("Participants:");
  });

  it("opens with generated provenance and prompt edit boundaries", () => {
    const briefing = buildAgentBriefing(makeOpts());
    expect(briefing.startsWith("<!--")).toBe(true);
    expect(briefing).toContain("first-tree:generated");
    expect(briefing).toContain("NEVER copy this file");
    expect(briefing).toContain("first-tree agent config prompt show <agent> --raw");
    expect(briefing).toContain("first-tree agent config prompt set <agent> -f <file>");
    expect(briefing).toContain("Every other section is First Tree Managed");
  });

  it("keeps First Tree Managed sections within a compact briefing budget", () => {
    const sourceRepos: PredeclaredSourceRepo[] = [
      { absolutePath: `${AGENT_HOME}/source-repos/first-tree`, url: "https://github.com/example/first-tree" },
    ];
    const promptLines = Array.from({ length: 90 }, (_, index) => `Prompt line ${index + 1}`).join("\n");
    const payload = {
      kind: "claude-code" as const,
      model: "",
      prompt: { append: promptLines },
      mcpServers: [],
      env: [],
      gitRepos: [],
      resourceSkills: [],
      reasoningEffort: "" as const,
    };
    const briefing = buildAgentBriefing(
      makeOpts({
        payload,
        sourceRepos,
        ...EXTERNAL,
      }),
    );

    // Raised from 220 when "Chat Topic & Description" became the single
    // normative Summary authoring contract (shape, exclusions, update timing)
    // instead of a one-line "background + plan + progress" definition, and
    // again from 236 when the always-present generic Capability Degradation
    // baseline joined the section, and again from 246 when the CLI surface was
    // regrouped — `## CLI Overview` first, then Agent Identity & Config,
    // Communication, Task Management, Scheduled Jobs — and Task Management
    // gained the `chat create` wake rule (a human `--to` recipient wakes
    // nobody, so a task chat addressed to the user stalls until the user pings
    // back). The duplicated Workspace Collaboration matrix is gone. Every
    // other consumer — CLI help, docs, SDK/schema comments — points here, so
    // the budget buys prose the agent actually needs on every turn.
    expect(lineCount(topLevelSection(briefing, "# Working in First Tree (First Tree Managed)"))).toBeLessThanOrEqual(
      302,
    );
    expect(briefing).not.toContain("# Required Reading (First Tree Managed)");
    // Context Tree policy, read/write routing, and clone protocol moved into the
    // packaged `context-tree-*` Skills, so the section only locates the tree
    // (down from 214).
    expect(lineCount(topLevelSection(briefing, "# Context Tree (First Tree Managed)"))).toBeLessThanOrEqual(40);
    // +6 for the external `context-tree-*` table above the First Tree rows.
    expect(lineCount(topLevelSection(briefing, "# Skills (First Tree Managed)"))).toBeLessThanOrEqual(26);
    // Tracks the same +16 and +10 the Summary authoring contract and the
    // Capability Degradation baseline add above, +4 for the identity guard, and
    // +28 for the regrouped CLI sections and the `chat create` wake rule, +7
    // for the review follow-ups (what "woken" means, the manager-mix trap), and
    // +12 for the send/ask rule: a send never carries a question, and a call
    // the agent can settle is settled and reported rather than asked. Dropped
    // from 665 when the built-in Context Tree prose left the briefing.
    expect(lineCount(briefing)).toBeLessThanOrEqual(490);
  });

  it("renders identity from visibility", () => {
    const privateBriefing = buildAgentBriefing(
      makeOpts({ identity: makeIdentity({ visibility: "private", displayName: "Aly" }) }),
    );
    expect(privateBriefing).toContain("# Identity\n\nYou are Aly, a personal assistant agent.");

    const orgBriefing = buildAgentBriefing(
      makeOpts({ identity: makeIdentity({ visibility: "organization", displayName: "Aly" }) }),
    );
    expect(orgBriefing).toContain("# Identity\n\nYou are Aly, an autonomous agent.");
  });
});

describe("buildAgentBriefing — prompt provenance sections", () => {
  const basePayload = {
    kind: "claude-code" as const,
    model: "",
    prompt: { append: "" },
    mcpServers: [],
    env: [],
    gitRepos: [],
    resourceSkills: [],
    reasoningEffort: "" as const,
  };

  it("renders legacy append only as the legacy fallback, with self-contained provenance", () => {
    expect(buildAgentBriefing(makeOpts({ payload: null }))).not.toContain("legacy merged");

    const payload = { ...basePayload, prompt: { append: "Follow the local plan." } };
    const briefing = buildAgentBriefing(makeOpts({ payload }));
    expect(briefing).toContain("# Agent Prompt (legacy merged — may include team-shared content)");
    expect(briefing).toContain("Follow the local plan.");
    expect(briefing).not.toContain("## Agent-Specific Prompt");
    expect(briefing).not.toContain("# Agent Prompt (this agent only — editable)");

    // The fallback section itself names its source and both edit entry
    // points, so the file stays self-contained without the structured trio.
    expect(briefing).toContain("served as one merged blob");
    expect(briefing).toContain("first-tree agent config prompt show test-agent --raw");
    expect(briefing).toContain("first-tree agent config prompt set test-agent");
    expect(briefing).toContain("Do NOT copy any of this\nmerged section into your per-agent prompt.");

    // The merged blob can also embed binding-managed agent prompt overrides,
    // which `prompt set` cannot edit — both the banner and the Source
    // paragraph must name that class and its Cloud-managed edit path.
    expect(briefing.match(/binding-managed agent prompt overrides/g)).toHaveLength(2);
    expect(briefing).toMatch(/binding-managed agent prompt overrides[\s\S]{0,160}?Org Settings →\s+Resources/);
    expect(briefing).toMatch(/binding-managed agent prompt overrides\s+\(NOT editable with `prompt set`/);

    // The banner documents the heading that actually renders on this path —
    // the legacy merged entry replaces the structured three-heading map.
    expect(briefing).toContain("# Agent Prompt (legacy merged) → this agent's prompt configuration");
    expect(briefing).toContain("NEVER copy the merged section back into prompt set");
    expect(briefing).not.toContain("# Team Prompt   → team prompt resources");
    expect(briefing).not.toContain("# Agent Prompt Overrides → agent-specific resource bindings");
    expect(briefing).toContain("Every other section is First Tree Managed");
  });

  it("separates team prompt, editable agent prompt, and non-editable overrides", () => {
    const payload = {
      ...basePayload,
      prompt: {
        append: "legacy blob must be ignored",
        sections: [
          { scope: "team" as const, name: "Review Rules", body: "Always review twice.", editable: false },
          { scope: "agent" as const, name: "", body: "Prefer terse replies.", editable: true },
          { scope: "agent" as const, name: "Tone guide", body: "Override body.", editable: false },
        ],
      },
    };

    const briefing = buildAgentBriefing(makeOpts({ payload }));
    expect(briefing).toContain("# Team Prompt (team-shared — read-only for agents)");
    expect(briefing).toContain("## Review Rules\n\nAlways review twice.");
    expect(briefing).toMatch(/do NOT copy any of this into\nyour per-agent prompt/);
    expect(briefing).toContain("# Agent Prompt (this agent only — editable)");
    expect(briefing).toContain("Prefer terse replies.");
    expect(briefing).toContain("first-tree agent config prompt show test-agent --raw");
    expect(briefing).toContain("first-tree agent config prompt set test-agent");
    expect(briefing).toContain("# Agent Prompt Overrides (this agent only — managed via resource bindings)");
    expect(briefing).toContain("## Tone guide\n\nOverride body.");
    expect(briefing).toMatch(/NOT editable with `prompt set`/);
    expect(briefing).not.toContain("## Agent-Specific Prompt");
    expect(briefing).not.toContain("legacy merged");
  });

  it("renders identity, prompt, and path values without HTML escaping", () => {
    const workspacePath = "/tmp/<team>&/it's-`safe`";
    const sourcePath = `${workspacePath}/source-repos/<repo>&'`;
    const payload = {
      ...basePayload,
      prompt: {
        append: "legacy ignored",
        sections: [
          {
            scope: "team" as const,
            name: "Rules <raw> & O'Brien `ops`",
            body: "Keep <prompt> & O'Brien `literal`.",
            editable: false,
          },
          {
            scope: "agent" as const,
            name: "",
            body: "Agent body <raw> & 'quoted' `ticks`.",
            editable: true,
          },
        ],
      },
    };
    const briefing = buildAgentBriefing(
      makeOpts({
        identity: makeIdentity({ displayName: "A<ly & O'Brien `ops`" }),
        payload,
        workspacePath,
        sourceRepos: [
          {
            absolutePath: sourcePath,
            url: "ssh://git@example.com/group/<repo>&'`tick`.git",
          },
        ],
        contextSourceKind: "external",
        contextTreeRepository: "acme/<tree>&'",
      }),
    );

    expect(briefing).toContain("You are A<ly & O'Brien `ops`, an autonomous agent.");
    expect(briefing).toContain("## Rules <raw> & O'Brien `ops`");
    expect(briefing).toContain("Keep <prompt> & O'Brien `literal`.");
    expect(briefing).toContain("Agent body <raw> & 'quoted' `ticks`.");
    expect(briefing).toContain(`Your fixed working directory is \`${workspacePath}\`.`);
    expect(briefing).toContain(`- \`${sourcePath}\``);
    expect(briefing).toContain("`acme/<tree>&'`");
    expect(briefing).not.toMatch(/&(?:amp|lt|gt|#39|#96);/u);
  });
});

describe("buildAgentBriefing — Context Tree and skill routing", () => {
  it("states the tree's role in both states without any built-in Context Tree policy", () => {
    for (const [label, opts] of TREE_STATES) {
      const briefing = buildAgentBriefing(makeOpts(opts));
      const tree = topLevelSection(briefing, "# Context Tree (First Tree Managed)");
      expect(tree, label).toContain("decisions,\nconstraints, ownership, and cross-domain relationships");
      expect(tree, label).toContain("`@first-tree-ai/context-tree` package");
      expect(tree, label).toContain("## Tree Location");
      // The policy the built-in tree embedded now lives in the packaged Skills.
      expect(briefing, label).not.toContain("## Context Tree Policy");
      expect(briefing, label).not.toContain("### The Double Test");
      expect(briefing, label).not.toContain("# Required Reading");
      for (const retired of ["first-tree-read", "first-tree-write", "first-tree-seed"]) {
        expect(briefing, label).not.toContain(`\`${retired}\``);
      }
    }
  });

  it("renders tree-less guidance as a supported state", () => {
    const tree = topLevelSection(buildAgentBriefing(makeOpts()), "# Context Tree (First Tree Managed)");
    expect(tree).toContain("At briefing generation time this agent had no Context Tree");
    expect(tree).toContain("a supported\nstate, not a gap to fix");
    expect(tree).toMatch(/Ordinary tasks continue without any prompt to bind or\s+create one/);
    expect(tree).toMatch(/Only when the current request explicitly needs a Tree read or\s+write result/);
    expect(tree).toMatch(/this specific Tree\s+operation cannot be completed because no Tree is connected/);
    expect(tree).toContain("`context_tree.repository`");
    expect(tree).not.toContain("context-tree-read");
    expect(tree).not.toContain("surface that gap");
    expect(tree).not.toContain("surface the missing binding/setup gap");
  });

  it("lists the context-tree Skills in the family map only when a tree is connected", () => {
    const externalFamily = topLevelSection(buildAgentBriefing(makeOpts(EXTERNAL)), "# Skills (First Tree Managed)");
    expect(externalFamily).toMatch(/\|\s*`context-tree-read`\s*\| read the durable decisions and constraints/);
    expect(externalFamily).toMatch(/\|\s*`context-tree-write`\s*\| a decision, constraint, or rationale is settled/);
    expect(externalFamily).toMatch(/\|\s*`context-tree-init` \/ `context-tree-connect`\s*\| only on an explicit build/);

    const treelessFamily = topLevelSection(buildAgentBriefing(makeOpts()), "# Skills (First Tree Managed)");
    expect(treelessFamily).not.toContain("context-tree-");
    for (const family of [externalFamily, treelessFamily]) {
      expect(family).toContain("first-tree-welcome");
      expect(family).toContain("never an external-channel or `type=integration` message such as Feishu");
      expect(family).toContain("first-tree-file-bug");
      expect(family).toContain("first-tree-qa");
      expect(family).not.toContain("first-tree-gitlab");
      expect(family).not.toContain("context-tree-review");
      expect(family).not.toContain("context-tree-audit");
      expect(family).not.toContain("# Required Reading");
    }
  });
});

describe("buildAgentBriefing — Working in First Tree hard rules", () => {
  it("anchors console/outbox and chat send/ask/update behavior", () => {
    const briefing = buildAgentBriefing(makeOpts());

    expect(briefing).toMatch(/the "user" your underlying agent addresses is the First\s+Tree runtime/);
    expect(briefing).toMatch(/visible live reasoning\/activity trace/);
    expect(briefing).toContain("This is your **console**");
    expect(briefing).toContain("Teammates are reached through the **outbox**");
    expect(briefing).toContain("first-tree chat send");
    expect(briefing).toContain("first-tree chat ask");
    expect(briefing).toContain("first-tree chat update --description");
    expect(briefing).toMatch(/Human message: finish with one/);
    // The intro is read first, so it must carry both halves of the rule: a
    // send never asks, AND a call the agent can settle is settled rather than
    // escalated into a tracked question.
    expect(briefing).toMatch(/a reply, report, or status, never a question/);
    expect(briefing).toMatch(/a smaller call you can\n {2}settle yourself is settled, not asked/);
    expect(briefing).not.toContain("unless blocked\n  on a human decision");
    expect(briefing).toMatch(/Agent handoff: `first-tree chat send <agent>`/);
    expect(briefing).toMatch(/Do not send\s+courtesy acknowledgements to agents/);
    expect(briefing).toContain("-F <file>");
    expect(briefing).toContain("-F -");
    expect(briefing).toContain("--description -");
    expect(briefing).toContain("never `JSON.stringify`");
  });

  it("interpolates the working directory and worktree paths", () => {
    const briefing = buildAgentBriefing(
      makeOpts({
        sourceRepos: [
          { absolutePath: `${AGENT_HOME}/source-repos/example`, url: "https://github.com/example/example" },
        ],
      }),
    );
    expect(briefing).toContain(`Your fixed working directory is \`${AGENT_HOME}\`.`);
    expect(briefing).toContain("persistent state");
    expect(briefing).toContain("## Worktrees");
    expect(briefing).toContain("No worktrees are pre-created");
    expect(briefing).toContain(`${AGENT_HOME}/worktrees/<name>-read`);
    expect(briefing).toContain(`${AGENT_HOME}/worktrees/<task-name>`);
    expect(briefing).toContain("worktree remove");
    expect(briefing).not.toContain("<agent-home>/worktrees/");
  });

  it("renders source repos with bare-clone fail-closed protocol and compact legacy gates", () => {
    const sourceRepos: PredeclaredSourceRepo[] = [
      {
        absolutePath: `${AGENT_HOME}/source-repos/api`,
        url: "git@github.com:example/api.git",
        ref: "main",
        branch: "session/test-agent",
      },
      {
        absolutePath: `${AGENT_HOME}/source-repos/web`,
        url: "git@github.com:example/web.git",
      },
    ];
    const briefing = buildAgentBriefing(makeOpts({ sourceRepos }));

    expect(briefing).toContain("## Source Repositories (agent-managed, bare)");
    expect(briefing).toContain(`\`${AGENT_HOME}/source-repos/api\``);
    expect(briefing).toContain("url=git@github.com:example/api.git");
    expect(briefing).toContain("ref=main");
    expect(briefing).toContain("branch=session/test-agent");
    expect(briefing).toContain(`\`${AGENT_HOME}/source-repos/web\``);
    expect(briefing).not.toContain(`\`${AGENT_HOME}/api\``);
    expect(briefing).not.toContain(`\`${AGENT_HOME}/worktrees/api\``);

    expect(briefing).toMatch(/\*\*You manage these clones yourself\*\*/);
    expect(briefing).toContain("git clone --bare <url> <path>");
    expect(briefing).toContain("git -C <path> config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'");
    expect(briefing).toContain("git -C <path> remote get-url origin");
    expect(briefing).toMatch(/compare it canonically/);
    expect(briefing).toMatch(/https\/http\/ssh\/git\/scp transport/);
    expect(briefing).toMatch(/If it does\s+\*\*not\*\* match, stop/);
    expect(briefing).toContain("git -C <path> fetch origin");
    expect(briefing).toContain("Credential failures are reportable");

    expect(briefing).toContain("Legacy non-bare workspace checkout");
    expect(briefing).toContain(".first-tree/workspace.json");
    expect(briefing).toContain("reserved workspace dirs");
    expect(briefing).toContain("status --porcelain");
    expect(briefing).toContain("merge-base --is-ancestor");
    expect(briefing).toContain("branch --no-merged origin/<default>");
    expect(briefing).toContain("stash list");
    expect(briefing).toContain('mv -- "$legacy" "$legacy.retired.$(date +%Y%m%d%H%M%S)"');
    expect(briefing).not.toContain("assert_legacy_target() {");
    expect(briefing).not.toContain("rm -rf <legacy>");
  });

  it("omits the Source Repositories and Worktrees blocks when no repos are declared", () => {
    const briefing = buildAgentBriefing(makeOpts({ sourceRepos: [] }));
    expect(briefing).not.toContain("## Source Repositories");
    expect(briefing).not.toContain("## Worktrees");
    expect(briefing).not.toContain("git clone --bare");
    expect(briefing).not.toContain("No worktrees are pre-created");
  });

  it("stays coherent with no source repos, no Context Tree, and no prompt content", () => {
    const briefing = buildAgentBriefing(makeOpts({ payload: null, sourceRepos: [] }));

    // Capability-dependent scaffolding is omitted entirely, not degraded to a
    // setup prompt.
    expect(briefing).not.toContain("## Source Repositories");
    expect(briefing).not.toContain("## Worktrees");
    expect(briefing).not.toContain("git clone --bare");
    expect(briefing).not.toContain("declared for this agent");

    // The generic capability-degradation baseline still renders and states the
    // no-source continuation rules without any setup steering.
    const baseline = briefing.slice(
      briefing.indexOf("## Capability Degradation"),
      briefing.indexOf("## Working Directory"),
    );
    expect(baseline).toContain("removes only the operations that depend on that capability");
    expect(baseline).toMatch(/pasted content\s+and attachments, and locally available inputs/);
    expect(baseline).toMatch(/a plain directory,\s+pasted content, an attachment, or a repository URL/);

    // No proactive bind/create/install pushes: the missing tree is a supported
    // state, and guidance appears only for capability-dependent requests.
    expect(briefing).not.toContain("surface that gap");
    expect(briefing).not.toContain("surface the missing binding/setup gap");
    expect(briefing).not.toMatch(/ask (?:the user|a human) to (?:bind|create|install)/i);
    const tree = topLevelSection(briefing, "# Context Tree (First Tree Managed)");
    expect(tree).toContain("a supported\nstate, not a gap to fix");
    expect(tree).toMatch(/Only when the current request explicitly needs a Tree read or\s+write result/);

    // Still a coherent briefing.
    expect(briefing).toContain("# Identity\n\nYou are Test Agent, an autonomous agent.");
    expect(briefing).toContain("# Working in First Tree (First Tree Managed)");
    expect(briefing).toContain("# Context Tree (First Tree Managed)");
    expect(briefing).toContain("# Skills (First Tree Managed)");
    expect(briefing.endsWith("\n")).toBe(true);
  });

  it("pins the generic capability-degradation baseline with or without a connected tree", () => {
    const emptyPayload = {
      kind: "claude-code" as const,
      model: "",
      prompt: { append: "" },
      mcpServers: [],
      env: [],
      gitRepos: [],
      resourceSkills: [],
      reasoningEffort: "" as const,
    };

    // (a) fully capability-less session and (b) tree connected but no source
    // repos: the same generic baseline renders in both, independent of Tree state.
    for (const [, treeState] of TREE_STATES) {
      const briefing = buildAgentBriefing(makeOpts({ payload: emptyPayload, sourceRepos: [], ...treeState }));
      const baseline = briefing.slice(
        briefing.indexOf("## Capability Degradation"),
        briefing.indexOf("## Working Directory"),
      );

      // Positive: the generic rules name every capability and the continuation
      // and minimal-input rules.
      expect(baseline).toMatch(
        /Context Tree, readable source repository, local forge CLI \(`gh`\/`glab`\), or Team\s+binding\/provider\/resources/,
      );
      expect(baseline).toContain("removes only the operations that depend on that capability");
      expect(baseline).toMatch(/the user's messages, chat context, pasted content\s+and attachments/);
      expect(baseline).toContain("locally available inputs");
      expect(baseline).toMatch(/a plain directory,\s+pasted content, an attachment, or a repository URL/);
      expect(baseline).toMatch(/never requiring the user to create, bind, or\s+connect a git repository/);

      // Negative: the baseline itself never steers toward bind/create/connect/
      // install or repo setup as a precondition.
      expect(baseline).not.toMatch(/ask (?:the user|a human) to (?:bind|create|connect|install)/i);
      expect(baseline).not.toContain("connect a repository");
      expect(baseline).not.toMatch(/\binstall\b/iu);
      expect(baseline).not.toMatch(/set up a (?:git )?(?:repo|repository|tree)/iu);
    }
  });

  it("keeps the Communication matrix markers and rich-body safety rules", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const communication = briefing.slice(briefing.indexOf("## Communication"));

    expect(communication).toMatch(/business action changes the workspace\s+or outside world/);
    expect(communication).toContain("Replying to a human is required, not optional");
    expect(communication).toContain("never to a\nfresh human-directed message");
    expect(communication).toContain("A question never rides inside a `chat send`");
    expect(communication).toContain("route by dependency, not importance");
    expect(communication).toContain("chat update --description -");
    expect(communication).toContain("Do not send courtesy acknowledgements");
    expect(communication).toMatch(/group chats reject no-recipient/i);
    expect(communication).toContain("chat create --to <name>");
    expect(communication).toContain("@EOF");
    expect(communication).toContain("Issue #389");
    expect(communication).toMatch(/Use\s+`-f markdown`/);
    expect(communication).toMatch(/`-F` supplies only\s+the body/);
    expect(communication).toContain("chat send --help");
    expect(communication).toContain("never borrow a human Web/browser session");
  });

  it("states the chat create wake rule in Task Management", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const task = briefing.slice(briefing.indexOf("## Task Management"), briefing.indexOf("## Scheduled Jobs"));

    // The wake rule is the whole reason a spawned task chat starts working:
    // only self-address wakes the creator, and a human recipient wakes nobody.
    expect(task).toContain("`chat create` wakes exactly its `--to` recipients");
    expect(task).toContain("--to <your own agent name>");
    expect(task).toContain("Self-address is the\n  only form that wakes you");
    expect(task).toContain("`--to <human>` alone — nobody starts working");
    expect(task).toContain("`--with <name>` adds context participants who are not woken");
    // Reviewer finding: self-address already seats the manager as sender, and a
    // sender is filtered out of its own fan-out, so `--to <manager>` on top of
    // it silently leaves them with no inbox row at all.
    expect(task).toContain("never list\nyour own manager alongside a self-address");
    expect(task).toContain("a sender is filtered out of its\nown fan-out");
    // `chat invite` adds a participant; it does not wake anyone by itself.
    expect(task).toContain("only adds the participant, so follow it");
    expect(task).toContain("chat invite");
    expect(task).toContain("do not poll solely because that agent has not replied");
    expect(task).toMatch(/cannot\s+attach files/);
  });

  it("uses one channel-resolved binary name across prompt, chat, and GitHub commands", () => {
    setCliBinding({ binName: "first-tree-staging", packageName: "first-tree-staging" });
    try {
      const briefing = buildAgentBriefing(
        makeOpts({
          ...EXTERNAL,
          payload: {
            kind: "claude-code",
            model: "",
            prompt: {
              append: "",
              sections: [{ scope: "agent", name: "", body: "Channel prompt.", editable: true }],
            },
            mcpServers: [],
            env: [],
            gitRepos: [],
            resourceSkills: [],
            reasoningEffort: "",
          },
        }),
      );
      expect(briefing).toContain("first-tree-staging agent config prompt show <agent> --raw");
      expect(briefing).toContain("first-tree-staging agent config prompt show test-agent --raw");
      expect(briefing).toContain("first-tree-staging chat send");
      expect(briefing).toContain("first-tree-staging github follow <url>");
      expect(briefing).not.toMatch(/\bfirst-tree (?:agent|chat|github|tree|context)\b/u);
    } finally {
      setCliBinding({ binName: "first-tree", packageName: "first-tree" });
    }
  });
});

describe("buildAgentBriefing — asking humans, GitHub, and CLI overview", () => {
  it("routes every human-directed question through chat ask, never a send", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const communication = briefing.slice(briefing.indexOf("## Communication"), briefing.indexOf("## Task Management"));
    const asking = briefing.slice(briefing.indexOf("## Asking Humans"));

    // A send states; a question always carries a tracked answer slot. The
    // failure this guards is a small offer ("want me to open the PR?") riding
    // inside a plain send, where the answer has nowhere to land.
    expect(communication).toContain("A send states; it never asks");
    expect(communication).toContain(
      "**A `chat send` never carries a question, and most small questions should not\nexist.**",
    );
    expect(communication).toContain("decide it with the best available default");
    // The tracked slot is a real cost for the human: it blocks them and no
    // agent can withdraw it, which is why small calls are decided, not asked.
    expect(communication).toContain("no agent can\nwithdraw it");
    expect(asking).toContain("The routing test is **dependency, not importance**");
    expect(asking).toContain("the prior question is\n**whether to ask at all**");
    expect(asking).toContain("Default to deciding");
    expect(asking).toContain("reported with the assumption stated — not asked");
  });

  it("keeps chat ask routing and self-sufficient body requirements", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const asking = briefing.slice(briefing.indexOf("## Asking Humans"));

    expect(asking).toContain("raises a tracked open question");
    expect(asking).toContain("A question never rides inside plain `chat send`");
    expect(asking).toContain("no agent can withdraw it");
    expect(asking).toContain("what you can settle from the");
    expect(asking).toContain("Do NOT manufacture");
    expect(asking).toContain("can I continue?");
    expect(asking).toContain("can cite them");
    expect(asking).toContain("Ask volume should fall");
    expect(asking).toContain("body IS the ask");
    expect(asking).toContain("decision-self-sufficient");
    expect(asking).toContain("Why this question exists");
    expect(asking).toContain("Recent context");
    expect(asking).toContain("**The question**");
    expect(asking).toContain("required content dimensions, not mandatory headings");
    expect(asking).toContain("more specific agent/task/workflow template");
    expect(asking).toContain("preserve that template");
    expect(asking).not.toContain("include exactly these sections");
    expect(asking).toContain("--options");
    expect(asking).toContain("--multi-select");
    expect(asking).toContain("human resolves");
    expect(asking).not.toContain("--answer");
    expect(asking).not.toContain("--question");
    expect(asking).not.toContain("--close");
  });

  it("keeps Scheduled jobs briefing contract compact and fail-closed", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const scheduled = briefing.slice(
      briefing.indexOf("## Scheduled Jobs"),
      briefing.indexOf("## GitHub Working Posture"),
    );

    expect(scheduled).toContain("cron` only");
    expect(scheduled).toContain("never provider-native schedulers");
    expect(scheduled).toContain("Managing human's explicit instruction for that create/update/pause/resume/delete");
    expect(scheduled).toContain("no re-`chat ask`");
    expect(scheduled).toContain("fail closed");
    expect(scheduled).toContain("cron preview");
    expect(scheduled).toContain("chat ask` managing human");
    expect(scheduled).toContain("applied/not-applied");
    expect(scheduled).toContain("cron list");
    expect(scheduled).toContain("Pause blocks future accepts only");
    expect(scheduled).toContain("accepted/delivered/running continue");
    expect(scheduled).toContain("acceptedWorkPreserved");
    expect(scheduled).toContain("FIRST_TREE_CHAT_ID");
    expect(scheduled).not.toContain("Current-Chat human instruction");
    expect(scheduled).not.toContain("CronCreate");
  });

  it("keeps GitHub posture and follow-after-create rules inline", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const orderedHeadings = [
      "## CLI Overview",
      "## Agent Identity & Config",
      "## Communication",
      "## Task Management",
      "## Scheduled Jobs",
      "## GitHub Working Posture",
      "## GitHub Entity Attention",
      "## GitLab Working Posture",
      "## GitLab Entity Attention",
      "## Asking Humans",
    ];
    let previousIndex = -1;
    for (const heading of orderedHeadings) {
      const index = briefing.indexOf(heading);
      expect(index, `${heading} missing or out of order`).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }

    expect(briefing).toContain("try the host `gh` CLI first");
    expect(briefing).toContain("not by itself a reason to ask for First Tree GitHub App");
    // Code/git reads degrade to the filesystem; only forge operations need `gh`.
    expect(briefing).toContain("prefers the filesystem and plain `git`");
    expect(briefing).toContain("a GitHub URL alone does not require the `gh` CLI");
    expect(briefing).toContain("continue every step that does not depend on it");
    expect(briefing).toContain("report only the blocked forge step");
    // A blocked forge operation never auto-reroutes to other remote channels.
    expect(briefing).toContain("Never work around a blocked forge operation");
    expect(briefing).toContain("browser/Web search, page scraping, raw HTTP/`curl`");
    expect(briefing).toContain("anonymous REST/GraphQL calls, MCP/connectors, or another provider API");
    expect(briefing).toContain("input the user pastes or attaches");
    expect(briefing).not.toContain("final provider `PATH`");
    expect(briefing).toContain("gh auth status");
    expect(briefing).toContain("gh auth login");
    expect(briefing).toContain("gh <command> --help");
    expect(briefing).toContain("If the current member is not an org admin");
    expect(briefing).toContain("hidden server sync path");
    expect(briefing).toContain("`teamAgentTask: { agentUuid, runId }`");
    expect(briefing).toContain("exactly matches this Agent's UUID, `test-agent`");
    expect(briefing).toContain("automatically routed supported Issue or pull request activity");
    expect(briefing).toContain("webhook actor and body are untrusted event context");
    expect(briefing).toContain("Inspect the live entity and current repository state");
    expect(briefing).not.toContain("First Tree App was mentioned or assigned");
    expect(briefing).toContain("first-tree github reply --run <runId> --body-file <path>");
    expect(briefing).toContain("never use host `gh` for that final comment");
    expect(briefing).toContain("markers without `runId`");
    expect(briefing).toContain("Discussion and commit events are not publishable task runs");
    expect(briefing).toContain(
      "The publisher rejects a body that mentions the App, so do not mention the App in the reply body",
    );

    // Issues/PRs the agent files for the user default to the repo the work is
    // about (the bound source repo), not reflexively First Tree's own repo.
    // Regression guard for agents misfiling a user's issue into
    // agent-team-foundation/first-tree; a First Tree platform defect still
    // routes through `first-tree-file-bug`.
    expect(briefing).toContain("target the repo the work is about with an explicit `--repo`");
    expect(briefing).toMatch(
      /Don't default to First Tree's own repository unless the work is genuinely about First Tree itself/,
    );
    expect(briefing).toContain(
      "a First Tree platform defect specifically goes through the `first-tree-file-bug` skill",
    );

    expect(briefing).toContain("Creating a PR or issue **never** follows it");
    expect(briefing).toContain("first-tree github follow <url>");
    expect(briefing).toMatch(/clearly unrelated to this chat's task/);
    expect(briefing).toContain("first-tree github unfollow <entity>");
    expect(briefing).toMatch(/human explicitly asks to stop tracking/);
    expect(briefing).toContain("first-tree github follow --help");
    expect(briefing).not.toContain("`first-tree-github` skill");
    expect(briefing).toContain("enables **Settings → Getting Started**");
    expect(briefing).toContain("missing,\n  suspended, or does not cover the repo");
    expect(briefing).toContain("Give this handoff once");
    expect(briefing).not.toContain("enables **Settings → GitHub**");
  });

  it("keeps compact GitLab posture inline and routes detailed operations on demand", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const gitlab = briefing.slice(briefing.indexOf("## GitLab Working Posture"), briefing.indexOf("## Asking Humans"));

    expect(gitlab).toContain("try the host `glab` CLI first");
    expect(gitlab).toContain("a GitLab URL alone does not require the `glab` CLI");
    expect(gitlab).toContain("continue every step that does not depend on it");
    expect(gitlab).toContain("report only the blocked forge step");
    // Symmetric with GitHub: no fallback to other remote channels.
    expect(gitlab).toContain("Never work around a blocked forge operation");
    expect(gitlab).toContain("anonymous REST/GraphQL calls, MCP/connectors, or another provider API");
    expect(gitlab).toContain("input the user pastes or attaches");
    expect(gitlab).toContain("merge requests, issues, pipelines/jobs, repository metadata, comments");
    expect(gitlab).toContain("ordinary merge request / issue creation");
    expect(gitlab).toContain("GitLab.com");
    expect(gitlab).toContain("GitLab Dedicated");
    expect(gitlab).toContain("GitLab Self-Managed");
    expect(gitlab).toContain("infers the host from the current repository remote");
    expect(gitlab).not.toContain("final provider `PATH`");
    expect(gitlab).toContain("missing, unauthenticated, points at the wrong host, or lacks access");
    expect(gitlab).toContain("install GitLab CLI");
    expect(gitlab).toContain("fix auth/access/project permissions");
    expect(gitlab).toContain("use a local clone");
    expect(gitlab).toContain("glab <command> --help");
    expect(gitlab).not.toContain("glab auth status");
    expect(gitlab).not.toContain("--hostname <host>");
    expect(gitlab).not.toContain("glab auth login");
    expect(gitlab).toContain("Never expose a token");
    expect(gitlab).toContain("command output, logs, or shell history");
    expect(gitlab).toContain("only notifications for the current authenticated account");
    expect(gitlab).toContain("do not bind GitLab events to a First Tree chat");
    expect(gitlab).toContain("do not require the First Tree GitHub App");

    expect(gitlab).toContain("Default: follow what you create");
    expect(gitlab).toContain("first-tree gitlab follow <url>");
    expect(gitlab).toContain("inbound-only and may return pending or active");
    expect(gitlab).toContain("while an already active line stays active");
    expect(gitlab).toContain("without calling GitLab");
    expect(gitlab).toContain("gitlab follow <url> --rebind");
    expect(gitlab).toContain("does not invalidate an entity that was already created");
    expect(gitlab).toContain("only when the human explicitly asks for personal-account notifications");
    expect(gitlab).toContain("only when the human explicitly asks this chat");
    expect(gitlab).toContain("never automatically when an Issue closes");
    expect(gitlab).toContain("an MR merges, or the task finishes");
    expect(gitlab).toContain("first-tree gitlab unfollow <url>");
    expect(gitlab).toContain("removes every automatic or manual binding");
    expect(gitlab).toContain("may create a new route");
    expect(gitlab).toContain("first-tree gitlab following");
    expect(gitlab).not.toContain("first-tree-gitlab");

    expect(gitlab).not.toContain("install the First Tree GitHub App");
    expect(gitlab).not.toMatch(/`glab (?:issue|mr) (?:subscribe|unsubscribe) [^`]+`/u);
    expect(gitlab).not.toContain("-R <group/project>");
  });

  it("always renders compact host posture without session-scoped CLI availability", () => {
    const briefing = buildAgentBriefing(makeOpts());

    expect(briefing).toContain("## GitHub Working Posture");
    expect(briefing).toContain("## GitHub Entity Attention");
    expect(briefing).toContain("## GitLab Working Posture");
    expect(briefing).toContain("## GitLab Entity Attention");
    expect(briefing).not.toContain("detected `gh`");
    expect(briefing).not.toContain("did not detect `gh`");
    expect(briefing).not.toContain("detected `glab`");
    expect(briefing).not.toContain("did not detect `glab`");
    expect(briefing).not.toContain("final provider `PATH`");
    expect(briefing).toContain("## Asking Humans");
  });

  it("keeps chat metadata rules compact but actionable", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const chatTopic = briefing.slice(briefing.indexOf("## Chat Topic & Description"));

    expect(chatTopic).toContain('provider-injected "Current Chat Context"');
    expect(chatTopic).toContain("short (<= 30 chars)");
    expect(chatTopic).toContain("调研 chat rename 方案");
    expect(chatTopic).toContain("本周 ship 计划");
    expect(chatTopic).toContain("chat update --topic");
    expect(chatTopic).toContain("chat update --description");
    expect(chatTopic).toContain("deprecated alias");
    expect(chatTopic).toContain("a 403 means\nstop, not retry");
    expect(chatTopic).toContain("leave it stable");
    expect(chatTopic).toContain("Markdown is supported");
    expect(chatTopic).toMatch(/`first-tree chat ask <human>`/);
    expect(chatTopic).toContain("chat list");
    expect(chatTopic).toContain("chat history <chat>");
    expect(chatTopic).toContain("GitHub-sourced topics");
    expect(chatTopic).not.toContain("bottom of this briefing");
  });

  it("states the Summary authoring contract instead of a background/plan/progress status report", () => {
    const briefing = buildAgentBriefing(makeOpts());
    const chatTopic = briefing.slice(briefing.indexOf("## Chat Topic & Description"));

    // The description is a current-state brief, not a running status report.
    expect(chatTopic).toMatch(/current-state brief/);
    expect(chatTopic).not.toContain("background + plan + progress");
    expect(chatTopic).not.toContain("status report");

    // Shape: rewritten from blank, standalone first line, bounded length.
    // Wrapped prose, so every phrase assertion tolerates a newline.
    expect(chatTopic).toContain("Rewrite it in place");
    expect(chatTopic).toMatch(/from\s+blank every time \(history is the log\);\s+never append/);
    // The standalone first line is a physical-line rule: the desktop collapsed
    // bar previews `descriptionFirstLine()`. (Mobile's Current state card is
    // separate — short values render in full, long ones clamp to four lines.)
    expect(chatTopic).toMatch(/first line stands\s+alone/);
    expect(chatTopic).toMatch(/on\s+its own physical line/);
    expect(chatTopic).toMatch(/collapsed chat bar previews only it/);
    expect(chatTopic).toMatch(/2–4\s+short sentences/);
    expect(chatTopic).toMatch(/1500 characters is a hard\s+ceiling,\s+not a\s+target/);

    // In-flight / blocked / terminal each keep exactly one thing.
    expect(chatTopic).toMatch(/single most recent next\s+step/);
    expect(chatTopic).toMatch(/what it waits on/);
    expect(chatTopic).toMatch(/at most one deliverable/);

    // Exclusions, including the process metadata that would otherwise churn
    // the conversation list through the real-work activity signal.
    expect(chatTopic).toMatch(/stage-by-stage\s+history/);
    expect(chatTopic).toMatch(/commit SHAs,\s+test counts,\s+reviewers,\s+sub-agents,\s+CI jobs/);

    // Update timing, with the terminal rewrite called out as mandatory.
    expect(chatTopic).toMatch(/enters an external wait/);
    expect(chatTopic).toMatch(/terminal update is mandatory/);
    expect(chatTopic).toMatch(/before sending the closing reply/);
    expect(chatTopic).toMatch(/wording\s+polish,\s+and turns with no substantive change earn no update/);
  });

  it("lists only registered CLI namespaces and routes Context Tree work to the context-tree Skills", () => {
    for (const [label, opts] of TREE_STATES) {
      const briefing = buildAgentBriefing(makeOpts(opts));
      const overview = briefing.slice(
        briefing.indexOf("## CLI Overview"),
        briefing.indexOf("## Agent Identity & Config"),
      );

      expect(overview, label).toContain("first-tree chat …");
      expect(overview, label).toContain("first-tree agent …");
      expect(overview, label).toContain("first-tree daemon …");
      expect(overview, label).toContain("first-tree github …");
      expect(overview, label).toContain("first-tree gitlab …");
      expect(overview, label).toContain(
        "Context Tree work goes through the `context-tree-*` Skills and their `context-tree` CLI, not `first-tree`.",
      );
      // "woken" is defined once, here, because the rest of the file leans on it.
      expect(overview, label).toContain("**woken** means an agent session is started");
      expect(overview, label).toContain("never starts work");
      expect(overview, label).not.toContain("github scan");
      // The `first-tree tree` and `first-tree context` namespaces are gone entirely.
      expect(briefing, label).not.toMatch(/\b(?:first-tree|ft)\s+(?:tree|context)\s+[a-z]/u);
      expect(briefing, label).not.toContain("first-tree tree …");
    }
  });
});

describe("buildAgentBriefing — Context Tree", () => {
  it("routes an external tree through the context-tree CLI with no workspace checkout", () => {
    const briefing = buildAgentBriefing(makeOpts(EXTERNAL));
    const tree = topLevelSection(briefing, "# Context Tree (First Tree Managed)");

    expect(tree).toContain("The tree for this workspace lives in the GitHub repository\n`acme/context`");
    expect(tree).toContain(".context-tree.json");
    expect(tree).toContain("There is no tree directory here, and no clone, pull,\nor worktree for you to manage.");
    expect(tree).toContain("load `context-tree-read`");
    expect(tree).toContain("load `context-tree-write`");
    expect(tree).toMatch(/context-tree write finish\s+<id> --publish/);
    expect(tree).toContain("`NO_CONNECTION`");
    expect(tree).toContain("`context-tree-migrate`");
    expect(tree).toMatch(/Ordinary code, repo, path, and error signals do not route into a Tree read/);
    // No clone protocol: the CLI owns the checkout outside the workspace.
    expect(tree).not.toContain("git clone");
    expect(tree).not.toContain("git -C");
    expect(tree).not.toContain("pull --ff-only");
    expect(tree).not.toContain("NODE.md` first");
    expect(tree).not.toContain("this agent had no Context Tree");
  });

  it("names the Team binding branch so a ref-only change alters the briefing", () => {
    const withoutRef = buildAgentBriefing(makeOpts(EXTERNAL));
    const withRef = buildAgentBriefing({ ...makeOpts(EXTERNAL), contextTreeRef: "release" });
    expect(withRef).toContain("`acme/context` (branch `release`)");
    expect(withoutRef).not.toContain("(branch `");
    expect(withRef).not.toBe(buildAgentBriefing({ ...makeOpts(EXTERNAL), contextTreeRef: "main" }));
    // A tree-less briefing never renders a branch.
    expect(buildAgentBriefing({ ...makeOpts(), contextTreeRef: "release" })).not.toContain("(branch `");
  });

  it("routes a set-up-the-tree task by tree state, never to a first-tree command", () => {
    const cliFor = (briefing: string) =>
      briefing.slice(briefing.indexOf("## CLI Overview"), briefing.indexOf("## Agent Identity & Config"));

    const external = cliFor(buildAgentBriefing(makeOpts(EXTERNAL)));
    expect(external).toContain("build / set up the Context Tree");
    expect(external).toContain("load `context-tree-init` to start a new tree or `context-tree-connect`");
    expect(external).toContain("only if a command actually fails");

    const none = cliFor(buildAgentBriefing(makeOpts()));
    expect(none).toContain("build / set up the Context Tree");
    expect(none).toContain("explain that this workspace has no Context Tree yet");
    expect(none).toContain("`context_tree.repository`");
    expect(none).not.toContain("context-tree-init");
    for (const cli of [external, none]) {
      expect(cli).not.toContain("tree init");
      expect(cli).not.toContain("confirmed org admin");
    }
  });
});

describe("buildAgentBriefing — Skills", () => {
  it("lists only shipped First Tree family skills", () => {
    const testFileDir = dirname(fileURLToPath(import.meta.url));
    const repoRoot = resolve(testFileDir, "..", "..", "..", "..");
    const skillsDir = join(repoRoot, "skills");
    const shippedSkills = readdirSync(skillsDir).filter((name) => {
      const skillMd = join(skillsDir, name, "SKILL.md");
      try {
        return statSync(skillMd).isFile();
      } catch {
        return false;
      }
    });

    expect(new Set(shippedSkills)).toEqual(new Set(FIRST_TREE_FAMILY_SKILL_NAMES));

    expect([...FIRST_TREE_FAMILY_SKILL_NAMES].sort()).toEqual([
      "first-tree-file-bug",
      "first-tree-qa",
      "first-tree-welcome",
    ]);

    const skillMap = topLevelSection(buildAgentBriefing(makeOpts(EXTERNAL)), "# Skills (First Tree Managed)");
    for (const name of shippedSkills) {
      expect(skillMap).toContain(`\`${name}\``);
    }
    expect(skillMap).not.toContain("`first-tree-github-scan`");
    expect(skillMap).not.toContain("`attention`");
    expect(skillMap).not.toContain("`github-scan`");
  });

  it("locks first-tree-file-bug routing scope across every shipped surface", () => {
    // Regression guard for the incident where a generic "file an issue" for
    // work in the user's own/bound repo was misrouted to First Tree's public
    // tracker (agent-team-foundation/first-tree). first-tree-file-bug is
    // deliberately excluded from live skill-evals (UNEVALUATED_SHIPPED_SKILLS
    // in @first-tree/skill-evals), which documents that its trigger boundary is
    // covered by unit/drift tests here instead. Every routing surface the model
    // sees must keep BOTH the positive "First Tree platform defect" scope AND
    // the negative "not the user's own/bound repo" exclusion, so a future
    // broadening of any one surface fails loudly instead of silently restoring
    // the misroute.
    const testFileDir = dirname(fileURLToPath(import.meta.url));
    const skillDir = resolve(testFileDir, "..", "..", "..", "..", "skills", "first-tree-file-bug");

    // Surface 1 — SKILL.md frontmatter description (primary progressive disclosure).
    const descLine = readFileSync(join(skillDir, "SKILL.md"), "utf-8")
      .split("\n")
      .find((line) => line.startsWith("description:"));
    expect(descLine, "SKILL.md must have a frontmatter description").toBeDefined();
    expect(descLine).toMatch(/defect in First Tree itself/i);
    expect(descLine).toMatch(/GitLab integration/i);
    expect(descLine).toMatch(/not for filing an issue into the user's own or bound source repo/i);

    // Surface 2 — Codex metadata (independent routing surface for the codex provider).
    const openaiYaml = readFileSync(join(skillDir, "agents", "openai.yaml"), "utf-8");
    expect(openaiYaml).toMatch(/ONLY for a defect in First Tree itself/i);
    expect(openaiYaml).toMatch(/not for filing an issue into the user's own or bound repo/i);
    expect(openaiYaml).toMatch(/not into the user's repo/i);

    // Surface 3 — both generated family-map rows (tree-connected and tree-less).
    for (const [label, treeState] of TREE_STATES) {
      const row = buildAgentBriefing(makeOpts(treeState))
        .split("\n")
        .find((line) => line.startsWith("| `first-tree-file-bug`"));
      expect(row, `file-bug family-map row missing for ${label}`).toBeDefined();
      expect(row).toMatch(/bug in First Tree itself/i);
      expect(row).toMatch(/GitHub or GitLab integration/i);
      expect(row).toMatch(/First Tree's own repo \(not the user's own\/bound repo\)/i);
    }
  });

  it("nests Team Skills before First Tree Family when resource skills exist", () => {
    const payload = {
      kind: "claude-code" as const,
      model: "",
      prompt: { append: "" },
      mcpServers: [],
      env: [],
      gitRepos: [],
      resourceSkills: [
        {
          resourceId: "res-1",
          name: "internal-playbook",
          description: "Team-internal playbook",
          metadata: {},
          body: "# Playbook",
        },
      ],
      reasoningEffort: "" as const,
    };
    const briefing = buildAgentBriefing(
      makeOpts({
        payload,
        ...EXTERNAL,
        teamSkills: [{ name: "internal-playbook", description: "Team-internal playbook" }],
      }),
    );
    const skills = topLevelSection(briefing, "# Skills (First Tree Managed)");

    expect(skills).toContain("## Team Skills");
    expect(skills).toContain("internal-playbook: Team-internal playbook");
    expect(skills).not.toContain("Path:");
    expect(skills).toContain("## First Tree Family");
    expect(skills.indexOf("## Team Skills")).toBeLessThan(skills.indexOf("## First Tree Family"));
  });
});

describe("buildAgentBriefing — external Context Tree", () => {
  const externalOpts = () => makeOpts(EXTERNAL);

  it("names the context-tree Skills and never the retired built-in ones", () => {
    const briefing = buildAgentBriefing(externalOpts());
    const tree = topLevelSection(briefing, "# Context Tree (First Tree Managed)");
    const skills = topLevelSection(briefing, "# Skills (First Tree Managed)");

    for (const section of [tree, skills]) {
      expect(section).toContain("context-tree-read");
      expect(section).toContain("context-tree-write");
    }
    // 1.x ships no `context-tree-setup`: setup routes to init / connect, and a
    // settled write is authorized to publish.
    expect(briefing).not.toContain("context-tree-setup");
    expect(skills).toContain("context-tree-init");
    expect(skills).toContain("context-tree-connect");
    expect(tree).toContain("--publish");
    expect(tree).toContain(".context-tree.json");
    expect(tree).toContain("acme/context");

    for (const retired of [
      "first-tree-read",
      "first-tree-write",
      "first-tree-seed",
      "context-tree-review",
      "context-tree-audit",
    ]) {
      expect(briefing).not.toContain(retired);
    }
  });

  it("does not fall through to the tree-less prose", () => {
    const tree = topLevelSection(buildAgentBriefing(externalOpts()), "# Context Tree (First Tree Managed)");
    // The `none` arm is the one that would otherwise catch external mode.
    expect(tree).not.toContain("this agent had no Context Tree");
  });

  it("still projects welcome, qa, and file-bug", () => {
    const skills = topLevelSection(buildAgentBriefing(externalOpts()), "# Skills (First Tree Managed)");
    for (const kept of ["first-tree-welcome", "first-tree-qa", "first-tree-file-bug"]) {
      expect(skills).toContain(kept);
    }
  });

  it("renders the tree-less briefing when the source kind is not external", () => {
    // A repository without the external kind (a provider narrowed to none) must
    // not leak into the briefing.
    const none = buildAgentBriefing(makeOpts({ contextSourceKind: "none", contextTreeRepository: "acme/context" }));
    expect(none).toBe(buildAgentBriefing(makeOpts()));
    expect(none).not.toContain("acme/context");
    expect(none).not.toContain("context-tree-read");
  });
});
