---
title: Attention And Review Model
description: "Product semantics for attention cues, review, decisions, approvals, recovery, and the Need you review contract."
soft_links:
  - /product/work-model/work-stream-model.md
  - /product/work-model/collaboration-modes.md
  - /product/surfaces/workspace-operating-model.md
  - /product/surfaces/surface-model.md
  - /system/cloud/chat/NODE.md
---

# Attention And Review Model

## Statement

Attention is the product signal that a chat needs human awareness,
judgment, recovery, or follow-up. **Need you** is the narrower review mode for
explicit questions an agent is blocked on: it gathers open requests directed at
the current human from that human's active conversations and lets them decide
one at a time with enough context to act. Review more broadly remains the
inspectable mode where a user evaluates agent work, evidence, rationale, and
outcomes.

Attention and review are modes of engaging with chats. Need you is a
focused cross-chat queue, but it is not a generic notification center,
recovery inbox, or context-free approval queue.

## Why / Rationale

First Tree must support both immersive copilot work and parallel executive
review. Users should not have to sit inside every active chat, but they also
should not be asked to approve summaries that hide the agent's reasoning,
context, artifacts, or risk.

A useful attention cue preserves the relationship between what changed, why the
agent is asking now, what evidence exists, what context was used, what risk
remains, and what action the user can take. If that relationship is lost, the
product becomes either noisy notifications or blind approvals.

## Working Product Meanings

Use these meanings when designing product behavior, copy, IA, or Context Tree
updates. They are product semantics, not a committed persistence or API state
machine.

| Term | Product meaning |
| --- | --- |
| Attention | A cue that a chat needs awareness or triage. |
| Review | Inspectable evaluation of agent work, evidence, rationale, and outcomes. |
| Decision | A choice among alternatives that changes the direction or interpretation of work. |
| Approval | Explicit permission to proceed, publish, merge, apply, or treat an outcome as accepted. |
| Correction | Human input that changes the agent's understanding, direction, or output. |
| Blocked | Work cannot responsibly continue without human input, missing access, or external recovery. |
| Done | The chat has produced an outcome that is visible, inspectable, and ready to close or return to context. |

## Boundary

Do not infer the final attention model directly from current unread, archive,
session, error, notification, or runtime states. Those are system projections
and may remain useful without becoming the product lifecycle.

Need you contains only explicit open requests for the current human. Unread
updates and agent recovery keep their own chat-row signals; mixing them into
Need you would collapse three different user intentions into one ambiguous
inbox.

Need you follows the current human's engagement projection. Archived and
deleted conversations do not contribute requests or count; restoring a
conversation to active makes any still-open requests eligible again. This keeps
an intentionally hidden conversation from resurfacing through the global review
entry without changing the request's durable lifecycle.

Do not treat every activity update as attention. Attention should indicate
where human judgment, recovery, or follow-up changes the outcome.

## Need You Review Contract

Need you is entered from the Chat list rather than occupying a top-level tab.
On phone and desktop it sits above pinned chats, displays the exact number of
open requests, and is disabled when there are none. The entry opens the chat
holding the oldest request with a transient queue session; the chat takeover is
the single answering surface. Submit or Skip advances to the next request,
while an empty or unavailable queue ends the session and ordinary chat
selection exits it.

The takeover carries the agent's full decision-self-sufficient request,
attachments, and answer choices over the original chat's visible timeline.
**Show earlier chat** hides the takeover and narrows the timeline to the
conversation with the asker by a navigation-transient focus, with the full
timeline one action away. Context expansion must not silently allow a normal
message while requests still block the chat.

Actions express a deliberate hierarchy: Submit is the primary decision, Ask
agent is a secondary clarification action, and Skip is the quietest resolving
action. Ask agent preserves the current request, asks the same agent to explain
using existing context rather than continue work, and shows its durable response
inline. A missing response returns the item to an actionable state; it does not
turn Need you into agent recovery.

## Implication for agents

When designing review or attention behavior, first identify the human judgment
required. An explicit open question belongs in Need you and the chat takeover;
an unread update or recovery condition belongs on the chat row and selected
chat.

A feature that asks the user to decide without evidence is under-specified. A
feature that surfaces every event as attention is noise. A feature that moves
the user away from the chat without preserving context weakens trust.
