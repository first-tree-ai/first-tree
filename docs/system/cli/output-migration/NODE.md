---
title: First Tree CLI - Output Migration
description: "Migration debt and practices for moving direct stream writes onto the first-tree CLI Print layer."
soft_links: [/system/cli/NODE.md, /system/cli/interaction/NODE.md, /system/cli/runtime/NODE.md, /system/context-management/NODE.md]
---

# Output Migration

The intended CLI output model is the Print layer in
`apps/cli/src/core/output.ts`: machine-readable result envelopes on stdout,
machine-readable failure envelopes on stderr, human status on stderr, and
human output silenced in JSON mode.

Current source does not fully meet that model. Two `tree` namespace commands,
`tree verify` and `tree init`, still use direct `console.log` /
`console.error` and raw JSON output. Treat that as migration debt, not a practice
to copy.

## Current Debt

Known patterns in the current `tree` namespace:

- human output is commonly written to stdout with `console.log`;
- errors are commonly written to stderr with `console.error` plus
  `process.exitCode = 1`;
- `--json` often emits a raw command-specific object or array, not a
  Print-layer `{ ok: true, data }` envelope; and
- some commands mix human stdout and raw JSON branches inside the same action.

Compatibility-sensitive examples are `tree verify` and `tree init`: both emit
direct `console.log` / `console.error` plus raw command-specific JSON shapes
rather than the Print-layer envelope. Other current `tree` commands must be
assessed individually; command existence does not imply that every subcommand
shares those legacy output contracts.

This debt exists partly because `tree verify` predates the current unified
Cloud-backed Print layer and has script users (tree-side CI, the per-clone
pre-push hook) that may already consume its raw JSON shape.

## Migration Rules

- New Cloud-backed commands and new cross-namespace shell work should use
  `print.*` or wrappers backed by the Print layer.
- Do not introduce new direct `process.stdout.write`, `process.stderr.write`,
  `console.log`, or `console.error` calls unless the command is explicitly
  preserving a legacy `tree` output contract.
- When migrating a `tree` command, first decide whether its raw JSON shape is a
  compatibility surface. If it is, preserve it or document a versioned
  transition instead of silently wrapping it in `{ ok, data }`.
- A command's JSON mode should emit one machine-readable payload to stdout and
  no human prose. If legacy raw JSON is preserved, call that out in the command
  docs or context.
- Error behavior should converge toward `print.fail(code, message, exitCode)`.
  Until a `tree` command is migrated, keep existing stderr/exit-code behavior
  stable for scripts.
- Do not mix Print-layer human output and `console.log` in the same command
  unless the command is in a deliberate migration step with tests covering both
  modes.

## Review Checklist

Before accepting CLI output changes:

- Search the touched command for direct stream writes.
- Verify `--json` output is clean and machine-readable.
- Verify human progress cannot pollute stdout for commands that advertise
  Print-layer envelopes.
- Add or update tests for stdout, stderr, and exit-code behavior.
- Update [interaction/](../interaction/NODE.md) and the owning product node if
  a script-facing output shape changes.
