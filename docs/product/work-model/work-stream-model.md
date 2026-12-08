---
title: Work Stream Model
description: "The work stream, shown as a chat in the UI, is First Tree's product unit of human-agent work."
soft_links:
  - /product/foundations/language-model.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/web-console.md
---

# Work Stream Model

## Statement

The product-level unit of First Tree work is a **work stream**: a continuing
unit of human-agent work composed of participants, messages, context, files,
runtime state, decisions, artifacts, and outcomes. Workspace and the mobile
surface show each work stream as a **chat**.

A chat may start in Workspace, from GitHub automation, from a schedule, or
from an external channel such as an Agent's bound Feishu Bot. The source
changes where messages enter, not what the work unit is: every source lands in
the same chat, Inbox, and history paths. A chat that mirrors an external
channel conversation is read-only on Web; the conversation continues in the
external channel.

## Why / Rationale

Each adjacent name biases the product:

- `conversation` alone makes First Tree sound like a chat product and omits
  execution state, decisions, and outcomes
- `session` makes it sound like an agent-runtime product
- `ticket` or `task` suggests a detached project-management object

Work stream names the complete live work unit and its continuity. The chat
label keeps the entry point familiar while the product preserves everything
behind it.

## Boundary

This node does not require database or API renames; code, routes, and tables
use `chat`. It defines the product mental model, not a persistence model.

## Current Gap

First Tree has no canonical product lifecycle for a work stream. Do not infer
that lifecycle directly from current chat, session, runtime, archive, unread,
or request states. Those are system projections and implementation facts, not
a product lifecycle contract.

Do not treat the work stream as a license to create a detached
project-management object. It is the visible shape of live human-agent work,
not a ticket layer.

## Implication for agents

When designing Workspace, external channel entry, review flows, or
onboarding, think in work streams even where the code path says `chat`.
Preserve the relationship between messages, participants, execution state,
context, artifacts, decisions, and outcomes.
