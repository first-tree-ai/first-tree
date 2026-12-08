---
title: First Tree Architecture
description: "Current cross-product architecture for the First Tree CLI, Cloud platform, skill topology, and runtime boundaries."
soft_links: [/system/context-management/NODE.md, /system/cloud/NODE.md, /open-source/NODE.md]
---

# First Tree Architecture

Cross-product architecture spec for First Tree: the unified `first-tree` CLI under `apps/cli/`, the Cloud platform under `system/cloud/`, and the skill topology that guides agents through onboarding welcome routing, First Tree bug reporting, and professional QA. This document defines product responsibilities, shared runtime invariants, and the contract between the public command surface and runtime-delivered agent guidance. Implementation is TypeScript across the current CLI and Cloud packages; the CLI is one package artifact feeding npm publication and portable distribution. Context Tree management internals live in [system/context-management](context-management/NODE.md); Cloud platform internals live in [system/cloud](cloud/NODE.md).

**Repo:** [first-tree](https://github.com/first-tree-ai/first-tree)
**npm:** [first-tree](https://www.npmjs.com/package/first-tree)

## Public Surface

`first-tree` combines a local CLI shell with hosted Cloud services. The CLI
inventory is owned by [system/cli](cli/NODE.md); this table records the
cross-surface identity and mutation boundaries:

| Surface | Runtime | Actor identity | Writes |
| --- | --- | --- | --- |
| **Unified CLI** | Short-lived local commands plus daemon lifecycle | Operating user or active local Client identity, depending on the owner domain | Local configuration, provider operations, Team/agent/Chat API calls, and Context Tree binding commands |
| **First Tree Cloud** | Hosted API, webhook, and realtime services | Authenticated member, Client, Server service, or installed provider App according to the owning endpoint | Team/agent/binding administration, Chat delivery, provider event routing, App-published GitHub task replies, and documented compatibility initialization |

The Managed generated briefing and shipped skill family are one task-facing
layer on top of that command surface. The Client runtime installs bundled
Core Skills and effective Team Skills through one reconciler before a Managed
provider starts or resumes, and before a config-refreshed active turn uses a
changed Skill set. The reconciler writes only the active provider's native
workspace discovery root. The always-desired Core set is the same before and
after Context Tree binding:
`first-tree-welcome` (onboarding welcome / first-work routing, not tree-file
authorship), `first-tree-file-bug` (First Tree bug reporting through the
user's `gh` CLI), and `first-tree-qa` (risk-tiered professional QA). Context
Tree creation, connection, reads, and writes use the `context-tree-*` Skills
described below. The server-side Cloud initializer remains a supported
compatibility API for explicit callers, with capability-specific GitHub App
requirements and no current onboarding, `/context`, or Settings entry (see
[system/cloud/context-tree/binding.md](cloud/context-tree/binding.md)).

A coding agent outside First Tree uses a Context Tree through the
`@first-tree-ai/context-tree` package directly; First Tree has no separate
external-agent Context integration.

The Managed generated briefing is the always-present routing and
runtime-contract surface for First Tree Agents. It carries the Communication Principles, chat mechanics, asking
humans, GitHub and GitLab provider / entity-attention contracts, daemon
lifecycle guardrails, CLI namespace map, workspace / tree / source-repo
location rules, the shared Context Tree Policy baseline, and the First Tree
Family map. It is generated output, not a repo-local skill payload.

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
conflict and explicit `--rebind` move.

**Context Tree skills**

Context Tree reading, writing, creation, connection, cleanup, and migration
are the `context-tree-*` Skills from `@first-tree-ai/context-tree`, installed
into connected Claude Code and Codex workspaces at the pinned release. First
Tree ships no Context Tree Skills of its own; see
[context-management/](context-management/NODE.md).

**Onboarding task skill**

- **`first-tree-welcome`** — onboarding welcome / first-work routing. It
  decides whether the conversation should stay value-first, hand off to
  setup / binding work, or point at the Context Management skills.
  It does not replace the `context-tree-*` Skills for tree operations.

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
owns Chat delivery, provider webhook ingress, and the GitHub App credential.
The App publishes terminal GitHub task responses under the exact-recipient
authority defined in the
[delegate model](../product/work-model/delegate-model.md); every other
repository mutation remains attributable to the operating identity.

Consequences:
- Repository mutations retain the local user's ordinary permissions and audit
  identity.
- The App credential stays in Cloud and is never exposed to the agent runtime;
  Cloud stores no GitLab repository API credential.
- Cloud creates no automatic task for the bound Context Tree repository; tree
  work is ordinary local/user operation through `@first-tree-ai/context-tree`.

### Forges are durable coordination surfaces

Pull requests, merge requests, issues, comments, and reviews remain durable in
their source forge. First Tree follow state routes eligible GitHub and GitLab
events into Chats without replacing the forge record.

Consequences:
- Coordination is durable and multi-machine by default.
- Provider activity remains inspectable through its native forge UI.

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
3. **App mutation is limited to task replies.** The GitHub App publishes only
   recipient-bound terminal task replies; it creates no review verdict,
   approval, or merge. GitLab adds no hosted mutation.
4. **Local identity owns repository mutations.** Local `git`/forge credentials
   remain attributable for every commit, push, and merge.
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
implemented by `@first-tree-ai/context-tree` and run as ordinary local/user
operations.
The public CLI inventory and exact owner routes live in
[system/cli](cli/NODE.md).

### First Tree Cloud

Cloud owns Team and agent administration, repository binding, Chat delivery,
provider webhook ingress, and the GitHub App credential. These hosted APIs are
ordinary Cloud responsibilities; the App-mutation invariant above limits what
the App may publish and adds no corresponding GitLab provider credential or
mutation API.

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
[Public Surface](#public-surface). Always-present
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
- **Expose the App credential to the agent runtime** — would erase the
  Server authority gate and expand credential exposure beyond task-reply
  publication.
- **Inject skills / `AGENTS.md` into the tree repo or source repos** — every clone of either repo would then carry agent-runtime fixtures that any reader (human, second agent, CI job, a fresh `git clone` by a tree reviewer) might pick up as live runtime context. Provenance becomes ambiguous (which copy of a skill is canonical — the repo copy, the briefing copy, or the runtime-installed one?), tree / source PRs collect unrelated runtime churn, and cleanup needs synchronised changes across multiple repos. Keeping runtime artefacts at the agent's startup cwd avoids the leak.

---

## Out of Scope

- Release cadence and version-increment policy.
- 0.x → 1.x deprecation windows for user-facing commands.
- Exhaustive command flags and implementation-level package structure.
