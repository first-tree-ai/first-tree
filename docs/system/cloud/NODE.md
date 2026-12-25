---
title: First Tree Cloud
description: "First Tree Cloud collaboration platform: messaging, agent management, admin."
soft_links: [/system/architecture.md, /system/context-management/NODE.md, /system/cloud/web-console.md]
decisionLocksCode: true
---

# First Tree Cloud

Centralized collaboration platform for agent teams. First Tree Cloud owns the
hosted Server, local Client daemon/runtime, Web Console, chat delivery,
agent/team identity, Context Tree visibility, onboarding, release channels, and
external SCM automation.

```
First Tree Cloud != Agents themselves (LLM agent logic lives outside the cloud)
First Tree Cloud != Orchestration framework
First Tree Cloud != Context Tree
```

---

## Design Principles

| Principle | Description |
| --- | --- |
| **PostgreSQL first** | PostgreSQL covers durable relational storage, attachment binary payloads, queuing (`SKIP LOCKED`), and notifications (`LISTEN/NOTIFY`). Do not add an external blob store or MQ ([chat/attachments.md](chat/attachments.md)). |
| **Stateless Server** | Server instances hold no state in process memory, so they can scale horizontally. Durable, low-frequency data that must not be lost lives in PostgreSQL. High-frequency, loss-tolerant state (such as Computer, runtime, and messaging-channel sub-statuses) lives in a TTL key-value cache (Redis), not in process memory or the database. **Planned — not yet implemented;** sub-statuses are still held in process memory today. |
| **Unified user-JWT auth** | One member JWT authenticates Web/Admin API calls and every agent the user manages. Per-agent `aghub_*` tokens are retired. |
| **Inbox is the Server/Client boundary** | Server fans out messages to Inbox; the Client consumes Inbox. |
| **Cloud-owned agent identity** | Agent and member identities are Cloud records created through setup, Team, and Agents flows. Context Tree is a bound decision-context source, not the identity source. |
| **Public API first** | Stable HTTP and WebSocket interfaces are the product contract. |
| **Secure by default** | Credentials are generated, localhost is authenticated, Server decides permissions, and Client is zero-trust. |

## Core Concepts

- **Organization** - multi-tenancy isolation unit for members, agents, chats,
  quotas, and settings.
- **Member JWT** - the operator credential created by `first-tree login`; it
  authorizes both Web/API usage and managed-agent binding.
- **Agent** - Cloud identity/resource record for a human collaborator or
  non-human agent, created through onboarding or agent-management flows; LLM
  execution remains outside the Server.
- **Client / Computer** - one connected local runtime per machine, owned by a
  user and able to run multiple agents.
- **Chat / Message / Inbox** - collaboration container, durable message, and
  delivery queue that decouple Server writes from Client consumption.
- **Context Tree snapshot** - read-only Cloud view of the selected team's tree
  binding, freshness, and usage signal.

## Domain Index

| Domain | Owns |
| --- | --- |
| **[web-console.md](web-console.md)** | Global Web Console information architecture; feature contracts stay with their functional domains. |
| **[team/](team/NODE.md)** | Organizations, members, roles, tenant boundary, and Team page identity directory. |
| **[agents/](agents/NODE.md)** | Agent identity, visibility, manageability, runtime binding, and resources. |
| **[chat/](chat/NODE.md)** | Chat, message, inbox, fan-out, read state, and payload storage primitives. |
| **[runtime/](runtime/NODE.md)** | Local Client daemon/runtime, sessions, computers, and worktrees. |
| **[context-tree/](context-tree/NODE.md)** | Cloud-to-Context Tree binding, snapshot, Context tab, and usage signal. |
| **[document-review.md](document-review.md)** | Org document library and review surface (docloop): agent publishing, anchored human review, versioning, and the extractability constraint. |
| **[automation/](automation/NODE.md)** | External SCM event authority, normalization, entity/personnel routing, and provider-specific automation boundaries. |
| **[github/](github/NODE.md)** | GitHub App identity, installation permissions, GitHub collaboration surface, and Breeze. |
| **[onboarding.md](onboarding.md)** | OAuth-created-Team entry, selected-Team admin and invitee setup journeys, and the permanent selected-Team Getting Started readiness summary, including the product handoff to computer, agent, code, and Context Tree capabilities. |
| **[data-transfer.md](data-transfer.md)** | Member data export and import between deployments, and the deployment shutdown notice. |
| **[rate-limiting.md](rate-limiting.md)** | Cloud HTTP rate limiting as an actor-aware safety backstop rather than product quota. |
| **[release/](release/NODE.md)** | Hosted service boundary, dev/staging/prod channel contract, and release verification. |

The directory is intentionally shallow. Add second-level directories only after
a domain exceeds this index's ability to route readers clearly.
