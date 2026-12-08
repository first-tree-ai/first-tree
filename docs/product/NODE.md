---
title: First Tree Product
description: "Product intent for First Tree: work loop, work model, surfaces, and durable product principles."
soft_links:
  - /system/cloud/NODE.md
  - /system/context-management/NODE.md
---

# First Tree Product

## Statement

The `product/` domain is the canonical product-intent context for First Tree.
It defines what durable work loop First Tree must strengthen and which product
principles should guide Web, CLI, Context Tree, GitHub, and onboarding
decisions.

First Tree's product value is cross-surface: Cloud runtime, Web workspace, CLI,
Context Tree, GitHub integration, resources, and onboarding all serve the same
human-agent work loop.

## Boundary

This domain defines product intent and durable experience architecture. It
does not own:

- database schema, HTTP routes, WebSocket frames, or runtime internals
- visual design tokens or component styling
- short-term roadmap sequencing
- detailed implementation plans for a single feature

Those facts stay in their functional domains. If product intent and system
reality diverge, treat that as a product-system gap for review. System facts
may constrain current claims, but implementation detail should not silently
redefine product intent; product intent should not claim unshipped capability
as current reality.

## Implication for agents

Before making product, IA, onboarding, Web Console, Context Tree, or agent
experience changes, read this domain first. Use it to answer
whether a change strengthens the First Tree product rather than merely adding
configuration, automation, chat affordances, or implementation convenience.

## Leaf Nodes

- **[foundations/](foundations/NODE.md)** — Core work loop, product language,
  account authentication, data trust boundary, and cross-cutting principles.
- **[work-model/](work-model/NODE.md)** — Product-level work unit,
  collaboration modes, and context-return model.
- **[surfaces/](surfaces/NODE.md)** — Activation, top-level surface
  responsibilities, Workspace, Team, Agent Detail, and mobile models.
