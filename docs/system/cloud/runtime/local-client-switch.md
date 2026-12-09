---
title: Local Client User Switch
description: "Computer account switching through per-user local clients, root-as-active state, parked clients, and fail-closed switch gates."
soft_links:
  - /system/cloud/runtime/NODE.md
  - /system/cloud/runtime/daemon.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/runtime/runtime-auth.md
  - /system/cloud/agents/runtime-binding.md
  - /system/cli/interaction/NODE.md
  - /system/cli/command-surface/NODE.md
  - /system/context-management/external-byo-context.md
---

# Local Client User Switch

## Decision

Switching this computer to another First Tree user is a local-client switch, not
a server-side Client ownership transfer and not a purge-first login flow.
`login <code>` is the V1 switch entrypoint: when the connect code's user differs
from the active local owner, the CLI requires explicit confirmation in TTY mode or
`--force-switch` in non-interactive mode, then creates or restores a separate
local Client for the target user.

Short connect codes are single-use and the CLI exchanges one before it can
compare the target account with the active local owner. An expired or already
used code requires a fresh Settings setup prompt and must not be retried. When
non-interactive login discovers a different user, that exchange has consumed
the code and the CLI stops before switching. The caller must first obtain the
user's approval, then request a fresh Settings setup prompt and run only its new
login command with `--force-switch`; the consumed code must never be reused.

The Server still owns one immutable relationship: each `clients.user_id` row has
exactly one owner. A new local user must not reuse, claim, or transfer the
previous user's server Client identifier. The local machine may remember more
than one user-owned local Client, but only one is active at a time.

## Rationale

The CLI learns the target account only after code exchange, while changing the
active local owner requires explicit consent. Safe non-interactive recovery
therefore separates account discovery from authorization and uses a fresh code
only after consent. The CLI owns this stateful recovery guidance because it
knows whether exchange occurred; Web setup surfaces and coding agents relay the
result instead of maintaining a second version of the flow.

## Local State Model

`$FIRST_TREE_HOME` is the installation boundary. The root `config/` and `data/`
directories are always the active local Client. Inactive Clients are parked
under `parked-clients/<clientId>/` with their local config, agents, sessions,
workspaces, and External BYO Context repositories. The parked-client index is a
local registry only; it does not grant server authority and it is not a machine
identity model.

Active root credentials belong only to the active First Tree user. V1 does not
store refresh tokens for inactive parked Clients, so switching back to a parked
Client requires a fresh `login <code>` for that user. This is a deliberate
runtime-auth boundary, not a failed fast-switch cache.

First Tree user switching does not isolate runtime-provider credentials. Claude,
Codex, and similar provider auth stores remain whatever the operating-system
user is signed into; local Client state isolation is separate from provider auth
isolation.

## Safety Gates

Confirmation authorizes interruption of the current First Tree runtime, agents,
and provider work. It does not authorize skipping safety checks. `--force-switch`
is only a non-interactive confirmation flag; it must not bypass drain,
supervisor, filesystem, or journal gates.

Before root state moves, the current local runtime must be stopped and the
switch must prove that no marked First Tree daemon, provider, or inherited
provider descendant for the old Client is still live. Supervisor startup must
fail closed while a switch lock or journal exists, before reading active root
credentials or Client config.

The proof is platform-native but must preserve the same fail-closed boundary.
Linux and macOS inspect the whole same-user process table using the inherited
First Tree environment envelope, so a marked provider descendant remains in
scope after detaching or reparenting; two clean observations at least 500 ms
apart are required.

Windows remains unsupported until the Client implements one named Job Object
covering the active local Client daemon and all inherited provider descendants.
That implementation must join the daemon before agent or provider startup with
breakaway disabled and kill-on-close enabled. The switch must open its own
handle before stopping the daemon, terminate the Job as a unit, and require the
same Job to report empty twice at least 500 ms apart while member identity is
qualified by PID and creation time. A root exit cannot hide a remaining Job
member. Late admission, a per-turn or best-effort child registry, changing Jobs
between observations, or an unqualified PID is never sufficient to authorize
root movement. Until this authority exists, Windows provider execution and
root movement that depend on it fail closed.

Root state movement is an entry-level transaction. Each moved root entry is
recorded in the switch journal before rename and marked after completion. On the
next login, a partially moved journal must deterministically roll forward when
source and target classify cleanly. If both sides exist, neither side exists
for a required entry, or the selected platform containment proof is unsupported
or ambiguous, the switch fails closed and requires manual repair.

Client switching and External BYO Context mutations share one account-state
transaction boundary. A switch cannot begin while a Context Plugin or grant
operation is active or incomplete; Context mutation and recovery cannot begin
while a client switch is active or incomplete. Persistent multi-Team grants,
their preserved legacy binding backup, `data/byo` repositories and Write
worktrees, and operation journals move with that Client's local state. Related
route, reload, write, and repository evidence remains bound to the active local
Client identity. An active or incomplete BYO Write blocks switching rather than
moving an in-flight authoring operation to another account. Context recovery
must not restore any of this state under a different active Computer identity,
and ephemeral session-only candidates do not become persistent switch state.

Parking and restoring root state requires same-device rename. First Tree does
not implicitly copy parked workspaces across devices.

## Reset Boundary

`computer reset` is the explicit destructive local reset. It removes active
root local Client state, including External BYO repositories and recovery
evidence, parked Clients, and switch guards for the installation, while leaving
server-side Clients, agents, chats, and history untouched.
`logout --purge` is a deprecated destructive alias during migration; ordinary
account switching should go through `login <code>` and the local switch path.
