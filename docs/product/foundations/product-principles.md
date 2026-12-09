---
title: Product Principles
description: "Cross-cutting First Tree product principles used as tie-breakers in product tradeoffs."
soft_links:
  - /product/foundations/work-loop.md
  - /product/surfaces/surface-model.md
  - /product/work-model/context-return.md
---

# Product Principles

## Statement

First Tree product decisions follow these principles:

1. Outcome above context.
2. One place to see and steer work.
3. Humans and agents share one operational frame.
4. Durable outcomes matter more than better chat.
5. Users need zoom levels, not a forced choice between overview and detail.
6. Configuration is support infrastructure, not the product center.
7. Keep product and engineering complexity minimal.

## Why / Rationale

Context is the foundation, but the user value is better agentic work and
durable outcomes. If First Tree over-rotates toward context management, it
looks like a knowledge base. If it over-rotates toward agent management, it
looks like infrastructure. If it over-rotates toward chat, it loses the durable
memory loop. If it over-rotates toward automation, it loses human trust and
control.

The product needs a shared operating frame where humans and agents have visible
identity, state, permissions, participation, activity, and outputs. Work may
enter from Workspace, GitHub, schedules, or an Agent's external channel, but
Workspace keeps the work stream, execution, and memory behind it in one place,
so users can inspect deeply when needed and manage by exception when leverage
matters.

A simple product is a better experience, and agents now write most of the
code: every extra state, rule, or path is something both users and future
agents must understand. When a goal can be met by removing a concept instead
of adding a workaround, remove the concept. Removing logic is human-led design
work; agents implement what design review decided to remove.

## Implication for agents

Use these principles as a tie-breaker when product tradeoffs conflict:

- Prefer outcomes that become inspectable, reviewable, and reusable.
- Keep inspection, review, and control of work in Workspace, whatever source
  the work entered from, instead of scattering it across configuration
  surfaces.
- Prefer features that make agent state, blockers, decisions, and approvals
  visible.
- Prefer design that lets users drill from portfolio/inbox level to summary,
  execution timeline, artifacts, rationale, and context.
- Avoid turning support objects like computers, GitHub installations, resources,
  or agent configs into the product's main mental model.
- Prefer removing a concept over adding a rule that works around it.

## Anti-Examples

- Making the Context tab the daily work center treats support memory as the
  product center instead of the work.
- Auto-promoting agent observations into active tree truth violates Context
  Return.
- Showing only a summary approval button without evidence or rationale violates
  zoom levels.
- Sending users from onboarding into agent configuration instead of a first
  live work loop treats configuration as the product center.
- Treating a runtime session as the product's primary object hides the human,
  context, review, and outcome parts of the work stream.
- Treating GitHub events as isolated notifications loses the work stream and
  durable memory connection.

## Review

These are product principles, not implementation rules. If a principle appears
to block a necessary technical change, escalate the product tradeoff instead of
encoding a workaround that changes the user model implicitly.
