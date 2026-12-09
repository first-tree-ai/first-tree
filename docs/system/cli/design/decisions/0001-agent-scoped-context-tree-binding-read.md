---
title: Agent-Scoped Context Tree Binding Read
description: "Decision for a read-only, Agent-scoped command that reports an Agent's Context Tree binding."
status: accepted
soft_links:
  - /system/cloud/context-tree/binding.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/agents/runtime-binding.md
  - /system/cli/command-surface/NODE.md
---

# Agent-Scoped Context Tree Binding Read

## Context

Agents need a non-mutating CLI path to discover whether the organization behind
the current runtime agent has a Context Tree repository bound. The existing
`org bind-tree` command writes the final binding after setup, while Web,
startup, and Context tab flows already treat the Cloud organization
`context_tree` setting as the source of truth.

The read path must not infer binding state from a local workspace manifest, a
checked-out tree directory, repository names, or prior chat history. Those are
local mirrors or execution artifacts; the durable binding is organization
state.

## Decision

Add a read-only command under `first-tree org *` that resolves the organization
from the current agent context and reports whether that organization has a
Context Tree repository binding.

The command reads the same organization-scoped `context_tree` setting used by
Settings, Context tab, invitee onboarding, and agent/session startup. Any
active member may read the binding status; admin authority remains required
only for writes such as `org bind-tree` or Settings edits.

If the local runtime cannot resolve exactly one current agent and organization,
the command must fail closed with actionable guidance instead of falling back to
the user's primary organization, a selected Web organization, or a local
workspace path.

## Consequences

- The command belongs to the `org` namespace because the answer is
  organization-scoped Cloud state, not a local `tree` repository operation.
- Human output should clearly distinguish unbound, bound, and unreadable
  states. Machine-readable output should expose stable status values so agents
  can decide whether to continue setup, ask an admin to bind a tree, or proceed
  with the bound repository.
- The command must preserve the existing boundary between Context Tree binding
  and source repository resources: the bound Context Tree repo is not the same
  model as team source repos.
- When the implementation lands, the current command-surface node and
  source-repo CLI reference need the concrete command name and JSON contract.

## Open Questions

- The exact subcommand name and flag spelling are still implementation choices.
- The stable JSON field names should be chosen with the CLI Print-layer
  compatibility contract in mind.
