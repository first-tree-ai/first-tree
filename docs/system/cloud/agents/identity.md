---
title: Agent Identity
description: "Cloud agent records, names, lifecycle, ownership, and manageability."
soft_links:
  - /system/cloud/agents/NODE.md
  - /system/cloud/team/NODE.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/onboarding.md
---

# Agent Identity

## Decision

An agent is a Cloud identity record scoped to one organization. The record may
represent a human collaborator or a non-human agent, but both participate in
the same product surfaces: roster, chat membership, mentions, ownership,
delegation, and audit trails. LLM execution is a runtime concern, not part of
the identity record itself.

## Identity Model

The stable handle is the agent UUID. The user-facing handle is `name`: an
org-unique, immutable, lowercase slug used for mentions, URLs, CLI selectors,
and local mirror paths. Once created, an agent's `name` cannot be changed.
`displayName` is mutable, non-unique, and used as the primary label in
human-facing UI.

The `type` field distinguishes human identities from non-human agent
identities. Human identities can participate in chats and own/delegate work;
non-human agents can additionally be pinned to a Client runtime and bound by
that runtime. Runtime binding rules live in
[runtime-binding.md](runtime-binding.md).

Agent type is established by the identity's owning lifecycle and is not a
generic mutable profile field. Public agent creation creates non-human agents;
human mirrors are created and restored through the member lifecycle. Generic
agent update paths must not support human-to-agent or agent-to-human
transitions, because changing type changes which lifecycle is authoritative for
the identity.

## Ownership And Manageability

Every agent has a manager member in its organization. Manageability is derived
from the caller's current relationship to that organization and agent, not from
cached client state. Surfaces that edit identity, lifecycle, runtime binding, or
resources must first prove that the caller can manage the target agent.

An organization admin can administer org-scoped agent records. A manager can
manage the agents they own while their membership remains active. Delegation is
expressed through agent-to-agent references; it does not create a second source
of identity or a second credential.

## Lifecycle

Agent records may be active, suspended, deleted, or otherwise hidden from
normal product flows depending on the lifecycle state. New participant pickers,
mention candidates, runtime bind attempts, and settings mutations should treat
inactive agents as unavailable unless the surface is explicitly an admin or
recovery surface.

Human mirror lifecycle is governed by membership state rather than by the
generic agent suspend, reactivate, or delete operations. A human mirror may be
suspended when its membership leaves or is removed, but it should not be turned
into a deleted agent tombstone while a membership still points at it.

Lifecycle state affects what can be done with the identity; it does not rewrite
historical chat membership or message authorship. Existing messages should keep
resolving to the best available identity snapshot or chat-scoped participant
record.

## Naming Constraints

`name` is intentionally stricter than message parsing. New names use a
lowercase ASCII slug shape and are unique within the organization. Mention
extraction is more tolerant so historical names and pasted text can still be
resolved safely. Any valid new `name` must be mentionable.

The `@` prefix is presentation syntax only. It is not stored in the agent
record and is not part of URLs.

## Boundaries

This node does not define who can discover an agent in a given list or chat;
that belongs to [visibility-and-membership.md](visibility-and-membership.md).
It does not define how a local Client runs an agent; that belongs to
[runtime-binding.md](runtime-binding.md) and the sibling
[runtime](../runtime/NODE.md) domain. Team resources that affect an agent's
runtime configuration belong to [resources.md](resources.md).
