---
title: "Workspace Layout"
description: "How a managed Agent workspace resolves its Context source (external or none) and connects it through the context-tree CLI."
soft_links:
  - /system/context-management/NODE.md
  - /system/cloud/onboarding.md
---

# Workspace Layout

A managed Agent workspace has a dedicated source-repo root and at most one
Context Tree, connected through the `@first-tree-ai/context-tree` CLI. Source
repos contain no First Tree files.

## Context source

The runtime resolves one of two sources per workspace:

- **`external`** — a GitHub repository to connect:
  - `context_tree.repository` in this machine's `client.yaml` when set; every
    Agent on the machine uses it;
  - otherwise the Agent's Team Context Tree binding, normalized to
    `OWNER/REPO`, with the binding's branch as the `connect --ref` (the
    `context_tree.ref` setting, then the repository's default branch, when the
    binding pins none).
- **`none`** — no setting and no binding, a binding on a host the
  `context-tree` CLI cannot connect (for example GitLab), or a provider other
  than Claude Code and Codex.

The binding's branch is part of the source identity, so a ref-only change
re-admits the session instead of reusing the old connection. A resolved `none`
is a known answer and republishes over anything an earlier release left; an
unresolved answer (server unreachable) keeps the last-known-good projection.

## Files

```text
<workspace>/
├── .context-tree.json        # connection written by `context-tree connect`
├── .claude/skills/           # Claude Code: packaged context-tree-* Skills
├── .agents/skills/           # Codex: packaged context-tree-* Skills
└── <source repos>/
<dataDir>/
├── context-tree/bin/context-tree        # First Tree's shim, first on PATH
└── context-tree-connections.json        # Skills and connections First Tree wrote
```

First Tree replaces, disconnects, or removes only what its own record says it
wrote. A same-name Skill or a matching connection it did not create is used or
left as it is. The `context-tree` CLI owns the tree checkout and its
snapshots.

## Left over from earlier releases

A stale `.first-tree/workspace.json` manifest is removed on publish. A
`local-context/` directory (Agent-private Local Context) is no longer read or
written; `doctor` lists it and `logout --purge` / `agent remove` warn before
deleting it. The retired First Tree Skills (`first-tree-read`,
`first-tree-write`, `first-tree-seed`, `context-tree-review`,
`context-tree-audit`) are pruned from workspaces on the next session.
