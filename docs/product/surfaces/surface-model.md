---
title: Surface Model
description: "Responsibilities of Workspace, Context, Team, Settings, and Agent Detail, and how external channels relate to them."
soft_links:
  - /product/work-model/attention-and-review.md
  - /system/cli/NODE.md
  - /system/cloud/web-console.md
  - /system/cloud/onboarding.md
  - /system/cloud/context-tree/NODE.md
  - /system/cloud/team/NODE.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/context-management/external-byo-context.md
---

# Surface Model

## Statement

First Tree's authenticated product is organized into four top-level surfaces:

```text
Workspace / Context / Team / Settings
```

Workspace is where human-agent work happens and is inspected. Context, Team,
and Settings support that work.

External channels are entry and return paths, not separate surfaces. An Agent
bound to an external channel such as a Feishu Bot receives work there and
replies there; Workspace shows that conversation as a read-only chat so
inspection stays in one place without creating a second competing writable
surface.

Connected External BYO Context is a deliberate execution-surface exception:
a member may keep Claude Code or Codex as the daily coding surface while First
Tree supplies Team Context and Tree governance. That provider conversation is
not a First Tree chat or Agent session; First Tree Web owns the Team-scoped
setup handoff, readiness, Context inspection, and governance rather than
mirroring the external transcript or execution state.

This node primarily defines authenticated Cloud/Web surfaces. CLI and local
runtime product touchpoints are also part of the product experience, but their
durable product model lives with the CLI rather than in this Web surface
taxonomy.

Agent Detail is an entity detail surface entered from Team, Workspace,
notifications, or search. Review and attention handling are not top-level
surfaces. Need you is the cross-chat entry that opens the real chat takeover
under a transient request-queue session; broader attention remains part of the
selected chat's operating model.

## Why / Rationale

First Tree's surfaces answer distinct user questions:

| User question | Product surface |
| --- | --- |
| What agentic work is happening now? | Workspace |
| What shared memory grounds this work? | Context |
| Who are the human and agent members? | Team |
| How is a specific agent defined and configured? | Agent Detail |
| What explicit agent questions need my decision? | Need you entry and chat takeover within Workspace |
| What needs correction, recovery, or deeper inspection? | Attention layer within the selected work model |
| How are computers, code, GitHub, resources, and setup connected? | Settings |

This keeps live work separate from support infrastructure. Administrators
configure so work can happen; members work in Workspace (or in an Agent's
external channel) and open deeper inspection, review, or control when they
need it.

## Surface Responsibilities

Workspace is the operating and inspection surface. It shows human-agent work,
exposes execution state and attention signals, and keeps messages,
participants, files, docs, context, and outcomes connected. A chat mirrored
from an external channel is read-only in Workspace and its replies return to
the originating conversation.

Context is the inspect and governance surface for shared memory. It helps users
understand whether the team's Context Tree is live and fresh, what agents rely
on, and where durable meaning should be maintained; it is not an authoring or
editing surface.

Team is the identity and membership surface. It should make humans and agents
legible as members of the same operating environment.

Settings is the connection and configuration surface. It owns computers,
organization setup, source repositories, GitHub installation, resources, and
onboarding controls, but it should not become the product's daily center.

Agent Detail explains one agent as an entity: Profile for identity, lifecycle,
and a conditional adopted Template responsibility summary; Runtime for
model/provider/computer/environment configuration; Instructions for prompt
resources and custom guidance; Tools & skills for skills and MCP integrations;
Repositories for code repositories and the read-only org context tree; and
Usage for activity and turn history. It should remain an entity detail, not a
top-level area.

## Implication for agents

When placing a feature, route it by responsibility rather than by implementation
object. If a feature runs, inspects, reviews, or controls work, bias toward
Workspace. If it connects infrastructure, bias toward Settings. If it explains team memory, bias
toward Context. If it explains identity or membership, bias toward Team.

Do not use Settings or Agent Detail as escape hatches for unresolved product
thinking. If a control changes the interpretation or state of the selected
chat, it likely belongs in Workspace or its right-side inspection/control
surface.
