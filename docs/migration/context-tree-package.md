---
title: "Migrating to the `context-tree` package"
description: "First Tree's built-in Context Tree is replaced by @first-tree-ai/context-tree; what was removed and how to convert old trees."
---

# Migrating to the `context-tree` package

First Tree no longer ships its own Context Tree implementation. The public
[`@first-tree-ai/context-tree`](https://github.com/first-tree-ai/context-tree)
package — its tree format, its `context-tree` CLI, and its `context-tree-*`
Skills — is now the only Context Tree implementation First Tree uses.

## What was removed

- The `first-tree tree ...` command group (`init`, `seed`, `verify`, `review`,
  `read`, `write`, `source-link`, `local`, `io`, and the rest).
- The `first-tree context ...` command group and the plugin bundle that enabled
  Team Context inside an external Claude Code or Codex session.
- Agent-private Local Context (the `local-context/` directory in an Agent
  workspace).
- The `first-tree-read`, `first-tree-write`, `first-tree-seed`,
  `context-tree-review`, and `context-tree-audit` Skills.

## What replaces it

Claude Code and Codex Agents get the packaged `context-tree-read`,
`context-tree-write`, `context-tree-init`, `context-tree-connect`,
`context-tree-cleanup`, and `context-tree-schedule-cleanup` Skills in their
workspace, a `context-tree` CLI on `PATH`, and a per-workspace
`.context-tree.json` connection to one GitHub repository: the machine-wide
`context_tree.repository` setting when set, otherwise the Team's Context Tree
binding. Agents on other providers, and Teams whose tree is not on GitHub, run
without a Context Tree. See [Context Tree](../cli-reference.md#context-tree) in
the CLI reference for the details.

Ask an Agent to use these Skills for tree work — for example, start a new tree
with `context-tree-init`, read with `context-tree-read`, and record decisions
with `context-tree-write`. For direct CLI use, run `context-tree --help`.

Your own coding agent outside First Tree (Claude Code, Codex, OpenCode, or
any other) no longer needs a First Tree integration: install
`@first-tree-ai/context-tree` and use its Skills and CLI there directly.

On the server, the Team's tree binding and the Context page remain. When a
Team has no tree yet, an admin can click **Create Context Tree** on the
Context page: First Tree checks the GitHub App connection, creates the
Team's private tree repository, and asks the Team's Agent to write the first
nodes in a pull request. The repository it creates a root `NODE.md` in the `context-tree` format and a
`validate-tree.yml` workflow that runs
`npx -y @first-tree-ai/context-tree verify --tree-path .`. Otherwise, ask a
connected Agent to run the `context-tree-init` Skill, or bind an existing
repository in Settings. These Team features were retired:

- The Context Tree setup chat. Ask a connected Agent to use the
  `context-tree-*` Skills instead.
- The Context Reviewer (automatic review of pull requests and merge requests
  in the tree repository). The tree repository gets no automatic task; the
  GitHub Task Agent still handles other connected repositories.
- The "use your own coding agent" (BYO) Context enablement in onboarding and
  Settings, and its server endpoints. Use `@first-tree-ai/context-tree`
  directly in your own coding agent, as described above.

## Converting an existing tree

The `context-tree` format differs from trees created by earlier First Tree
releases: the root `NODE.md` carries `schemaVersion: 1` and a required
`title` (owners are optional), there are no `members/` or `raw-context/`
content classes, and there is no `.first-tree/` state, `source.json`, or
`FIRST-TREE-*` managed block.

To convert a tree created by earlier First Tree releases, ask an Agent to run
the `context-tree-migrate` Skill from @first-tree-ai/context-tree.

Local Context files are not migrated. If an Agent workspace still has a
`local-context/` directory you want to keep, move its contents into a Context
Tree (or anywhere else) before deleting the workspace.
