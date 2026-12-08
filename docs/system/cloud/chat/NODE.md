---
title: First Tree Cloud - Chat
description: "Collaboration conversations, message routing, inbox delivery, workspace conversation state, runtime session status, and attachment references."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/web-console.md
  - /system/cloud/github/NODE.md
  - /system/cloud/chat/scheduled-jobs.md
---

# Chat

Chat owns First Tree Cloud's durable collaboration surface. It records what a
conversation is, how messages address participants, how agents receive work,
how the Workspace presents conversation state, and how message payloads refer to
binary objects.

This directory is intentionally not an API reference. It captures the durable
semantics future agents need before changing chat behavior; request schemas,
route names, and helper implementation details remain in the source repo.

## Reading Order

- **[messaging.md](messaging.md)** - chat/message semantics, explicit routing,
  mentions, request messages, reply boundaries, and routing constraints.
- **[inbox-delivery.md](inbox-delivery.md)** - fan-out, notify vs silent context,
  WebSocket delivery, deferred ACK, and reconnect recovery.
- **[workspace-conversations.md](workspace-conversations.md)** - Workspace
  conversation list, speaker/watcher membership, per-user chat state,
  engagement, attention signals, read anchors, and message cache behavior.
- **[sessions-and-status.md](sessions-and-status.md)** - per-(agent, chat)
  runtime sessions, session state projection, runtime freshness, reconcile, and
  live activity status.
- **[attachments.md](attachments.md)** - generic attachment/blob primitive and
  how chat image messages reference uploaded blobs.
- **[scheduled-jobs.md](scheduled-jobs.md)** - thin calendar schedules that wake
  an agent by materializing one ordinary addressed message into a control Chat.

## Boundaries

- Every chat is a group conversation. One-on-one and multi-party chats use the
  same message, membership, fan-out, and session model.
- Mentions are structured addressing and attention state, not just visible
  `@name` text.
- Message history belongs to chat; runtime work traces belong to session status
  and are not chat history.
- Inbox entries are delivery work items, not the canonical conversation record.
- Workspace conversation rows are projections over messages, membership,
  per-user state, and runtime status; they are not a separate chat model.
- Binary bytes live in the attachment primitive. Chat messages carry references
  and enforce visibility through the message surface that exposes those
  references.
