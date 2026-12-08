---
title: First Tree Cloud - Agents
description: "Agent identity, visibility, runtime binding, and resources."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/team/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/onboarding.md
---

# Agents

Agents owns Cloud identity for human and non-human collaborators, the rules
that decide where those identities are visible, how a runtime is allowed to bind
to a non-human agent, and how reusable team resources become effective agent
configuration.

- **[identity.md](identity.md)** - Cloud agent records, type, names, lifecycle,
  ownership, and manageability.
- **[visibility-and-membership.md](visibility-and-membership.md)** -
  discoverability versus chat membership, including private-agent consent.
- **[runtime-binding.md](runtime-binding.md)** - user-JWT bind authority,
  bind-scoped proof boundary, local agent mirrors, auto-pin, and
  ownership-transfer boundaries; runtime delivery is owned by
  [runtime-session proof](../runtime/runtime-session-proof.md).
- **[resources.md](resources.md)** - team resources, agent overrides, effective
  resource rules, and the boundary with runtime materialization.
- **[agent-behavior-steering.md](agent-behavior-steering.md)** - the five
  runtime steering channels (briefing, provider/session chat-context prompt,
  trusted per-message contracts, agent runtime hooks, and skill payloads) and
  the trust, lifecycle, and placement constraints governing each.
