---
title: Agent Visibility and Membership
description: "Discoverability, chat membership, and private-agent consent."
soft_links:
  - /system/cloud/agents/identity.md
  - /system/cloud/automation/scm-webhook-routing.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/team/NODE.md
  - /system/cloud/onboarding.md
---

# Agent Visibility and Membership

## Decision

Agent discoverability and chat membership are separate axes. Discoverability
decides who can find an agent in org-wide surfaces. Chat membership decides
whether a specific chat can render and address that agent. Chat-scoped rendering
must trust membership, not org-wide discoverability.

## Discoverability

Org-wide rosters, search surfaces, and participant pickers filter by the
caller's organization membership and the target agent's visibility. Private
agents are discoverable to their manager and to authorized management surfaces,
not to every org member by default.

Participant pickers should list eligible identities from the org agent roster,
not from runtime activity. Runtime presence is not a participation requirement.
Eligibility is stricter than management visibility: a picker or participant
creation path should only address active agents, and a human target must also
have an active backing membership. Left or removed human mirrors remain
resolvable identity records, but they are not new chat participants or mention
candidates.

## Chat Membership

Once an agent has a `chat_membership` row for a chat, every member of that chat
may see and address that participant normally inside the chat. A private agent
that has been invited into a chat should not render as an anonymous UUID or
fall back to an org-wide visibility map.

Membership is therefore a scoped disclosure decision. It makes the identity
visible in that chat only; it does not make the agent discoverable across the
organization.

## Private-Agent Consent

Only the manager or another authorized owner-side actor may pull a private
agent into a chat. The invite operation is the consent boundary. It must be
enforced by shared service logic so Web, CLI, runtime-originated, and internal
writers cannot bypass it through a different entrypoint.

Public or organization-visible agents may be discoverable more broadly, but
chat participation still requires an explicit membership write.

A trusted SCM personnel event may exercise this consent boundary for the
target human's current delegate only within one uniquely safe entity chat. The
target human must already be its sole human speaker, every non-human speaker
must share that human's owning member, and the shared invite authorization must
still accept the active delegate. The admission and the delegate's exact
entity-attention line are one atomic state change. Multiple candidates, another
owner's speaker, or failed authorization creates a separate attention home
instead of expanding the existing chat. Manager identity therefore constrains
private membership admission; it never becomes a general chat-routing or
attention-deduplication key.

## Visibility Disclosure

Organization visibility is a consumption grant, not only a discoverability
setting: teammates who can address a non-human agent can start work that runs
on the managing member's computer and plan. Any surface that sets or changes a
non-human agent's visibility must disclose whose computer and plan
organization-visibility lets teammates consume — phrased for the actual owner
("your") only when the acting member manages the agent, and owner-relative
(for example "its owner's") when another authorized actor, such as an admin,
changes it. Human identities have no runtime, so their visibility surfaces
make no computer/plan claim. Exact UI copy stays in source; this node owns the
rule that the consequence is always disclosed and never mis-attributed.

## Boundaries

This node does not own message fan-out, read state, or attachment access; those
belong to the [chat](../chat/NODE.md) domain. It does not define agent names or
manager relationships; those belong to [identity.md](identity.md). Runtime
presence is only a signal for runtime surfaces and should not be used as the
source of participant picker eligibility.
