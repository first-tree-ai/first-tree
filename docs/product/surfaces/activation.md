---
title: Activation Model
description: "First Tree activation is the user's first perceivable agentic work loop, not setup completion."
soft_links:
  - /product/foundations/work-loop.md
  - /product/work-model/delegate-model.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/agents/NODE.md
---

# Activation Model

## Statement

First Tree activation is not complete when setup steps are checked off. The
activation target is the user's first perceivable agentic work loop.

The minimum activation proxy is:

```text
connected computer + runtime-ready agent + first chat started
```

The stronger success signal is:

```text
first chat produces an outcome or next decision the user can understand
```

## Why / Rationale

First Tree requires some setup before work can happen: a user signs in,
reaches a runtime-ready agent, and starts work. For a team creator the setup
path is create the Team, connect a Computer, create the Agent, then start the
first chat; the first chat is the payoff of setup, not another configuration
chore. Code repositories, Context Trees, GitHub installation, local forge CLIs,
external channels, and team provider connections are optional capabilities
rather than activation prerequisites. If the product optimizes only for setup
completion, it teaches users that First Tree is infrastructure.

The product value appears only when the user sees the loop: the agent starts
from the user's goal and the available context and memory, executes visibly,
exposes state or questions, and produces an outcome or next decision the user
can understand.

Activation should therefore bridge from account creation to work, not from
account creation to configuration completeness.

## Boundary

Do not use setup checklist completion as the only activation definition. It is
an operational readiness proxy, not product success.

Activation does not require owning a personal runtime. A member who joins an
existing Team can reach the first work loop through a teammate's
organization-visible agent, so "has this member seen the loop" and "has this
member finished their own setup" are distinct facts. The setup checklist stays
resumable after value has been delivered, and neither fact may be inferred
from the other.

Do not make onboarding teach every product surface. Onboarding creates enough
runtime and agent readiness for the first useful work loop; deeper Team,
Settings, Context, and Agent Detail education happens after the user has seen
work happen.

The first work loop may begin without a readable repository, a Context Tree,
or a local forge CLI. Missing capabilities narrow only the work that depends on
them; they do not make the agent or the work loop unavailable.

A member's first agent becomes their delegate automatically when they have no
delegate yet; see the [delegate model](../work-model/delegate-model.md).

## Implication for agents

When designing onboarding, first-run copy, setup recovery, or success
measures, route users toward a live first chat as soon as the minimum viable
operating state exists. Prefer recovery that helps a user continue the first
loop over recovery that merely explains configuration objects.

If a setup step is optional for the first loop, make that explicit and let the
user continue. If a step blocks the first loop, explain the blocked state in
work terms: what work cannot happen yet, what is missing, and what action fixes
it.

Keep the first loop within the capabilities that are available. Request a
project, Context Tree, forge tool, external channel, or team connection only
when the user's current outcome depends on it; the missing capability alone is
not a reason to guide the user into binding, creation, connection, or
installation.
