---
title: "Managed Git source freshness"
description: "How the context-tree package keeps agents in every host on fresh Context from GitHub-backed trees: the read skill as the one sync contract, treeless partial clones that make each sync cheap, immutable revision snapshots, and bounded snapshot retention."
soft_links:
  - /system/context-management/task-skill-design.md
---

# Managed Git source freshness

Scope: the `@first-tree-ai/context-tree` package (repository
`first-tree-ai/context-tree`) and its managed Git sources, identified by
repository, subtree, and branch. The rules apply to every host that runs it,
such as Claude Code and Codex. Directory sources read live files, so their
freshness is whatever the host checkout holds.

## Goals

1. An agent reads fresh Context as early in its work as possible.
2. The same contract holds in every host (Claude Code, Codex, and others).
3. Keep GitHub network operations small enough for task-boundary sync.
4. Revision-specific values never enter cached prompt prefixes.

## The read skill is the one sync contract

Every host relies on the `context-tree-read` skill to decide when to sync; no
host syncs on the agent's behalf. The skill states it explicitly:

- **Sync** at task boundaries: when a new task or user request starts, before
  planning or changing code, before writing to a tree, and when retrieved
  content looks outdated or someone reports a fresh update.
- **Do not sync** for each node read within a task, for follow-up questions,
  or for conversation that needs no Context. One task reuses the one
  `treeRoot` its sync returned, so a remote tree is read at one revision.
- Inside that `treeRoot`, navigate with `context-tree read` and search or read
  files with `grep`, `rg`, and `cat`.

Hosts install no hooks and deliver no snapshot path through a cached prompt
prefix. Loading a skill is the model's decision, so the skill gives a high
likelihood rather than a guarantee; whether it is enough is judged from how
agents actually sync.

## Sync is cheap enough for every task boundary

- One bare cache per repository, as a treeless partial clone
  (`--filter=tree:0`): it holds commits, and directory structure and file
  contents are downloaded when a snapshot or write worktree checks them out.
  Snapshots and write worktrees materialize only the selected subtree, avoiding
  a full clone of unrelated project content.
- `sync` resolves a detached snapshot keyed by repository, subtree, and commit.
  A snapshot never changes after creation.
- A machine-wide freshness window skips the network when that branch of the
  cache was fetched within the last 60 seconds, by any process.
  `--max-age <seconds>` adjusts it and `--max-age 0` forces a fetch. `connect`
  and `write prepare` always fetch. `write finish --publish` advances the cached
  branch, so a sync right after publishing sees the published commit.
- A sync that finds another process working on the same repository cache or
  snapshot waits for it instead of failing as busy, up to two minutes.

The CLI resolves a project's sources one at a time; a host may run one CLI call
per source concurrently. A task-boundary sync
needs one fetch per repository outside the freshness window, plus a checkout
when the tree has new commits.

## Snapshot retention

- Every resolution, and every `read` or `verify` whose explicit `--tree-path`
  lies inside a snapshot, records a use on that snapshot.
- A networked resolution removes snapshots of the same repository cache that
  are superseded and unused for 24 hours.
- Modified, locked, or busy snapshots and write-session worktrees are never
  removed; eviction failures never fail the sync.
- A removed snapshot is recreated at the same path from the bare cache when
  it is resolved again.
- A host must not cache a snapshot path across task boundaries: re-resolve it,
  because an idle snapshot can be removed.

The window is long because an agent keeps its snapshot path for a whole task
and may read it with ordinary file tools; removing a snapshot as soon as a
newer commit appears would delete files under a running reader.
