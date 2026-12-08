---
title: First Tree CLI Interaction Model
description: "How the first-tree CLI communicates with users and scripts: output channels, logs, errors, and prompts."
status: draft
---

# First Tree CLI Interaction Model

This document defines how `first-tree` should communicate with users and scripts.
It covers CLI presentation and diagnostics, not the underlying product behavior.

## Output Channels

- Human-readable primary output goes to `stdout`.
- Errors, warnings, progress, and diagnostics go to `stderr`.
- Machine-readable output must be available through explicit flags such as
  `--json` when a command is likely to be scripted.
- Diagnostic logs must not be mixed into machine-readable output.

## Log Levels

The CLI should separate user-facing output from logs that help debug production
issues.

| Level | Purpose |
| --- | --- |
| `error` | Command failure details that require user action. |
| `warn` | Risky or deprecated behavior that still allows the command to continue. |
| `info` | High-level lifecycle events for command execution. |
| `debug` | Input normalization, environment discovery, provider selection, and retries. |
| `trace` | Low-level timing, request boundaries, and detailed decision paths. |

Logs should include enough context to debug later without exposing secrets,
tokens, connection strings, or private local configuration values.

## Error Design

- Every user-facing error should include a concise problem statement.
- Recoverable errors should include the next command or flag the user can run.
- Authentication errors should distinguish expired credentials, missing
  credentials, and insufficient permissions.
- Network errors should distinguish connectivity, timeout, server failure, and
  retry exhaustion when possible.
- Internal errors should include a correlation identifier when the runtime can
  produce one.

## Prompts and Confirmation

- Destructive commands require confirmation unless `--yes` or an equivalent
  non-interactive flag is provided.
- Interactive prompts must have non-interactive alternatives.
- Confirmation text should name the target resource and the irreversible effect.
- Commands running in non-TTY environments must fail clearly instead of waiting
  for input.

## Help and Discoverability

- `first-tree --help` should show the stable command surface.
- Namespace help should show common workflows before rarely used commands.
- Experimental commands should be marked as experimental.
- Deprecated commands should be hidden from primary help but remain documented
  through migration warnings.

## Open Questions

- Should color be enabled by default only for TTY output?
- Should all commands share global `--verbose`, `--quiet`, and `--no-color`
  flags?
- Should `--json` imply no progress output, or should progress move strictly to
  `stderr`?
