---
title: First Tree Architecture
description: "Current cross-product architecture for the First Tree CLI, Cloud platform, skill topology, and runtime boundaries."
soft_links: [/system/context-management/NODE.md, /system/cloud/NODE.md, /open-source/NODE.md]
---

# First Tree Architecture

Cross-product architecture spec for First Tree: the unified `first-tree` CLI under `apps/cli/`, the Cloud platform under `system/cloud/`, and the skill topology that guides agents through context reading, source-backed tree writing, empty-tree seeding, Context Tree review, focused stored-tree audit, onboarding welcome routing, First Tree bug reporting, and professional QA. Writers perform ordinary provider follow after creating a pull request or merge request and stop before review; supported GitHub and GitLab webhooks independently create the trusted Context Reviewer run for the bound tree. GitHub keeps the App-published review contract through `first-tree tree review`; GitLab has no synthetic approval or App verdict, and the Reviewer's local identity owns its notes, repair, push, and exact-SHA merge. This document defines product responsibilities, shared runtime invariants, and the contract between the public command surface and runtime-delivered agent guidance. Implementation is TypeScript across the current CLI and Cloud packages; the CLI is one package artifact feeding npm publication and portable distribution. Context Tree management internals live in [system/context-management](context-management/NODE.md); Cloud platform internals live in [system/cloud](cloud/NODE.md).

**Repo:** [first-tree](https://github.com/first-tree-ai/first-tree)
**npm:** [first-tree](https://www.npmjs.com/package/first-tree)

## Public Surface

`first-tree` combines a local CLI shell with hosted Cloud services. The CLI
inventory is owned by [system/cli](cli/NODE.md); this table records the
cross-surface identity and mutation boundaries:

| Surface | Runtime | Actor identity | Writes |
| --- | --- | --- | --- |
| **Unified CLI** | Short-lived local commands plus daemon lifecycle | Operating user or active local Client identity, depending on the owner domain | Local configuration, provider operations, Team/agent/Chat API calls, and ordinary Context Tree commands |
| **External BYO Context** | Claude Code or Codex with per-Team global, directory, or session-only authorization and per-task SCOPE routing | Signed-in member plus local provider/forge identity; never a First Tree Agent identity | Local Plugin/grant or ephemeral session state, Context Tree reads, and Reviewer-gated Tree PR/MR authoring |
| **Context Review** | Active Reviewer session plus First Tree Cloud | Active Reviewer authorizes; GitHub App publishes the GitHub verdict; local operating identity owns forge mutations | GitHub publishes one App-backed PR verdict through `tree review`; GitLab uses local MR notes and exact-SHA merge; repair, push, and merge remain local forge operations |
| **First Tree Cloud** | Hosted API, webhook, and realtime services | Authenticated member, Client, Server service, or installed provider App according to the owning endpoint | Team/agent/binding administration, Chat delivery, provider event routing, trusted-run state, and documented compatibility initialization |

The Managed generated briefing and shipped skill family are one task-facing
layer on top of that command surface. The Client runtime installs bundled
Core Skills and effective Team Skills through one reconciler before a Managed
provider starts or resumes, and before a config-refreshed active turn uses a
changed Skill set. The reconciler writes only the active provider's native
workspace discovery root. The always-desired Core set is the same before and
after Context Tree binding:
`first-tree-welcome` (onboarding welcome / first-work routing, not tree-file
authorship), `first-tree-seed` (from-zero tree bootstrap),
`first-tree-file-bug` (First Tree bug reporting through the user's `gh` CLI),
`first-tree-read` (task-scoped tree reads), `first-tree-write`
(source-backed tree edits), `context-tree-review` (provider-aware Context
Tree pull request or merge request review with local repair and merge), `context-tree-audit` (manual, focused
binding-branch tree health audits), and `first-tree-qa`
(risk-tiered professional QA). Installing the full small set
everywhere keeps the
agent's routing surface stable when a tree is created mid-session; the
generated briefing and Tree Location select the managed workspace path, while
External loader-resolved Skills use the provider's grants, exact SCOPE route,
and hidden snapshot/write-preflight bridges. An External BYO write starts from that routed
exact snapshot and a fresh human-confirmed plan rather than accepting an
explicit Team override, workspace manifest, or prior managed-session context.
Portable Seed remains the explicit-Team exception: it takes one Team and concrete
source inputs, uses `tree seed` for current Admin and binding admission, and
reaches missing-tree creation and binding only through `tree init`; it does not
derive authority from Web or account-default Team state. The normal managed
entry remains the dedicated setup chat, where `first-tree-seed` creates, binds,
and seeds the tree from zero through the same CLI boundary. The server-side
Cloud initializer remains a supported
compatibility API for explicit callers, with capability-specific GitHub App
requirements and no current onboarding, `/context`, or Settings entry (see
[system/cloud/context-tree/binding.md](cloud/context-tree/binding.md)).
Those requirements do not gate the setup-chat path. Outside that explicit
build path, a managed runtime never treats an unbound response as permission
to create or bind a Team repository: authoritative unbound selects the
Agent-private Local source only before any remote observation, while unknown
or invalid authority selects none. A caller that specifically needs Team
remote binding still surfaces the unbound state to a human/operator.

External provider integration is a separate delivery model, not a second
Managed runtime. Global and directory authorization share one user-scoped thin
Claude Code or Codex Plugin; session-only authorization uses verified loader
commands with no Plugin, Hook, or persistent grant. The thin Plugin owns stable
discovery and provider lifecycle adapters only. Each task loads canonical Core
Skills and Policy from the current immutable exact CLI release, then selects
among only the applicable Team grants by reading their exact root SCOPE
definitions before any other Tree content. SessionStart injects a neutral
router rather than a Team. The provider session has no First Tree Agent, Chat,
Inbox, presence, or `(Agent, Chat)` session identity. Detailed activation and
lifecycle constraints live in
[external-byo-context.md](context-management/external-byo-context.md).

The Managed generated briefing is the always-present routing and
runtime-contract surface for First Tree Agents. It carries the Communication Principles, chat mechanics, asking
humans, GitHub and GitLab provider / entity-attention contracts, daemon
lifecycle guardrails, CLI namespace map, workspace / tree / source-repo
location rules, the shared Context Tree Policy baseline, and the First Tree
Family map. It is generated output, not a repo-local skill payload. Managed
repo-local Skills apply that baseline to concrete workflows instead of owning
the common Context Tree model themselves. External providers resolve the same
canonical Policy and Read/Write Skill sources through a versioned loader
against the current immutable exact CLI release. Their persistent Plugin stays
a stable discovery/lifecycle adapter, while the activation envelope carries
only neutral scoped-routing and external-runtime boundaries.

GitLab provider actions stay on the current user's native `glab` identity, but
provider actions and First Tree chat attention are separate contracts. For an
in-scope Issue or Merge Request, the generated briefing makes URL-based
`first-tree gitlab follow` the default post-create attention action. That
declaration is local, pending-capable, and inbound-only; it neither calls
GitLab nor validates the entity live. Native GitLab subscriptions affect only
the authenticated account's personal notifications and are used only when the
human explicitly asks for them. A chat's manual follow ends only on an explicit
human request, while independently authorized reviewer, assignee, or mention
routing remains eligible. GitLab attention shares the one-line-one-room
conflict and explicit `--rebind` move. Bound-tree merge requests may also
receive a trusted Context Reviewer run through the current inbound connection,
but they do not inherit the GitHub App publication or approval path.

**Context-management task skills**

1. **`first-tree-read`** — task-scoped Context Tree read workflow. External BYO first resolves the complete highest-priority authorized candidate set through exact root SCOPE content, asks when selection is blocked or ambiguous, and uses one exact read-only snapshot of the chosen candidate for the task. Managed workspaces instead resolve remote, Local, or none: remote reads use the manifest-backed clone with pull-before-selector freshness, Local reads use the guarded live filesystem with authority and validity checks at completion, and none disables only Tree-dependent work. Every usable source uses the hierarchy command for focused discovery, and Read never repairs an existing invalid Tree.
2. **`first-tree-seed`** — one-time bootstrap workflow for an empty Context Tree, through either the normal managed setup chat or a clean explicit-Team portable invocation.
3. **`first-tree-write`** — source-backed write workflow. It is loaded for an explicit Tree-write request or when the standing route classifies a concrete durable artifact — for example, a PR/MR, forge Issue, design doc, meeting or decision note, commit discussion or review thread, or pasted source. Implementation-only artifacts do not select the workflow, and no source artifact means no write task. The Skill's source gate remains broader than this generic route, including completed source changes admitted by explicit intent and Audit findings admitted through the dedicated Maintenance handoff. It owns target selection, source filtering, the write gate, current-state prose rules, ownership gates, verification, and PR/MR preparation. After creating the pull request or merge request it performs the ordinary provider follow-after-create attention handoff, then stops before review dispatch, repair, publication, or merge. For an eligible GitHub Context Tree PR or GitLab Context Tree MR, the matching supported webhook independently creates or reuses the Server-reserved Reviewer Chat and trusted run.
4. **`context-tree-review`** — provider-aware Context Tree review workflow. It validates before semantic review and may repair a same-repository branch with the Reviewer's local forge identity. GitHub publishes a formal App verdict through `first-tree tree review` and may then perform one response-head-bound local merge; GitLab publishes no approval and instead uses local notes plus one exact-SHA merge. The configured Reviewer remains the review authority and audit identity in both paths.
5. **`context-tree-audit`** — manually triggered, focused audit of stored normal content on a stable snapshot of the actual binding branch. The forge default branch is not a substitute. Audit validates before semantic inspection and records evidence and confidence for each finding. Plain audits are report-only; explicit Maintenance may route safe local fixes through `first-tree-write` as a matching-provider draft pull request or merge request, with GitLab merge requests followed into the task Chat, while uncertain or authority-bound findings remain non-mutating unless their follow-up is separately authorized.

**Onboarding task skill**

- **`first-tree-welcome`** — onboarding welcome / first-work routing. It
  decides whether the conversation should stay value-first, hand off to
  setup / binding work, or point at the Context Management skills.
  It does not replace `first-tree-read`, `first-tree-seed`,
  `first-tree-write`, or `context-tree-audit` for tree operations.

**Quality task skill**

- **`first-tree-qa`** — repository-independent professional QA. It selects the
  lowest-cost tier and narrowest credible validation boundary that can support
  the requested conclusion: deterministic tests, focused local product
  behavior, or full isolated qualification. `full-isolated` strengthens
  isolation without automatically broadening validation: `QA READY` covers
  affected and critical adjacent surfaces, and every product surface
  initializes only for explicit release-wide qualification. In the First Tree
  repository, `@first-tree/qa` is the authority for concrete tier criteria,
  current commands, environments, cases, evidence, and reporting assets.

---

## Runtime Model

### Local work with a narrow Cloud boundary

Ordinary repository work and agent-side Context Tree inspection run on
human-owned machines with the operating user's local `git` and native forge
credentials and tooling (`gh` for GitHub, `glab` for GitLab). First Tree Cloud
owns Chat delivery, provider webhook ingress, trusted Context Reviewer runs,
and the GitHub App credential used by `tree review`. For Context Review, the
App identity publishes the GitHub verdict; GitLab
review outcomes and every local repair, push, or merge remain attributable to
the operating identity. Separately, the App publishes terminal GitHub task
responses under the exact-recipient authority defined in the
[delegate model](../product/work-model/delegate-model.md).

Consequences:
- Repository mutations outside App review publication retain the local user's
  ordinary permissions and audit identity.
- The App credential stays in Cloud and is never exposed to the agent runtime;
  Cloud stores no GitLab repository API credential.
- Cloud accepts GitHub review publication only through the active trusted
  Reviewer runtime. GitLab uses the same trusted-run authority for local
  mutations but has no Cloud review-publication endpoint; other tree commands
  remain ordinary local/user operations.

### Forges are durable coordination surfaces

Pull requests, merge requests, issues, comments, and reviews remain durable in
their source forge. First Tree follow state routes eligible GitHub and GitLab
events into Chats without replacing the forge record. Context Review has one
provider-specific service boundary: for GitHub, `first-tree tree review` calls
First Tree Cloud, which validates the trusted run and uses the GitHub App to
publish the canonical pull-request review. GitLab has no equivalent hosted
publication; its Reviewer uses local `git` and `glab` against the exact live
connection and merge-request head.

Consequences:
- Coordination is durable and multi-machine by default.
- Provider activity remains inspectable through its native forge UI.
- GitLab attention and automatic Context Review share inbound connection
  authority but remain independent from the GitHub App-only publication path.

### Issues live on tree repos, not code repos

Tree repos are the coordination layer (decisions, ownership, cross-repo context); code repos are the implementation layer. Cross-cutting tasks and tasks that reference tree-node decisions belong in the tree repo because:

- The task references tree state.
- Its resolution may span multiple code repos.
- Its ownership and review-routing context comes from tree-node `owners`, while
  repository merge governance uses the bound forge's configured review and
  approval controls.

Filing into the code repo would scatter cross-cutting work and break owner-driven review.

---

## Architectural Invariants

Enforced at code review; violations block merges.

1. **One published CLI shell.** `apps/cli/src/cli/index.ts` directly registers
   the current commands and namespaces in one channel-aware Commander program;
   `apps/cli/src/commands/` owns command registration and `apps/cli/src/core/`
   owns reusable shell/runtime logic.
2. **Channel identity initializes first.** The CLI installs its channel home,
   binary, and client binding before config or runtime modules can observe
   defaults.
3. **Context Review has one hosted GitHub-mutation boundary.** Within the
   local product-to-product review flow, direct IPC and shared-filesystem
   channels remain rejected: `tree review` calls First Tree Cloud solely for
   trusted GitHub App review publication. GitLab adds no hosted approval,
   note, or merge mutation; its webhook only establishes the trusted run. This
   does not constrain Cloud's separate admin, binding, initialization, Chat,
   snapshot, or other documented HTTP/API responsibilities.
4. **Identity remains split by provider.** The configured Reviewer and trusted
   runtime authorize review. GitHub records the formal verdict through the App;
   GitLab records notes and merge through the Reviewer's local `glab` identity.
   Local `git`/forge credentials remain attributable for every repair, push,
   and merge.
5. **Help surfaces are read-only.** `first-tree ... --help` and
   `first-tree <namespace> <subcommand> --help` render usage without starting
   daemons or mutating local, Cloud, or forge state.
6. **Runtime artefacts stay outside content repos.** Generated briefings,
   session context, hooks, and installed skills live under the agent runtime;
   Context Tree and source repositories contain only their durable content.

---

## Product Boundaries

### CLI and Context Tree

Implementation lives in [system/context-management](context-management/NODE.md).
Context Tree management is one product domain among the First Tree surfaces,
with ordinary local/user operations plus the narrow GitHub Cloud/App review-
publication boundary and inbound GitLab trusted-run boundary described above.
The public CLI inventory and exact owner routes live in
[system/cli](cli/NODE.md).

### First Tree Cloud

Cloud owns Team and agent administration, repository binding, Chat delivery,
provider webhook ingress, trusted Reviewer runs, and the GitHub App credential.
These hosted APIs are ordinary Cloud responsibilities; the Context Review
invariant narrows the App-backed GitHub review mutation exposed to an agent
session and adds no corresponding GitLab provider credential or mutation API.

---

## Skill Payload Shape

Managed Skill projection has one Client-owned reconciliation boundary for
complete bundled Core Skill directories and effective Cloud Team Skill
directories. Core Skills preserve their bundled directories, including
`SKILL.md`, `VERSION`, optional provider metadata such as `agents/openai.yaml`,
and supporting files. A bundle-backed Team Skill likewise preserves its
complete authoritative attachment directory, so scripts, references, binary
assets, and other supporting files reach the provider-native target together.
Cloud retains derived inline fields for rolling compatibility, but a modern
Client treats a present attachment descriptor as authoritative and does not
reconstruct an inline-only fallback. Legacy bundle-less Team Skills remain
readable through the inline projection while they are converted. The
always-desired Core family and its installation rationale are defined in
[Public Surface](#public-surface). Release artifacts also carry mutually
exclusive private Local variants for `first-tree-read` and
`first-tree-write`. Managed projection selects the remote or Local payload
under the same public identity as part of the Workspace's single Context-source
publication; it never exposes both variants to one provider route. Whether a
read/write workflow can act depends on the selected managed remote/Local/none
source or an external Team's live binding and exact task snapshot, not on
whether a payload directory exists. Always-present
collaboration rules, runtime rules, and the shared Context Tree Policy live in
the generated briefing, not in a special top-level skill payload.

The active runtime selects exactly one workspace-native root: Claude SDK and
TUI use `.claude/skills`, Amp, Codex, and Pi use `.agents/skills`, Cursor uses
`.cursor/skills`, Grok uses `.grok/skills`, Kimi uses `.kimi-code/skills`, and
OpenCode uses `.opencode/skills`. Provider switches settle the new projection
before retiring recorded old-provider targets. The Client may update or remove only
targets whose persisted state proves First Tree ownership; unmanaged same-name
content is preserved, with Team Skills receiving a deterministic alternate
name when safe. Source revision plus the complete final installed digest
drives convergence, so supporting-file drift is not hidden by unchanged
catalog metadata. Server admission and Client materialization share one
portable bundle and manifest contract. Every owned target is verified again
before provider publication; a target that cannot be verified or moved out of
discovery blocks provider start, resume, or the next affected turn.

External Claude Code and Codex do not receive that Managed family or another
complete Core copy. Persistent global/directory authorization uses a
provider-managed user-scope thin Plugin with stable Skill descriptions,
activation and SessionStart adapters, and versioned loader calls. Session-only
authorization receives only verified loader commands for the current
conversation. Each task resolves canonical Read/Write and Policy paths from the
current CLI's immutable exact-release root after release, containment, and
digest verification. Core-only CLI upgrades therefore take effect without
Plugin reinstall, reload, or repeated Hook trust; only adapter bytes or loader
protocol changes advance the independent adapter lifecycle. Provider-specific
differences stay limited to discovery, lifecycle, and consent mechanics while
the underlying authority and workflow rules remain shared.

---

## Agent Runtime Artefacts Live at the Agent's Startup Cwd

Runtime artefacts and prompt channels that drive agent behaviour — the shared
briefing (`AGENTS.md` + `CLAUDE.md` symlink), provider/session Current Chat
Context prompt, trusted per-message contracts, agent runtime hooks (Claude /
Codex `SessionStart`), and the active provider-native Skill root — are owned
from the agent's working directory. The briefing carries stable agent/org
content and is rewritten by the runtime on session start / resume; per-chat
Current Chat Context is injected through the provider/session prompt path
instead of being stored in that shared file; a trusted per-message contract is
synthesized for one server-validated inbound relation and expires with that
turn rather than entering Chat history or the stable prompt stack; Skill
payloads reconcile in-process before provider use; agent runtime hooks ride the
same channel.

Tree repos and source repos store **content** (tree nodes, code), not runtime artefacts; their clones must never carry runtime fixtures a human or a second agent could load as if they were live context. The channel layering, cross-cutting constraints, and operational rules behind this split live in [system/cloud/agents/agent-behavior-steering.md](cloud/agents/agent-behavior-steering.md).

---

## Rejected Alternatives

- **Separate packages per CLI namespace** — would fragment one user-facing
  command surface and its channel/update lifecycle without adding a durable
  product boundary.
- **Expose the App credential to the Reviewer runtime** — would erase the
  Server authority gate and expand credential exposure beyond publication.
- **Inject skills / `AGENTS.md` into the tree repo or source repos** — every clone of either repo would then carry agent-runtime fixtures that any reader (human, second agent, CI job, a fresh `git clone` by a tree reviewer) might pick up as live runtime context. Provenance becomes ambiguous (which copy of a skill is canonical — the repo copy, the briefing copy, or the runtime-installed one?), tree / source PRs collect unrelated runtime churn, and cleanup needs synchronised changes across multiple repos. Keeping runtime artefacts at the agent's startup cwd avoids the leak.

---

## Out of Scope

- Release cadence and version-increment policy.
- 0.x → 1.x deprecation windows for user-facing commands.
- Exhaustive command flags and implementation-level package structure.
