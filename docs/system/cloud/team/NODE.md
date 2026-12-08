---
title: First Tree Cloud - Team
description: "Organizations, members, roles, tenant boundary, invitations, and Team page identity directory."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/chat/NODE.md
---

# Team

Team owns the Cloud organization and membership boundary: which humans belong
to a team, which role each membership carries, how human identities are mirrored
into Cloud agents, how existing teams invite new members, how the Web Console
presents the team directory, and where the active team's display identity is
edited.

Team does not own agent runtime execution, chat membership, Context Tree
binding, runtime resources, or GitHub integration. Those decisions live in the
adjacent domains linked from this index.

- **[tenancy-and-identity.md](tenancy-and-identity.md)** - org/user/member
  identity model, tenant boundary, role checks, and member lifecycle
  constraints.
- **[team-page.md](team-page.md)** - `/team` as the human-plus-agent directory
  and the header TeamSwitcher as the team display-name edit surface.
- **[invitations.md](invitations.md)** - existing-team invite-link lifecycle,
  join semantics, and access boundary.
