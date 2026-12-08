---
title: Workspace Operating Model
description: "Workspace responsibilities and target product contract for rail filters, chat navigation, and attention-aware triage."
soft_links:
  - /product/surfaces/surface-model.md
  - /product/work-model/work-stream-model.md
  - /product/work-model/collaboration-modes.md
  - /product/work-model/attention-and-review.md
  - /system/cloud/web-console.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/chat/workspace-conversations.md
  - /system/cloud/runtime/NODE.md
---

# Workspace Operating Model

## Statement

Workspace is the operating surface for live human-agent work. Its product model
has four responsibilities:

```text
left rail: navigate and triage chats
center: run or inspect the selected chat
right sidebar: inspect and control the selected chat
attention/state layer: surface what needs awareness, decision, approval, or recovery
```

These responsibilities should work together around the selected chat,
not as disconnected panels.

## Why / Rationale

Workspace is where First Tree proves it is not only chat, configuration, or
context browsing. Users need to see what work is happening, enter a chat when
they want immersion, manage multiple chats when they want leverage, and
inspect why an agent is asking for help or recommending an outcome.

Without a clear operating model:

- the rail becomes only a chat list
- the center becomes only a message transcript
- the sidebar becomes a miscellaneous metadata dump
- attention becomes either noisy notifications or context-free approvals

The product needs the parts to cooperate so a user can move between overview,
summary, execution detail, artifacts, rationale, and context.

Rail filters should expose their selection contract directly. The current
viewer's engagement projection and an additive creation-origin set are
different user decisions, so presenting both as interchangeable selection
groups creates hidden equivalences such as "nothing selected means
everything." Explicit defaults keep the visible state aligned with the result
set, while immediate application keeps a compact rail filter from acquiring a
separate draft-and-submit workflow.

## Protocol

Use this responsibility split when designing Workspace changes:

- The left rail owns chat discovery, filtering, grouping, unread/watched
  cues, and review/attention entrypoints. Need you is a fixed open-request entry
  above pinned chats, not a row-ordering tier.
- The center owns the selected chat's active collaboration view: messages,
  execution timeline, focused decision view, and outcome presentation. It also
  hosts the selected chat takeover and transient cross-chat queue session
  reached from the Need you entry.
- The right sidebar owns inspection and lightweight control for the selected
  chat: participants, runtime state, related GitHub state, context relevance,
  files, artifacts, blockers, rationale, and outcome-promotion suggestions.
- The attention/state layer surfaces cross-cutting cues that tell the user when
  awareness, human judgment, approval, recovery, or follow-up may change the
  selected chat's outcome. It must not be treated as the final chat lifecycle
  or status taxonomy.

### Target rail filter contract

The Workspace rail should follow this product contract. These filters project
the current viewer's relationship to visible work; they must not be treated as
a canonical chat lifecycle or final status taxonomy.

- **Status** is the current viewer's engagement and visibility projection. It
  is one mutually exclusive selection: `Active` shows the viewer's working set,
  `Archived` shows chats the viewer has archived, and `All` is their union
  while continuing to exclude deleted chats. `Active` is the default and the
  reset target.
- **Source** is a non-empty additive selection over creation origin. `Human`
  means manually started work, `GitHub` means GitHub-originated work, and
  `Agent` means agent-originated work. Source is creation provenance, not the
  current speaker mix or linked integrations, so later GitHub binding does not
  reclassify manually or agent-started work. The full source set is selected by
  default and on reset, and remains visibly selected when the list is
  unrestricted. There is no separate "all sources" option and no zero-source
  state whose hidden meaning is "all."
- **Participants** is an optional additive constraint over people and agents
  visible to the viewer and eligible to appear as chat speakers. Its
  default and reset state is an explicitly unrestricted empty selection;
  selecting zero participants is therefore allowed and means that no
  participant constraint is active. A chat matches when any selected
  identity is a speaker. Inclusive matching lets the viewer broaden discovery
  across several collaborators instead of making each added identity
  accidentally narrow the result to a shared intersection. Watchers are
  excluded because watching represents the viewer's observation relationship,
  not participation in the chat.
- Exclusive Status selection and additive Source or Participants selection
  must be visibly and accessibly unambiguous while belonging to one coherent
  filter family. Exact widgets, row layout, and styling remain product-design
  and source-system concerns.
- Rail filter changes should apply immediately. Reset must restore `Active`,
  the full source set, and no participant constraint. Default selections do
  not count as active narrowing.

## Boundary

The right sidebar is not a replacement for Settings, global navigation, or
unrelated management panels. It should only show information and controls that
change the user's interpretation of the selected chat.

The rail is not a project-management backlog. It should organize live or
recent human-agent work and review cues, not become a detached ticket system.

The attention/state layer is not a generic notification center. Attention
should point to inspectable work state and decision context.

Open requests, unread updates, and agent recovery are distinct cues. Need you
aggregates only the current human's open requests. Conversation rows keep
separate icons for all three states, while their order remains pinned chats
first and then real-work recency.

## Implication for agents

When proposing Workspace changes, state which responsibility the change serves
and how it preserves movement between overview and detail. A change that adds
information to Workspace without clarifying whether it belongs in the rail,
center, sidebar, or attention/state layer is under-specified.

Decision and approval experiences must remain inspectable: a user should be
able to move from the cue to the selected chat, then to evidence, context,
artifact, and agent rationale without losing the work relationship.
