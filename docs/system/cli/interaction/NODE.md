---
title: First Tree CLI - Interaction
description: "Output, JSON, logging, prompt, and non-interactive behavior contracts for the first-tree CLI."
soft_links: [/system/cli/NODE.md, /system/cli/runtime/NODE.md, /system/cli/command-surface/NODE.md, /system/cli/output-migration/NODE.md]
---

# Interaction

This node records how the CLI communicates with humans, scripts, and
supervisors. Product-specific messages still belong in the command owner nodes.

## Output Streams

`apps/cli/src/core/output.ts` is the target Print layer and should remain the
stream boundary for Cloud-backed commands and new CLI work.

| Helper | Stream | Contract |
| --- | --- | --- |
| `print.result(data)` | `stdout` | Emits a JSON success envelope: `{ ok: true, data }`. |
| `print.fail(code, message, exitCode)` | `stderr` | Emits a JSON failure envelope: `{ ok: false, error: { code, message } }`, then exits. |
| `print.status(label, message)` | `stderr` | Emits human-readable status lines, silenced in JSON mode. |
| `print.check(pass, label, detail)` | `stderr` | Emits human-readable check rows, silenced in JSON mode. |
| `print.blank()` | `stderr` | Emits a human-readable blank line, silenced in JSON mode. |
| `print.line(text)` | `stderr` | Emits preformatted human text, silenced in JSON mode. |

`apps/cli/src/cli/output.ts` currently provides thin `success` and `fail`
wrappers over the Print layer for callers still importing from the CLI path.

The intended script contract is clean stdout: JSON result envelopes go to
stdout, JSON failures go to stderr, and human progress/status text goes to
stderr or is silenced in JSON mode.

Current exception: parts of the `tree` namespace still write directly through
`console.log` / `console.error`; `tree verify --json` emits its legacy raw
summary instead of a Print-layer `{ ok, data }` envelope. `tree tree` is no
longer part of that exception: human branch status, stale-branch warnings, and
hierarchy text go to stderr through the Print layer, and JSON mode emits
exactly one `{ ok: true, data }` envelope on stdout. In JSON mode the branch
status and stale-branch warning are data fields, not extra human stderr lines.
Treat remaining direct tree output as migration debt, not a pattern for new
commands. The migration rules live in [output-migration/](../output-migration/NODE.md).

The Print layer is the foreground/manual command presentation boundary, not the
daemon runtime logging boundary. Code that can run inside a supervised daemon
must route runtime diagnostics through logger-backed output in service mode and
keep Print-layer presentation for foreground/operator commands. Package-level
runtime diagnostics should likewise use the client logger rather than direct
`console.*` or `process.stderr` writes, so the active sink decides whether the
message appears in a terminal, `client.log`, or a test capture.

## JSON Mode

JSON mode is enabled by global `--json` or `FIRST_TREE_JSON=1`. In JSON mode,
human Print-layer helpers do nothing, and the root logger default is pinned to
`error`. Commands that need machine-readable output should use
`print.result(...)` / `print.fail(...)` or wrappers that call them.

For legacy `tree` commands, `--json` can still mean "print this command's raw
domain object to stdout" rather than "emit a Print-layer envelope." Preserve
that difference until the command is deliberately migrated and documented.
`tree tree` is deliberately migrated and documented as a Print-layer envelope
command.

## Log Levels

The CLI root configures client logging in this precedence order:

1. `--verbose`
2. `FIRST_TREE_LOG_LEVEL`
3. JSON default `error`
4. Human default `warn`

Logs are diagnostics, not primary command output. They must not expose
credentials, connect tokens, server secrets, OAuth tokens, database URLs, or
private local config values.

Logger levels are part of the service-mode visibility contract. Fatal failures
and actionable recovery summaries must be `warn` or `error`; operator-visible
daemon state and waiting that explain why work is delayed belong at `info`;
high-volume or internal decision traces belong at `debug`. A diagnostic that
must appear in normal `client.log` must not rely on `debug` visibility.

## Prompts And Non-Interactive Behavior

Interactive behavior must make destructive or ownership-changing effects clear,
and command implementations should expose non-interactive alternatives when the
operation is expected to run in scripts.

Current source examples:

- `login <code>` preserves the local Client identity for same-user reauth. When
  the connect code belongs to another First Tree user, it enters the local Client
  switch path: TTY users must confirm, and non-interactive callers must pass
  `--force-switch`. The confirmation must disclose the current and target
  account, whether a separate local Client will be created or restored, that
  switching back requires a fresh `login <code>`, that provider auth is not
  isolated by First Tree, and that safety-gate failure aborts without switching.
- `--force-switch` is only the non-interactive confirmation for those
  ownership-changing effects. It must not skip runtime drain, supervisor,
  filesystem, or journal safety gates.
- `computer reset` is the explicit destructive local reset. Its wording must
  tell the operator that active root local Client state and parked local Clients
  are removed, while server-side Clients, agents, chats, and history are not
  deleted. `logout --purge` is only a deprecated destructive alias during the
  migration away from purge-first account switching.
- `login <code> --no-start` writes credentials without installing or starting
  the daemon.
- `agent prune` lists stale local aliases before deletion, supports `--dry-run`,
  and uses `--yes` to skip confirmation.
- Schema-driven setup helpers check TTY availability and `--no-interactive`;
  when required values are missing in non-interactive mode, they fail with an
  actionable list of missing fields instead of waiting for input.

Prompt copy should name the target resource, the irreversible or ownership
effect, and the command/flag that performs the non-interactive path.
