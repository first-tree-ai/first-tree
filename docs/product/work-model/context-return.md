---
title: Context Return
description: "Work records are captured automatically; Context Tree changes require explicit human approval."
soft_links:
  - /system/context-management/NODE.md
  - /system/cloud/context-tree/NODE.md
---

# Context Return

## Statement

First Tree separates work history, context suggestions, and approved Context
Tree truth:

```text
work record: captured automatically
context suggestion: proposed by an agent or human
Context Tree change: requires explicit human approval
```

## Why / Rationale

Durable outcomes are one of First Tree's largest product opportunities. If
important decisions, constraints, artifacts, blockers, and references stay only
inside chat or PR history, future agents start cold again.

At the same time, the Context Tree is organization-level shared truth. Letting
agents auto-promote observations into active tree context would weaken trust,
ownership, and safety. The product must preserve a difference between "this
happened", "this may be worth remembering", and "the team approved this as
durable context".

Work records should not require extra approval because they are history. Context
Tree writes require approval because they shape future judgment.

## Boundary

A work record is not active shared truth. An agent suggestion is not active
shared truth. An unmerged PR, local draft, transcript, or prompt log is not
active shared truth.

Meeting transcripts, AI notes, per-member extracts, and other raw meeting
material remain work records in the source system or task-private evidence
storage outside the Context Tree. They are not copied into the tree. Only a
durable conclusion that passes the tree's decision and durability tests and
receives explicit human approval may become an active Context Tree change.

Only reviewed Context Tree changes should be treated as durable context for
future agent decisions, unless a human explicitly gives a narrower temporary
instruction in the current chat.

## Implication for agents

When a chat produces a reusable decision, constraint, artifact, or
insight, agents should propose a Context Tree update instead of silently writing
one. The proposal should include the durable statement, rationale, implication
for future agents, and enough source context for reviewers.

At task close, agents should check whether the tree lacked a durable constraint,
whether durable code truth was hard to find from the tree, or whether a
reusable instruction existed only in chat. A positive answer becomes a
proposal for human review, not an automatic tree write.

Features that capture work history automatically are compatible with this
principle when the captured record stays outside the Context Tree. Features
that archive raw meeting material in the tree or auto-write active Context
Tree nodes without human approval are not.
