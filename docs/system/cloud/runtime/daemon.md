---
title: "Runtime Daemon"
description: "Local Client host, single-home runtime ownership, service lifecycle, and recovery boundaries."
soft_links:
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/runtime/runtime-auth.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/computer-disconnect.md
  - /system/cli/runtime/NODE.md
  - /system/cli/interaction/NODE.md
---

# Runtime Daemon

The daemon is the long-running local Client host. It keeps the machine connected
to First Tree Cloud, owns the Client WebSocket, binds every configured agent,
drives inbox consumption, and reports runtime health. Setup commands may install
or start it, but the durable daemon model belongs in `runtime/`, not `setup/`.

---

## Runtime Boundary

The daemon is not the Server, not a Web surface, and not a standalone CLI
domain. It is the supervised process that runs the Client Runtime described in
[client-runtime.md](client-runtime.md):

- load this machine's `client.yaml` and member credentials;
- open the Client WebSocket and register the `clients` row;
- bind each local agent slot and reconcile server-authoritative runtime
  provider choices;
- upload client capabilities and agent skills after registration;
- receive `inbox:deliver` frames over the WebSocket data plane and settle them
  with `inbox:ack` under the Client Runtime
  [ACK contract](client-runtime.md#inbox-consumption), including its consumed-prefix
  suspend and terminal-failure boundaries;
- emit heartbeat, session state, session runtime, and visible session output.

`first-tree login <code>` is allowed to install/start the daemon as first-run
handoff. `first-tree daemon start|stop|restart|status|doctor` are operator
controls for the same runtime host. Their command-line shape is setup and
diagnostic ergonomics; the service's product invariant is that a connected
computer stays online and all pinned agents share one multiplexed Client
connection.

CLI shell details for channel identity, `daemon start` service-mode branching,
self-update, exit code `75`, and hidden `daemon refresh-unit` live in
[system/cli/runtime/](../../cli/runtime/NODE.md). This node owns
the daemon's product/runtime invariants; the CLI node owns the command shell
protocol.

## Service Lifecycle

On macOS and Linux, login installs a user-level background service unless the
operator passes `--no-start`. `daemon start` is fail-closed: without persisted
credentials it exits and points back to `login <code>`. `--foreground` runs the
same runtime inline for debugging or unsupported supervisors.

The daemon may start with zero local agent configs. Once an agent is pinned to
the client, the Server pushes `agent:pinned`; the running daemon writes the
local `agents/<name>/agent.yaml` mirror and binds on the next cycle. On reconnect
the Server backfills pins that landed while the computer was offline.

## Runtime Ownership

One canonical resolved home admits exactly one live daemon runtime. Foreground
and supervised modes share this authority and acquire it before reading active
client state or opening the Client WebSocket. Channel, client identity, server
URL, runtime mode, and service label do not subdivide a shared home; distinct
homes, including explicit development homes, remain independently runnable.

An active background service blocks a foreground start only when the home pinned
into its supervisor definition resolves to the foreground command's home. A
channel-wide supervisor label is not enough evidence to block another home.
The per-home owner remains the final authority when service-state observation
and runtime startup race.

Ownership coordination is evidence-based and fail-closed, and only complete
records become authoritative: a crash before publication leaves no ownership
claim, while a published record already contains the evidence needed to
validate its process. Every startup publishes its participation before its
first recovery-fence check. A recovery holds that fence and drains every
startup that could have crossed an earlier observation before it mutates
canonical ownership; later arrivals reject. The fence remains authoritative
across owner isolation, restoration, and replacement, so a temporarily empty
canonical path cannot admit another lease.

An ordinary owner or recovery guard is stale only when OS process inspection
proves its PID is gone or its process-start identity differs; stale records are
isolated before acquisition continues. Malformed, unreadable, or unverifiable
authority is never removed automatically.

An interrupted ownership-mutation fence is never recovered by ordinary
startup. `daemon repair-ownership` is the only supported path that may
reconcile and clear it. Repair must exclusively own the repair attempt, prove
the exact fence holder stale, drain published startups, and inspect canonical
and isolated owner candidates. It preserves or restores one trusted owner, or
proves that no owner candidate exists; live, unverifiable, changed, malformed,
or ambiguous evidence leaves the home fenced. Removing the exact fence is the
point that reopens startup, and repair cannot mutate canonical ownership after
that point.

Cleanup is instance-scoped so an older process cannot release a newer
instance's authority. Operators do not bypass these proofs by deleting
ownership records manually, and a supervised child that collides with a live
owner settles without creating a restart or log storm.

## Local Client Switch Maintenance

The daemon treats root `config/` and `data/` as the active local client's
runtime state. A local account/client switch is therefore a maintenance window,
not an ordinary login refresh: the supervised daemon must be stopped, provider
process drain must be proven by the Client Runtime, and root state must not be
moved until both gates are satisfied.

Switch lock and journal files under the channel home block daemon startup
before the daemon reads root credentials, `client.yaml`, agents, sessions, or
workspaces. This makes supervisor restarts safe during a switch window: a
launchd/systemd child that comes back early exits or stays paused instead of
opening the half-moved root state. Service-manager stop is also verified by
status; a successful stop command is not enough if the supervisor still reports
the service active.

Root state parking/restoring is rename-only in the ordinary switch path. The
root `config/` and `data/` moves must stay on the same filesystem device as
their parking target under `parked-clients/`; cross-device rename failures are
treated as a hard stop, not as permission to copy potentially large workspaces.

## Service-Mode Logging

In supervised service mode, the daemon's primary operator log is the
channel-home `logs/client.log` written through the client logger. launchd,
systemd, journald, and inherited stdout/stderr are supervisor or crash
fallbacks; normal runtime diagnostics should not rely on them.

Daemon code that also runs as a foreground command should separate presentation
from runtime diagnostics: foreground/manual paths may use the CLI Print layer,
while service-mode paths inject or pass logger-backed output. Managed child
commands and package-level runtime helpers should have their output captured or
routed through the same logger rather than inheriting the service process
streams. Startup and fatal recovery messages must be logged at a level that
remains visible under normal daemon logging, not only under debug logging.

## Environment And Network-Egress Compatibility

The daemon is launched by launchd / systemd and does **not** inherit the
operator's interactive login-shell environment. First Tree is **compatible
with** whatever network proxy the operator runs, but does **not** capture,
persist, synthesize, or otherwise manage a proxy on their behalf. The service
unit carries no proxy; instead the daemon reads a user-owned environment file
(`daemon.env` under the channel home) at start and passes it to every child it
spawns (the runtime provider CLI, git, npm). First Tree only ever reads that
file; the operator owns it.

### Rationale

Managing the proxy — snapshotting the shell's proxy variables into the service
unit at install time — is the overreach that made egress failures recurring and
self-perpetuating: a snapshot taken without a proxy, or lost on a later render,
freezes a no-proxy unit that drift detection then judges correct, so auto-update
re-confirms the broken state indefinitely. "Compatible, not managing" removes
that class entirely: the unit is a stable, proxy-free artifact and the live
proxy comes from an operator-owned file nothing auto-writes, so there is no
snapshot to go stale and nothing to freeze. Because a supervised daemon has no
ambient login-shell environment, an explicit operator-owned channel is the only
way to supply one without First Tree taking custody of the operator's network
configuration.

### Constraints

- A network-egress rejection is not an authentication failure and must not be
  presented as one. A daemon with no route to a provider is blocked at the edge
  before authentication — Anthropic returns `403 Request not allowed` before it
  checks credentials — which is indistinguishable by string from a genuine auth
  403. Remediation guidance for such a failure enumerates egress / proxy first,
  then plan / region entitlement, then authentication; it does not assert that
  login is broken. See [runtime-auth.md](runtime-auth.md) for the credential
  failure → in-chat login path this constraint guards against over-firing.
- Proxy coverage is whatever the operator's environment expresses through
  standard proxy variables supplied via the user-owned file. First Tree adds no
  proxy-type-specific handling (SOCKS bridging, system-proxy / PAC reading, TUN
  configuration); those remain the operator's network layer to arrange.

## Safety Boundary

The daemon is the supervisor for the agent processes it starts. An agent running
inside that process should not stop or restart its own host as a recovery tactic;
operator-visible controls (`daemon restart`, service manager actions, or the Web
computer disconnect/reconnect path) own that boundary. Session recovery should
prefer the runtime mechanisms in [client-runtime.md](client-runtime.md):
suspend/resume, terminate, and bind-reset inbox recovery.

## Visibility And Recovery

Daemon state is surfaced through both CLI diagnostics and Web Console runtime
surfaces:

- `first-tree status` gives the cross-subsystem overview and includes daemon
  state.
- `first-tree daemon doctor` checks service installation, config, server
  reachability, WebSocket health, and local agent registrations.
- The Web disconnected-computer signal and reconnect flow live in
  [computer-disconnect.md](computer-disconnect.md).
