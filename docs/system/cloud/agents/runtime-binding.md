---
title: Agent Runtime Binding
description: "User-JWT bind authority, bind-scoped runtime proof boundary, local mirrors, runtime route switching, auto-pin, and client ownership-takeover boundaries."
soft_links:
  - /system/cloud/agents/identity.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/runtime/runtime-session-proof.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/onboarding.md
---

# Agent Runtime Binding

## Decision

A local Client does not authenticate as an agent. It authenticates as a user and
then binds one or more non-human agents that the user is allowed to manage. The
bind is the authorization point that turns a Cloud agent identity into an
active runtime slot.

## User Credential And Bind-Scoped Proof

The member JWT is the only long-lived bearer credential used by the Client
connection and the only credential that authorizes an agent bind. A successful
bind also mints a bind-scoped runtime-session token for that bound agent and
Client. There is no time-based expiry contract. The token proves that an
agent-scoped HTTP request comes from the current runtime session; it cannot
authorize a bind, select another agent, replace the member JWT, or act as a
second source of agent identity.

A later successful bind supersedes the current proof. Explicit runtime
lifecycle actions can revoke or invalidate it, but a transport close or local
process exit alone does not. Runtime-owned storage, cross-process delivery,
request-time freshness, and cleanup constraints are canonical in
[runtime-session proof delivery](../runtime/runtime-session-proof.md).

Revoking the user or the user's active membership must prevent future binds for
the agents managed through that membership. The Server remains authoritative
for runtime-session validity and stores only the token hash.

## Bind Invariant

Every bind must re-check the current server-side relationship between the
authenticated user, the target agent, and the target Client. The durable
server-side checks are:

- the authenticated user manages the target agent;
- the manager's membership in the agent's organization is active;
- the agent is either pinned to this Client or is unpinned and may be pinned by
  this bind path.

Service-managed landing campaign trial agents use the same bind rule. The
service user is an active member in the user's organization and manages the
trial agent; the official Client belongs to that same user and is registered in
the First Tree service organization. The Client is not special authorization by
itself, and non-trial agents on that Client remain ordinary runtime slots.

Product configuration surfaces should only offer runtime binding for non-human
agents. Human agents are collaboration identities, not runtime targets; this
node does not claim that the WebSocket bind path already enforces that type
guard.

After a bind succeeds, hot-path runtime frames may use the in-memory bound-agent
state until the socket closes. The next bind must consult current server state
again.

## Local Mirror And Auto-Pin

The local `agents/<name>/agent.yaml` entry is a mirror of Cloud identity and
runtime selection. It is useful for starting the right local slot, but it does
not grant authority by itself.

When Cloud pins an agent to a connected Client, the Server may push a pin event
so the Client writes the local mirror automatically. If the Client is offline,
the mirror can be backfilled on the next registration. This is an onboarding
convenience, not a second source of truth.

## Creation-Time Runtime Preference

Agent-creation surfaces use one preference rule for ready runtime providers:
Codex first, then Claude Code, followed by the remaining providers in the
capability order reported by the selected Client. A still-ready explicit user
choice remains selected instead of being reset when capability data refreshes.
Client capability discovery determines which choices are available; it does
not reorder Codex and Claude Code or override a valid user choice.

## Runtime Route Switching

A non-human agent's Client pin is set at creation, or at the one-shot first
bind that claims an unbound agent. It is not fixed for life: an authorized
manager can move the agent to a different Client and/or runtime provider
through the explicit runtime-switch flow. The switch is a claimed, two-phase
move of the **Cloud-authorized route** — the agent is suspended and the switch
recorded as a claim, the route commits to the target, the old Client's
runtime-session proof is revoked and its connection force-disconnected, the
agent's runtime sessions are archived, and only then is the agent reactivated
on the target. A switch can also re-home a suspended agent that currently has
no Client.

The uniqueness guarantee is scoped to Cloud authorization: the old binding and
proof are invalid before the target route activates, so there is never a
concurrent *authorized* First Tree route. Cloud cannot guarantee that provider
processes or external OS commands already started on the old computer have
terminated, and host-local state does not move with the agent — the
operational consequences, the operator's explicit confirmation, and the
phase-specific recovery behavior are canonical in
[client runtime](../runtime/client-runtime.md).

Constraints that keep the route single-valued and owner-correct:

- Only one switch may be in progress per agent; a conflicting attempt fails,
  and while a switch claim persists the agent's ordinary lifecycle and
  runtime/config edits are locked.
- The target Client must be claimed by the same user who manages the agent,
  must not be retired, must support the target runtime provider, and must run
  a daemon version new enough for runtime switching (the Server enforces a
  minimum client version) — the capability checks that gate first bind run
  again at switch time.
- Recovery is phase-aware: before the route commits, recovery aborts back to
  the prior route with its sessions preserved; after it commits, recovery only
  finishes forward to the target — a committed move is never rolled back.

The one administrative event that clears a pin without a chosen target is the
managing member's departure. When that member leaves or is removed, the agent is reassigned to a
fallback admin and returned to the unpinned state inside the same transaction
that force-disconnects the departing member's runtime. This is a detach to
*unpinned*, not a hand-off of a running agent between Clients — the latter still
never happens, because the agent is no longer running when the pin clears. An
inheriting admin re-pins the now-idle agent through the ordinary
`unpinned → this Client` transition, so the route stays single-valued and there
is no concurrent old-Client window to reconcile. The member-lifecycle side of
this rule lives in [team tenancy and identity](../team/tenancy-and-identity.md).

Across every path — first bind, runtime switch, and departure detach — the
agent-to-Client route stays single-valued: an agent is either fully detached
or pinned to exactly one Client, and a replaced route's authorization is
revoked before its successor activates, so there is never a concurrent
authorized slot to reconcile. Runtime-side handling of provider selection
lives in the sibling [runtime](../runtime/NODE.md) domain.

## Client Ownership And Local Switching

A server Client belongs to one user at a time. There is no server-side
ownership transfer: a Client identifier is visible to organization members (it
appears on the agent roster), so it must never double as a capability that lets
one user seize another user's Client. The transfer endpoint that previously did
this was removed.

Switching this computer to another user is therefore a local-client switch on
the machine itself. `login <token>` confirms the ownership-changing operation,
stops and drains the current local runtime, parks the current user's local
Client state, and creates or restores a separate local Client for the target
user. The previous owner's server Client row and pinned agents are left
untouched; they simply stop running from this machine unless an authorized user
logs back into that local Client.

First Tree does not support running several First Tree users' agents
concurrently from the same local Client. Host-level credentials such as `gh`,
provider logins, and local git access are shared by the OS user running the
daemon; concurrent First Tree users on that same Client would make GitHub
actions, repository access, and provider identity ambiguous.

Agent migration is a separate capability from user switching. Moving an agent
to another computer or provider is not accomplished by making one Client
multi-user, and it must not weaken the bind invariant that only an active,
authorized manager can bind the agent.

Because switching requires running a command on the machine, possession of the
machine is the implicit proof of authority — which is exactly what a
server-side, identifier-gated transfer could not establish. The local switch
still cannot reuse or transfer the previous user's server Client identifier,
and any mismatch between token owner and Client owner must fail closed rather
than silently bind the wrong user to the wrong Client.

The detailed Client lifecycle, daemon behavior, session model, runtime provider
selection, and worktree management belong to the sibling
[runtime](../runtime/NODE.md) domain. This node only owns the identity and
authorization boundary at bind time.
