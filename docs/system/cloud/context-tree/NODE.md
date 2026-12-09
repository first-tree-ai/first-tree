---
title: First Tree Cloud - Context Tree
description: "Provider-aware Cloud binding, snapshot, Context tab, and usage signal."
soft_links: [/system/cloud/NODE.md, /system/cloud/team/NODE.md, /system/cloud/runtime/NODE.md, /system/cloud/onboarding.md]
---

# Context Tree

Context Tree owns the Cloud relationship to a team's Context Tree: the dedicated
Settings configuration surface, binding and setup handoff, the compatibility
Cloud initializer contract, provider-specific read-only snapshots, freshness,
and usage telemetry. GitHub and GitLab share the binding model while retaining
distinct snapshot credentials and review-automation authority.

It does not own Cloud agent or member identity. Those records are created and
managed through Cloud setup, Team, and Agents flows; this domain only exposes
the bound tree as decision context.

- **[context-tab.md](context-tab.md)** - Web Console Context tab read model,
  provider-specific content availability, freshness view, governance boundary,
  and usage signal.
- **[binding.md](binding.md)** - organization-level Context Tree
  repo/branch/provider binding, automatic review and coding-agent Settings
  ownership, agent-driven setup, compatibility initializer policy, and
  onboarding/CLI callback boundary.
