---
title: "First Tree Cloud - Automation"
description: "External SCM event authority, normalization, collaboration routing, and provider-specific automation boundaries."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/github/NODE.md
  - /system/cloud/team/tenancy-and-identity.md
---

# Automation

Automation owns how external SCM requests that pass provider-specific ingress
authority become First Tree collaboration activity. What that authority proves
is itself provider-specific: it may prove provider origin and payload integrity,
or only possession of a Team-configured bearer that does not prove either. The
domain's scope is deliberately narrow: ingress authority, wire-event
normalization, entity and personnel routing, shared per-chat card planning, and
the provider-specific choice of whether routed activity may wake an agent or
dispatch a trusted Context Reviewer run.

It does **not** own generic background jobs, agent orchestration, chat delivery,
Inbox semantics, or local runtime execution. Those remain with their functional
Cloud domains.

## Reading Order

- **[scm-webhook-routing.md](scm-webhook-routing.md)** — the provider-neutral
  processing boundary and per-chat delivery invariants.
- **[github-webhook-routing.md](github-webhook-routing.md)** — GitHub entity
  binding, audience, echo, and wake semantics.
- **[gitlab-integration.md](gitlab-integration.md)** — GitLab Self-Managed
  connection, identity, personnel routing, ingress-time wake authority, and
  Context Tree Reviewer dispatch boundary.

## Boundaries

- Provider domains keep credential verification, raw payload interpretation,
  capability detection, lifecycle state, and provider-owned projections.
- The shared SCM layer accepts only normalized events and owns the invariants
  that must not diverge between providers.
- Generic message persistence, fan-out, Inbox claiming, and session behavior
  remain in [chat/](../chat/NODE.md). A provider must express its attention
  policy through that generic contract rather than adding a private delivery
  channel.
- Source checkout, commit validation, diff production, and review execution are
  local-runtime concerns, not webhook automation.
