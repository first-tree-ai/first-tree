---
title: "Invitations"
description: "Existing-team invite-link lifecycle, join semantics, and membership access boundary."
soft_links:
  - /system/cloud/team/NODE.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/onboarding.md
  - /system/cloud/web-console.md
---

# Invitations

## Decision

Invitations are the membership-entry contract for an existing team. They do not
own authentication or first-run organization creation; those belong to
[onboarding.md](../onboarding.md) and the auth flow.

Any active member can read and share the team's invite link; this is a
member-level capability, not an admin privilege, because inviting more people
into a team is core to every member's job. Rotating the link — which revokes
the prior link and resets its timer — stays admin-only, since revocation is a
destructive lifecycle act. A recipient who redeems a valid invite joins that
organization as a member unless a future invite product explicitly adds
role-gated links.

## Rationale

Because invite reachability is a whole-team need, the invite entry must be
discoverable from a global, role-agnostic surface — not gated behind the Team
admin surface alone. Exact placement is an implementation concern owned by the
web console.

## Link Lifecycle

The product surfaces one current invite link per organization. Any member
reading the invite surface ensures there is an active link; rotation, which is
admin-only, revokes the prior non-revoked rows before issuing a fresh token.

Current v1 invite links expire after 7 days. Rotation mints a fresh link with a
fresh 7-day window.

Invite tokens are bearer links: possession of a valid token is enough to start
the join flow, but it does not grant admin authority. Tokens stop working when
they are revoked or expired; unknown, revoked, and expired tokens should not
leak distinguishable information to the recipient.

## Join Semantics

Invite redemption requires an authenticated user. Joining creates a new active
membership when the user has never belonged to the organization, or reactivates
a prior `left` membership for the same user and organization. Reactivation uses
the role carried by the current invitation, so a bearer invite cannot restore a
historical admin role. A membership removed by an administrator remains outside
this path and requires an administrator-authorized restore.

The join path also ensures the member has the human agent mirror required for
chat identity, delegation, and team-directory rendering. Successful redemptions
are recorded as audit facts, but invite history is not currently a first-class
admin UI surface.

## Boundaries

- GitHub OAuth, default-team creation, and first-run organization creation stay
  outside the invite-link contract.
- Team invitations only establish organization membership; they do not bind a
  Context Tree, create a runtime agent, or install GitHub integration.
- Invitee onboarding decisions belong to [onboarding.md](../onboarding.md);
  this node only records the durable access contract.
