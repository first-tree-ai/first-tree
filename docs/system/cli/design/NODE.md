---
title: First Tree CLI Design Workspace
description: "Design workspace for the user-facing first-tree CLI: command surface, interaction model, runtime boundaries, and decision records."
---

# First Tree CLI Design Workspace

This workspace captures design material for the user-facing `first-tree` CLI.
It is intentionally local to `system/cli` so CLI-level decisions can be
discussed without depending on external context files.

## Scope

This workspace owns:

- Command namespace shape and cross-command consistency.
- Help, error, prompt, output, and logging behavior.
- Runtime boundaries for argument parsing, environment discovery, lazy loading,
  and command dispatch.
- Backward compatibility expectations for user-visible CLI contracts.
- Decision records for CLI policies that should stay stable over time.

This workspace does not own:

- Product-domain behavior behind a command.
- Cloud, repository, agent, or context-tree business rules.
- Implementation details that belong to a deeper product node.

## Structure

| Path | Purpose |
| --- | --- |
| [command-surface.md](command-surface.md) | Command namespace design, naming rules, and compatibility posture. |
| [interaction-model.md](interaction-model.md) | User interaction rules for output, prompts, errors, logging, and diagnostics. |
| [runtime-boundaries.md](runtime-boundaries.md) | CLI shell responsibilities and boundaries with command implementations. |
| [decisions/](decisions/NODE.md) | Accepted or proposed design decisions in record form. |

## Working Rules

- Keep durable CLI contracts in topic documents.
- Move settled decisions into `decisions/` once the tradeoff is clear.
- Prefer precise command examples over abstract descriptions.
- Separate user-facing output from diagnostic logs.
- Record open questions explicitly instead of hiding unresolved behavior in prose.
