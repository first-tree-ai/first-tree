---
title: Product Language Model
description: "High-risk First Tree product terms and their mapping to system terms, so agents do not silently mix layers."
soft_links:
  - /product/foundations/product-principles.md
  - /product/work-model/work-stream-model.md
  - /product/surfaces/surface-model.md
  - /system/context-management/context-tree-model.md
  - /system/cloud/agents/resources.md
  - /system/cloud/runtime/NODE.md
---

# Product Language Model

## Statement

First Tree names product concepts by user mental model first. System terms may
differ, but product docs, UI labels, onboarding, and agent-facing context make
the mapping explicit instead of silently mixing terms.

The product unit of agent work is the **work stream**; the Web UI labels it a
**chat**. Product docs use either term for the same object and say "chat" when
they mean the visible UI element. This language does not by itself rename code,
APIs, tables, or routes.

This node is not a copy style guide or full glossary. It captures the
high-risk terms whose ambiguity can cause agents to place features in the wrong
surface, write misleading context, or confuse a support object with the
product's main work loop.

## Vocabulary

| Product term | Use when | Do not use for | System-adjacent term |
| --- | --- | --- | --- |
| Work stream | The product unit of agent work: participants, messages, context, execution state, decisions, artifacts, and outcomes together. | A detached project-management ticket or a runtime-only session. | chat, conversation |
| Chat | The UI label for a work stream in Workspace and on mobile, and the message container in code and APIs. | One runtime session, or only the message list without its participants, state, and outcomes. | chat, chat rows, messages |
| External channel conversation | A conversation in an external channel (for example a Feishu chat with an Agent's bound Bot) that First Tree projects into a chat. | A separate product unit; it is a source of a chat, not a different kind of work. | message source, channel binding |
| Session | Runtime execution state for an agent inside a chat. | The durable product unit of work. | agent chat session, runtime session |
| Workspace | The authenticated Web operating surface for live human-agent work. | A local filesystem root or source repository checkout. | workspace root, source root, cwd |
| Workspace root | The local directory where an agent starts and First Tree runtime artifacts are installed. | The Web Workspace surface. | cwd, source workspace |
| Context | Shared memory or background the user expects work to rely on. | The Git repository itself or a generic document store. | Context Tree, context snapshot |
| Context Tree | The Git repository that stores durable decisions, constraints, ownership, and relationships. | The Web Context tab or all context in general. | tree repo, tree binding |
| Context tab | The read-only Cloud surface that shows Context Tree freshness, usage, and governance signals. | Editing, authoring, or committing Context Tree nodes. | context-tree snapshot |
| Member | A human or agent identity that belongs to the team operating environment. | A local runtime process or computer. | user, agent record |
| Agent | A non-human teammate that can be managed, configured, and bound to a runtime. | A local computer, client connection, or human teammate unless explicitly qualified. | agent record |
| Computer | The user-visible local machine connected to First Tree. | The agent identity or the server connection object in user-facing copy. | client |
| Client | The system connection object used by the daemon/runtime. | The user-facing machine label unless the context is technical. | computer |
| Resources | The Cloud-managed reusable inputs model shared across teams and agents. | The Agent Detail tab label for what an agent can use. | repo, prompt, skill, MCP resources |
| Tools & skills | The user-visible set of skills and MCP integrations an agent can use. | Code repositories, or prompt/instruction text. | skill, MCP resources |
| Repositories | The user-visible set of code repositories in an agent's workspace, shown with the read-only org context tree. | Skills, MCP, or prompt text. | repo resources, context tree binding |
| Instructions | The user-visible guidance that shapes how an agent behaves. | Tools, repositories, or MCP integrations. | prompt resources, prompt append |
| Runtime | The provider, computer binding, model, environment, and execution setup for an agent. | The product's primary work object. | client, provider, session |

## Implication for agents

Use product terms when writing user-facing product context, IA, onboarding, or
broad product documentation. Use system-adjacent terms when the fact is
explicitly about implementation, CLI commands, APIs, persistence, or runtime
mechanics. When both layers appear in the same node, name both layers and
explain the mapping.

Do not rename code, database tables, API routes, or established system nodes
solely to match this product language. The point is to prevent product drift,
not to force implementation churn.

Prefer the current user-visible label when describing a live surface. For
example, Agent Detail exposes **Instructions**, **Tools & skills**, and
**Repositories** even though the underlying system model still includes prompt
and resource objects.

## Review

If a new term starts carrying product meaning across Web, CLI, runtime, or
Context Tree surfaces, add it here only when ambiguity has already caused drift
or is likely to cause incorrect agent decisions. Avoid expanding this node into
a general encyclopedia.
