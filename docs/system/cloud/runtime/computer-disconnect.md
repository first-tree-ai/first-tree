---
title: "Computer Disconnect Awareness"
description: "disconnected-computer UI"
soft_links: [/system/cloud/web-console.md, /system/cloud/agents/runtime-binding.md, /system/cloud/runtime/client-runtime.md]
---

# Computer Disconnect Awareness

The product surface that tells the operator they have no currently connected
computer for First Tree work — before they discover it by an agent failing to
respond.

## Decision

A persistent, prominent topbar chip — always visible in the global chrome —
whenever **the caller has no connected client** and one or more of **the
caller's own** disconnected clients still have at least one bound agent. Click
navigates to `/settings/computers`. Recovery on that page is root-cause neutral:
an existing offline computer row's `Reconnect` action opens the same code-driven
connect flow as `+ Connect`, while the lightweight `daemon start` command
remains available only as optional inline help for operators who know the daemon
is stopped.

The signal is intentionally **personal**: even an admin sees only their own disconnected machines in the chip. Cross-member visibility is a separate operational surface, not a notification chrome decision.

## Rationale

The global chrome should answer "does this operator currently have a connected
computer?" rather than "does this operator own any historical disconnected row?"
A connected client means the operator has a working local First Tree computer,
so stale disconnected rows from previous local clients or switched accounts are
settings-page state, not a shell-wide outage.

The `agentCount > 0` guard remains because an unused disconnected computer does
not block any agent work. Per-agent reachability and pinned-client health remain
domain-specific status surfaces; the topbar chip is the coarse personal recovery
prompt for the case where the operator has no connected computer at all.

The recovery action must not infer why the Client is disconnected. Web sees the
server-side row status, not the local root cause: the machine may be asleep, the
daemon may be stopped, credentials may have changed, or local Client state may
have switched. A code-driven reconnect path stays valid across those causes;
`daemon start` is useful advice only when the operator already knows that is the
cause.

## Presentation And Freshness

The chip belongs with right-side topbar system controls. Wide screens show
`Computer disconnected` (or the disconnected-computer count); narrower screens
keep a compact status button visible. Hostnames stay in tooltips so variable
machine names do not crowd navigation. Hide the signal while authentication
is still loading.

The existing clients-list poll supplies a 10-second freshness budget shared
with the computers settings page. Human-paced recovery does not require a
new push channel, endpoint, or schema change.

## Recovery

Known offline computers still appear in the computers list with their last
reported metadata. The code-driven connect dialog mints a single-use connect
code and renders the server-supplied bootstrap command.

The `+ Connect` button uses the same code-driven dialog as the steady-state
companion to the first-run onboarding flow for an unknown or additional machine.
Onboarding is reserved for brand-new accounts; this dialog is the answer for "I
already have a working setup, I just need another machine on it."

Offline cards may expose a secondary `Daemon not running?` disclosure with the
channel-aware `<binName> daemon start` command. That command is a lightweight
wake hint for the common stopped-daemon case, not the primary `Reconnect`
contract.

The code-driven dialog watches the clients list for a current-user connection
event after the dialog opens. A reconnect of the old row or a new row created by
the bootstrap command can complete the same dialog, because the recovery goal is
"this user has a connected computer again" rather than "this specific stale row
must be the row that returns."

Show success briefly before closing the dialog so the user can register the
outcome.

## Reference

- Underlying `clients` row lifecycle and `status` transitions: [runtime-binding.md](../agents/runtime-binding.md), [client-runtime.md](client-runtime.md)
