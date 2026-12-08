---
title: "Context Tree PR Reviewer"
description: "Dedicated GitHub App webhook path that routes Context Tree repository pull requests to the Context Reviewer Agent."
soft_links:
  - /system/context-management/task-skill-design.md
  - /system/cloud/github/github-app.md
  - /system/cloud/automation/github-webhook-routing.md
  - /system/cloud/automation/gitlab-integration.md
  - /system/cloud/context-tree/binding.md
  - /system/cloud/agents/visibility-and-membership.md
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/inbox-delivery.md
---

# Context Tree PR Reviewer

## Decision

Context Tree pull request review is a dedicated GitHub App webhook path for the
organization's bound Context Tree repository. Supported activity creates or
reuses one pull-request-scoped Reviewer Chat, sends a Server-authored trusted
run, and wakes the organization's selected non-human **Context Reviewer
Agent** through the ordinary Chat, Inbox, and runtime mechanisms. The writer
does not create a review Chat or task packet.

The Context Reviewer Agent is distinct from the GitHub Task Agent configured
for other GitHub repositories, and the two roles may not name the same Agent.
Within the bound Context Tree GitHub repository, each normalized supported
Issue or pull-request event may invoke the Context Reviewer Agent through
generic GitHub event routing; Automatic Context Review invokes it through this
dedicated trusted Reviewer path. Automatic Review gates only the trusted path:
turning it off does not disable an ordinary automatic provider task. An
ordinary run receives only the recipient-bound capability to publish its
terminal App response to the originating entity; it receives no App
review-verdict, approval, repair, or merge authority. Automatic provider work
in every other GitHub repository goes to the separate GitHub Task Agent under
the same reply boundary.

The Reviewer validates and reviews the latest live pull request. Only the
Server-authored trusted run in the active configured Reviewer runtime
authorizes review-branch repair, push, App review-verdict publication, or
merge; an ordinary human request or a fork receives read-only review findings.
Under that authority the Reviewer may repair a same-repository branch with its
host's local `git` and `gh` identity. Repair does not require a PR-body consent
block or machine-readable file scope. It is limited by the Context Tree policy,
the reviewed change, protected decision, ownership and governance boundaries,
and the local identity's ordinary repository permissions. After a repair the
Reviewer runs `tree verify`, checks the complete diff, commits and pushes
normally, then repeats the full validator-first and semantic review on the
latest state; duplicate webhook wake-ups are acceptable.

Only a trusted run in the active Reviewer runtime may submit an outcome, and
`APPROVE` additionally requires a ready, validated, semantically safe pull
request with acceptable checks.
Cloud re-resolves the current binding, configured Reviewer, installation,
pull request and live head, then uses the App to create one commit-bound
`APPROVE`, `REQUEST_CHANGES`, or `COMMENT` review. The client cannot choose the
repository, pull request, Reviewer identity, App credential, or publication
head. The App credential never enters the local runtime.

Each run owns only its own publication claim. Runs are not elected current or
ordered against one another, and occasional duplicate runs or reviews are an
accepted consequence of at-least-once webhook delivery. Cloud durably claims
each run's publication and reconciles an uncertain write against its exact
remote outcome instead of blindly repeating it.

After an App approval, the Reviewer may make one immediate squash-merge attempt
using only its local `gh` identity and the exact head returned by that successful
App response. The attempt must create no deferred queue or automatic state and
must not retry, substitute another head or use a bypass. An unconfirmed result
may receive one read-only reconciliation and is reported as merged, open or
unknown only from that evidence. Merge safety also relies on the repository
requiring at least one current approval and dismissing stale approvals after a
push; First Tree does not probe or repair that policy at runtime. Existing
Context Tree repositories must be migrated before relying on this workflow. The
App does not merge.

Root `SCOPE.md` is a protected routing decision. Any addition, edit, deletion,
or rename pauses the run before repair or outcome publication. The Reviewer
never repairs that file; it creates one tracked ask to its current same-Team
active-Admin manager, bound to the pull request, exact head, SCOPE digest, and
full proposed body or explicit deletion state. Admin authority is checked when
the ask is created and when its answer is consumed. Rejection or an intervening
head, digest, or authority change requires a new ask. This SCOPE-specific gate
does not add a generic live manager-role check to ordinary dispatch, repair,
App publication, or merge.

The App-authored review identifies its public executor as `First Tree Context
Reviewer` and names the reviewed head. When the Reviewer has pushed a repair,
the summary also names the repair commit and labels the current host `gh` login
only as GitHub CLI session context. It does not expose internal Agent, Client,
or private Chat identity, infer commit authorship or push credentials, or
predeclare the later merger; GitHub's native commit and merge events remain
authoritative for those completed actions.

The supported triggers are:

- `pull_request.opened`
- `pull_request.reopened`
- `pull_request.ready_for_review`
- `pull_request.synchronize`
- PR `issue_comment.created`
- `pull_request_review_comment.created`
- `pull_request_review_comment.edited`

## Rationale

Context Tree authorship remains Git-native while Cloud owns only the narrow App
review-verdict authority. Reusing a PR-scoped Reviewer Chat preserves review
continuity without requiring a writer-owned orchestration protocol. Local
credentials are the natural authority for repair and merge because they are
already governed by repository permissions; keeping the App credential in
Cloud limits its role to the canonical GitHub review. Publicly naming the
Reviewer role and reviewed head makes that automation legible without
collapsing App publication and local GitHub actions into one identity.
Keeping the Context Reviewer separate from the general GitHub Task Agent
protects the durable-context governance role from unrelated repository work.
Reusing that Reviewer for ordinary automatic provider work only inside the
bound Context Tree repository preserves one accountable owner for that domain,
while the trusted-run boundary keeps review-verdict authority scoped to the
invocation rather than the Agent identity alone. The ordinary task's separate
App reply capability makes its public completion attributable to the team-level
automation without widening that governance authority.

The design intentionally favors a small live-state workflow over a distributed
head-election protocol. Context Tree PRs are normally changed by their assigned
Reviewer, so the low-probability window in which another actor pushes between
local inspection and Cloud publication is accepted. Binding the later local
merge to the successful App response head closes the approval-to-merge race
without introducing run ordering or provider queue orchestration. Repository
stale-review dismissal remains a required independent guard for pushes after
approval. Duplicate runs are also accepted because only Server-authored runs can
publish through the App.

## Constraints

- The target repository is the normalized repository in the organization's
  current Context Tree binding. Ordinary code repositories and other tree
  repositories do not trigger this workflow.
- `pull_request.edited` and `issue_comment.edited` do not trigger Context
  Review. Issue comments qualify only when their issue is a pull request.
- The Context Reviewer Agent must be the current active non-human Agent
  configured by an organization Admin, must itself be managed by a same-Team
  active Admin when listed, assigned, or enabled, and must differ from the
  GitHub Task Agent for other GitHub repositories. Members may read only the
  configured Reviewer summary.
- New and reused Reviewer Chats are reserved by a Server-owned
  organization-and-PR key; caller-writable metadata cannot create or claim
  them. Genuine pending runs minted before reservation enforcement in
  unreserved rooms can retain prior technical authority. They are an accepted
  unsupported rollout state: the current contract intentionally adds no
  migration, revocation, or supersession machinery for those runs. Follow-up
  messages use the normal message, Inbox, and runtime path.
- Webhook payload facts are discovery hints. The Reviewer reads the latest live
  pull request before reviewing, repairing, publishing, or merging.
- Draft pull requests never receive approval. Blocking outcomes request
  changes; supporting-only or human-authority outcomes use a non-approving
  comment review.
- Repair, push, publication, and merge require the trusted Reviewer run. A
  human-only request and a fork remain read-only. Every repair is followed by
  `tree verify`, complete-diff inspection, and a full review of the resulting
  latest state before an outcome is chosen.
- The App installation must cover the bound repository and grant live
  `pull_requests: write`. Missing, suspended, or read-only installations fail
  closed without a local-user credential fallback. Other App permissions and
  webhook subscriptions remain unchanged.
- A repository using this workflow must require pull requests, at least one
  current approval, stale-review dismissal on push, and non-fast-forward
  protection. It must not retain the retired `first-tree/context-review`
  required status. Seed attempts this governance for new repositories; existing
  repositories require an administrator migration. Runtime publication and
  merge do not query rulesets or add bypasses.
- GitHub receives only the App-authored pull request review. The Reviewer must
  not duplicate the verdict as a top-level comment, commit status, or terminal
  Chat receipt. An uncertain App write remains fail-closed until the same run
  can reconcile its exact remote outcome.
- Context Reviewer triggers take precedence over ordinary task-scoped tree
  reading. Review uses a detached pull request snapshot rather than refreshing
  the mutable default-branch checkout first.

## Cross-Domain

GitHub App owns webhook ingress, event filtering, installation credentials, and
the final review mutation. Context Tree binding owns which repository is the
team's tree. Chat, messaging, and Inbox delivery own trusted-run conversation
creation and wake-up. Generic GitHub entity routing remains independent and
keeps its ordinary follow, target, and wake behavior. A routed automatic task
may gain only its recipient- and entity-bound terminal-reply capability; those
Chats do not gain Context Review verdict authority.

This node defines the GitHub adapter, not the provider-neutral review contract.
A GitLab-bound tree uses its current inbound connection to dispatch a trusted
MR run, and the Reviewer records and applies the result through local
`git`/`glab` authority. GitLab does not use the GitHub App publication,
approval, ruleset, or `tree review` path.
