---
title: Team And Agent Model
description: "Team as the human-plus-agent directory, Agent Detail as one agent's entity surface, Templates, and agent availability states."
soft_links:
  - /product/foundations/language-model.md
  - /product/foundations/product-principles.md
  - /product/surfaces/surface-model.md
  - /system/cloud/team/team-page.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/agents/resources.md
  - /system/cloud/runtime/NODE.md
---

# Team And Agent Model

## Statement

Team is the product surface where humans and agents become legible as members
of the same operating environment. Agent Detail is the entity detail surface for
understanding and configuring one agent.

In product language, an agent is a non-human teammate with identity,
instructions, capabilities, runtime binding, activity, and lifecycle. It should
not be reduced to a model, computer, client connection, repository list, or chat
avatar.

## Why / Rationale

First Tree's product promise depends on humans and agents sharing one
operational frame. Users need to know who is on the team, which agents exist,
who manages them, what each agent can use, where it can run, and whether it is
currently usable.

If agents are presented only as runtime slots, the product feels like
infrastructure. If they are presented only as chat avatars, users lose the
configuration, ownership, capability, and accountability model that makes
agentic work governable.

## Surface Boundaries

Use these surface questions when placing Team or Agent Detail behavior:

| Surface | Product question |
| --- | --- |
| Team | Who belongs to this operating environment? |
| Agent Detail | What is this agent, how is it configured, and can it currently work? |
| Settings | What shared setup, integrations, resources, and organization settings support the team? |
| Workspace | What live work is happening with these humans and agents? |

Team should remain the human-plus-agent directory and identity surface. Agent
Detail may start or link into work, but it should not become the daily chat
surface.

## Agent Detail Responsibilities

Agent Detail explains one non-human agent through these product areas:

The areas read in an identity-first order — identity and adopted responsibility
provenance in Profile, then how the agent runs, how it is instructed, what it
can use, and finally observation:

| Area | Product meaning |
| --- | --- |
| Profile | Identity, display, lifecycle, manageability, and a conditional summary of adopted Template responsibilities and provenance. |
| Runtime | Model and reasoning effort, computer binding, runtime provider, and environment — how the agent runs. |
| Instructions | Guidance that shapes how the agent behaves. |
| Tools & skills | Skills and MCP integrations the agent can use. |
| Repositories | Code repositories cloned into the agent's workspace, plus the read-only org context tree. |
| Usage | Activity and turn history for understanding how the agent has been used. |

Code repositories are a distinct area from skills and MCP: a single
capability label hides that an agent has repositories at all, so repositories
stand on their own surface next to the team's read-only knowledge (the context
tree), both being workspace content the agent reads. Repositories is shown only
to agent managers; Tools & skills stays visible read-only to non-managers.

Human members and human identity mirrors may appear in team and collaboration
surfaces, but they should not be treated as runtime targets or shown non-human
agent configuration surfaces.

## Configuration Save Model

Agent Detail applies configuration changes immediately as they are made —
model, reasoning effort, environment variables, identity, resources, and
instructions persist on change (or at each control's natural commit point, such
as a dialog submit), with no staged draft and no page-level Save action.

This is the one save model across the whole surface. The runtime coalesces
config changes — it applies the latest stored configuration once at the next
safe point before the agent acts, rather than once per edit — so incremental
immediate saves do not cause repeated restarts and need no batching behind a
draft. A second, staged save model would add a parallel mental model and a
silent-data-loss surface (unsaved edits lost on navigation) for no benefit.

## Agent Template Starting Model

Official Agent Templates are named, complete responsibility starters for
non-human agents. A Template packages a legible work scenario with its
Instructions, Skills, and MCP capabilities so a user can understand,
demonstrate, and adopt a useful agent configuration without assembling those
parts manually.

An agent may carry up to three Template responsibilities, while discovery and
creation remain single-Template-first. Multiple Templates are an unordered set
of responsibilities, not a priority or merge stack. Official curation keeps
their responsibilities distinct; the product does not ask users to resolve
overlap or conflict.

Using a Template is a one-time import into the selected Team. Its Instructions,
Skills, and MCP definitions become Team Resources with explicit bindings to
the agent. Those imported Resources are then the execution authority and follow
the Team's ordinary administration model: the Team may customize them, and
another agent in the same Team reuses the Team's current imported copy.
Template identity remains on the agent as responsibility and provenance, not
as a subscription that continuously replaces Team configuration.

The persistent Agent Detail header stays focused on the agent's identity and
status. Adopted Template responsibilities appear only when present, as a compact
provenance section inside Profile rather than as a dedicated navigation area.
This keeps the lightweight responsibility summary next to the agent it explains
without making it header-level identity or giving sparse metadata a permanent
top-level destination. The imported Instructions, Skills, and MCP resources
remain authoritative in their own Agent Detail areas.

Agent Detail does not expose an in-place Template adoption catalog. Template
adoption enters through agent creation flows; Profile explains and may remove
responsibilities that the agent already carries rather than acting as a second
Template discovery surface.

Removing a Template from an agent removes only the bindings created for that
Template. The Team Resources remain available for other agents and for Team
maintenance. Retiring or making the official Template unavailable prevents new
use but does not interrupt agents that already run from imported Team
Resources. Official changes do not automatically update existing Teams;
adopting a later official definition requires a separate explicit product
action.

Public Template presentation exposes only safe purpose, audience, value, and
capability summaries. A Template counts as successful only when it helps the
user reach a perceivable agent work loop.

## Agent Availability Presentation

Team and Agent Detail use one compact availability statement to answer whether
a non-human agent can receive work. The stable user-facing vocabulary is:

| Status | Meaning | Recovery or next action |
| --- | --- | --- |
| Suspended | The agent lifecycle prevents new routed work. | Reactivate a pinned agent. If it has no runtime route, choose a runtime instead; direct reactivation is not a valid recovery for an unpinned suspended agent. |
| Needs setup | The active agent has no computer assigned. | Choose a computer. |
| Offline | The active agent has a runtime route but that route has no current runtime heartbeat. | Inspect Runtime or the assigned computer before starting work. |
| Online | The active agent has a runtime route with a current runtime heartbeat. | Work may be started; this is a reachability fact, not a success or health claim. |

The precedence is `Suspended → Needs setup → Offline → Online`. Lifecycle wins
over connection facts, then absence of a runtime route wins over heartbeat.
Team and Agent Detail must project these statuses from the same Agent read model
and the same runtime-heartbeat authority. A secondary presence or computer
lookup may add a computer name or last-seen detail, but it must not independently
change the availability label and create cross-surface disagreement.

This availability statement is presentation, not a persisted health model.
Lifecycle, runtime reachability, live work state, and individual resource state
remain separate facts. Resource rows therefore describe whether that resource
is enabled or unavailable for the agent; they do not inherit the agent's
availability color or imply that the agent as a whole can work.

The status and its primary action form one contract. A surface must not show a
work-start action when lifecycle or route setup prevents new work, and it must
not direct a suspended unpinned agent to an unsupported Reactivate action.
Detailed runtime diagnosis belongs in Runtime or the computer surface rather
than in Team's compact directory row.

## Current Gap

First Tree has not yet defined a complete multi-agent division-of-labor model,
agent role taxonomy, resource marketplace, or handoff model. Agent Templates
provide named starting responsibilities, but they are not an organization
design system, responsibility matrix, or general role taxonomy. Do not infer
those future product decisions from the current Team roster, Template catalog,
or Agent Detail tabs.

Team is currently an identity directory, not an organization-design or
responsibility-matrix product. Agent Detail currently explains one agent; it
does not define a complete agent health model or team-wide capability
governance system.

## Boundary

Do not turn Team into Settings. Shared configuration such as computers, Context
Tree binding, GitHub installation, team resources, and onboarding controls
belongs in Settings or the system domain that owns the underlying capability.

Do not treat a computer or Client as the agent. A computer is where an agent can
run; the agent is the managed teammate identity.

Do not use the system term `resources` as the user-facing Agent Detail tab
model. Resources remain the Cloud-managed input model; Instructions, Tools &
skills, and Repositories are the product-facing split.

## Implication for agents

When changing Team or Agent Detail, preserve the distinction between identity,
configuration, execution, and live work. If a feature changes shared setup,
bias toward Settings. If it changes one agent's identity or effective
configuration, bias toward Agent Detail. If it changes live human-agent work,
bias toward Workspace.
