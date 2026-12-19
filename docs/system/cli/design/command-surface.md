---
title: First Tree CLI Command Surface
description: "Top-level command shape and naming rules for the first-tree CLI contract."
status: draft
---

# First Tree CLI Command Surface

This document captures the top-level command shape and naming rules for
`first-tree`. It should describe the CLI contract, not the product-domain logic
behind each command.

## Design Goals

- Keep the command tree discoverable from `first-tree --help`.
- Make namespace ownership obvious from command names.
- Avoid command names that mix local tree operations with cloud collaboration
  behavior unless the cross-boundary behavior is intentional.
- Preserve compatibility for existing user-visible commands unless a migration
  path is explicitly documented.

## Namespace Rules

- Top-level commands should be stable nouns or common lifecycle verbs.
- Nested namespaces should group commands by user intent, not by internal
  service or package names.
- Commands that mutate remote state should make the target scope visible through
  arguments, flags, or interactive confirmation.
- Hidden aliases are acceptable for compatibility, but public help should show
  the preferred command only.
- Experimental commands should be visibly marked in help output and should not
  become required for normal workflows.

## Draft Namespace Sketch

This sketch is not the shipped command inventory; the current contract lives in
[Command Surface](../command-surface/NODE.md).

| Namespace | CLI Responsibility |
| --- | --- |
| `first-tree login` / `logout` / `status` | Account and local session entry points. |
| `first-tree doctor` | Environment, authentication, and runtime diagnostics. |
| `first-tree tree` / `first-tree context` | Removed; Context Tree commands come from the `context-tree` CLI of `@first-tree-ai/context-tree`. |
| `first-tree github *` | GitHub entity attention — `follow` / `unfollow` / `following` wire (or sever) an entity's webhook event stream for a chat. See [github-webhook-routing](../../cloud/automation/github-webhook-routing.md). |
| `first-tree gitlab *` | GitLab Issue and Merge Request chat attention — `follow` records a pending-capable local declaration, `following` lists explicit declarations, and `unfollow` removes manual attention without suppressing personnel-directed routing. See [gitlab-integration](../../cloud/automation/gitlab-integration.md). |
| `first-tree agent *` | Agent setup, registration, and coordination entry points. |
| `first-tree chat *` | Chat-oriented workflows exposed from the CLI. |
| `first-tree daemon *` | Background runtime lifecycle commands. |
| `first-tree org *` | Organization and team-level administration entry points. |
| `first-tree config *` | Local CLI configuration commands. |

## Compatibility Notes

- Removing or renaming a public command requires a deprecation period.
- Deprecation warnings should explain the replacement command and the removal
  timeline.
- Machine-readable output formats must remain stable across minor releases.
- Human-readable output can improve over time, but scripts must have a stable
  alternative.

## Open Questions

- Which commands should support `--json` as a stable output contract?
- Should `doctor` cover only CLI health, or also domain-specific checks through
  delegated command providers?
- Should namespace-level help show cloud-only commands when the user is offline
  or unauthenticated?
