---
title: "Migrating from `first-tree@0.4.x` to `first-tree@1.0.0`"
description: "Upgrading from the v0.4.x Context Tree CLI to first-tree 1.0."
---

# Migrating from `first-tree@0.4.x` to `first-tree@1.0.0`

If you were using the Context Tree CLI published as `first-tree`
on npm during the v0.4.x cycle, this is a same-name major version bump. The npm
package name does not change — what changes is the command surface, because
v1.0.0 ships a much wider top-level command set covering identity, messaging,
and collaboration. The `tree` namespace has since been removed entirely; see
[context-tree-package.md](context-tree-package.md).

## TL;DR

```bash
npm install -g first-tree@1.0.0
first-tree --help             # shows the new top-level: login/logout/agent/chat/...
```

Context Tree work now goes through the `context-tree` CLI and Skills from
[`@first-tree-ai/context-tree`](https://github.com/first-tree-ai/context-tree).
The new top-level commands (`login`, `logout`, `agent`, `chat`, `org`, `daemon`,
`config`, `status`, `doctor`, `upgrade`) cover the collaboration surface —
see [onboarding-guide.md](../onboarding-guide.md) and
[cli-reference.md](../cli-reference.md) for the full command tree.

## `first-tree tree` namespace was retired in 2026-06

The `tree` subcommands (`init` / `migrate-to-w1` / `upgrade` / `status` /
`codeowners` / `claude-hook` / `inject` / `review` / `automation` /
`skill` groups) were deleted after PR #844. The cloud now owns workspace
+ tree provisioning, the client runtime inlines its own skill payload
install, and the deleted commands had no remaining caller. The remaining
`tree` subcommands, including `first-tree tree verify`, were removed later when
First Tree adopted the `@first-tree-ai/context-tree` package; see
[context-tree-package.md](context-tree-package.md).

If your scripts call any of the deleted commands, replace them with:

- Workspace + tree provisioning → web console (operator action).
- Skill payload install → handled automatically by the client runtime at
  agent-session bootstrap. No CLI step required.
- Tree reads, writes, and validation → the `context-tree` CLI and
  `context-tree-*` Skills.

## `first-tree github scan` was retired after v1.0

GitHub Scan is no longer part of the current CLI.

## What's new in v1.0.0

* Single CLI binary covers agent collaboration.
* Short alias `ft` for the binary (e.g. `ft status`).
* New top-level commands: `login`, `logout`, `agent`, `chat`, `org`, `daemon`,
  `config`, `status`, `doctor`, `upgrade`.
