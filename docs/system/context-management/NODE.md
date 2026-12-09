---
title: First Tree Context Management
description: "How First Tree helps teams practise Context Management: the Context Tree data model, the local tree CLI, the shipped skill payloads, and the validation discipline that keeps trees honest."
soft_links:
  - /system/architecture.md
  - /system/cli/NODE.md
  - /system/cloud/NODE.md
  - /system/cloud/agents/agent-behavior-steering.md
  - /open-source/NODE.md
  - /NODE.md
---

# First Tree Context Management

Context Management is the discipline of capturing the durable decisions,
constraints, ownership, and cross-domain relationships a team needs so its
agents and humans can act correctly across many months and many repos.
Writers for a remote Git-backed Tree perform ordinary provider follow after
creating a PR or MR and stop before review. Supported GitHub and GitLab
webhooks independently create the trusted Reviewer run. GitHub uses App-only
`tree review` publication plus its approval governance; GitLab uses local
`git`/`glab` notes, repair, push, and exact-head merge without a synthetic
approval or ruleset. Agent-private Local writes are verified live-filesystem
changes and never enter that forge workflow.
**This domain owns the product** that turns Context Management from a
discipline into something a team can actually run on their own machines and
repos:

- a Git-backed **Team data structure** — the Context Tree — that carries
  owner-reviewed shared knowledge, plus a guarded Agent-private Local form for
  managed Workspaces whose Team is authoritatively unbound;
- the **`first-tree tree` local CLI** that lets the team activate exact
  task-read snapshots, preflight source-backed writes and portable Seed against
  current Team authority, resolve Agent-private Local Context, validate and
  inspect Git-backed or live-filesystem Trees side-by-side with source repos,
  and publish the GitHub adapter's configured Reviewer verdict through the App
  from an active Reviewer runtime;
- the **`first-tree context` local integration lifecycle** that installs and
  validates Claude Code or Codex Context capability while authorizing each
  Team at global, directory, or session-only scope and routing each task among
  only the applicable grants;
- the **shipped skill payloads** that teach agents how to read a task's
  relevant context, bootstrap an empty tree, write source-backed tree
  updates, review Context Tree pull requests or merge requests, audit stored
  normal content on the current binding branch, and route onboarding welcome /
  first-work / production-scan fix chats, plus run risk-tiered professional QA;
- the **validation discipline** (`tree verify` plus the pre-push hook and an
  optional installed CI gate) that keeps the tree's claims honest as it grows.

The point of this domain is *how we help teams do Context Management*, not
*what Context Management is in the abstract*. The data-model rules and the
skill design contracts have their own leaves below; this NODE keeps just
the headline principles that orient a reader before they drill in.

**Repo:** [first-tree](https://github.com/first-tree-ai/first-tree)
&nbsp;·&nbsp; **npm:** [first-tree](https://www.npmjs.com/package/first-tree)

---

## Core Principles (Condensed)

Detailed coverage in [context-tree-model.md](context-tree-model.md) and
[task-skill-design.md](task-skill-design.md). The headline rules every
agent and human touching the tree must respect:

- **Decisions over execution detail.** The tree captures decisions,
  constraints, ownership, and cross-domain relationships. Implementation
  detail stays in source repos.
- **Decision + durability double test.** Every candidate fact must pass
  both before it lands as a tree node.
- **Default to not writing.** A missing node is a question; a noisy node
  is a trap. When in doubt, do not write.
- **Code is the ground truth.** When tree and code disagree, the default
  fix is to update the tree. `decisionLocksCode: true` reverses this for
  specific nodes that intentionally constrain code.
- **One source = one remote Tree PR/MR.** Bundling unrelated source-backed
  updates to a Git-backed Team Tree breaks owner-correct routing and rollback
  granularity. Local Context applies one source-backed live edit directly and
  has no PR/MR or rollback promise.
- **`first-tree tree verify` is the final structural gate.** Remote authoring
  must pass it before opening a PR/MR, and every Reviewer repair must pass it
  before commit and push; the pre-push hook and any explicitly installed CI
  provide additional Git-backed gates. Local readers and writers instead
  verify the full live Tree at their guarded completion boundary. Mechanical
  findings can be corrected directly; ownership or content-promotion findings
  still require the relevant human or source decision.

---

## Leaves

- **[agent-local-context.md](agent-local-context.md)** — Managed Agent-private
  Local Context authority, live-filesystem limits, and the one-way transition
  to Team remote Context.
- **[context-tree-model.md](context-tree-model.md)** — Data model rules:
  node anatomy, ownership tiers, soft_links discipline, the double test
  for what belongs, and the source-system boundary.
- **[task-skill-design.md](task-skill-design.md)** — Design contracts for
  the shipped task skills (`first-tree-read` for task-scoped reads,
  `first-tree-seed` for empty-tree bootstrap, `first-tree-write` for
  source-backed writes, `context-tree-review` for provider-aware pull request
  or merge request review, `context-tree-audit` for manual focused stored-tree
  health checks,
  `first-tree-welcome` for onboarding welcome / first-work /
  production-scan fix routing, and `first-tree-file-bug` for First Tree bug
  reporting, plus `first-tree-qa` for risk-tiered professional QA):
  hard rules each carries, cross-skill boundaries, and shared invariants.
- **[managed-source-freshness.md](managed-source-freshness.md)** — How the
  `context-tree` package keeps agents in every host on fresh Context from
  managed Git sources at low network cost: the read skill as the one sync
  contract, treeless partial clones, a shared fetch freshness window, and
  snapshot retention.
- **[external-byo-context.md](external-byo-context.md)** — External Claude
  Code and Codex Context integration: scoped multi-Team grants, exact SCOPE
  routing, session-only activation, live authority, thin provider adapters,
  exact-release Core loading, and the boundary with First Tree
  Agent/Chat/Session runtime.
- **[workspace-layout.md](workspace-layout.md)** — Managed
  single-workspace-rooted source projection: the manifest names the active
  remote or Local root, while live authority may also select none; discovery,
  coexistence, and launch-point rules keep those states coherent. BYO task
  snapshots are deliberately not workspaces.

---

## Initial Context Tree Build & CI/CD

**The initial tree is normally built with the agent in a dedicated setup
chat.** The Context tab opens that chat without requiring GitHub App
installation, a Web repo picker, or source-resource registration. Seed also
supports a clean invocation with one explicit Team, one task-local Tree path,
and concrete local or GitHub/GitLab source inputs; it never substitutes Web or
account-default Team state. In a managed workspace, a non-empty source manifest
remains authoritative and every declared clone must be readable. After human
review of the initial structure, Phase 2 may resume in a new process, agent, or
chat only from the current binding, merged durable Seed progress, and the same
canonical sources at their recorded exact commits.

**Validation CI is optional.** Only repositories that explicitly install the
validation workflow have a server-side CI backstop. Agents must pass
`first-tree tree verify` locally before opening an authoring PR/MR and after a
Reviewer repair before commit and push; without that workflow, they must not
assume a server-side validation gate exists.

---

## What This Domain Doesn't Own

- **The umbrella `first-tree` CLI shape.** Namespace routing, shell
  contract, channel-binary substitution, JSON envelopes, and
  cross-namespace behaviour live in
  [/system/cli/](../cli/NODE.md). The `tree` namespace
  surfaced below is one cell in that map.
- **Cross-product architecture.** Umbrella CLI shape, TypeScript-only
  implementation, the split local/Cloud runtime and identity boundary,
  forge-native coordination, issues-on-tree-repos, skill topology, generated
  briefing, installer payloads, and the "no runtime artefacts in source/tree repos" invariant live in
  [/system/architecture.md](../architecture.md).
- **Cloud collaboration platform.** Agent identity, runtime binding,
  chat fan-out, GitHub App, release channels — all
  live under [/system/cloud/](../cloud/NODE.md).
- **Agent behaviour delivery channels.** How the shipped skills, the
  per-agent briefing, and SessionStart hooks reach a running agent is
  owned by
  [/system/cloud/agents/agent-behavior-steering.md](../cloud/agents/agent-behavior-steering.md).
---

## `first-tree context` Namespace

`first-tree context enable`, `status`, `repair`, and `disable` own the
external provider integration and scoped Team-authorization lifecycle.
Installation does not grant Team authority: each Team-scoped Setup adds a
global or directory grant, or creates a non-persistent session candidate.
Every task resolves only the highest-priority authorized candidates through
their exact root SCOPE definitions before reading one selected Tree snapshot.
Persistent providers install only a thin discovery/lifecycle adapter;
canonical Read/Write Skills and Policy are loaded from the current immutable
exact CLI release. SessionStart supplies a neutral router rather than
preselecting a Team. Provider payload health is verified at setup/status and
once at each new task route; the selected exact snapshot and Write authority
then preserve that task's remaining membership, binding, receipt, and mutation
boundaries without repeating provider probes. Team repository resources are
not activation authority. The detailed boundary lives in
[external-byo-context.md](external-byo-context.md).

This namespace does not create a First Tree Agent, Chat, Computer, or runtime
session. It reuses the signed-in Client daemon and existing Computer
connectivity while keeping provider Plugin health as a separate local fact.

## `first-tree tree` Namespace

The `first-tree tree` namespace has nine subcommands: `read`, `write`, `seed`,
`init`, `verify`, `tree`, `local`, `review`, and `io`. `read` and `write` are underlying
explicit-Team snapshot and preflight primitives for managed/administrative
callers; External Skills loaded from the verified CLI release reach the same
authority only through hidden routed `context` bridges. `seed` reads one
explicit Team's current Admin
authority and binding without mutation; `init` is the sanctioned
provider-aware create-and-bind path for Context Tree setup; `verify` and `tree`
are the ordinary validation and hierarchy surfaces; `review` is the
GitHub-specific publisher for the configured Reviewer's App outcome; `io` is the
runtime-agent readback of durable Context Tree IO, whose recording model and
usage semantics belong to
[context-tab.md](../cloud/context-tree/context-tab.md) rather than this
domain. GitLab
review outcomes use the Reviewer's local forge identity and do not call this
subcommand.
Skill payload install is inlined into the client runtime (see
[/system/architecture.md § Skill Payload Shape](../architecture.md)).

| Command                  | Owner section                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `first-tree tree read`   | [task-skill-design.md § `first-tree-read`](task-skill-design.md#first-tree-read--task-scoped-tree-reader) |
| `first-tree tree write`  | [task-skill-design.md § `first-tree-write`](task-skill-design.md#first-tree-write--source-backed-write-workflow) |
| `first-tree tree seed`   | [task-skill-design.md § `first-tree-seed`](task-skill-design.md#first-tree-seed--empty-tree-bootstrap) |
| `first-tree tree init`   | [task-skill-design.md § `first-tree-seed`](task-skill-design.md#first-tree-seed--empty-tree-bootstrap) |
| `first-tree tree verify` | [task-skill-design.md § Shared Invariants](task-skill-design.md#shared-invariants) |
| `first-tree tree tree`   | [context-tree-model.md](context-tree-model.md) and this namespace section           |
| `first-tree tree local`  | [agent-local-context.md](agent-local-context.md)                                    |
| `first-tree tree review` | [task-skill-design.md § `context-tree-review`](task-skill-design.md#context-tree-review--provider-aware-forge-review) |
| `first-tree tree io`     | [context-tab.md](../cloud/context-tree/context-tab.md) |

`first-tree tree read` is the underlying explicit-Team authority and freshness
primitive for managed or administrative callers. It resolves the named Team's
current membership and binding online, strictly fetches the bound branch, and
publishes an exact, detached read-only snapshot. External BYO Skills loaded
from the verified CLI release do not call it directly; their Team selection
must pass through scoped grants, SCOPE routing, and `context snapshot`.

`first-tree tree write` is the underlying stateless explicit-Team authority and
freshness preflight, not an authoring or workflow state machine. It requires
the explicit Team, that Team's fixed exact read snapshot, and provider-specific
local forge authority:
the current human's linked GitHub identity for GitHub, or local `glab`
authentication against the exact current GitLab connection origin. The Server
resolves active membership, current binding, and current Context Reviewer; the
CLI then requires the live bound branch to remain at the snapshot commit and
leaves both local authoring and remote state untouched. The returned Reviewer
identity is diagnostic only.
After creating a GitHub pull request or GitLab merge request, the writer
performs the ordinary provider follow-after-create handoff from its task Chat,
then stops before Reviewer-Chat creation, App publication, repair, or merge.
For a bound GitHub Context Tree with an enabled, valid Reviewer and usable App
coverage, supported webhooks independently create or reuse the Server-reserved
Reviewer Chat and trusted run; the Reviewer owns local repair and merge, while
`tree review` is the only formal App-verdict surface. A disabled or unconfigured
Reviewer leaves the ordinary forge workflow in place. Once Reviewer automation
is configured, a degraded assignment, installation, or permission fails closed
until recovery rather than falling back to the writer or another local user.
For a bound GitLab Context Tree, a matching current inbound connection and
valid Reviewer enable the equivalent trusted MR run, but the Reviewer uses
local `git`/`glab` authority for notes, repair, push, and exact-head merge.
There is no App verdict, approval, or ruleset fallback. That ordinary-forge
fallback applies to managed Git-native authoring. External BYO authoring has no
such fallback: its hidden `context write-preflight` bridge reuses the same
provider/Reviewer authority contract immediately after routed Read, before the
agent presents an exact plan for fresh user confirmation. Confirmation gates
authoring and mutation, and the bridge runs again before push or PR/MR creation;
a failed preflight stops before the next mutation boundary.

The External provider Plugin does not expose these generic explicit-Team
commands directly. Its loader-resolved canonical Skills enter through guarded
`context` routes: `context route` returns the complete highest-priority grant
set and exact SCOPE data, `context snapshot` revalidates the chosen candidate,
and `context write-preflight` preserves that routed selection. The bridges then
reuse the underlying Tree authority contracts without accepting an arbitrary
Team override.

`first-tree tree seed` is the portable setup admission boundary. It requires
one explicit Team and reads current active Admin authority plus that Team's
bound or unbound state from the Server. It does not consult a Workspace
manifest, Web selection, account default, prior chat, or private cache, and it
does not create or change repository, binding, branch, review, Chat, or merge
state. Portable `tree init` uses the same explicit-Team boundary and preserves
an existing or concurrently created binding instead of replacing it. It
selects GitHub or GitLab from the intended safe repository, uses the
initiating admin's local native forge identity, and records an executable
provider only while the live binding and provider authority remain consistent.

`first-tree tree local resolve` is the managed-Agent guard for an
Agent-private live Local Context root. It accepts no caller-selected root,
requires explicit read or write intent, rechecks the active Agent identity and
live Team authority, and freezes Local after any remote observation. Read
intent refuses an existing invalid Tree; write intent may expose it only for
repair. The full authority and concurrency boundary lives in
[agent-local-context.md](agent-local-context.md).

`first-tree tree tree` owns the Context Tree hierarchy interpretation here.
Its ordinary mode accepts an optional directory path resolved relative to the
caller's current working directory, anchors rendering at the current Git repo
root, and keeps the repo-root-to-target ancestor branch visible while expanding
only the target subtree. Its explicit filesystem mode instead anchors at a
trusted non-symlink Tree root and performs no Git discovery, pull, branch,
snapshot, or attribution work; Local Read uses this mode only after the live
root guard succeeds. `-L` limits descendants below the target, not that
ancestor branch; `-P` may be combined with both path and depth and preserves
the valid ancestors needed to understand matched descendants.

Renderable nodes follow the Context Tree frontmatter contract: directories are
represented by their `NODE.md`, leaf nodes are ordinary Markdown files, and a
node is shown only when frontmatter has a non-empty `title` plus a non-empty
`owners` array. `description` is optional; `owners` is a validity and JSON
field, not human display text. Hidden/generated paths are skipped. The shell
contract, flags, human label format, stdout/stderr split, and JSON envelope
belong to [/system/cli/command-surface/](../cli/command-surface/NODE.md).

The harness role for in-chat agents is split between fourteen paths:

- missing-tree creation and binding in a dedicated setup chat → `first-tree tree init`
- structural validation → `first-tree tree verify`
- external BYO candidate routing → hidden `first-tree context route`
- external BYO task activation → hidden `first-tree context snapshot`
- external BYO source-backed write preflight → hidden `first-tree context write-preflight`
- underlying explicit-Team task snapshot → `first-tree tree read`
- underlying explicit-Team source-backed write preflight → `first-tree tree write`
- explicit-Team portable Seed admission → `first-tree tree seed`
- guarded Agent-private Local Context resolution → `first-tree tree local resolve`
- Git-backed or live-filesystem hierarchy browsing → `first-tree tree tree`
- trusted GitHub App review publication → `first-tree tree review`
- durable Context Tree IO readback → `first-tree tree io`
- trusted GitLab review outcome → the Reviewer's local `git`/`glab` workflow
- managed-workspace binding view → direct read of
  `<workspaceRoot>/.first-tree/workspace.json`

Manual binding changes, agent template lifecycle, repo automation, and
GitHub-side CI wiring remain operator actions. The `first-tree-seed` carve-out
owns only the missing-tree create-and-bind lifecycle for a live explicit Admin
and never authorizes member self-binding or replacement of an existing tree.
