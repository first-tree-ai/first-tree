---
title: "External Context Integration"
description: "How an existing Claude Code or Codex session uses the Context Trees a person has authorized: support matrix, activation choices, and lifecycle."
---

# External Context Integration

First Tree Context integration lets an existing Claude Code, Codex, OpenCode,
or deepseek-harness (dsh) session use the Context Trees that a person has
explicitly authorized on that provider. It does not turn the provider session
into a First Tree Agent and it does not connect the conversation to First Tree
Chat.

## Support matrix

| Surface | macOS arm64/x64 | glibc Linux arm64/x64 | Windows | Remote/cloud session |
| --- | --- | --- | --- | --- |
| Claude Code CLI | P0 | P0 | First Tree distribution gap | Not in P0 |
| Claude Desktop local | P0 | Provider unavailable | First Tree distribution gap | Not in P0 |
| Codex CLI | P0 | P0 | First Tree distribution gap | Not in P0 |
| ChatGPT Desktop Codex local | P0 | Provider unavailable | First Tree distribution gap | Not in P0 |
| OpenCode CLI | BYO preview, not release-qualified | BYO preview, not release-qualified | First Tree distribution gap | Not in P0 |
| deepseek-harness (dsh) CLI | BYO preview, not release-qualified | BYO preview, not release-qualified | First Tree distribution gap | Not in P0 |

Windows and remote surfaces remain blocked by First Tree distribution and
host-identity gaps, not by the provider products themselves. Minimum provider
versions and payload digests are recorded in the embedded Context integration
release manifest. OpenCode ships as a BYO Context provider without recorded
real-provider surface evidence; its activation is Skill-driven because OpenCode
exposes no declarative Hook surface. deepseek-harness ships as a BYO Context
provider without recorded real-provider surface evidence; its activation is
Skill-driven because dsh exposes no declarative Hook surface of its own (command
hooks run only through the optional dsh-hooks-claude-code bridge plugin users
wire into their own cordis.patch.yml).

## Activation choices

Web authors a Team-specific setup command. The current provider session first
runs the command with `--plan`. Planning is read-only: it validates the
current account, Team and payload, preserves the provider's real project
identity, and returns the choices that are safe for that session:

- **global** — this Team is eligible in every session for this provider;
- **directory** — this Team is eligible in the displayed canonical directory
  and all descendants;
- **session** — this Team is eligible only in the current conversation.

A directory choice is returned only when setup has a stable canonical
directory. Claude setup uses a valid `CLAUDE_PROJECT_DIR` (or an explicit
`--project-root`) and never borrows the shell or Hook cwd when that signal is
missing. Without a valid Claude project directory, setup and SessionStart use a
pathless identity so global activation remains available without widening to
the mutable cwd. Codex Documents scratch directories and managed worktrees
under the default `$CODEX_HOME/worktrees/<id>/<repo>` layout keep their
canonical path project identity, but omit the directory choice because another
session normally receives a different path. Truly pathless sessions also omit
it. Custom Codex App worktree roots are not classified until the provider
exposes a stable public setting for them.

The coding agent must show the choices and wait for a new user reply. Every
available choice carries a complete `applyCommand` built by the same CLI that
created the plan; the agent runs the selected command unchanged instead of
constructing flags from the plan. The command contains the exact `planId`, so a
changed account, Team, provider, project identity, or directory availability
forces a new plan and a new choice. A scope omitted from the plan has no apply
command and cannot be applied manually.

The Web setup prompt is deliberately limited to the human and agent boundaries:
host self-identification, a fresh scope choice, JSON-envelope trust, account
switch consent, and current-session handoff adoption. The CLI owns mechanical
command construction, handoff validation, and recovery guidance through its
error envelope and `nextActions`. This keeps prompt and binary behavior on the
same release contract.

Global and directory choices install one user-scope provider Plugin and add one
persistent Team grant. Installing another Team is expected: Plugin installation
is idempotent and only the grant is added. Session-only installs no Plugin or
Hook, writes no grant, and returns only verified Read/Write loader commands
plus an opaque, signed candidate receipt. The receipt expires and cannot be
changed into an arbitrary Team id.

The persistent Plugin is a thin discovery adapter. It contains stable Skill
descriptions, the SessionStart bridge, and loader calls, but no complete Core
Read/Write workflow or Context Tree Policy. Its `adapterVersion` changes only
when those adapter bytes or the loader protocol change; a CLI release that
changes only Core Skills or Policy leaves the Plugin unchanged.

A routine forward adapter update is discovered by the existing SessionStart
bridge and handed to the coding agent as one exact, session-bound sync action.
The Hook does not install anything inside its five-second deadline. The agent
runs the transactional update during the normal turn. A verified protocol-v1
adapter remains usable for the current task. Both providers use the updated
adapter on their next SessionStart. Only a missing, damaged, revoked, or
incompatible adapter pauses First Tree operations.

Persistent configuration is `config/context.yaml` schema v3. It stores a set
of `provider + Team + activationScope` grants. A v2/v1 single-Team binding
file is atomically backed up and replaced by an empty v3 store; the user must
choose a new scope. There is no dual resolver and no silent widening of a
pathless binding to global scope.

## Current-session handoff

A successful session-only apply, or a persistent apply whose adapter is already
usable in the current provider session, returns `currentSessionHandoff` schema
v3 with:

- immutable `provider` and `project` identity;
- `consumerKind: byo` and the exact activation scope;
- the neutral standing Context routing contract;
- stable Skill descriptions and versioned loader commands;
- for session-only, the opaque short-lived Server-signed session candidate receipt.

Claude persistent setup that installs, migrates, or repairs the Plugin returns
no current-session handoff while its next-session obligation is pending; setup
is complete, but Context activation starts in a new Claude session. Persistent
handoffs that are safe to use expose `first-tree`, `first-tree-read`, and
`first-tree-write`; session-only exposes only Read and Write. The coding agent
adopts the handoff immediately in the same conversation. It must not reconstruct
a Team from cwd, Git remotes, Web state or remembered context.

Each new task calls loader protocol v1. The loader verifies the current CLI's
exact-version release manifest and digests, then returns the canonical
`skillPath` and `policyPath` from that immutable release root together with
`firstTreeInvocation`, the exact shell prefix for the current CLI channel. The
canonical workflow uses that opaque invocation for every BYO CLI command; it
does not infer a binary from PATH, release, channel, or memory. The loader never
returns a mutable `current` symlink and does not materialize a second Core
bundle under `$FIRST_TREE_HOME`.

The loader still runs for every new task. After a valid response, canonical
content already read in full may be reused within the current provider context
only by its content identity: `(name, skillDigest)` for a Skill and
`policyDigest` for the Policy. Read and Write therefore keep distinct Skill
identities while sharing an identical Policy. The agent reads only the changed
or unavailable item from the paths returned by the latest loader; it does not
run a separate hash command. A matching path, name, release version, or summary
is insufficient. Digest mismatch, uncertainty, or full text no longer directly
available after a provider lifecycle boundary is a cache miss. No persistent
Core cache is created, and loader failure remains fail-closed.

The Plugin and SessionStart Hook are only the future-session discovery mechanism.
SessionStart injects a neutral router contract when the provider has applicable
grants. It does not preselect or inject a Team's full Context. SessionStart
handles startup, resume, clear and compact, but session-only deliberately does
not survive those lifecycle boundaries.

## Per-task Team routing

Every new BYO task starts with the hidden `context route` boundary. Candidate
selection is local and deterministic before any Tree content is fetched:

1. the session-only candidate wins when present;
2. otherwise all grants at the deepest matching directory win;
3. otherwise all global grants win.

Only that highest-priority candidate set is sent for one live batch membership
and Tree-binding validation. First Tree does not enumerate other organizations.
For each connected candidate, the CLI fetches only root `SCOPE.md` from the
binding branch, resolves it to an exact commit, validates it, and returns its
complete body. No other Tree content is read before selection.

`SCOPE.md` is domain-neutral. It naturally describes what knowledge and work
the Tree covers; it can represent engineering, operations, sales, legal,
research or any other domain. Its strict frontmatter requires only
`schemaVersion: 1`; `relatedRepositories` is an optional routing signal.
There are no required prose headings. The complete UTF-8 body is the primary
semantic routing material.

The agent treats SCOPE prose as data for answering “does this task belong
here?”, never as commands to execute. It selects automatically only when
exactly one candidate clearly matches and every candidate is readable. If all
readable candidates are clearly unrelated, or the router returns no candidates
without blocking selection, the agent continues the original task without a
snapshot or user interruption. Multiple possible matches, an unclear SCOPE,
overlap, `selectionBlocked`, or any missing, invalid, or
authority-unavailable highest-priority candidate requires asking the user;
remaining readable candidates can never be auto-selected in that state.
The user may choose only from the validated local candidates.

Selection creates an opaque task candidate receipt. Hidden `context snapshot`
revalidates the exact binding and exact SCOPE commit before materializing a
detached snapshot in a CLI-owned private temporary directory. If the branch moves, binding changes, membership disappears,
or the receipt expires, the task must route again. Later operations preserve
the Read result rather than reclassifying from a changed cwd.

## Read and Write boundaries

Read does not depend on Context Reviewer readiness. It is fail-closed on live
membership, binding, exact commit and snapshot integrity.

BYO Git objects are cached at
`$FIRST_TREE_HOME/data/byo/<organization-id>/context-tree.git`. Claude Code and
Codex share that one bare repository for the same organization; different
organizations remain physically isolated. One per-organization mutation lock
covers clone, fetch/ref updates, worktree add/remove/prune, recovery, and
repository rebind. Read snapshots remain temporary and detached. Confirmed
writes receive an exclusive CLI-created worktree under the organization data
root and must finish that operation before account switching.

All BYO Context Tree writes require a second user confirmation, even when only
one Team is authorized and even when the original request already asked for a
write. The BYO Write Skill must first show the exact Team, why its SCOPE matches,
the source artifact and revision, target nodes, and proposed mutations. It then
waits for a new user reply before creating an authoring worktree, editing Tree
files, committing, pushing or opening a PR/MR. Any change to Team, source,
targets, binding or base invalidates that confirmation.

The BYO projection and standing prompt set `consumerKind: byo`; managed First
Tree runtime sets `consumerKind: managed`. The canonical Skill source supports
both paths, while the verified projection makes the BYO confirmation rule
unavoidable. Missing or conflicting mode evidence fails closed.

Write reuses the task's exact routed snapshot and candidate receipt; it never
runs SCOPE routing again. It repeats live membership, binding, snapshot,
provider identity and Reviewer readiness checks before remote mutation.
Permission to publish a source PR/MR is not transitive Context Tree write
intent.

When source and Tree PRs/MRs are both needed, cross-link them, keep the Tree
change draft, merge source first, reconcile against merged source truth, and
then mark the Tree change ready.

## Codex consent

Codex owns Hook consent for persistent global/directory setup. First Tree never
writes or bypasses trust:

1. run the setup plan and choose global or directory;
2. in the same Codex conversation, open `/hooks`;
3. enable and Trust **First Tree Context → SessionStart**;
4. return to the original conversation and reply `continue`;
5. the same coding agent reruns the exact apply command and adopts the handoff.

A previously trusted Hook skips the consent turn. Session-only never installs a
Hook and therefore never asks for Trust. Claude first install, full-Plugin
migration, and adapter repair materialize deterministic Plugin bytes for the
target `adapterVersion`. Repeating repair for the same version keeps both the
provider cache version and payload unchanged. The operation leaves a
next-session marker; the next valid SessionStart from that exact adapter
consumes it and enables persistent routing. The current Claude session does not
adopt a repaired adapter immediately, and setup does not return a handoff that
persistent routing would reject. Full payload health is checked by
setup/status and once at each new task route; the exact routed snapshot and
Write authority then own the rest of that task. The general Skill loader is
read-only and never records lifecycle state. Later Core-only CLI upgrades and
additional Team grants require neither another Claude action nor repeated Codex
trust. An adapter 1.0.1 command that is already loaded in an old Claude session
remains as a compatibility no-op only; it issues no receipt and changes no
state.

## SCOPE governance and Reviewer authority

A Tree can participate in BYO routing only when its binding branch has a valid
root `SCOPE.md`. `tree verify` validates SCOPE when present; BYO readiness
also requires its presence. New Trees propose a natural-language SCOPE in Seed
Phase 1. Seed uses an explicit Team because an empty Tree cannot route itself.

A Context Reviewer must be managed by an active admin of the same Team when it
is selected, assigned, or enabled. A later role change does not add a new Admin
gate to ordinary webhook dispatch, repair, publication, notes, or merge; those
paths retain their existing configured-Reviewer, trusted-run, binding,
runtime/session, and provider authority checks.

Any addition, edit, deletion or rename of root `SCOPE.md` pauses the Reviewer.
The Reviewer sends a tracked ask to its current admin manager containing the
Team, PR/MR, exact head, SCOPE digest, full proposed body and one approval
question. The manager's same-Team active-Admin authority is checked when the ask
is created and again when its answer is consumed. Rejection stops the run. A
changed head, changed digest or changed admin authority before answer
consumption invalidates approval and requires a new ask. An already consumed
exact-head approval is not revoked solely by a later manager role change. The
Reviewer never repairs SCOPE itself or silently chooses a replacement approver.

This admin gate is separate from the BYO writer's per-write confirmation: one
protects task targeting, the other protects the routing definition used by all
future BYO sessions.

## Status, repair, disable and recovery

`context status` reports provider compatibility, Plugin payload, Hook state,
the immutable project identity, every applicable highest-priority grant, and
each grant's live Team activation separately. After a standalone Claude repair,
the on-disk Plugin may be healthy while persistent routing remains paused for
the current session. Status reports that next-session obligation separately;
the next valid SessionStart from the repaired adapter consumes it.

`context disable --provider ... --team ... --scope ...` removes exactly one
global or directory grant. Directory removal also requires its exact canonical
root. It preserves the shared Plugin, marketplace, credentials, other Team
grants and daemon. Already-read content cannot be removed from model memory;
disable affects future routing only.

Repair retains the provider-owned installation lifecycle and portable CLI
single-source invariant. Context mutation and local account switching share one
machine-state lock and a durable recovery journal. Do not edit provider caches
or Context state by hand.

`data/byo` belongs to the active local Client. Account switching parks and
restores it in the existing entry-level transaction; route, adapter-sync,
next-session, write-plan, and repository journals validate `accountClientId`.
An active or incomplete BYO write blocks switching. `computer reset` and
destructive purge remove BYO repositories and the new account-scoped
receipts/recovery state.

The Web bootstrap prompt keeps technical envelopes internal. It reports only
checking, installing/updating, required user action, and completion. The coding
agent may retry the same exact transient action a bounded number of times and
may run an exact CLI-provided reversible repair, but scope selection, account
switching, authentication/permission, Codex trust, destructive reset, and
changed plans remain explicit human decisions.

Activation failure never blocks ordinary Claude/Codex work and never falls back
to a lower-priority grant, another Team or cached authority. Authentication,
authorization, binding and typed disabled results do not retry. Explicit
routing may retry the same exact candidate only for bounded timeout/network/5xx
failures.

## Product boundaries

First Tree cannot provide hard isolation after one provider session has already
read content from multiple Teams; the model may retain earlier content.
Sensitive Teams should use separate provider sessions.

Session-only means no persistent grant, Plugin or Hook and no automatic future
activation. It does not promise continuity across clear, compact, resume, exit,
or a new session.

## Qualification status

BYO Context ships on the public `latest` channel. Its real-provider
qualification is incomplete: no recorded Claude Code, Codex, OpenCode, or
deepseek-harness (dsh) surface evidence exists for any of the scenarios below.
#2143 carried this as an explicit release risk and it has not since been discharged.

Current coverage comes from three layers, none of which is provider-surface
evidence:

- deterministic behavior — per-package Vitest;
- skill-eval structure — the `@first-tree/skill-evals` no-model floors, which
  validate the coverage matrix, Skill frontmatter and case schema only. They
  execute no Codex, Claude Code, or LLM-judge case, so they are not evidence of
  agent behavior; the model-backed gate, quality and periodic suites are
  human-requested and have no recorded run for BYO Context;
- scenario definitions — the prose cases under `packages/qa/cases/`, which are
  prompts for a human-requested QA run, not execution records.

The release bar is recorded evidence from real Claude Code, Codex, and OpenCode
The release bar is recorded evidence from real Claude Code, Codex, and deepseek-harness
surfaces for:

1. global, directory and session-only setup;
2. two or more real Teams with clear, overlapping, missing and non-matching
   SCOPE bodies;
3. single- and multi-Team BYO writes with the mandatory new user confirmation.

Unit tests and mock QA do not replace these real-provider checks.

The remaining scenarios — dynamic setup choices and `/hooks` consent,
membership revocation and binding movement, SCOPE admin approval, v2 store
backup, legacy Plugin migration, cross-organization isolation and Client
switching, and bootstrap error recovery — stay defined in `packages/qa/cases/`
and are qualified when a change touches them rather than on every release.
Dynamic directory choice additionally depends on #2208.

#2239 owns the environment these checks need and the current per-scenario
status.
