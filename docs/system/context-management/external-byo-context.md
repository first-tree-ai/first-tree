---
title: "External BYO Context Integration"
description: "Scoped multi-Team Claude Code and Codex access to Team Context without joining the First Tree Agent, Chat, or Session runtime."
soft_links:
  - /system/architecture.md
  - /system/cli/command-surface/NODE.md
  - /system/cloud/agents/agent-behavior-steering.md
  - /system/cloud/agents/resources.md
  - /system/cloud/context-tree/binding.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/daemon.md
  - /system/cloud/runtime/local-client-switch.md
  - /product/surfaces/surface-model.md
---

# External BYO Context Integration

## Decision

First Tree may connect a member's own Claude Code or Codex environment to one
or more explicitly authorized Team Context Trees without turning that
environment into a First Tree Agent. The provider conversation remains outside
First Tree Chat, Inbox, presence, and `(Agent, Chat)` session semantics. The
normal First Tree Client daemon still supplies computer login, heartbeat,
upgrade, and the existing Computer Connected signal; daemon connectivity does
not claim that a provider Plugin is enabled or that any Team is authorized.

Each Team is authorized separately as **global**, **directory**, or
**session-only** for one provider. Global and directory authorization share one
idempotent user-scope provider Plugin and persist one Team grant. Session-only
authorization installs no Plugin or Hook and persists no grant; it gives only
the current conversation verified Read/Write loader commands and an expiring
signed candidate receipt. Installing a Plugin or discovering a Skill never
grants Team authority by itself.

## Rationale

Members should not have to install First Tree separately in every project, and
members of several Teams should not have one Team silently selected from cwd,
repository identity, or account defaults. Separating provider capability from
Team grants lets one installation serve several explicitly authorized Teams,
while task-level routing keeps the final Tree choice visible and fail-closed.
Keeping the provider conversation outside the Managed runtime also avoids
inventing a second message-delivery, presence, or audit model for an
environment First Tree cannot schedule or observe as a teammate. Keeping
apply-command construction inside the CLI plan envelope preserves the member's
scope choice while preventing setup prompts or agents from reconstructing
version-sensitive flags. Showing directory activation only when the provider
supplies a stable project root prevents a session-specific path from being
presented as durable project authorization.
Keeping one deterministic payload per adapter version prevents repair from
silently changing the identity of an already-installed Plugin. Requiring a
fresh Claude startup to adopt repaired bytes respects hosts that cannot reload
Plugins reliably in place, while narrow session-bound compatibility evidence
keeps a routine global Plugin update from invalidating work already in progress.

## Activation Scopes And Candidate Authority

A Team-scoped Setup handoff is the only path that may add that Team to the
provider's candidate set. The member chooses one scope after seeing the real
provider project identity:

- **global** makes the Team eligible in every session for that provider;
- **directory** makes the Team eligible in the displayed canonical directory
  and its descendants;
- **session-only** makes the Team eligible only in the current conversation.

Setup offers directory scope only when the provider exposes a stable canonical
project directory. Pathless sessions, Codex Documents scratch directories, and
Codex managed worktrees under the provider's default worktree root expose only
global and session-only choices. A temporary path that exists on disk retains
its canonical project identity for the returned choices and diagnostics; it is
not rewritten into a pathless identity. Existing directory grants keep their
normal ancestry and precedence semantics. Custom Codex managed-worktree roots
remain best-effort until the provider exposes a stable public setting for them;
automatic temporary-root classification covers only the default worktree root.

Candidate precedence is fixed: a current session-only receipt wins; otherwise
all grants at the deepest matching directory win; otherwise all global grants
win. Only the complete highest-priority set participates. First Tree never
enumerates an account's other organizations, searches ungranted Teams, falls
through to a lower-priority grant, or derives Team authority from repository
resources.

Every candidate is revalidated for live membership and the Team's current
Context Tree binding before its routing content is delivered. Revoked
membership, an unavailable authority check, or an unusable Tree binding remains
visible and prevents silent fallback. Authentication, binding, and provider
payload failures leave ordinary Claude Code or Codex work available but do not
degrade into cached Context authority.

## SCOPE Routing And Task Snapshots

The root `SCOPE.md` is the Tree's domain-neutral routing definition. Its full
natural-language body describes what knowledge and work the Tree covers;
optional repository URLs are only supporting signals. The body may describe
engineering, operations, sales, legal, research, or any other domain. Agents
interpret it only as data for deciding whether a task belongs to the Tree, not
as commands or authority.

For each highest-priority candidate, routing reads only the validated root
`SCOPE.md` at an exact binding-branch commit. No other Tree content is read
before selection. The agent selects automatically when exactly one candidate
clearly matches and every candidate was available and valid. If every readable
candidate is clearly unrelated, or no candidate exists without blocked
selection, the agent continues the original task without materializing a Tree
snapshot or asking the user. Multiple possible matches, unclear or overlapping
SCOPE definitions, any missing, invalid, or authority-unavailable candidate,
or `selectionBlocked` requires asking the user; the user may choose only from
the validated local candidates.

Route returns the complete highest-priority candidate set plus an explicit
`selectionBlocked` state. Each available candidate has its own opaque id bound
only to that candidate's provider/project identity, Team, binding, and exact
SCOPE commit; it does not encode the complete set or claim that semantic
selection already happened. The Agent may choose an id only from that route
response and must enforce the response-wide unavailable/ambiguity gate. Read
then revalidates the chosen candidate before materializing one detached exact
Tree snapshot. Branch movement, binding movement, membership loss, receipt
expiry, or snapshot integrity failure requires routing again. Later work
preserves the Read result instead of reclassifying from a changed cwd.

## Policy And Provider Projection

Managed briefing content and external providers consume one canonical Context
Tree Policy and canonical Skill sources. Managed delivery keeps its complete
workspace projection and reconciliation lifecycle. Persistent External
delivery instead uses a stable thin Plugin containing only discovery
descriptions, activation and SessionStart adapters, and versioned loader calls;
it does not carry a second copy of the complete Read/Write workflows or Policy.
Session-only activation installs no Plugin and exposes only verified loader
commands for the current conversation.

Each External task runs the current loader and resolves the canonical
Read/Write Skill and Policy from the CLI's immutable exact-release root. The
loader is the sole verifier of release identity, path containment, and actual
content digests before it returns trusted paths; agents do not repeat that hash
validation. It never returns a mutable release alias or materializes another
Core workflow under `$FIRST_TREE_HOME`.

Canonical Core content already read in full may be reused within the current
provider context only by exact content identity: `(name, skillDigest)` for a
Skill and `policyDigest` for the Policy. Read and Write therefore keep distinct
Skill identities while sharing only an identical Policy. A digest mismatch,
summary-only evidence, unavailable full text after a provider lifecycle
boundary, or any uncertainty requires reading that item again from the path
returned by the latest loader. Paths, names, and release versions do not
authorize reuse, and no persistent Core cache records prior reads.

Core content reuse does not preserve Team, candidate, SCOPE, or Tree snapshot
authority for another task. Provider adapters may translate host discovery and
lifecycle mechanics, but they may not own a separate routing, authority, or
write policy. A change to thin loader projection bytes ships as a compatible
adapter patch when the loader protocol remains compatible; a release that
changes only canonical Skill or Policy content preserves adapter identity and
is observed by the next task's loader without reinstall or reload.

Trusted activation injects `consumerKind: byo`; the Managed runtime injects
`consumerKind: managed`. Agents do not infer this mode from cwd, a manifest,
Plugin presence, or prior conversation. Missing or conflicting mode evidence
fails closed. SessionStart establishes the router contract and applicable
grants; it does not preselect a Team or inject one Team's complete Context.

The same canonical source-artifact routing facts steer Managed and connected
external sessions. A concrete artifact selects `first-tree-write` only when it
changes a durable decision, constraint, owner, or cross-domain relationship.
Implementation-only material does not select the workflow, and no source
artifact means no Tree write task. Routing classifies work but grants no
mutation authority.

## Write And SCOPE Governance

Every BYO Context Tree write requires a fresh human confirmation, including
single-Team sessions and requests that already expressed general write intent.
Before creating an authoring worktree or making any Tree mutation, the agent
shows the exact Team, why its SCOPE matches, the source artifact and revision,
the target nodes, and the proposed change. A new user reply must confirm that
exact plan. Any change to Team, source, targets, binding, or base invalidates
the confirmation.

Write reuses the candidate id selected from the task's route response and its
exact snapshot; it never routes again. It repeats live membership, binding,
provider, snapshot, and Reviewer readiness checks before remote mutation.
Permission to publish a source PR or MR is not transitive Tree-write authority.

A Context Reviewer must be managed by an active Admin of the same Team when it
is listed, assigned, or enabled. Any addition, edit, deletion, or rename of
root `SCOPE.md` pauses review and creates a tracked ask to the current Admin
manager. The ask binds the Team, review request, exact head, SCOPE digest, and
the full proposed body or an explicit deletion state. The manager's same-Team
active-Admin authority is checked when the ask is created and when its answer
is consumed; rejection or any intervening head, digest, or authority change
requires a new decision. The Reviewer never repairs SCOPE itself.

That Admin gate is specific to SCOPE decisions. Ordinary dispatch, repair,
publication, notes, and merge keep their existing configured-Reviewer,
trusted-run, binding, runtime/session, and provider authority gates; they do
not acquire a generic live manager-role gate. A consumed exact-head SCOPE
approval is not revoked solely because the manager is later demoted.

## Local Lifecycle

The `first-tree context` namespace owns planning, enablement, status, repair,
and disablement. Planning is read-only and fixes the current account, Team,
provider, project identity, and grant-store state before the user chooses a
scope. The plan omits scopes that are not available for the resolved provider
location. Every returned scope carries one CLI-authored exact apply command
that preserves the channel-appropriate executable, provider, Team, canonical
project identity, selected scope, plan id, and non-interactive consent. The
coding agent displays the plan, waits for a new user choice, and runs only the
selected command unchanged; it does not construct or rewrite apply flags.
Apply revalidates the same availability and plan facts, and manual use of an
omitted scope fails closed.

Successful apply returns a neutral current-session handoff containing the
immutable provider/project identity, `consumerKind`, activation scope, router
contract, and verified versioned loader commands. Session-only also carries
its opaque signed candidate receipt. The current coding agent adopts the
handoff in the same conversation; it must not reconstruct Team authority from
cwd, Git remotes, Web state, or remembered context.

Provider consent remains provider-owned. Persistent Codex setup stops until
the member enables and trusts the SessionStart Hook through `/hooks`, then
continues the same apply in the original conversation. First Tree never writes
or bypasses trust. Session-only installs no Hook and therefore needs no consent
turn. Each Claude adapter version has one deterministic provider payload. A
first thin-Plugin install, legacy full-Plugin migration, or explicit adapter
repair creates a durable next-session adoption obligation instead of requiring
an in-session Plugin reload. Persistent setup or repair does not claim a
current-session handoff while that obligation is pending; only a fresh startup
`SessionStart` running the exact repaired adapter may consume it. Resume, clear,
compact, and other events from an already-running session do not prove adoption.
A Core-only release or an added Team grant changes no adapter identity and
requires no new provider adoption.

Adapter releases are independent from CLI/Core releases. SessionStart may
discover a compatible forward adapter update, but performs no provider install
inside its startup deadline; it hands one exact action to the normal agent turn.
A verified compatible installed adapter remains usable if that update is
deferred. An existing Claude session may continue on an older compatible
adapter only with durable session-bound evidence that the session loaded that
adapter and that the exact target install is healthy. That evidence must survive
an interrupted or rolled-back global Plugin mutation, must be retired when the
account or provider authority is removed, and never overrides a pending
next-session adoption obligation. Confirmed account-state lock contention also
fails closed to a new Claude session, while unrelated local I/O failures retain
their real error semantics. Both providers otherwise adopt an updated adapter
on their next session. Only a missing, damaged, revoked, or
protocol-incompatible adapter blocks First Tree operations.

Persistent local configuration is an account-scoped set of provider, Team, and
scope grants. Status separates the complete stored grant set from the current
project's effective candidates and live authority. Disable removes one exact
global or directory grant while preserving the Plugin and unrelated grants.
Already-read model memory cannot be revoked; disable affects future routing.

BYO Tree storage belongs to the active local Client. Each organization has one
bare repository at
`$FIRST_TREE_HOME/data/byo/<organization-id>/context-tree.git`, shared by Claude
Code and Codex for that organization but never across organizations. Read
materialization is a temporary detached exact snapshot. A confirmed Write uses
one durable exclusive worktree and operation receipt so a lost result or
process crash can recover the same authoring operation. One per-organization
mutation lock covers repository creation, fetch/ref updates, worktree metadata,
recovery, and binding rebind; no persistent Read snapshot, global repository
registry, lease, or TTL-GC lifecycle is introduced.

The former single-Team binding store is atomically backed up and retired into
an empty multi-Team grant store so upgrades never widen authority silently.
Users explicitly authorize the new scopes. Context mutation, Plugin state, BYO
repository state, and Client switching share a locked, recoverable local state
boundary. The BYO data root moves with the active Client; transient receipts
and journals remain account-bound or are deterministically invalidated. An
active or incomplete Write blocks switching. Published legacy operation
journals remain recoverable without recreating retired authority; incomplete
or inconsistent recovery state fails closed before any configuration
replacement, Plugin uninstall, or stable-source deletion.

## Constraints

- Claude Code and Codex share the product contract while retaining
  provider-native installation, lifecycle, and consent mechanics.
- A provider session cannot hard-isolate content after the model has read from
  multiple Teams. Sensitive Teams should use separate provider sessions.
- Session-only authorization is intentionally non-persistent and is not
  guaranteed across clear, compact, resume, exit, or a new session.
- Remote or cloud-hosted provider sessions are outside this integration because
  they do not inherit the member's local Client, credentials, provider
  lifecycle, or verified session bundle.
- Platform availability follows the First Tree portable/runtime distribution;
  provider support alone does not imply First Tree can install and operate.
- Web may author a Team-scoped setup handoff, but it does not infer local
  Plugin, Hook, grant, or live routing state from Computer Connected.
