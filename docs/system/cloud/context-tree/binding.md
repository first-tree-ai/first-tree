---
title: "Context Tree Binding"
description: "organization-level Context Tree repo and branch binding"
soft_links:
  - /system/cloud/context-tree/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/agents/resources.md
  - /system/cloud/release/channels-and-updates.md
  - /system/context-management/task-skill-design.md
  - /system/context-management/external-byo-context.md
---

# Context Tree Binding

Context Tree binding is the organization-scoped pointer from Cloud to the
team's Context Tree repo and branch. It is shared team state, not a global
deployment variable or an agent-local preference.

---

## Decision

**The team Context Tree binding lives in the `context_tree` organization
settings namespace and carries one executable forge provider when that
provider can be resolved safely.**

The namespace stores `repo`, an optional `branch` that defaults to `main`, and
an optional `provider` of `github` or `gitlab`. Provider-aware initialization
writes all three. Legacy or manually edited bindings may remain without a
provider when their forge cannot be classified from the repository and the
Team's current GitLab connection; that state preserves the pointer but disables
provider automation rather than guessing. Members may read the binding;
organization admins may write it. Changes apply to new managed-agent sessions.
Existing managed sessions keep the tree value they started with, so admins
should ask members to restart agents after changing the binding. The underlying
explicit-Team `tree read` administrative primitive instead resolves the current
binding once at snapshot activation: that snapshot stays exact, and the next
call observes the new binding. External BYO loader-resolved Skills reach this
authority only through scoped candidate routing and the hidden snapshot bridge.

A Context Tree repository backs one Team. Two Teams sharing a repository merge
their decisions, constraints, and ownership into a single tree, so every path
that records a binding refuses a repository another Team already holds —
whether Cloud chose that repository on the Team's behalf or an admin named it
through Settings or the agent-driven `tree init` callback.

Ownership is decided on repository identity rather than URL text, because the
binding contract accepts several transports and spellings for one repository
and a text comparison would let an alias claim a tree that is already someone
else's. That identity is the repository's web origin and path, taken from
wherever the reference states it. GitHub states it implicitly, having one fixed
origin and no port. An HTTP(S) reference states it outright, port included, and
needs nothing further — a Team that later loses its forge connection still owns
the repository it is bound to. Only an SSH or scp-like reference states no
origin at all, and its transport port is never the forge's, so it resolves
through the exact instance origin of its own Team's connection.

One repository therefore has one identity however it is spelled, so a Team on
HTTPS and a Team on SSH are seen to hold the same tree, while two self-managed
instances on one host stay distinct because a non-default web port is part of
which forge it is. An SSH reference whose Team has no usable connection has no
establishable origin and is left unclaimed rather than matched on a guess.

The refusal reads the recorded bindings rather than serializing on the
repository, so it holds between writes that are ordered and not between writes
that are simultaneous: two Teams binding one repository at the same instant can
both observe no holder. Bindings recorded before this rule are likewise not
separated retroactively. Neither case makes a shared tree supported; both mean
the recorded pointers must be read as what each Team currently holds rather
than as proof that no repository is shared.

The repository may live on GitHub or the Team's current GitLab Self-Managed
instance. A GitHub repository that backs the binding may be owned by a GitHub **User**
(a personal account) or a GitHub **Organization**. The repository is the Context
Tree's storage backend; its GitHub owner is independent of the First Tree
organization that owns the binding. Personal GitHub accounts are a first-class
Context Tree storage owner, not a blocked or degraded case.

## Contract

Cloud reads and writes the binding through organization-scoped APIs only:

- The underlying explicit-Team `tree read` primitive validates the named Team's
  current active membership and binding once before publishing an exact
  snapshot. It is available to managed or administrative callers, not as an
  External Skill shortcut around grants and SCOPE routing. Web
  selection, account-wide current state, cached role, and another Team's result
  are not authority.
- External Claude Code or Codex integration receives each authorized Team from
  that Team's Setup or invitation handoff and records a provider-scoped global
  or directory grant, or an ephemeral session-only candidate. Each task
  considers only the complete highest-priority local grant set, validates those
  Teams' current membership and bindings, and uses their exact root SCOPE
  definitions to select one Tree. Team repository resources and SCOPE links are
  routing signals, never activation authority. Each external Read/Write repeats
  the selected receipt and live authority boundary before Tree access.
- Settings → Context Tree may write `context_tree` when an admin binds an
  existing tree or edits team Context Tree settings; agent-driven `tree init`
  writes it through the admin-scoped CLI callback after publishing a missing
  tree.
- The current user-facing create path is agent-driven. A dedicated setup chat
  resolves the source and tree state, and `first-tree tree init` creates or
  adopts, publishes, and binds a missing tree through the initiating admin's
  local `git` plus native `gh` or `glab` identity. GitHub App installation,
  repository catalog access, and source resource registration are not
  prerequisites for this path. GitHub setup attempts the current review
  ruleset; GitLab setup neither simulates approval nor creates a ruleset.
- The Cloud initializer endpoint is a supported compatibility API for explicit
  callers, with no current `/context`, onboarding, or Settings setup entry. It
  may write `context_tree` only after Cloud completes its minimal GitHub
  bootstrap for the new repository: first create `NODE.md`, then create
  `.github/workflows/validate-tree.yml`. Before those writes, Cloud must mint a
  GitHub App installation token and verify the live token permissions include
  `administration: write`, `contents: write`, and `workflows: write`. New setup
  surfaces must use the agent-driven path rather than make this initializer or
  its App permissions a general setup gate.
- Cloud initializer provisioning is owner-agnostic and decided by live
  capability, not by account type. The repository name it provisions is derived
  per organization, not from the Team display name alone: display names are
  deliberately not unique and one GitHub account may host several Teams, so a
  name derived from the display name cannot identify a Team. The provisioner
  adopts an installation-accessible repo when one exists and no other Team is
  bound to it — adoption recovers this Team's own half-created repository, and
  a repository another Team already holds is refused rather than taken over,
  because a matching name is a guess about ownership while the recorded binding
  is the fact. Otherwise it creates the repo under the installation account. An
  Organization repo is created with the installation token; a personal-account
  repo can only be created with the acting admin's GitHub App user token (the
  installation token cannot create a repo under a user account), so the acting
  admin must own the installation account, and Cloud re-verifies installation
  access to the newly created repo before persisting the binding.
- When the App cannot yet reach the created or existing repository — a
  selected-repositories install that has not added it, or a missing/expired user
  authorization — Cloud returns a recoverable error directing the user to grant
  the App access or reconnect GitHub and retry, rather than rejecting the account
  type.
- Repository-selection scope is not a standalone bootstrap precondition.
  Installations limited to selected repositories attempt the same new-tree
  create/adopt/write path as all-repository installations; the live GitHub
  authorization result decides whether the tree repository is available.
- Binding is fail-stop for the Cloud initializer. If the permission check, repo
  setup, `NODE.md` write, or validation-workflow write fails, Cloud must fail
  before persisting `context_tree`; retry should not have to repair a
  half-configured org setting.
- The Context tab, invitee onboarding, and agent/session startup read the same
  setting. Web must not infer the binding from local files, repository names,
  or chat history.
- Settings treats `context_tree.repo` as the initialization boundary.
  Settings → Context Tree is the canonical configuration surface: when no repo
  is bound, its admin view offers the agent-driven setup entry and an explicit
  manual-binding escape hatch, while members see that an admin owns setup. Once
  a repo is bound, the page shows the repository, branch, and provider directly
  and links to the read-only Context view. Members may read the same Team facts;
  only organization admins receive binding or automatic-review mutation
  controls.
- After an agent creates and publishes a new tree, `first-tree org bind-tree
  <tree-repo-url>` records the final repo URL for the current organization.
  `--org <orgId>` disambiguates multi-org users.
- Context Tree feature settings are separate from the `context_tree` binding.
  Context Reviewer is meaningful only when a Context Tree repository is
  already bound, the provider is executable, the feature is enabled, and the
  configured reviewer is valid for the organization. GitHub additionally
  requires App coverage with accepted `pull_requests: write`; GitLab requires
  the current connection to match the exact repository origin. Saving Automatic
  Review intent does not require prior inbound traffic. Reviewer candidates,
  assignment, and enablement require the selected Agent's manager to be a
  same-Team active Admin. Every MR dispatch
  must still pass live exact-repository, branch, connection, and Reviewer
  authority checks. Web should not present feature configuration as actionable
  before a usable binding exists, and must surface provider-specific recovery
  instead of silently falling back to another provider or user identity.

Settings places Context Reviewer in **Automatic review** after **Binding** on
the dedicated Context Tree page. It is subordinate configuration for the bound
tree, not a third repository model or a repository setting. The row may
summarize the saved reviewer and provider readiness, while Binding remains the
authority for repository and branch. **Coding-agent access** follows as the
personal handoff for using a ready Team tree from Claude Code or Codex; it does
not change Team binding or review ownership.

The CLI callback is a bridge from agent-driven Git work back into Cloud's team
read model; it is not a broad org-management surface.

Cloud-owned initialization remains a narrow compatibility API: it
creates the minimum files needed for a new repository and records the resulting
binding, but it is not the current product setup entry. Agent-driven setup and
ongoing Context Tree authoring remain Git-native rather than browser editing
systems. Context Reviewer does not change that boundary; it only creates an
automatic review task for tree pull requests or merge requests.

## Boundary With Resources

The Context Tree binding is distinct from code resources:

- `context_tree.repo` points at the team's Context Tree repository.
- Team repo resources point at source repositories the agent can work on.

Current onboarding writes neither model: it does not register source resources,
create a tree, or bind one. Settings → Repositories owns **Code repositories**;
the adjacent top-level Settings → Context Tree entry owns the separate Team
tree binding, automatic review, and coding-agent handoff. This separation keeps
source access and decision context independently findable even though both are
repository-backed. A source may also be consumed directly from a local path or
Git repository URL in chat. Settings → GitHub & GitLab owns provider
connections, and Settings → Resources continues to own prompt, skill, and MCP
resources. Setup only summarizes readiness and links to these owning surfaces.
Tree binding is written by agent-driven `tree init`, explicit manual Settings
binding, or an explicit caller of the compatibility initializer. Legacy
source-repo settings are migration/backfill input, not the current team
resource catalog.

## Repository URL Contract

The org setting and Web/API write paths accept the safe git transports allowed
by the shared repo URL schema: HTTPS, `ssh://`, or scp-like SSH. Embedded
credentials are rejected so secrets do not leak into logs, API responses, or
Context Tree snapshots.

Provider resolution is one shared server contract rather than a caller-local
guess. GitHub repositories resolve through the GitHub origin. A GitLab
repository resolves only against the Team's current exact GitLab instance
origin, including a non-default port; SSH and scp-like spellings map through
that same origin. Ambiguous repositories keep their pointer but have no
executable provider. Changing a GitLab repository or connection to a different
origin must not silently transfer authority from the previous binding.

The current `first-tree org bind-tree` CLI callback is narrower: it accepts an
HTTP(S) URL from the published tree and the server setting rejects plaintext
`http://`, so the practical callback contract is an HTTPS tree repo URL. The
callback writes `repo` only; branch selection remains a settings UI/API concern.

Outside the compatibility initializer, Cloud records the pointer and exposes
snapshots. Context Tree authoring continues through Git-native repo changes,
pull requests or merge requests, Tree ownership and review routing, the current
forge's provider-specific controls, and First Tree tooling. A bound GitHub
Context Tree with an enabled, valid, routable Context Reviewer and usable App
coverage uses the App-backed approval contract. A bound GitLab Context Tree
with an enabled, valid Reviewer and a matching current connection uses inbound
MR events to start the review task; the Reviewer records outcomes and performs
repair, push, and exact-head merge through its local `git` and `glab` identity,
without a simulated approval or ruleset. Invalid, missing, or mismatched
provider authority fails closed rather than falling back to another provider or
user identity.

Cloud snapshot access is a separate capability from review automation. GitHub
may use a scoped App installation token. GitLab content is readable by Cloud
only through an anonymous HTTPS request to the exact current instance origin.
The current destination policy includes the exact public
`https://gitlab.com` origin by default; every other GitLab origin requires
exact deployment-managed authorization, including trusted CIDRs for private
destinations. A deployment that retains the deprecated compatibility policy
instead preserves its exact destination list and does not gain the built-in
origin until migration. A structurally valid GitLab binding may be saved
without that Web Context egress authority because the binding is the Team's
repository pointer, not outbound access permission. Cloud does not collect a
GitLab repository credential; private, unauthorized, unsafe, or unclassified
GitLab content is unavailable in Web while the saved binding, agent-local Git
work, and valid inbound automation remain independent.
A repository may maintain its own additional CODEOWNERS policy, but that is not
the default Context Tree contract.
