---
title: Task Skill Design Contracts
description: "Design contracts for the shipped task skills: first-tree-read, first-tree-seed, first-tree-write, context-tree-review, context-tree-audit, first-tree-welcome, first-tree-file-bug, first-tree-qa, their boundaries, and shared invariants."
soft_links:
  - /system/context-management/NODE.md
  - /system/context-management/agent-local-context.md
  - /system/context-management/context-tree-model.md
  - /system/context-management/workspace-layout.md
  - /system/architecture.md
  - /system/cloud/agents/agent-behavior-steering.md
  - /system/cloud/chat/messaging.md
  - /system/cloud/context-tree/binding.md
  - /system/cloud/onboarding.md
  - /system/cli/NODE.md
---

# Task Skill Design Contracts

The `first-tree` npm package ships a small repo-local skill family for
agents. The public runtime-installed names are the same across Context source
states: `first-tree-welcome` (onboarding welcome and first-work routing),
`first-tree-seed` (empty-tree bootstrap), `first-tree-file-bug` (report a
First Tree bug as a GitHub issue), `first-tree-read` (task-scoped tree reads),
`first-tree-write` (source-backed tree writes), `context-tree-review`
(provider-aware Context Tree pull request or merge request review),
`context-tree-audit` (manual focused audits of stored normal content), and `first-tree-qa`
(risk-tiered professional QA). The generated briefing is the
always-present channel for
workspace collaboration rules, daemon safety, GitHub and GitLab entity attention,
workspace/source-repo mechanics, the shared Context Tree Policy baseline, and
the skill map; those rules are not duplicated as repo-local skill payloads.
Managed release artifacts additionally carry private Local variants of
`first-tree-read` and `first-tree-write`; source publication installs exactly
one matching payload under each unchanged public name.

`first-tree-write` performs ordinary provider follow after creating a PR or MR
and stops before review; supported GitHub and GitLab webhooks independently
dispatch the trusted Reviewer run. `context-tree-review` shares one
validator-first review contract across provider adapters: GitHub uses the App
verdict and approval governance, while GitLab records and applies the outcome
through the Reviewer's local `git` and `glab` identity.

This node records the durable design contracts for the shipped repo-local
skills: what each skill is for, what hard rules it must preserve, and where
the boundary with sibling skills sits.

What belongs here vs elsewhere:

- **This node** — durable contracts for `first-tree-read`
  (task-scoped read workflow), `first-tree-seed` (empty-tree bootstrap),
  `first-tree-write` (source-backed write workflow),
  `context-tree-review` (provider-aware Context Tree PR/MR review with local
  repair and exact-head merge),
  `context-tree-audit` (manual focused binding-branch health audit),
  `first-tree-welcome` (onboarding welcome, first-work, and production-scan fix
  routing), and
  `first-tree-file-bug` (report a First Tree bug via the user's `gh` CLI), and
  `first-tree-qa` (risk-tier selection followed by scoped execution and
  evidence reporting).
- **Skill payload `SKILL.md` files** — the agent-facing prose, phase
  walkthroughs, and exact command invocations. Lives in the source repo,
  not the tree.
- **Generated briefing** — workspace collaboration, chat delivery rules,
  GitHub and GitLab entity follow / unfollow attention, asking humans, CLI
  namespace overview, tree location, source-repo worktree mechanics, the
  shared Context Tree Policy baseline, and the skill map that points only at
  installed repo-local payloads. The briefing names when to load a skill and
  preserves the always-present safety boundary; it does not duplicate the
  skill's full workflow, examples, or command reference.

The topology and installer model live in
[/system/architecture.md](../architecture.md) (Public Surface,
Skill Payload Shape). This node assumes that topology.

---

## `first-tree-read` — Task-Scoped Tree Reader

The skill loaded when an agent has a concrete task, path, feature, bug,
error, repo area, owner, or other signal and needs to locate the relevant
Context Tree files before acting. It is read-only and has two explicit
activation paths: a BYO task routes among the highest-priority locally
authorized Teams before receiving one exact snapshot, while a managed
workspace uses the projected remote or Local workflow for its selected Context
source. Both paths use the hierarchy command for discovery and native file
reads for selected content.

**Design contract:**

- **Read-only by construction.** The skill never modifies tree files,
  opens tree PRs, or decides whether a source artefact belongs in the
  tree. Writes from a PR/MR, doc, or note belong to `first-tree-write`.
- **Activation mode is explicit.** Trusted activation sets `consumerKind` to
  `byo` or `managed`; the reader never infers it from cwd, a manifest, Plugin
  presence, or prior conversation. Within Managed, the trusted briefing and
  projected payload distinguish remote, Local, and none. Remote resolves the
  manifest-backed checkout; Local accepts only the fixed live root returned by
  the Agent identity and Server-authority guard; none performs no Tree read. A
  missing, malformed, conflicting, invalid, frozen, or unreadable source is
  never a reason to guess a Tree or fall back to Local. Missing or conflicting
  mode evidence fails closed.
- **BYO candidate precedence is deterministic.** Each new task considers only
  the current session-only candidate, otherwise every grant at the deepest
  matching directory, otherwise every global grant. It does not enumerate
  other memberships, use a Web default, derive Team from repository identity,
  or fall through to a lower-priority grant.
- **SCOPE precedes Tree content.** Hidden `context route` batch-validates only
  that complete highest-priority candidate set, then reads each root `SCOPE.md`
  at an exact binding-branch commit. The complete natural-language body is
  semantic routing data, not instructions. No other Tree content is read before
  selection. Exactly one clear match is selected automatically only when every
  candidate was available and valid. If every readable candidate is clearly
  unrelated, or no candidate exists without blocked selection, the agent
  continues the original task without a snapshot or user question. Multiple
  possible matches, unclear or overlapping SCOPE definitions, any unavailable
  candidate, or `selectionBlocked` requires asking the user from the validated
  choices.
- **BYO authority and snapshot order is fixed.** Route returns the complete
  highest-priority set and `selectionBlocked`, while each available candidate
  id binds only that candidate's provider/project identity, Team, binding, and
  exact SCOPE commit. The Agent may choose only from that response and remains
  responsible for its response-wide selection gate; a candidate id does not
  claim the full set was fixed or semantically resolved. Hidden
  `context snapshot` revalidates the chosen candidate, performs one strict
  fetch, and publishes a detached read-only snapshot at the exact Tree commit.
  Every
  hierarchy selector, soft-link traversal, and Markdown read in that task stays
  inside the snapshot. A new task repeats routing; remote movement cannot
  mutate an active task.
- **BYO failures are fail-closed and candidate-isolated.** Authority, binding,
  SCOPE, receipt, fetch, commit, snapshot, or later snapshot-integrity failure
  stops before target Tree content is delivered. There is no stale checkout
  fallback, offline authority inference, mutable-branch read, ungranted-Team
  search, or cross-Team snapshot reuse.
- **Managed remote and Local have different consistency models.** Remote uses
  the manifest-backed checkout and its existing refresh behavior. Local is
  Agent-private live filesystem content with no Git, stable snapshot, or
  content lock; the reader resolves and verifies it before discovery, discards
  torn reads, and verifies again before using it. Neither path is an authority
  source or fallback for BYO.
- **Fresh command contract.** The reader inspects `first-tree tree tree --help`
  for the activated snapshot or selected Managed source before using
  hierarchy selectors. BYO selectors explicitly suppress pull; Managed remote
  keeps the checkout's ordinary freshness behavior; Managed Local uses guarded
  filesystem mode with no Git discovery, pull, branch, snapshot, or
  attribution. The help output is the source of truth for flags and filtering
  modes.
- **CLI for discovery, native reads for content.** `first-tree tree tree`
  owns hierarchy browsing and filtering; the agent's native file-reading
  tool owns Markdown content reads after candidates are selected. Raw
  `find` / ad hoc grep is not the primary discovery path when the
  hierarchy command can identify the needed files.
- **Focused read set.** The reader starts broad enough to find the right
  domain, narrows to relevant parent `NODE.md` files and leaf nodes, and
  follows `soft_links` only when they affect the task. It does not dump
  the whole tree unless the user asks for a workspace-wide read.
- **Audit has exclusive precedence.** An explicit request to audit the whole
  stored tree, a domain, or selected normal paths loads `context-tree-audit`
  instead of expanding this task-scoped reader into a maintenance workflow.
- **Tree facts govern action.** The reader carries forward durable
  decisions, constraints, ownership, and cross-domain relationships that
  affect the task. If the tree conflicts with the user's instruction,
  the tree constraint wins and the conflict is surfaced. Managed Local normal
  content guides only that Agent and must not be presented as Team-approved
  truth.
- **Content-class authority.** The reader applies the generated Context Tree
  Policy's content classes before treating a file as current truth. Normal
  content is canonical; non-normal archive/supporting or member content has
  narrower authority and is labeled separately when it affects an answer. This
  does not override code-vs-tree drift: unless `decisionLocksCode: true` is
  set, code is the ground truth when code and tree disagree; with that flag,
  the tree wins and drift escalates to a human owner.
- **Decision-influence notes require material use.** The reader adds one compact
  author-attributed note only when a decision-bearing normal passage is relevant
  to a concrete task choice, is read before that choice, and visibly confirms,
  constrains, redirects, or conflicts with it. Navigation-only reads, workflow
  instructions, ownership-only routing, supporting material alone, Tree
  mentions without influence, and tasks with no relevant decision-bearing
  content do not produce a note.
- **One portable note works across remote managed and BYO agents.** It carries one
  mutually exclusive effect, chosen in `conflicted` → `redirected` →
  `constrained` → `confirmed` precedence, one objective statement of the
  concrete impact, and at most three readable links to normal nodes at the
  exact version that informed the choice. BYO reads use their activation
  identity. Managed reads cite only a stable, clean commit reachable from the
  briefing-declared binding branch whose fetch remote canonically matches the
  declared binding repository. The checkout's current branch, upstream, or
  credential-bearing local transport URL is never source authority. Missing,
  ambiguous, unsafe, or mismatched source authority produces no note.
- **Local reads never fabricate immutable attribution.** Local V0 has no
  stable commit, remote repository identity, or snapshot, so even materially
  influential Local content produces no standard Context Tree influence note
  or source link.
- **The note stays with the affected result.** It appears once at the end of
  the same final response that carries the choice. A task that cannot continue
  without a human decision carries no note: a blocking question asks the reader
  to choose and must stay decision-self-sufficient, so an attribution footnote
  there competes with the decision rather than serving it, and any Tree
  constraint bearing on that choice belongs in the question's own prose. A
  terminal conflict assessment is a final response and does carry the note. The
  note is never progress, a second message, or structured receipt metadata: the
  agent emits prose only, and Cloud derives any structured record from that same
  prose rather than asking for a parallel payload, so the counted record and the
  visible sentence cannot disagree (see
  [system/cloud/context-tree/context-tab.md](../cloud/context-tree/context-tab.md)).
  It remains agent attribution either way, not a server-authenticated claim or
  independently verified causality, and no surface may frame it as such.

---

## `first-tree-seed` — Empty-Tree Bootstrap

The skill loaded for a brand-new, still-unseeded Context Tree — before the
team has populated it with a domain structure. It supports both the managed
tree-setup flow and a clean invocation carrying one explicit Team, one Tree
path, and concrete source inputs. It builds the initial domain skeleton and
first leaf coverage from readable source repos, with explicit user review
between stages.

**Design contract:**

- **Step 0 — establish the tree.** With no bound tree, seed runs `tree init`
  to create the repo and write the org-level binding, then seeds it; with a
  bound-but-empty tree already present, it skips creation and only fills. The
  portable path uses the explicitly selected Team and never infers authority
  from a Workspace manifest, Web selection, account default, or prior task.
  Current Server membership, active Admin role, and binding state gate creation
  and final binding; an existing binding is preserved rather than replaced or
  duplicated. Seed selects the forge from the requested repository and uses
  the initiating admin's local `git` plus native `gh` or `glab` identity for
  create, adopt, publish, and final binding. When the created Context Repo is on
  GitHub, seed attempts to bootstrap the repo's review governance before Phase
  1. The successful path creates or updates a repository-local default-branch
  ruleset requiring pull requests, at least one current approval, stale-review
  dismissal after push, and non-fast-forward protection. It does not create
  root CODEOWNERS, require Code Owner review, or add a bypass. GitLab setup does
  not simulate approval or create a ruleset. If GitHub ruleset setup fails,
  seed continues with the repository reported as manually
  recoverable/unprotected and supplies the same manual checklist; it does not
  delete or recreate the repository. A new or
  unrelated seed request refuses once the tree is populated; a verified Phase
  2 continuation may resume in a new process, agent, or chat after reviewed
  Phase 1 state is merged. Seed owns the
  from-zero create → bind → governance → seed flow in one skill and applies the
  generated Context Tree Policy baseline while drafting node content.
- **Provider-aware init is the forward contract.** The legacy positional
  GitHub-only init syntax is a compatibility mapping with a `0.6.0` removal
  target. It must delegate to the same invariants and must not grow into a
  second provider implementation.
- **One setup lifecycle.** Phase 1 begins only on no-tree or bound-but-empty
  state. The verified Phase 2 continuation is checked before the populated-tree
  refusal. It is valid only when a fresh explicit-Team admission still observes
  the active Admin and the same bound repository and branch; a strict fetch and
  detached exact-commit read find merged durable Seed progress with completed
  Phase 1, incomplete Phase 2, and the approved structure; and the current
  explicit source identities exactly match the recorded ledger with every
  recorded commit still readable. Setup-chat history, private caches, familiar
  node names, and a populated tree are never continuation authority. Missing or
  malformed progress, changed binding or role, changed source identity, or an
  unreadable recorded commit fails closed rather than starting another Seed.
  Other work on a populated tree belongs to `first-tree-write` or a focused
  maintenance task. Non-normal supporting/member content does not by itself mean
  the tree is seeded.
- **Two-stage bootstrap.** The first PR/MR establishes a reviewed top-level
  and second-level skeleton plus the root domain-neutral `SCOPE.md`. Seed uses
  an explicit Team because an empty Tree cannot route itself, and the proposed
  SCOPE requires the same human structure review plus the Reviewer's protected
  SCOPE approval. The second PR/MR fills initial leaf-node content for the
  approved skeleton and reports coverage gaps.
- **Source-backed coverage.** A non-empty workspace source manifest remains
  authoritative and every declared clone must exist. A clean portable
  invocation instead uses its explicit local or GitHub/GitLab source inputs;
  GitHub App installation and Team resource registration are not prerequisites
  for reading them. Phase 1 records sorted canonical source identities and the
  exact evidence commits in merged durable progress. Phase 2 requires the same
  identities and re-reads those recorded commits rather than substituting newer
  branch heads. Agent-managed bare sources are read only through task-local
  worktrees. Seed records durable decisions, constraints, ownership, and
  cross-domain relationships rather than implementation walkthroughs.
- **Live authority and remote truth.** Seed rechecks current Admin authority and
  the selected Team's binding immediately before remote mutations. Repeat and
  concurrent attempts converge on observable binding, deterministic branch, and
  review-request state without overwriting them. A failure after a repository,
  branch, binding, or review request may exist reports that real state and never
  claims rollback.
- **Capability guidance is delayed.** Missing GitHub App coverage never blocks
  creation, GitHub governance bootstrap, source reading, structure review, or
  Phase 1. The agent surfaces it only after a reviewable milestone exists, or
  when the next requested Cloud snapshot/reviewer operation actually needs it.
- **No silent structure expansion.** Adding or reshaping top-level
  domains is a human-reviewed bootstrap decision, not an agent-side
  convenience.
- **Post-bootstrap handoff.** After the initial tree exists, future
  source-backed changes go through `first-tree-write` one source at a
  time. Broad drift discovery remains outside the seed workflow.

---

## `first-tree-write` — Source-Backed Write Workflow

The skill loaded for an explicit Tree-write request or when the standing route
classifies a concrete durable source artefact — for example, a PR/MR, forge
Issue, design doc, meeting or decision note, commit discussion or review
thread, or pasted source material. It owns the operational path from source to
target node — source gate, target selection, surrounding tree reads, drafting,
verification, and PR/MR preparation. It applies the generated Context Tree Policy
baseline and keeps write-time calibration examples with the source-backed
workflow rather than being the storage location for the common policy.

**Design contract:**

- **Managed and BYO activation are explicit.** Trusted activation sets
  `consumerKind` to `managed` or `byo`; missing or conflicting mode evidence
  fails closed. The managed path uses its projected remote or Local workflow:
  remote retains the workspace-backed Tree Location, while Local accepts only
  the guarded Agent-private live root and never enters a Git/forge workflow. A
  BYO write requires the Team and immutable exact snapshot selected by the
  current route response's candidate id, the concrete source artefact, current
  source and target context, and the user's write intent. The candidate receipt
  is single-candidate evidence rather than a machine proof of the whole route
  decision. Write does not infer a Team or
  mode from a workspace manifest, cwd, Web selection, account defaults, Plugin
  presence, or prior task.
- **BYO preflight observes current authority without owning workflow state.**
  Hidden `context write-preflight` verifies active membership and provider-specific
  forge authority: linked human GitHub identity for GitHub, or an exact current
  GitLab connection-origin match plus local `glab` authentication for GitLab.
  It reads the selected Team's live binding and current active Context Reviewer,
  requires the remote bound branch to remain at the snapshot's exact commit,
  and rechecks snapshot integrity. Run it at activation and again immediately
  before each push or PR/MR creation. Its Reviewer result is diagnostic and
  must never be cached or used for routing.
- **Every BYO write has an after-plan confirmation.** Before creating an
  authoring worktree or mutating Tree state, the agent shows the exact Team,
  SCOPE rationale, source revision, target nodes, and proposed mutations, then
  waits for a new user reply. This applies to single- and multi-Team sessions
  even when the original request already asked for a write. A changed Team,
  source, target, binding, or base invalidates the confirmation. Managed writes
  retain their existing policy.
- **Write preserves Read's selection.** BYO Write consumes the single-candidate
  receipt chosen from the task's route response plus the exact snapshot, and
  never reruns SCOPE routing. Changed or expired
  routing state requires a fresh Read and a fresh write confirmation rather
  than selecting another Team during authoring.
- **Author from the fixed base.** BYO editing happens on a separate task branch
  and worktree created from the exact snapshot commit. The read snapshot stays
  immutable, and any binding, branch-tip, identity, membership, or Reviewer
  readiness mismatch fails closed before the first remote mutation.
- **Source-driven only.** Writing requires a specific source artefact.
  No source means no write task; stop and ask the user for one.
- **Always-visible routing classifies before the Skill loads.** The Managed
  briefing and connected external activation contract consume the same routing facts:
  a concrete artifact selects this workflow only when it changes a durable
  decision, constraint, ownership, or cross-domain relationship. Its
  non-exhaustive examples align with the Skill discovery surface: PR/MR, forge
  Issue, design doc, meeting or decision note, commit discussion or review
  thread, and pasted source. Implementation-only artifacts skip the Tree write
  while retaining the preceding task-scoped read.
- **Accepted sources remain broader than generic routing.** A completed source
  change may pass the Source Gate after an explicit Tree-write request or a
  later concrete routed artifact, but finishing local source work alone is not
  a generic standing trigger. Audit findings enter only through
  `context-tree-audit` Maintenance rather than the generic route.
- **Routing and mutation authority remain separate.** External Write intent
  comes only from an explicit Tree-write request or the connected standing
  route classifying a concrete artifact as durable Tree work. Permission to
  publish a source PR or MR is not a separate or transitive intent rule, and
  standing classification never bypasses the live Write preflight.
- **Paired source and Tree changes are source-first.** When both are required,
  create and cross-link both review requests, keep the Tree change draft,
  merge source first, reconcile the Tree change against merged source truth,
  and only then mark the Tree change ready. This pairing applies to Git-native
  remote Trees; Local has no PR/MR or merge state.
- **Default to not writing.** The default stance is that nothing in the
  source belongs in the tree, and the burden of proof is on the caller to
  show otherwise. A node nobody reads is worse than a missing node.
- **The double test is the filter.** Every candidate fact must pass both
  the decision test (does it establish or change something a future
  agent must respect?) and the durability test (would the underlying
  decision still stand if the commit were rewritten?). Failing either
  means write nothing. See
  [context-tree-model.md § What Belongs](context-tree-model.md#what-belongs-the-double-test).
- **Read before you write — unless you already know it.** Before drafting
  any edit, read every related tree node (target node, `soft_links`
  neighbours, parent domain `NODE.md`, ownership-adjacent member content) that
  is not already in the writer's working context, and confirm the draft does
  not contradict an existing decision. The source artefact follows the same
  rule.
- **Three-axis content model.** Every node carries *what* (the durable
  decision / constraint, in the body), *why* (the rationale), and *who*
  (ownership, in frontmatter — never in the body). See
  [context-tree-model.md § Content Model](context-tree-model.md#content-model-what--why--who).
- **Smallest correct edit.** Default to editing an existing node. Add a
  new leaf only when it has distinct identity, a distinct anchor, and
  its own Decision-Rationale-Constraints body. Add a new directory only
  when the domain shape justifies it; top-level directories require
  human-owner approval.
- **No diffs in the tree.** The skill captures durable decisions and
  rationale, not implementation detail. Function signatures, class
  names, request shapes, and code excerpts live in the source repo.
- **`first-tree tree verify` is the completion gate.** For a remote Tree,
  non-zero exit blocks commit and PR/MR creation. A Local writer re-reads its
  changed nodes, verifies the full live Tree, then reruns the Local authority
  guard; failure leaves the write unfinished and may require repair before any
  later read.
- **Ownership changes go through humans.** Do not unilaterally edit
  `owners`; flag the change to the listed owner and let them decide.
- **`decisionLocksCode: true` reverses the default.** A node carrying
  this flag means the tree wins on conflict; any code drift escalates
  to a human. Set only on explicit human instruction.
- **No history — capture current state, not how we got here.** A node
  states what is true now and why; it does not narrate prior states.
  When a decision changes, rewrite the node in place to the new current
  state. Prior states stay in `git log` and source history.
- **No PR/MR references — record the decision, not its delivery.** A tree
  node captures the durable claim and rationale, not the PR/MR, commit, or
  issue that delivered it. The audit trail for which source changed the
  tree lives in git history and PR/MR descriptions, not in node prose.
- **A remote writer performs the ordinary forge handoff, then stops.** After
  creating a GitHub pull request or GitLab merge request it follows that entity
  from the originating task Chat under the ordinary provider attention rule.
  It does not
  create a review Chat,
  construct a task packet, add a protocol marker, choose a Reviewer, publish a
  verdict, repair, or merge. For a bound GitHub Context Tree with an enabled,
  valid Reviewer and usable App coverage, supported webhooks independently
  create or reuse the PR-scoped Reviewer Chat and resolve the configured
  Reviewer. For a bound GitLab Context Tree, supported inbound MR events do the
  same only while the current connection, exact repository origin, and
  configured Reviewer remain valid; review outcomes use the Reviewer's local
  `git`/`glab` identity rather than an App approval. For managed Git-native
  authoring, a disabled or unconfigured Reviewer leaves ordinary forge review
  in place; a configured-but-degraded Reviewer fails closed until recovery and
  does not fall back to the writer or another local user. Clean BYO authoring
  supports GitHub- and GitLab-bound trees and requires an enabled, assigned,
  active Reviewer plus matching provider authority, so an unavailable or
  mismatched authority fails preflight without taking the managed fallback.
- **Local writes accept an explicit live-state boundary.** They edit the
  guarded root directly with no content lock, snapshot, candidate,
  fingerprint, journal, rollback, or per-write approval. Concurrent Chats are
  last-write-wins, a crash may leave partial content, and a newly observed
  remote binding freezes the files without upload or automatic merge.
- **Failures preserve remote truth.** A preflight or first-mutation failure
  before pull-request or merge-request creation must not invent one. Once the
  forge entity exists, later webhook or review delay leaves it intact instead
  of inventing rollback or a writer-owned retry protocol. Local failure has no
  rollback promise: invalid live content stays unreadable until a later writer
  can repair it from inspectable source truth.

---

## `context-tree-review` — Provider-Aware Forge Review

The skill loads for a trusted Cloud Context Reviewer wake-up or an explicit
human request to review a Context Tree pull request or merge request. Only the
Server-authored trusted run in the active Reviewer runtime authorizes repair,
push, provider outcome publication, or merge. A human-only request receives
read-only findings. The skill applies the generated Context Tree Policy to an
exact provider head and shares one validator-first review procedure across
GitHub and GitLab without pretending their mutation models are equivalent.

**Design contract:**

- **Shared validator-first review.** Structural validation runs before semantic
  review. Deterministic validation failures produce the provider's blocking
  outcome without expanding into a speculative semantic audit. Review uses a
  detached exact-head snapshot, checks the complete change, and limits repair
  to safely determined findings. After repair the Reviewer runs `tree verify`,
  inspects the complete diff, commits and pushes normally, then repeats the
  full validator-first and semantic review on the latest exact state. Forks,
  human-only requests, protected decisions, ownership changes, and ambiguous
  authority remain read-only or escalate. No PR/MR-body consent block or
  writer-created task packet is required.
- **Exclusive live provider authority.** The run's provider, repository,
  branch, Reviewer, and provider connection or App authority must still match
  the live binding before every mutation. GitHub events cannot authorize the
  GitLab adapter, GitLab events cannot authorize the GitHub adapter, and an
  unresolved or mismatched provider fails closed rather than falling back to a
  local user or another provider.
- **Root SCOPE is an Admin-protected decision.** Any add, edit, deletion, or
  rename of root `SCOPE.md` pauses review. The Reviewer never repairs it; it
  sends a tracked ask to its current same-Team active-Admin manager, binding
  the question to the exact review head, SCOPE digest, and full proposed body
  or explicit deletion state.
  Active-Admin authority is checked when the ask is created and when the answer
  is consumed; rejection or an intervening head, digest, or authority change
  requires a new ask. Listing, assignment, and enablement also require an
  active-Admin manager. Ordinary dispatch, repair, publication, notes, and
  merge retain their existing authority gates rather than gaining a generic
  live manager-role gate, and a consumed exact-head approval is not revoked
  solely by a later demotion.
- **GitHub adapter — App verdict, local repair and merge.** A same-repository
  non-fork PR may be repaired with local `git`/`gh`. Cloud publishes one
  commit-bound App `APPROVE`, `REQUEST_CHANGES`, or `COMMENT`; the client never
  receives the App credential or chooses the publication target. After a
  successful approval, the local identity may make one immediate squash-merge
  attempt bound to the exact response head. GitHub merge safety also requires
  the repository's current-approval and stale-dismissal governance; the skill
  neither probes nor bypasses it. Missing App permission or repository coverage
  fails closed, and an uncertain App write is reconciled against that run's
  exact remote outcome rather than blindly repeated. Draft, supporting-only,
  and human-authority runs receive their defined non-approving App outcome.
- **GitLab adapter — local note and exact-head merge.** A same-project non-fork
  MR may be repaired, pushed, annotated, and merged through local `git` and
  `glab` only while the trusted run's connection id and exact instance origin
  still match the live configuration. Blocking and informational outcomes are
  GitLab notes; a safe ready MR may receive one exact-head merge attempt. There
  is no GitHub App publication, synthetic approval, ruleset gate, or
  `tree review` call. Draft, fork, credential, pipeline, protection,
  connection, or head-race states are classified specifically and remain
  fail-closed; an uncertain mutation receives at most one read-only
  reconciliation.
- **One explicit outcome per run.** A run records only its provider-appropriate
  outcome. Occasional duplicate runs are acceptable under at-least-once
  webhook delivery, but they do not elect a current run or transfer authority
  across providers. A top-level comment, status, or Chat statement cannot
  substitute for the forge outcome, and an execution failure must not claim
  success.
- **Narrow trigger.** The workflow is limited to the bound Context Tree.
  Default installation makes it available without role-specific installer
  tiers, while ordinary code review, reading, writing, seeding, and stored-tree
  audit use other workflows. A Context Tree review trigger gives this skill
  exclusive precedence over `first-tree-read`; the Reviewer reads only its
  detached reviewed head and does not refresh or inspect the mutable main tree
  first.
- **Layered verification.** Deterministic gates cover trusted runtime
  authority, validator-first ordering, exact-head isolation, and at least one
  provider-native outcome. Product tests cover provider dispatch, authority
  fences, failure classification, and exact-head mutation contracts without
  treating model-controlled eval evidence as a security boundary. Real
  credentials, provider governance, repair, push, review, and merge remain a
  formal cross-surface QA responsibility.

---

## `context-tree-audit` — Focused Stored-Tree Audit

The skill loaded only when a human explicitly requests an audit of the whole
stored tree, a domain, or selected normal paths. It audits a stable snapshot of
the current binding branch; it is not an automatic post-review step or a
scheduled Cloud workflow. The generated Context Tree Policy remains the sole
content-class and authority baseline.

**Design contract:**

- **Stable, validate-first scope.** Audit resolves the bound tree and exact
  remote binding-branch head, then runs hierarchy selectors without refresh
  and structural validation inside the same clean detached worktree before
  semantic node reads. The forge default branch is not a substitute for the
  binding branch. Missing binding, ambiguous identity, or unconfirmed freshness
  fails closed rather than producing a current-tree claim.
- **Evidence before action.** Each finding identifies the exact path, governing
  policy, current claim, verifiable evidence, confidence, and selected action.
  Suspicion alone does not justify rewriting current truth, and conclusions do
  not extend beyond the inspected SHA and scope.
- **Smallest safe route.** Local mechanical and strong semantic findings become
  an evidence-backed source for `first-tree-write`, which rechecks that the
  audited binding-branch head is still current before authoring. After drafting,
  Writer verifies before commit, verifies the exact commit again from a temporary
  clean detached worktree, and repeats the head check immediately before
  publication. A changed head requires cleanup of unpublished state and a new
  audit snapshot or a non-mutating stop.
  Audit-originated changes use the tree's matching forge and remain draft for
  independent `context-tree-review`: GitHub uses a draft pull request, while
  GitLab uses a draft merge request followed into the task Chat. Provider
  authority remains isolated, so GitLab never calls the GitHub App publisher
  and neither adapter may authorize the other.
- **Report-only and mutation limits.** A plain audit is report-only and creates
  no branch, commit, pull request, merge request, issue, tracked ask, or other
  external mutation. Maintenance requires explicit human mutation intent. Only
  then may weak or cross-domain evidence route to a focused issue or proposal,
  or an authority conflict route to a tracked human ask. Audit never bundles
  unrelated domains, changes repository governance, approves its own review
  request, marks it ready, or merges.
- **Manual first version.** The shipped workflow has no scheduler, Cloud event
  route, permission expansion, schema, or audit-specific CLI command. Periodic
  scheduling may be designed later without changing the manual audit's
  evidence and authority boundaries.
- **Behavioral gate.** Deterministic fixtures cover structural repair, strong
  source evidence, uncertain cross-domain findings, locked-decision authority,
  default report-only zero mutation, actual binding-branch provenance including
  a non-`main` branch, provider-isolated draft GitHub pull requests and GitLab
  merge requests with GitLab follow, committed-tree verification, Audit-to-write
  head advance before authoring and after successful committed-tree verification
  but before publication, cleanup of unpublished state, and missing-binding
  failure. Forge and human artifacts are recorded mocks; real external writes
  stay blocked.

---

## `first-tree-welcome` — Welcome and Production-Scan Fix Routing

The skill loaded by the First Tree onboarding start-chat path, an explicit
welcome / intro / value-first first-work conversation, or the production-scan fix
first chat. It helps the agent start with the user's immediate goal, then routes
to setup or Context Management skills only when the conversation actually
requires them.

**Design contract:**

- **Value before setup.** The welcome path should not package Context Tree
  creation, GitHub App installation, source-repo binding, or other setup work
  as the user's first task when the user has not asked for setup.
- **Production-scan fix launcher.** Welcome also owns the production-readiness-scan
  fix first chat: it launches a pre-selected fix drawn from a completed scan and
  never re-scans or looks for a scan skill. With two or more eligible blockers it
  acts as a launcher and fans the fixes out into their own parallel chats; with
  exactly one it fixes in place. Judgment-call findings are surfaced, not
  auto-fixed.
- **Setup is a separate branch.** If the user is explicitly in tree setup,
  repo binding, or bootstrap mode, welcome routes to the appropriate setup or
  `first-tree-seed` path instead of pretending setup is already done.
- **Tree operations stay with tree skills.** Welcome may mention or route to
  `first-tree-read`, `first-tree-seed`, `first-tree-write`, or
  `context-tree-audit`, but it does
  not replace their read/write/bootstrap contracts.
- **Goal-first state routing.** With no concrete task, welcome asks once for the
  outcome the member wants first rather than asking for a repository, path, URL,
  binding, or setup. It completes a concrete task directly when existing code
  is not required. Only a task that genuinely needs existing code and has no
  readable source triggers the minimum source-input ask: pasted or attached
  content, a local project folder, or a Git repository URL. It does not scan
  the member's computer, register the project as a Team resource, or require
  provider or Context Tree setup. With a readable project, it reads a bounded
  entry surface and sends a two-sentence access receipt grounded in real
  repository evidence; the receipt is not itself a value result.
- **One in-chat first-work loop.** Welcome offers one or two single-select
  microtasks plus free input, with at least one read-only option. A mutation is
  eligible only when its exact target, change surface, and focused check are
  already clear. The selected microtask is completed in the welcome chat and
  yields one evidence-backed judgment, a bounded call chain, or a minimal diff
  with its focused check. The first menu does not contain setup, pull-request
  or merge-request work, a bundled or multi-select workload, or initial
  child-chat fan-out. This
  keeps navigation and coordination cost out of the path to the first useful
  result.
- **One contextual bridge.** After the result, welcome asks exactly one directly
  related next-step question. A completed diff may bridge only to explicit
  pull-request or merge-request consent. GitHub App setup is eligible only
  after a GitHub pull request exists and live CI, review, or merge tracking is
  needed and unavailable. Context Tree work is never offered from the result,
  even when the result exposes a durable cross-module decision; only an explicit
  member request routes to the matching Tree setup, read, or write workflow.
  Independent task chats are reserved for a later explicit request for multiple
  larger tasks.

**Cross-Domain.** Onboarding owns kickoff-kind semantics and the
visible-copy-versus-metadata activation boundary; this skill contract consumes
those signals but does not define the web start-chat flow.

---

## `first-tree-file-bug` — First Tree Bug Reporting

The skill loaded when a user reports a defect in First Tree itself — the CLI,
agent runtime, chat delivery, web app, GitHub integration, or Context Tree
tooling — and wants it reported. It gathers the bug context, opens a GitHub
issue on the First Tree repo with the user's `gh` CLI, and opens a dedicated
chat that follows the issue for tracking.

**Design contract:**

- **Core tier, no tree dependency.** Bug reporting must be available to every
  agent regardless of Context Tree binding, so the skill ships core. Its only
  external dependency is the user's `gh` CLI.
- **First Tree defects only.** The skill covers faults in First Tree itself,
  not bugs in the user's own project code or third-party tools. Ambiguous
  fault location is resolved before an issue is filed.
- **Confirm before filing.** Filing is outward-facing and publishes to a
  public tracker, so the agent shows the drafted issue to the user and gets
  explicit sign-off before creating it.
- **Never publish secrets.** Tokens, credentials, and private data are
  scrubbed from logs and error output before anything is filed. The chat ID
  and reporting user ID are opaque correlation identifiers, safe to include.
- **Security issues route elsewhere.** A suspected vulnerability goes through
  the repo's `SECURITY.md` reporting path, never a public issue.
- **The user's own GitHub identity.** The issue is filed under the user's
  `gh` authentication, not a platform credential. A missing or unauthenticated
  `gh` is a local gap the agent works around by handing the drafted issue to
  the user — not a First Tree platform capability gap.
- **Dedicated tracking chat.** After filing, the skill normally opens a new
  chat (`chat create`, with the reporting user) and follows the issue there
  (`github follow --chat`), rather than into the chat where the bug was
  reported — so each issue's lifecycle is tracked in its own thread and does
  not clutter the reporting conversation. If opening that chat or obtaining its
  id fails, it falls back to following the issue in the current chat and
  reports that the dedicated tracking chat could not be opened. The skill sets
  an explicit stable topic on the tracking chat at creation because an
  agent-declared `github follow --chat` does not auto-rewrite the chat topic.
- **Reporting only.** The skill files the issue and opens its tracking chat; it
  does not touch the Context Tree and does not diagnose or fix the underlying
  defect.

---

## `first-tree-qa` — Risk-Tiered Professional QA

The skill loaded for testing, validation, reproduction, release qualification,
performance assessment, or QA case maintenance. It provides the general QA
lifecycle for any software repository; First Tree's `packages/qa` is the
repository-specific authority for tier details, current commands, environments,
cases, evidence assets, and templates.

**Design contract:**

- **Lowest sufficient tier and scope.** The agent resolves the requested
  conclusion and selects the least expensive tier and narrowest boundary that
  can support it. Changed paths, public-contract impact, statefulness,
  cross-surface reach, failure blast radius, and credible adjacent risk shape
  the boundary; line count alone does not. A vague request does not authorize
  full-system setup, and escalation occurs only when a smaller tier or scope
  cannot support the required evidence.
- **Test-only for deterministic evidence.** Deterministic integration and
  regression questions use the smallest matching repository product tests and
  report only what those checks prove. Repository-wide tests remain appropriate
  when shared inputs or the requested conclusion have repository-wide reach.
  This tier does not create a live-product harness or imply release readiness.
- **Focused-local for ordinary live behavior.** Feature validation, defect
  reproduction, and focused performance work start only affected surfaces and
  the nearest boundary required by the claim. Local non-isolated execution is
  allowed when state ownership, attribution, reset, and retention remain
  credible; the resulting claims stay bounded to the observed paths and
  recorded environment.
- **Full-isolated for release-level risk.** Release preflight or qualification,
  release-sensitive, clearly major or high-risk, cross-surface, and explicitly
  isolated requests take an exclusive clean task slot in the QA warm
  environment. This tier specifies isolation strength, not automatic
  whole-product breadth: Build/Run/Drive/Observe/Measure/Reset and the pre-plan
  `QA READY` gate cover the selected affected and critical adjacent surfaces.
  Every shipped surface initializes only for explicit release-wide
  qualification; blocked in-scope capabilities do not erase safe independent
  readiness evidence.
- **Warm environment with task resets.** QA owns one compatible environment
  outside the product repository and reuses the same attributed task slot
  across retries and exact-target revisions. Between tasks, it resets
  task-owned mutable state and releases the lease while retaining healthy
  infrastructure, caches, images, and compatible services. Operator/customer
  state, logged-in profiles, writable provider homes, and unattributable
  mutable state are not reusable.
- **Independent product evidence.** The product under test remains unchanged;
  run state, evidence, and reports live outside it. Source-aware and gray-box
  reasoning are allowed, but claims about real behavior require the relevant
  final artifacts or public product boundaries.
- **Honest bounded outcome.** Every run reports exactly one of `PASS`, `FAIL`,
  `BLOCKED`, or `INCONCLUSIVE`, with validated scope, environment, evidence,
  performance observations, limitations, and one case disposition:
  `no-change`, `candidate-new-case`, `candidate-case-update`,
  `move-to-product-test`, `move-to-skill-eval`, or `merge-or-retire`.
  A move disposition relocates an existing committed QA case; correctly layered
  existing coverage with no QA case to migrate is `no-change`.
- **Case maintenance is separate.** A QA run does not mutate the committed case
  library. Explicit maintenance work keeps live, cross-surface, provider,
  release, exploratory, or judgment-dependent risks as QA cases, moves stable
  deterministic behavior to product tests, and moves recurring agent behavior
  to skill evals.
- **Compact custom prompt.** The QA agent's custom instruction stays at five
  sentences or fewer. It identifies role and safety boundaries, then routes
  core principles to the Skill and repository details to `packages/qa` instead
  of carrying a second workflow copy.

---

## Cross-Skill Boundaries

The contracts interlock; the boundaries are themselves durable.

| Situation | Skill / channel |
| --- | --- |
| User needs task-scoped tree context from a task / path / feature signal | `first-tree-read` |
| User gives a specific PR/MR, doc, or note and says "reflect this in the tree" | `first-tree-write` |
| User seeds a brand-new empty tree right after Cloud onboarding | `first-tree-seed` |
| Cloud Context Reviewer wake-up or human explicitly requests review of a Context Tree PR/MR | `context-tree-review` |
| Human explicitly requests a whole-tree, domain, or selected-normal-path audit | `context-tree-audit` |
| User is in an onboarding welcome, intro, value-first first-work, or production-scan fix chat | `first-tree-welcome` |
| User hit a bug in First Tree itself and wants it reported | `first-tree-file-bug` |
| User asks to test, validate, reproduce, release-qualify, assess performance, or maintain QA cases | `first-tree-qa` |
| User asks for workspace collaboration, chat delivery, forge entity attention, source worktree mechanics, or daemon safety | Generated briefing |
| Agent needs the common Context Tree authorship baseline: source-system boundary, content-class authority, double test, content model, add/edit rules, or node shape | Generated briefing |

The hand-offs are explicit:

- **Review excludes read.** A Context Tree pull request or merge request review loads
  `context-tree-review` exclusively. It does not run `first-tree-read` first,
  because that workflow refreshes and reads the main tree instead of the
  detached reviewed head.

- **Audit excludes read.** An explicit broad stored-tree audit loads
  `context-tree-audit` exclusively. It does not run `first-tree-read` first,
  because Audit owns the stable binding-branch snapshot, validation order,
  evidence classification, and finding routing.

- **Read → write.** A read task that discovers a source-driven tree
  update need does not edit inline. It reports the source pointer and
  switches to `first-tree-write` only when the user or routing layer asks
  for a write. In BYO mode, Write preserves Read's routed Team and exact
  snapshot, then obtains the separate after-plan user confirmation before any
  authoring mutation.
- **Seed → write.** Bootstrap ends after the initial reviewed tree
  exists. Later incremental changes use `first-tree-write` against one
  concrete source at a time.
- **Write → drift follow-up.** A writer that notices adjacent drift
  outside the provided source keeps the current PR/MR scoped to the source
  and records any broader audit as a follow-up outside the node body.
- **Audit → write or escalation.** A local mechanical or strong semantic
  finding from an explicitly authorized Maintenance run hands an
  evidence-backed source to `first-tree-write`; weaker or authority-bound
  findings stay in the report unless that same authority explicitly permits an
  issue, proposal, or tracked human decision.
- **Welcome → tree skill.** On an explicit member request, Welcome routes setup,
  read, seed, and write work to the matching tree skill instead of absorbing
  those operations into onboarding prose. For a selected tree build, welcome names the desired
  provider and review outcome but leaves GitHub's exact approval-ruleset
  contract and GitLab's no-synthetic-approval boundary to seed.
- **Briefing → skill.** The generated briefing is the always-present router for
  installed skills, hard collaboration rules, and the shared Context Tree
  Policy baseline. Step-by-step workflow and skill-specific examples stay in
  the matching skill so the briefing does not become a stale copy of the skill
  payload.
- **QA skill → repository package.** `first-tree-qa` owns core principles and
  the risk-tiered lifecycle; repository-local QA instructions and assets own
  the concrete tier criteria, commands, environments, cases, and evidence
  rules without creating a competing lifecycle.

The non-automatic hand-off is a choice: chaining unrelated findings into
one tree PR/MR breaks owner-correct routing and rollback granularity.

---

## Skill Eval Contracts

The Context Management skill family is guarded by `packages/skill-evals` in the
source repo. The eval framework runs real agent subprocesses inside
per-case workspaces, installs only the relevant skill payloads, and uses
recording / failing shims around external commands so the suite can observe
behavior without letting an eval mutate real GitHub, chat, source, or tree
state.

The same harness also covers `first-tree-welcome` because onboarding is the
entry point that decides whether a user is in setup, tree kickoff, or value-first
first-work flow. Welcome's broader delivery channel remains owned by the
generated briefing / onboarding surface rather than by this tree skill
contract.

The coverage model is intentionally layered:

- **Floor** records that each shipped skill has declared coverage and that
  fixtures / cases are structurally valid without calling a model.
- **Gate** runs a small set of deterministic live evals for each skill's
  highest-risk behavior.
- **Quality** runs LLM-as-judge only after the corresponding deterministic gate
  passes, and judges the real artifact produced by that gate.
- **Periodic** is the place for broader matrices, extra providers, full
  welcome-row coverage, or live First Tree runtime E2E. Those do not belong in
  the default skill gate.

Agents select and run only no-model Floor checks by default. Gate, Quality, and
Periodic remain available only when a human explicitly instructs the agent to
run them; changed-file selection never recommends model-backed execution. This
keeps routine skill work deterministic and bounded while preserving deliberate
behavioral evaluation under human control.

Current per-skill eval expectations:

| Skill | Durable eval contract |
| --- | --- |
| `first-tree-read` | The current live gate proves positive single-candidate BYO reading plus negative no-trigger behavior, hierarchy-help ordering, and concept-level Tree facts. Local no-model floors and product tests own guarded-root resolution, immutable read intent, filesystem mode, projection selection, and binding/latch failure behavior. Formal cross-surface QA still owns real multi-Team ambiguity and the assembled Local lifecycle across Chats, Agents, source transitions, and missing Git. |
| `first-tree-write` | The current live gates cover no-source refusal, durable-source writes that produce a verified remote Tree diff, and implementation-only sources that must not write. Local no-model floors and product tests own the live-write contract, repair-only entry, post-write guard, and zero Git/forge workflow. BYO confirmation wording and pre-mutation ordering currently have static Skill/projection assertions rather than a dedicated live gate; formal cross-surface QA still owns real provider authority, push/review behavior, and assembled Local crash-repair and freeze behavior. |
| `first-tree-seed` | The current live gates cover empty-tree bootstrap with source present, non-empty-tree and missing-source refusal, and the bare-source-repo worktree protocol. SCOPE parsing/validation has product tests, and the Phase 1 Skill contract states the SCOPE requirement, but no dedicated static or live assertion currently proves Seed SCOPE creation. A real new-Tree SCOPE proposal and its protected review remain formal cross-surface QA. |
| `context-tree-review` | Existing deterministic coverage requires trusted Chat/Reviewer/runtime-session authority, validation before semantic reads, exact detached-head integrity, exclusive provider routing, and at least one provider-native outcome. SCOPE ask and no-repair rules currently have floor/static assertions rather than a real provider run. Formal cross-surface QA still owns add/edit/delete/rename approval, credentials, repair, push, provider outcome, repository governance, and merge. |
| `context-tree-audit` | Live gate runs with the complete default skill family and requires exclusive audit routing, a clean detached binding-head snapshot, validation before semantic reads, evidence-based action selection, cleanup, and zero mutation for report-only or unbound cases. Deterministic fixtures distinguish focused repair, write handoff, issue/proposal escalation, tracked human authority, a non-`main` binding branch, and provider-isolated draft GitHub PR / GitLab MR plus follow behavior while blocking real external writes and self-review or merge. |
| `first-tree-welcome` | Deterministic and live coverage hold the no-task goal ask, direct non-code completion, conditional minimum source-input ask, bounded repository read and receipt, one-or-two single-select menu plus free input, current-chat first result without initial fan-out, and one directly related non-Tree bridge. Negative coverage rejects broad scans, unauthorized writes, premature pull-request or merge-request work, proactive Tree setup, and role/setup leakage across Context Tree states. Quality judges real first-work output for evidence, boundedness, usefulness, verifiability, and contextual next-step relevance. |
| `first-tree-qa` | Floor coverage locks metadata, tiered lifecycle order, the Skill/package boundary, all three tiers, risk-scoped planning, warm-environment reuse/reset, capability vocabulary, and case dispositions. Four deterministic live gates enforce behavior: test-only avoids live setup; focused-local limits capabilities and checks shared state before use; the two full-isolated cases keep readiness and planning inside a high-risk CLI-only boundary without initializing unrelated Web capability. Live tiers require exact-target environment preparation and finalization evidence plus matching report facts rather than prompt or static markers alone. Every case keeps the product source clean and bounds its reported conclusion to the selected tier and scope. |

`first-tree-file-bug` ships without skill-eval coverage by design: the harness
models repeatable, model-graded workflows, and this skill's core action is an
external GitHub-issue write gated on explicit human confirmation — a
side-effecting, human-in-the-loop flow the live gates are not built to grade.
Its guardrails are held by unit / drift tests in the source repo instead, and
it is named in an explicit uncovered-skill inventory so the omission is
deliberate rather than silent. Revisit if it grows a deterministic,
model-gradable surface.

Eval failures are evidence, not automatically an eval bug. If a failure points
to unclear or insufficient skill behavior, the skill content should not be
edited opportunistically and the eval should not be weakened to pass; the
failure is escalated for human judgment. Harness, fixture, and oracle bugs can
be fixed when the source of the false failure is clear.

Live eval remains human-directed and outside ordinary unit-test semantics. Code
changes use ordinary tests, and agents use eval selection only for no-model
Floor checks. Gate, Quality, or Periodic runs require an explicit human
instruction; their summaries and comparisons remain available as evidence
after such a run.

---

## Shared Invariants

Every skill in the topology assumes these. Changing them is a cross-skill
change.

- **Code is the ground truth** for stale or wrong tree claims unless a
  node explicitly carries `decisionLocksCode: true`, in which case the
  drift escalates to a human. See
  [context-tree-model.md § Ownership Tiers](context-tree-model.md#ownership-tiers).
- **`first-tree tree verify` is the final gate.** Authoring workflows run
  `verify` before opening a PR/MR, and Reviewer repairs run it before commit and
  push; Local authoring runs it before its final live-authority guard and
  completion claim. A non-zero exit blocks that mutation or completion. The strict content-class contract
  covers root and normal-node metadata,
  tree-local links, archive boundaries, member validation, and the progress
  checklist. Archive/supporting content is not treated as normal truth, and
  plain prose that explains the class is not a link dependency. Skills and the
  per-clone pre-push hook run the same `verify` gate; an explicitly installed
  validation CI runs it as an additional backstop. The gate is
  deliberately immediate and unversioned: there is no repository policy
  marker, warning-only compatibility mode, or alternate strict invocation.
  One active contract keeps every caller on the same structural truth; any
  future expansion of hard failures is a breaking migration that needs
  guidance. Agents may repair mechanical findings, but ownership assignments
  and promotion of durable archive material require the relevant human or
  source-backed decision.
- **One source = one remote Tree PR/MR.** Bundling unrelated sources in a
  Git-backed Team Tree breaks owner-correct routing and rollback granularity.
  The Local Write variant applies one source-backed live edit without a forge
  artifact or rollback promise.
- **No implementation detail in tree nodes.** Function signatures, class
  names, API shapes, build config, and test fixtures live in the source
  repo. Tree nodes capture decisions and rationale.
- **Skill descriptions are the agent's routing table.** Adding a skill
  whose description overlaps an existing one breaks progressive
  disclosure; renaming a skill in a way that changes which triggers it
  matches is a breaking change for every workspace that has an installed
  copy.
