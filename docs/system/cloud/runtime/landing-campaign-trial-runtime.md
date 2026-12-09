---
title: "Landing Campaign Trial Runtime"
description: "Service-managed landing campaign agents run as real user-org agents with trial-scoped runtime and chat constraints."
soft_links:
  - /system/cloud/agents/identity.md
  - /system/cloud/agents/runtime-binding.md
  - /system/cloud/agents/resources.md
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/sessions-and-status.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/runtime/runtime-auth.md
  - /system/cloud/team/tenancy-and-identity.md
---

# Landing Campaign Trial Runtime

## Decision

A landing campaign trial (the `/quickstart` start path) runs on a
real non-human agent in the user's organization. First Tree manages that agent
through a service member in the same organization and pins it to an official
First Tree client registered in the First Tree service organization, so the
trial still uses the ordinary agent identity, runtime-bind, inbox, session, and
chat-message model.

Starting a known landing-campaign trial is an explicit Agent-starting action.
OAuth preserves the exact campaign destination and ensures a solo user already
has a personal Team, Admin membership, and human identity mirror before trial
start. The service member and organization-visible trial Agent are then created
together in that Team before retryable resource binding and chat bootstrap
continue. Merely visiting the campaign route does not create them. A returning
caller starts the trial only when they hold an Admin membership in the
explicitly selected or current Team and never receives another personal Team
from the campaign path.

The official client is runtime infrastructure, not a product identity named
"trial client." Trial semantics attach to the trial agent and trial chat
metadata, not to the client id. A non-trial agent that an authorized user runs
on the same client stays an ordinary agent and does not inherit landing-campaign
restrictions.

The First Tree service organization is the place where the service user,
service member, and official client are ordinary team objects. In customer
organizations, the same service user's membership exists only to host
campaign-managed trial agents and is hidden or protected as First Tree managed
in product surfaces.

## Rationale

This keeps the visible collaboration model tenant-local: the user sees and
audits an org agent in an org chat. It avoids the alternatives that make later
permissions and debugging ambiguous: a shared cross-org executor agent, a
proxy-chat projection layer, or a client identity that becomes special
everywhere because one product flow uses it.

The service-managed agent shape is also the smallest extension of the existing
runtime model. The service user can satisfy the normal user-JWT bind rule for
the agents it manages, while the rest of the system continues to treat agent
identity, client ownership, and provider sessions as the same concepts used by
ordinary agents.

## Constraints

- The landing campaign start path is feature-gated and service-configured.
  Release channel remains release identity, not the availability switch for
  this path.
- Campaign provisioning locks the stable global user and selected Team and
  converges retries on one campaign Agent. Failure in trial-Agent creation
  leaves the OAuth-created or previously selected Team intact; later resource
  and chat-bootstrap work is retryable against the established trial Agent.
- The service member is a real member only so existing manageability and bind
  checks have an accountable manager. Outside the service organization, product
  surfaces hide or protect that member in the trial-install path, but role
  semantics stay `admin` / `member`; there is no hidden role. Inside the service
  organization, the same user and member are ordinary and admin-manageable.
- Trial start must fail closed unless the configured official client belongs to
  the configured service user in the configured service organization. A customer
  organization cannot be treated as the service org merely because the service
  user has been installed there for a trial.
- Landing campaign trials are not started inside the service organization. That
  org is where First Tree manages its runtime infrastructure, not a customer
  trial target.
- A trial agent's client and runtime provider are fixed at creation. Reusing an
  existing trial agent requires those bindings to still match; moving a trial
  to another client or provider is a provisioning or migration operation, not an
  in-place rebind.
- A landing campaign delivers its skill by having the trial agent clone the
  campaign's external skill repo at session time and run the named skill; the
  skill body is not materialized, bound, or version-pinned server-side, so the
  external repo stays the single source of truth and evolves without a First Tree
  release. The only campaign resource bound to the trial agent server-side is a
  managed trial guardrail prompt (workspace-scoped file access and secret-handling
  rules), not an ordinary team resource users edit in the team catalog.
- Ordinary chat creation, participant mutation, and addressable-agent discovery
  must not turn a landing campaign trial agent into a general-purpose shared
  teammate. The controlled trial chat is the supported user-facing chat surface.
- Customer organization admin surfaces should not expose service-owned computers
  merely because the service user has a trial membership there; the service org
  remains the ordinary admin surface for that client.

## Runtime Profile

Trial agents run under a provider-specific hosted-trial permissions profile
keyed by the trial agent metadata; ordinary agents on the same service user or
official client keep the runtime domain's normal local execution posture. A
provider without a hosted-trial profile fails closed for trial start, so
provider selection never runs an unrestricted trial.

## Trial Chat Lifecycle

A landing campaign trial chat is a server-owned chat with a bounded agent-turn
budget. The bootstrap starts the agent, and ordinary user input may remain open
while the trial still has remaining turns. The trial agent may also ask the
human for input with request messages, which use the request-resolution path
rather than ordinary follow-up messages.

Successful visible agent turns advance the budget only after the runtime
completion is confirmed before inbox acknowledgement. When the turn cap is
reached, or when the trial fails, the chat becomes terminal and rejects further
message writes. Trial chat state transitions are guarded in the shared message
service and serialized against the chat row, so concurrent agent completions,
follow-ups, and request writes cannot reopen a terminal trial.

## Cross-Domain

Agent identity and manager membership constraints live in the agents and team
domains. Runtime owns the provider, sandbox, and credential boundary. Chat owns
the bounded-turn state machine, request-message interaction, and participant
mutation guard. Resource governance owns the distinction between campaign-owned
skills and team-managed resources.
