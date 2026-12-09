---
title: Product Work Loop
description: "The core First Tree loop from shared context through agent execution and review to updated shared memory."
soft_links:
  - /system/cloud/chat/NODE.md
  - /system/cloud/context-tree/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/context-management/NODE.md
---

# Product Work Loop

## Statement

First Tree's core product loop is:

```text
shared context -> user intent -> agent execution
-> human review / control -> durable outcome -> updated shared memory
```

Every major product surface should strengthen at least one part of this loop
without breaking the others.

## Why / Rationale

Most agent products optimize the middle of the loop: intent enters an agent and
execution produces a response or artifact. Team use breaks when the surrounding
stages are weak:

- agents start cold because shared decisions and constraints are invisible
- humans are asked to decide without the process, evidence, and risk context
- work finishes in a chat, PR, or document but never becomes durable memory
- the next task repeats old reasoning because the team did not update context

First Tree's differentiation is the whole loop. Context grounds execution,
Workspace makes the work visible, human review keeps it governed, and durable
outcomes update team memory.

## Implication for agents

When evaluating a feature, proposal, or design, identify which loop stage it
improves. A change that makes execution faster but hides state, weakens review,
or loses outcomes is not strategically complete.

Onboarding success is not "setup completed". The stronger success condition is
that the user completes or starts a first perceivable agentic work loop: a
runtime-ready agent using the available context and memory, visible
execution, and an outcome or next decision the user can understand. A repository
or Context Tree is optional for this first loop; see the
[activation model](../surfaces/activation.md).

## Review

If a future product direction intentionally narrows First Tree to only context
management, only runtime management, or only chat, this node must be reviewed
first. Those narrower framings contradict the current product loop.
