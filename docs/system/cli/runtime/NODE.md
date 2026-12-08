---
title: First Tree CLI - Runtime
description: "Runtime shell responsibilities for channel identity, registration, globals, and programmatic exports."
soft_links: [/system/cli/NODE.md, /system/cli/interaction/NODE.md, /system/cli/source-layout/NODE.md, /system/cloud/runtime/daemon.md, /system/cloud/release/channels-and-updates.md]
---

# Runtime

This node owns the current CLI shell responsibilities in the published
`apps/cli/` implementation. Product runtime behavior behind commands belongs in
the relevant Cloud or Context Tree owner node.

## Channel Identity

`apps/cli/src/cli/index.ts` must import `../core/channel-env.js` before any
other import. That side-effect module:

- sets `process.env.FIRST_TREE_HOME` to the channel default when the operator
  did not provide one;
- installs the channel-resolved CLI binding into `@first-tree/client`; and
- prevents staging/dev binaries from accidentally using the production home or
  production binary/package names.

`apps/cli/src/core/channel.ts` resolves `channelConfig` from the build-time
`CHANNEL` constant. The channel config controls the binary name, npm package
name, and default home path used by the CLI and client runtime helpers.

The import order is a hard runtime contract, not a style preference. Earlier
resolver code once exposed the home path as a top-level value; after bundling,
ESM evaluation could lock it to the production fallback before channel setup
ran. Keep channel-derived home and CLI binding lazy, and keep
`channel-env.js` first.

## Commander Shell

The CLI root is a Commander program. Current `cli/index.ts`:

- uses `channelConfig.binName` for the displayed command name;
- uses `COMMAND_VERSION` for `--version`;
- defines global `--json` and `--verbose`;
- normalizes global behavior in a Commander `preAction` hook; and
- directly imports and registers all current command namespaces.

Current registration is static and direct:

- top-level shortcuts: `login`, `logout`, `status`, `doctor`, `upgrade`;
- namespaces: `agent`, `chat`, `computer`, `cron`, `doc`, `github`, `gitlab`,
  `org`, `daemon`, `config`, `context`, and `tree`;
- `tree` registers `verify`, `tree`, `read`, `write`, `review`, `seed`, and
  `init`; product semantics stay with
  [/system/context-management/](../../context-management/NODE.md) and the
  exact public inventory stays with
  [/system/cli/command-surface/](../command-surface/NODE.md).

The draft design workspace discusses lazy command providers and broader exit
code normalization. Treat that as desired direction only, not current source
truth.

## Global Flag Normalization

The root `preAction` hook computes JSON mode from `--json` or
`FIRST_TREE_JSON=1`, then calls `setJsonMode`. Log-level precedence is:

1. `--verbose` pins client logging to `debug`.
2. `FIRST_TREE_LOG_LEVEL` stays explicit and cannot be overridden by later
   config-driven logger setup.
3. JSON mode defaults to `error` so scripts get no stderr noise unless
   something breaks.
4. Human mode defaults to `warn`.

This global hook is the compatibility boundary for script-facing quietness and
diagnostic verbosity. Command modules should not bypass it by writing logs or
human chatter directly to process streams.

`commands/command-context.ts` currently parses `debug` / `quiet` options and
resolves last-one-wins `--debug` / `--quiet` / `-d` / `-q` modes for
module-style subcommands. The root CLI does not expose those flags today.
Treat them as a future direction, not a current public CLI contract.

## Daemon Start Modes

`first-tree daemon start` is both an operator command and the supervised
`ExecStart` target rendered into launchd/systemd service files. That makes its
mode split non-obvious:

- without `--foreground`, a supported platform first delegates to the existing
  service when the service is installed but inactive;
- when the service is already active, `daemon start` refuses to launch a second
  service and points the operator at `daemon restart` or stopping the service
  before a foreground run;
- without `--foreground`, an unknown service state refuses rather than falling
  through to an inline run that could race the supervised process;
- `--foreground` runs inline only when an active service does not target the
  same canonical home. The installed supervisor definition's pinned home, not
  its channel-wide label alone, decides this preflight, so a distinct explicit
  home remains independently runnable;
- `--no-interactive` plus `FIRST_TREE_SERVICE_MODE=1` means "supervisor child":
  run inline and do not recursively call the service manager from inside the
  service's own process; and
- every inline foreground or supervisor child must acquire the canonical
  home's runtime ownership before reading active client state or opening the
  Client WebSocket.

`--no-interactive` also affects updates: supervised service files pass it so
the daemon declines interactive update prompts and treats itself as managed by a
supervisor that can relaunch it after self-update.

## Self-Update Protocol

The release-channel node owns the version-source contract for self-update. This
runtime node records the CLI shell and service mechanics around that contract,
not a separate rollout policy.

Manual `first-tree upgrade` is operator-driven, but it follows the release
contract: use the exact server-advertised target when a server URL is
configured, and fall back to the channel's latest release data only when no
server URL is configured yet. Daemon auto-update is server-driven from the
welcome frame and must not substitute `@latest` for a server target, because
channel dist-tags and server rollout state can intentionally differ.

When `upgrade` runs from a non-installed / one-shot CLI invocation, it refuses
self-update and points the operator back to the channel's supported install
command. For hosted channels that command is the portable shell installer; for
dev it is the source checkout install path. This keeps recovery guidance aligned
with public bootstrap and avoids telling new hosted users to recover by making
an npm-global install first. Existing npm-mode clients still use npm as their
local update executor, but this compatibility does not make npm a supported
fresh-install route for a non-installed hosted invocation.

Managed auto-update uses exit code `75` as a supervisor restart signal. After a
successful install, the running process is still the old binary in memory, so it
spawns the channel's newly installed binary as `daemon refresh-unit` before
exiting `75`. That hidden command rewrites the launchd plist or systemd unit
using the new binary's templates, avoiding restart loops when the service
command shape changed across versions.

`daemon refresh-unit` is hidden from normal help, but it is an operational
contract, not a disposable debug command. It must remain channel-aware and must
not inherit `FIRST_TREE_SERVICE_MODE=1`, otherwise it could recursively delegate
to the supervisor.

The update path also persists an update-state loop guard under the channel home.
If npm reports success but the installed version remains older than the
server-advertised target, the daemon records a blocked attempt and refuses to
retry the same target. This prevents an `exit 75` -> restart -> drift -> install
loop from tripping systemd start limits and taking the client offline.

## Command Module Boundary

Command registration modules in `apps/cli/src/commands/` own command names,
arguments, flags, help text, and command-specific presentation. Reusable logic
belongs in `apps/cli/src/core/`.

The `commands/types.ts` / `commands/command-context.ts` helper layer provides
`CommandContext` for module-style subcommands. The `tree` and `context`
namespaces use this convention today. Other command modules may still be direct
Commander actions.

## Programmatic Boundary

When CLI behavior becomes an external API, export it from both:

- `apps/cli/src/core/index.ts`, for core-level reuse; and
- `apps/cli/src/index.ts`, for package consumers.

This mirrors the source repository command-development convention and keeps
external consumers from importing deep internal paths.
