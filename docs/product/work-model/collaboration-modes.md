---
title: Collaboration Modes
description: "Immersive copilot and decision review as two involvement levels inside one work model."
soft_links:
  - /product/work-model/work-stream-model.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/web-console.md
---

# Collaboration Modes

## Statement

First Tree must support two involvement levels inside the same work model:

1. **Immersive Copilot**: the user works closely with an agent in a high-density
   flow.
2. **Decision Review / Executive Mode**: agents move work forward in parallel,
   and the user manages by exception, inspecting on demand.

These are not two products and should not become disconnected surfaces. They
are two modes of engaging with agentic work.

## Why / Rationale

Some work requires immersion: product direction, design exploration, complex
debugging, architecture tradeoffs, writing, and code co-creation benefit from
continuous user judgment and agent transparency.

Other work requires leverage: a leader may have several agents progressing PRs,
docs, investigations, or follow-ups, and should only handle decisions,
blockers, approvals, or review-worthy outcomes. Forcing that user to sit inside
every chat destroys leverage. Hiding the details behind summaries destroys
trust.

First Tree needs both:

```text
deep collaboration when the user wants immersion
high-level review when the user wants parallel leverage
```

## Implication for agents

When designing or evaluating Workspace behavior, preserve easy movement between
summary and detail:

- an immersive chat can collapse into a summary, decision point, or outcome
- a decision item can expand into process, context, evidence, artifacts, and
  agent rationale
- a user can switch across multiple chats without losing access to the full
  story behind a request

A pure chat UI is incomplete because it over-optimizes immersion. A pure
approval queue is incomplete because it over-optimizes exception handling.

## Boundary

Decision Review should not become a context-free inbox of approval buttons.
Every decision item must carry enough structure for human judgment: what is
being asked, why now, what the agent did, what context it relied on, what risks
exist, and where to inspect the evidence.
