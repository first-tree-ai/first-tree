---
title: "Team Page"
description: "Web Console /team as the human-plus-agent directory and TeamSwitcher as team identity surface."
soft_links:
  - /system/cloud/web-console.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/team/invitations.md
  - /system/cloud/agents/visibility-and-membership.md
---

# Team Page

This node covers the Web Console `/team` route and the header-left TeamSwitcher
surface for the active team's display identity. The underlying Team identity
and tenancy model lives in [tenancy-and-identity.md](tenancy-and-identity.md).

## Decision

The Web Console `/team` route is the Team directory surface. It projects the
Team's humans and non-human agents into one place so members can answer who is
available in the team and who may administer each identity.

Team display-name editing is not a `/team` sub-page and does not live in
Settings. The current admin-facing rename surface lives in the header-left
TeamSwitcher, colocated with the active-team marker and team switching. Retired
`/team/*` sub-routes and the old `/settings/team` settings page are not current
routes; callers use `/team` and the TeamSwitcher directly.

## Rationale

The Team display name identifies the active tenant across the whole Web
Console, so its edit affordance belongs with the persistent team-selection
control rather than a standalone low-frequency Settings page. Keeping the edit
near the active-team marker also makes rename feedback immediate in the same
surface users already trust for team identity.

## Surface Contract

`/team` is a projection over Team identity. The header TeamSwitcher is the
shell affordance for selecting the active team and renaming its display
identity. Neither surface defines the Team tenant model, agent runtime behavior,
or chat participation rules.

The page keeps humans and non-human agents visible as peers while preserving
their different management rules:

- human teammates come from Team membership;
- agent teammates come from non-human Cloud agents;
- the member's human agent mirror supports identity and delegation, but does
  not render as an agent teammate.

## Read Model

The page introduces no new entity. It combines existing Team records with
runtime-adjacent scan signals:

- members joined to users for human teammates;
- agents filtered to non-human rows for agent teammates;
- clients, runtime presence, and usage as scan signals for agent rows.

## Access Constraints

- Regular members see organization-visible agents and private agents they
  manage. Admins may use the all-agents governance view to see private agents
  managed by other members.
- Agent row management is available to admins and to the agent's manager where
  the agent domain allows it.
- Member role changes and member removal are admin actions. A user may edit
  their own display name through the self-profile path without gaining any role
  authority.
- Delegate selection is a self-service human identity choice; it does not
  transfer agent ownership or runtime authority.

## Boundaries

Agent profile, lifecycle, runtime binding, prompt, and resources belong to the
[agents](../agents/NODE.md) and [runtime](../runtime/NODE.md) domains. Computers,
Context Tree binding, runtime resources, and GitHub settings live under their
own Settings pages, not under Team. Team display-name editing lives in the
TeamSwitcher rather than Settings.
