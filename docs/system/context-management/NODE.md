---
title: First Tree Context Management
description: "How First Tree gives its Agents a Context Tree: the @first-tree-ai/context-tree package owns the tree format, CLI, and Skills; First Tree picks the tree per Agent, installs the Skills, and connects each workspace."
soft_links:
  - /system/architecture.md
  - /system/cli/NODE.md
  - /system/cloud/NODE.md
  - /system/cloud/context-tree/binding.md
  - /NODE.md
---

# First Tree Context Management

Context Management is the discipline of capturing the durable decisions,
constraints, ownership, and cross-domain relationships a team needs so its
agents and humans can act correctly across many months and many repos.

**First Tree does not implement the Context Tree.** The public
[`@first-tree-ai/context-tree`](https://github.com/first-tree-ai/context-tree)
package owns it: the tree format, the `context-tree` CLI, and the
`context-tree-*` Skills (`read`, `write`, `init`, `connect`, `cleanup`,
`schedule-cleanup`, `migrate`). That package works with any coding agent on its
own, so First Tree has no separate "bring your own agent" Context flow.

**What First Tree owns:**

- **Which tree an Agent gets.** The machine-wide `context_tree.repository`
  setting when set, otherwise the Agent's Team Context Tree binding when it is
  a GitHub repository; otherwise no tree. See
  [workspace-layout.md](workspace-layout.md).
- **Installing and connecting.** At `login` and at each session start, First
  Tree copies the packaged Skills into Claude Code and Codex workspaces, writes
  its own `context-tree` shim first on the Agent's `PATH`, and runs
  `context-tree connect` for the resolved repository and branch.
- **The briefing.** A connected Agent's briefing names the
  `context-tree-read` / `context-tree-write` Skills; an Agent without a tree
  gets neither Skills nor tree guidance.
- **Team features on the server.** The Team's tree binding, the Context page,
  and tree creation are described under
  [cloud/context-tree](../cloud/context-tree/binding.md).

**Pinned release.** The CLI and client pin one exact
`@first-tree-ai/context-tree` version, so the Skills, the shim, and the CLI an
Agent runs always come from the same release; Dependabot proposes upgrades.

**Trees from earlier First Tree releases** use an older format (`members/`,
`raw-context/`, `.first-tree/` state, managed blocks). The `context-tree`
CLI rejects them; the `context-tree-migrate` Skill converts them. See
[the migration guide](../../migration/context-tree-package.md).

## Leaves

- **[workspace-layout.md](workspace-layout.md)** — How a managed workspace
  resolves and connects its one Context Tree.
- **[managed-source-freshness.md](managed-source-freshness.md)** — How the
  `context-tree` package keeps reads fresh from GitHub-backed trees.
