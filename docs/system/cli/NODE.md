---
title: First Tree CLI
description: "Published unified first-tree CLI shell, command routing, runtime contracts, and owner-node links."
soft_links: [/system/architecture.md, /system/context-management/NODE.md, /system/cloud/NODE.md, /system/cli/source-layout/NODE.md, /system/cli/command-surface/NODE.md, /system/cli/runtime/NODE.md, /system/cli/interaction/NODE.md, /system/cli/output-migration/NODE.md]
---

# First Tree CLI

`first-tree` is the published unified CLI in
`first-tree-ai/first-tree` under `apps/cli/`. It is the
user-facing command surface across local Context Tree management and First Tree
Cloud workflows, installed as `first-tree` with the short alias `ft`.

This node owns CLI namespace routing, cross-namespace behavior, compatibility
expectations, runtime shell contracts, and command discoverability. Product
behavior stays with the domain nodes that own it.

## Current Source Truth

The current shipped CLI is the `apps/cli/` package, not older proposal
material. Its root entrypoint is `apps/cli/src/cli/index.ts`, which:

- imports `../core/channel-env.js` first so channel identity is installed
  before config or client runtime code loads;
- builds a Commander root command using the channel-resolved binary name;
- normalizes global `--json` / `--verbose` behavior in a Commander
  `preAction` hook;
- directly imports and registers top-level commands plus namespace
  registrations; and
- uses the shared Print layer in `apps/cli/src/core/output.ts` for
  Cloud-backed and migrated command output, while `tree verify` and `tree init`
  still use direct streams and raw JSON shapes and carry output migration debt.

`apps/cli/src/commands/types.ts` and
`apps/cli/src/commands/command-context.ts` provide the `CommandContext`
convention for module-style subcommands, currently used by the `tree` and
`context` command groups. This is not a top-level lazy provider registry;
namespaces are directly imported and registered today.

## Owner Boundaries

`system/cli` records the shell contract and links to owner nodes. It should
not duplicate product rules that belong below:

- Context Tree management commands live in
  [system/context-management/](../context-management/NODE.md).
- Cloud collaboration commands live in
  [system/cloud/](../cloud/NODE.md) and its subdomains.
- Shared product architecture and runtime invariants live in
  [system/architecture.md](../architecture.md).

## Namespace Routing

| Namespace | Owner Node |
| --- | --- |
| `first-tree login <code>` / `logout` / `status` / `doctor` / `upgrade` | [onboarding.md](../cloud/onboarding.md) for first-run login handoff, [runtime/](../cloud/runtime/NODE.md) for local runtime/auth state, and [release/channels-and-updates.md](../cloud/release/channels-and-updates.md) for upgrade/channel behavior. |
| `first-tree doc *` | [document-review.md](../cloud/document-review.md) |
| `first-tree context *` | [external-byo-context.md](../context-management/external-byo-context.md) |
| `first-tree tree *` | [system/context-management/](../context-management/NODE.md); `tree review` additionally belongs to [context-tree-pr-reviewer.md](../cloud/github/context-tree-pr-reviewer.md), and `tree io` to [context-tab.md](../cloud/context-tree/context-tab.md) |
| `first-tree agent *` | [system/cloud/agents/](../cloud/agents/NODE.md), [onboarding.md](../cloud/onboarding.md), and [runtime/](../cloud/runtime/NODE.md) |
| `first-tree chat *` | [system/cloud/chat/](../cloud/chat/NODE.md) |
| `first-tree cron *` | [scheduled-jobs.md](../cloud/chat/scheduled-jobs.md) |
| `first-tree daemon *` | [system/cloud/runtime/](../cloud/runtime/NODE.md) |
| `first-tree computer *` | [system/cloud/runtime/](../cloud/runtime/NODE.md) |
| `first-tree org *` | [system/cloud/team/](../cloud/team/NODE.md) and [context-tree/binding.md](../cloud/context-tree/binding.md); `org context-tree review-config` additionally belongs to the provider adapters in [context-tree-pr-reviewer.md](../cloud/github/context-tree-pr-reviewer.md) and [gitlab-integration.md](../cloud/automation/gitlab-integration.md) |
| `first-tree config *` | [system/cloud/runtime/](../cloud/runtime/NODE.md) |
| `first-tree github *` | [github-webhook-routing.md](../cloud/automation/github-webhook-routing.md) |
| `first-tree gitlab *` | [gitlab-integration.md](../cloud/automation/gitlab-integration.md) |

There is no current shipped top-level `hub`, `breeze`, or `gardener` namespace
in the `apps/cli/src/cli/index.ts` registration path. References to those names
in older proposals or draft notes are historical unless current source code and
`docs/cli-reference.md` reintroduce them.

## Second-Level Index

| Node | Purpose |
| --- | --- |
| [source-layout/](source-layout/NODE.md) | Source repository layout that matters for the CLI, including canonical and non-canonical local paths. |
| [command-surface/](command-surface/NODE.md) | Public command contract and ownership. |
| [runtime/](runtime/NODE.md) | Runtime shell responsibilities: channel identity, registration, global flags, and programmatic exports. |
| [interaction/](interaction/NODE.md) | Output streams, JSON envelopes, logging precedence, prompts, and non-interactive behavior. |
| [output-migration/](output-migration/NODE.md) | Migration debt and practices for moving direct stdout/stderr writes onto the Print layer. |
| [design/](design/NODE.md) | Draft design workspace. Keep it as design material, not current source truth. |

## Change Rules

- User-visible command changes must update the source repo
  `docs/cli-reference.md` and the matching owner node in this context tree.
- CLI shell changes that affect all namespaces must update this node or one of
  its second-level nodes.
- User-visible command changes should update the matching domain node in the
  same PR, especially when help text, compatibility aliases, or onboarding
  flows change.
- Hidden/internal commands should still be discoverable in context when they
  create compatibility or operational contracts.

## Local Design Workspace

CLI design discussions are captured under [design/](design/NODE.md). Use this
workspace for command-surface contracts, interaction rules, runtime boundaries,
and decision records before pushing details into implementation-owned nodes.
Treat these files as drafts when they conflict with the current `apps/cli/`
implementation.
