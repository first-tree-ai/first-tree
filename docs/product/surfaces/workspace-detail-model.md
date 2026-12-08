---
title: Workspace Detail Model
description: "Product model for selected-chat detail, inspection, evidence, controls, and outcome presentation inside Workspace."
soft_links:
  - /product/surfaces/workspace-operating-model.md
  - /product/work-model/work-stream-model.md
  - /product/work-model/collaboration-modes.md
  - /product/work-model/context-return.md
  - /system/cloud/chat/workspace-conversations.md
  - /system/cloud/chat/sessions-and-status.md
  - /system/cloud/context-tree/context-tab.md
  - /system/cloud/github/NODE.md
---

# Workspace Detail Model

## Statement

When a chat is selected, Workspace should present one coherent detail
surface around that selected work, not a set of disconnected chat, runtime,
context, file, and integration panels.

The selected-work detail should help the user answer four questions:

- What is happening, or what happened?
- What needs my attention, decision, approval, correction, or review?
- What evidence, context, artifact, runtime state, or external system state
  should I inspect before deciding?
- What outcome exists, and should any durable context be proposed from it?

## Why / Rationale

First Tree's current system reality already has several useful projections:
chat history, conversation membership, per-user state, runtime session status,
session events, Context Tree freshness, files, resources, and GitHub entity
bindings. Product iteration can fail if those projections are shown as
separate technical panels rather than one inspectable work surface.

Workspace should preserve the relationship between the user's current decision
and the work evidence behind it. A user should be able to move from summary to
detail, from decision to rationale, from artifact to source context, and from
runtime state to recovery without losing the selected chat.

## Detail Responsibilities

Use this split when designing the selected-work detail:

- **Center** owns the primary work narrative: messages, visible agent turns,
  live activity, focused decision views, artifact or outcome presentation, and
  any execution timeline needed to understand the current state.
- **Right sidebar** owns inspection and lightweight control tied to the
  selected work: participants, active agent, runtime reachability, session
  health, related GitHub state, relevant context, files, artifacts, blockers,
  risks, rationale, and outcome-promotion suggestions.
- **Attention entry** should land the user near the reason attention was
  requested. A decision, approval, blocker, recovery state, or completed
  outcome should not force the user to manually reconstruct the reason from the
  top of a transcript.

An open-question entry opens the full chat with its takeover as the answering
surface. **Show earlier chat** hides the takeover for inspection with a
transient pair focus, but it does not lift the block: the ordinary composer is
replaced by a pending-question affordance that reopens the oldest request. This
gives the user full context without letting context browsing accidentally
bypass a required decision.

The center and sidebar may expose the same underlying facts at different
levels of detail. The center should explain the work story; the sidebar should
make supporting facts and controls inspectable.

## System Reality

There is not yet a single canonical `work_stream` product object or lifecycle
in the current implementation. Existing Workspace detail is composed from chat
records, membership, per-user chat state, session status, runtime events,
Context Tree read models, resource references, and integration bindings.

This node defines how those facts should be interpreted product-wise when the
user is operating selected work. It does not require the system to rename chat,
conversation, or session objects.

## Boundary

Workspace detail is not a replacement for Settings, Agent Detail, Context, or
GitHub-native review surfaces.

- If a control changes global organization, computer, GitHub App, or resource
  configuration, route it to Settings unless it is a narrow recovery action for
  the selected work.
- If a fact explains one agent's durable profile, ownership, prompt, resource
  defaults, or long-term runtime binding, route it to Agent Detail.
- If a fact explains the team's shared memory layer, route deep inspection to
  Context; Workspace should show only the relevance needed for selected work.
- If a GitHub entity needs full code review, issue management, or repository
  workflow, link out or route to the GitHub-owned surface rather than cloning
  that product inside Workspace.

Do not turn the right sidebar into a generic metadata drawer. It should contain
facts and controls that change the user's interpretation of the selected work.

## Implication for agents

When proposing Workspace detail changes, state which user question the change
answers and whether it belongs in the center, right sidebar, or attention
entry. Avoid adding raw projections unless they help the user inspect,
decide, recover, or understand an outcome.

Summaries are acceptable only when they remain expandable into evidence:
messages, runtime activity, relevant context, artifacts, GitHub state, and
agent rationale. A review or approval path that hides that evidence is not
aligned with this model.

## Review

Review this node if First Tree adopts a canonical work-stream lifecycle, expands
Need you beyond explicit open requests, or changes Workspace away from the
selected-work operating model.
