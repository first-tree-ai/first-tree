---
title: "Workspace Layout"
description: "Managed workspace projection for remote, Agent-private Local, and none Context sources."
soft_links:
  - /system/context-management/NODE.md
  - /system/context-management/agent-local-context.md
  - /system/context-management/task-skill-design.md
  - /system/cloud/onboarding.md
---

# Workspace Layout

The single-workspace-rooted Context-source model for managed First Tree agents.
One workspace directory holds a dedicated source-repo root and publishes at
most one active Context root: a regular remote clone at `context-tree/`, an
Agent-private live filesystem Tree at `local-context/`, or none. A frozen Local
root may remain beside a later remote clone, but coexistence on disk does not
make both authoritative. `.first-tree/workspace.json` names the active remote
or Local path, while `.first-tree-workspace/source-state.json` carries the
monotonic remote-observed latch; neither file can replace live Agent-scoped
Team authority. Source repos contain no First Tree files.

The local `workspace.json` manifest has no editing CLI — how its `sources`
list changes depends on the workspace layout (see §Adding and Removing Source
Repos). Creating or adopting a **remote tree repo** and setting the org's
`context_tree` binding, by contrast, an org admin's agent does directly with
provider-aware `first-tree tree init`: it requires an explicit Team, provider,
repository, branch, and create/adopt mode; uses the caller's local `git` plus
matching `gh` or exact-host `glab` identity; and records the executable provider
with the binding. It is server-auth-gated and fails closed for a non-admin,
changed binding, provider mismatch, or unavailable local forge identity. It
does not rewrite `workspace.json`. GitHub App coverage may still need to be
granted separately; GitLab requires the Team's current connection to match the
exact repository origin. Workspace provisioning itself stays an operator
action from the web console. The surviving `tree verify` validates
tree-internal structure and, for remote Trees with an explicitly installed
validation workflow, also runs in tree-repo CI rather than at the workspace
boundary.

---

## Why

A single uniform layout — workspace root + one published Context path +
source-root subdir + source subdirs + manifest — is what every cloud-managed
agent runs on. The same schema resolves either managed Context path while live
authority decides whether remote, Local, or none may be used. Encoding a second
manifest mode, dual-writing binding state across source and tree repos,
per-source Skill mirrors, embedding framework blocks in every source repo, and
adding a general binding-management CLI are rejected costs that this layout
does not need to pay.

Neither the underlying explicit-Team snapshot primitive nor an External BYO
routed snapshot extends this layout. The former names one Team for a managed or
administrative call; the latter first resolves scoped candidates and exact
SCOPE content, then snapshots the chosen candidate through the guarded bridge.
Either snapshot is task-owned rather than a workspace, acquires no manifest or
runtime steering files, and does not change managed launch-point rules.

---

## Core Assumption

A First Tree workspace is a single directory that holds:

- at most one **active Context root** named by the managed projection: the
  remote `context-tree/` repository or the live `local-context/` directory;
  both may physically exist after a remote observation, but the Local root is
  then frozen and is not an alternate active source;
- in the current agent-managed cloud layout, exactly one **source root**
  immediate subdirectory (`source-repos/`) containing zero or more **bare**
  source-repo clones (the code the tree describes);
- in a human-managed or legacy flat layout, zero or more regular source-repo
  checkouts directly under the workspace root instead;
- the workspace-level generated briefing, runtime hooks, and installed skill
  payloads.

The workspace directory itself is **not** a git repo. It is local state
on each machine.

**Launch point (invariant).** Managed-agent runtimes (Amp, Claude Code, Codex,
Cursor, Grok, Kimi, OpenCode, Pi, and any future runtime First-Tree Cloud
provisions) launch the agent with `cwd = <workspace-root>`. They do not launch
inside a source or tree subdirectory. This is enforced by the Client Runtime
spawn path — see
[system/cloud/runtime/client-runtime.md](../cloud/runtime/client-runtime.md)
for the contract and `packages/client/src/runtime/agent-slot.ts`
(`workspaceRoot = <dataDir>/workspaces/<agentName>` is what the slot
hands the handler before spawning).

The invariant matters because provider-native Skill discovery is anchored to
the runtime cwd and differs by provider. First Tree does not rely on ancestor
fallback or duplicate Skill mirrors inside content repos. Keeping the launch
point at the workspace root makes the active native projection reachable while
preserving the rule that source and Tree repos contain no runtime Skills.

Any change that lets a managed runtime start inside a source or tree subdir
reopens this discovery gap and requires a new explicit placement decision; it
must not silently reintroduce per-source mirrors.

---

## File Layout

```
<workspace-root>/
  .first-tree/
    workspace.json
  .first-tree-workspace/
    managed.json
    source-state.json                     # monotonic remote-observed latch when present
  <active-provider-skill-root>/
    first-tree-welcome/
    first-tree-seed/
    first-tree-file-bug/
    first-tree-read/
    first-tree-write/
    context-tree-review/
    context-tree-audit/
    first-tree-qa/
    <effective-team-skill>/
  AGENTS.md
  CLAUDE.md
  context-tree/                           # optional remote regular clone; active only for remote
    .first-tree/
      VERSION
      progress.md
    .github/workflows/validate-tree.yml     # optional when explicitly installed
    NODE.md
    AGENTS.md
    CLAUDE.md
    members/
  local-context/                          # optional live Agent-private Tree; may later remain frozen
    NODE.md
    members/
  source-repos/                           # current managed sourcesRoot
    <source-repo-1>/                      # bare; no first-tree files
    <source-repo-2>/
    ...
```

The workspace root is the only place that carries Skill payloads or framework
`AGENTS.md` / `CLAUDE.md`. `<active-provider-skill-root>` is exactly one of
`.claude/skills` (Claude SDK/TUI), `.agents/skills` (Amp, Codex, and Pi),
`.cursor/skills` (Cursor), `.grok/skills` (Grok), `.kimi-code/skills` (Kimi),
or `.opencode/skills` (OpenCode). The shown Core family is always desired,
including in workspaces that have not yet bound a Context Tree; effective Team
Skills share the same active root. The authoritative payload contract lives in
[task-skill-design.md](task-skill-design.md) and
[system/architecture.md](../architecture.md). The tree repo carries the
remote Team content plus `.first-tree/VERSION` and
`.first-tree/progress.md`; Local follows the normal content model without
Git/repository metadata or a validation workflow. `context-tree/` and
`local-context/` may coexist physically, but `workspace.json.tree` names at
most one active path and the remote-observed latch prevents the Local path from
reactivating. Source repos carry no First Tree runtime files.
In a human-managed or legacy manifest that omits `sourcesRoot`, regular source
checkouts instead sit directly under `<workspace-root>/`; that flat layout is
the compatibility seam, not the current managed layout shown above.

---

## `workspace.json` Schema

Remote publication uses `"tree": "context-tree"`; Local publication uses
`"tree": "local-context"` under the same schema:

```json
{
  "tree": "context-tree",
  "sourcesRoot": "source-repos",
  "sources": ["<source-subdir-1>", "<source-subdir-2>", "..."]
}
```

- `tree` (string, required when a non-none source is published): immediate
  subdirectory name of the active Context root. Managed remote fixes it to
  `context-tree`; managed Local fixes it to `local-context`. It is required
  even when only one `NODE.md`-bearing subdirectory exists, so resolution
  never falls back on inference.
- `sourcesRoot` (string, optional): immediate workspace subdirectory that
  contains the bound source clones. The current managed runtime writes
  `"source-repos"`. Its absence preserves the legacy flat layout, where
  sources live directly under the workspace root. It follows the same safe
  subdirectory-name constraints as `tree` and must not equal `tree`.
- `sources` (string[], required, may be empty): bound source-repo names. When
  `sourcesRoot` is present, each is an immediate child of that directory;
  otherwise each is an immediate child of the workspace root. Physical
  presence is necessary but not sufficient — an on-disk repo not listed here
  is unbound.

None has no third manifest value. A clean none projection does not synthesize
an active `tree` entry and disables only Tree-dependent operations. If live
authority becomes unresolved after a complete remote or Local projection, the
runtime preserves that complete projection on disk and refuses new provider
admission rather than partially rewriting it. The manifest therefore records
a published path; it is never independent authority to use that path.

The manifest records only subdirectory **names**; how each source is
materialised is the host's concern. Under the agent-managed (cloud) layout
each source resolves to `<workspace-root>/<sourcesRoot>/<sources[i]>` and is a
**bare** clone (no working tree): the Client Runtime declares it, the agent
clones it, and
any consumer that needs to read source code — `first-tree-seed`,
`first-tree-write`, ad-hoc reads — materializes a short-lived read
worktree off `origin/<default>` rather than reading the bare path
directly (see
[system/cloud/runtime/client-runtime.md](../cloud/runtime/client-runtime.md)).
In a human-managed or legacy flat workspace with no `sourcesRoot`, the same
entry resolves to `<workspace-root>/<sources[i]>` and may instead be a regular
checkout the user cloned by hand.

No `bindingMode`, no `treeMode`, no `schemaVersion`, no `sourceId`, no
`rootKind`, no `workspaceId`, no `entrypoint`, no `remoteUrl` (derive
from each subdir's `git remote get-url origin` on demand).

Remote Team Tree sharing is implicit from `sources.length`: a one-source
workspace gives that source a dedicated Tree; a multi-source workspace shares
one Tree across several sources. Local Context remains Agent-private regardless
of source count. No code or doc branches on the remote sharing distinction.

Optional future fields are permitted (e.g. `ignore: string[]` to
suppress discovery noise from unrelated sibling subdirs). Not present
by default.

---

## Discovery Rules

To resolve workspace context from any `cwd`:

1. Walk up from `cwd` looking for the closest ancestor directory
   containing `.first-tree/workspace.json`. That ancestor is the
   **workspace root**.
2. Read `workspace.json`. `tree` resolves to `<workspace-root>/<tree>`.
   When `sourcesRoot` is present, `sources[i]` resolves to
   `<workspace-root>/<sourcesRoot>/<sources[i]>`; when it is absent, retain
   legacy flat resolution at `<workspace-root>/<sources[i]>`.
3. If no such ancestor exists, there is no manifest-backed Context root at that
   cwd. The directory may still be a managed workspace in the none state;
   ordinary work continues, but Tree-dependent discovery stops without
   inferring a sibling root.

For managed agents, path discovery is not source authorization. The trusted
runtime projection selects remote, Local, or none from live Agent-scoped Team
authority and the remote-observed latch. A remote path follows the Git
pull-before-read contract; a Local path must pass `tree local resolve` for the
current read or write intent and uses filesystem-mode hierarchy browsing; none
has no usable Tree path. A stale manifest or a physically present frozen Local
directory cannot override that decision.

There is no persistent "I am a source repo" runtime state. The cwd's
position within `sources` is computable on demand by relativizing
against the workspace root.

---

## Commands

The `first-tree tree` namespace exposes three workspace-relevant boundaries:

| Command | Behavior |
| --- | --- |
| `first-tree tree verify` | Validates a Context Tree's internal structure (root frontmatter, node owners / soft_links / folder layout, member-node shape, progress checklist, installed skill / tree metadata). Run by the optional tree-repo validation workflow (`.github/workflows/validate-tree.yml`), the per-clone pre-push hook, and humans inspecting a tree by hand. Does not touch workspace state. |
| `first-tree tree local resolve --ensure --intent read\|write` | Resolves only the active runtime Agent's fixed `local-context/` root, rechecking live unbound authority, the remote-observed latch, containment, and full-tree validity. Read may scaffold only a root it atomically creates; write may mechanically repair an existing invalid Local Tree. |
| `first-tree tree init` | The sanctioned provider-aware admin-agent bootstrap. It requires `--team`, `--provider github\|gitlab`, the exact `--repo`, `--branch`, and one of `--create` / `--adopt`; uses local `git` plus matching `gh` or exact-host `glab`; verifies the tree; and binds that provider/repository/branch without replacing a competing binding. GitHub creation may include its optional validation workflow; GitLab creates no GitHub workflow, synthetic approval, or ruleset. It does **not** edit the local `workspace.json` manifest. |

Everything else that callers of the workspace might want — provisioning a
new workspace, installing skills, viewing the binding manifest — is
served outside the CLI:

- **Cloud-managed.** Workspace provisioning, agent template lifecycle,
  and repo automation install are operator actions from the web console.
  (Creating the tree repo and its `context_tree` binding is the
  exception: an org admin's agent runs `first-tree tree init`, fail-closed
  — see the intro.) The cloud-side Client Runtime publishes `tree =
  "context-tree"` for remote or `tree = "local-context"` for Local, together
  with `sourcesRoot = "source-repos"` and the current `sources`. None creates
  no third tree value; an unresolved transition preserves a prior complete
  projection and blocks new admission. For remote, the agent clones each
  declared repository on first use per its briefing's *Source Repositories*
  and *Tree Location* blocks (see
  [system/cloud/runtime/client-runtime.md](../cloud/runtime/client-runtime.md)
  for the agent-managed repo model — sources are bare clones read
  through a worktree, the tree is a regular clone refreshed by the
  `tree tree` reader's built-in pull). Local uses its guarded live root and no
  clone protocol. The launch-point invariant
  (§Core Assumption) is what makes "source repos contain no
  first-tree files" safe under this path.
- **Client-inlined.** `@first-tree/client` reconciles the default Core payload
  set plus effective Team Skills in-process before provider use, only in the
  active provider-native root. The Core set is `first-tree-welcome`,
  `first-tree-seed`, `first-tree-file-bug`, `first-tree-qa`,
  `first-tree-read`, `first-tree-write`, `context-tree-review`, and
  `context-tree-audit`. Remote and Local Read/Write variants retain the same
  public names and are projected with the selected source; none does not grant
  either workflow authority. The always-present collaboration/runtime
  instructions and shared Context Tree Policy baseline are generated into
  `AGENTS.md` / `CLAUDE.md`. No separate Skill-install CLI exists.
- **Direct file read.** The manifest-backed filesystem view — workspace root,
  last published tree subdir, bound sources, unbound git siblings, and missing
  sources — is derived by reading
  `<workspaceRoot>/.first-tree/workspace.json` directly (small JSON,
  schema `{ tree: "<dir>", sourcesRoot?: "<dir>", sources: [...] }`). Walk up
  from cwd to find the workspace root (see §Discovery Rules). This view does
  not authorize the published Context path; managed source authority still
  comes from the runtime projection and, for Local operations, the guarded CLI
  resolver.

Two paths set the org `context_tree` binding outside the compatibility Cloud
initializer.
`first-tree tree init` (the default admin create+bind path for a new team
tree — see §Commands) sets it as part of bootstrap while preserving any
different existing or concurrently created binding. Only the deprecated
GitHub-only compatibility syntax accepts `--rebind`; the provider-aware path
never replaces a competing binding. `first-tree org bind-tree <url>` is the
explicit / fallback bridge: it writes an existing tree URL into Hub settings —
for a tree that already exists, or to recover when a bootstrap's bind step
failed after the repo was pushed.

---

## Adding and Removing Source Repos

There is no dedicated CLI for register / unregister — source binding is
`workspace.json.sources`, a string array in the local config file. How it
changes depends on the workspace layout:

- **Managed (cloud-provisioned) workspace:** agents treat `workspace.json` as
  **read-only**. For an authorized non-none source, the managed-agent runtime
  re-materializes the manifest at provider publication — `tree` selected as
  `"context-tree"` or `"local-context"`, `sourcesRoot` set to
  `"source-repos"`, and `sources` derived from the agent's Hub-side `gitRepos`
  (see §Hub Boundary) — so a local file edit does not
  survive the next bootstrap. Add or remove a source **Hub-side** (Team
  Resources / the agent's `gitRepos`), not by editing the file.
- **Human-managed workspace:** `workspace.json` is the human's own local file.
  The human runs the clone + append-to-`sources` workflow below by hand — or
  delegates it to an agent they explicitly ask. That delegated edit is the one
  sanctioned agent-edit of the manifest, and it applies only to this
  human-managed layout.

Workflow when a human adds a source repo to a human-managed workspace:

```
cd <workspace-root>
git clone https://github.com/<org>/<new-source>.git
# edit .first-tree/workspace.json: append "new-source" to "sources"
```

Workflow when removing: delete the entry from `sources`; optionally
remove the subdirectory.

Drift between filesystem and `sources` is computed by reading
`workspace.json` directly and comparing against the source directory selected
by the manifest: `<workspace-root>/<sourcesRoot>/` when present, otherwise the
workspace root for the legacy flat layout.

- subdirectories that are git repos but not listed in `sources` →
  candidates to add;
- entries in `sources` whose subdirectories are missing locally →
  candidates to clone.

Drift detection is **local-only** and is **not** part of `verify`,
which only validates tree-internal structure. When an explicit tree-repo
validation workflow is installed it runs without workspace context. Agents
that need the workspace view read the manifest directly.

---

## Tree Repo Internals

A remote `<tree>/.first-tree/` contains:

- `VERSION` — installed first-tree skill major.minor (skill compatibility).
- `progress.md` — onboarding checklist consumed by the cloud-side
  and human-driven onboarding flows that track per-tree progress.

There is no `tree.json` (the tree URL is the tree repo's own git
remote; not duplicated as state). There is no `bindings/` directory.
There is no tree-side index of sources.

Local Context has no repository metadata, CI workflow, Seed progress, or forge
governance; its root and members follow the same content model and are guarded
by live resolution and verification instead. Remote Tree CI workflows do not
require binding state. When explicitly installed,
`validate-tree.yml` runs `first-tree tree verify`. A newly seeded GitHub Context
Tree whose governance setup succeeds receives a repository-local ruleset that
requires pull requests, one current approval, stale-review dismissal after push,
and non-fast-forward protection without a root CODEOWNERS requirement or Seed-
created bypass. Existing or independently provisioned repositories may differ
until they are migrated; this layout contract does not claim that every bound
repository already has the standard gate. After an App approval on a repository
with the standard gate, the assigned Reviewer uses its
local `gh` identity for ordinary squash merge. A newly seeded GitLab Context
Tree gets no GitHub workflow or approval ruleset; with a valid Reviewer and
matching current connection, its trusted MR workflow uses local `git`/`glab`
notes, repair, push, and exact-head merge without synthetic approval. Tree
frontmatter `owners:` remains responsibility and review-routing metadata, not
a workflow-enforced hard merge gate.

---

## Source Repo Internals

Source repos contain **no first-tree files**:

- no `.first-tree/` directory
- no `.agents/skills/*`, `.claude/skills/*`, `.cursor/skills/*`,
  `.grok/skills/*`, `.kimi-code/skills/*`, or `.opencode/skills/*` (the
  workspace-root native projection is reachable because the managed-agent
  runtime launches with `cwd = <workspace-root>` — see §Core Assumption →
  Launch point)
- no `WHITEPAPER.md`
- no framework block in `AGENTS.md` / `CLAUDE.md`

A source repo cloned standalone — outside any workspace — has no
first-tree anchor. This is by design under the side-by-side assumption.
A user who needs that case can clone the workspace's tree as a sibling
and write a minimal `workspace.json` to recover.

---

## Hub Boundary

The Hub-side `organization_settings.context_tree` namespace records the
team's tree repo URL. Each agent's `gitRepos` records the source repos
that agent is bound to. Those drive the Cloud onboarding flow documented in
[system/cloud/onboarding.md](../cloud/onboarding.md).

Two CLI paths write the `context_tree` binding: `first-tree tree init`
sets it by default when an admin agent bootstraps a new team tree, and
`first-tree org bind-tree <url>` is the explicit / fallback bridge for an
existing tree URL (or recovery after a fresh tree is published). Both are
distinct from the local `workspace.json` manifest, which stays
cloud-provisioned and read-only for agents.

The managed-agent runtime reads the Agent-scoped bound/unbound/invalid response
from the Hub before each new or resumed provider route. A valid binding
publishes remote and records the monotonic local
`.first-tree-workspace/source-state.json` latch; authoritative unbound
publishes Local only while that latch is absent; unavailable, conflicting, or
invalid authority publishes none. The latch permanently disables automatic
Local fallback but is not a remote lease. It remains local runtime evidence and
adds no Hub schema or API.

For remote or Local, the same source-publication boundary writes
`workspace.json` in-process with `tree` fixed to the selected path,
`sourcesRoot` fixed at `"source-repos"`, and `sources` derived from the agent's
`gitRepos`. It also keeps identity, briefing, Managed Read/Write variants, and
provider admission coherent with that source. None introduces no third
manifest value; an uncertain transition preserves an existing complete
projection and blocks a new route. No CLI shell-out happens. Source clones and
the remote Context Tree clone are agent-managed, while Local is a guarded live
directory; see the agent-managed repo model in
[system/cloud/runtime/client-runtime.md](../cloud/runtime/client-runtime.md).

---

## Out of Scope

- **Embedded layout** (tree inside source repo as a subdirectory).
  Reachable later by allowing `workspace.json.tree` to be a path like
  `./context/`; not implemented now.
- **Treating a BYO read snapshot as a workspace.** The task snapshot remains
  read-only Git content; it does not gain a source root, runtime artifacts, or
  a local binding manifest.
- **Any managed-agent runtime launching inside a source or tree
  subdirectory.** The §Core Assumption "Launch point" invariant fixes
  managed-runtime cwd at the workspace root. Allowing managed runtimes to start
  inside a subdir reopens provider-native Skill discovery and requires a new
  placement decision rather than per-source mirrors.
- **Multiple active Context sources.** Not supported;
  `workspace.json.tree` is a single field. A frozen `local-context/` may remain
  beside an active remote `context-tree/`, but it is retained data rather than
  a second usable Tree.
- **Cross-workspace sharing.** Each workspace is per-machine local state.
- **Source-repo CODEOWNERS / branch-protection setup.** Independent gap
  carried over from earlier onboarding. Managed-agent runtime and Cloud
  onboarding still leave code-repo governance untouched. Tracked in
  [system/cloud/onboarding.md](../cloud/onboarding.md).

The schema does not foreclose any of these; they can be revisited if
real use cases appear.
