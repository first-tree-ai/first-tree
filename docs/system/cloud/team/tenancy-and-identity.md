---
title: "Team Tenancy and Identity"
description: "Team product boundary, organization tenant model, membership, roles, and identity constraints."
soft_links:
  - /system/cloud/team/NODE.md
  - /product/foundations/account-authentication.md
  - /system/cloud/agents/identity.md
  - /system/cloud/agents/runtime-binding.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/runtime/landing-campaign-trial-runtime.md
  - /system/cloud/automation/gitlab-integration.md
---

# Team Tenancy and Identity

## Decision

Team is the product-facing collaboration and governance boundary in First Tree
Cloud. In code and storage, the same boundary is implemented as an
organization.

Use **Team** when describing what users see and administer. Use
**organization** or **org** when describing backend routes, database state, or
code-level tenancy.

## Core Model

- **Team** - the group of humans and agents sharing Cloud resources,
  governance, chats, settings, and Context Tree visibility.
- **Member** - a user's current relationship to one Team. Membership carries
  role and lifecycle state for that Team only.
- **Role** - Team-level governance authority. Admin/member is checked from the
  current membership, not from Web state.
- **Human identity mirror** - each member has a human Cloud agent so people and
  non-human agents can participate in the same collaboration surfaces.
- **Managed agent** - a non-human agent is managed through a member. That
  manager relationship is the ownership bridge between Team governance and
  agent administration.

The human identity mirror is not a runtime target. It exists for identity,
mentions, delegation, chat participation, and audit continuity.

Authentication establishes or reuses the global user before Team selection. A
user may hold independent memberships in multiple Teams, and an authentication
provider does not own or choose among those existing memberships. Provider
claims are not authority to synchronize Teams, members, or Team roles; those
changes remain on the existing Team creation, invitation, role, leave, and
removal paths.

A solo OAuth completion with no active membership immediately establishes the
personal Team, the caller's Admin membership, and the human identity mirror.
It does not create a non-human Agent; Agent creation then uses the ordinary
organization-scoped Agent boundary in that existing Team. Known Template-use
and landing-campaign destinations are preserved through OAuth. A
landing-campaign service member and trial Agent are created
inside the resulting Team only on explicit trial start, not on a route visit;
[Landing Campaign Trial Runtime](../runtime/landing-campaign-trial-runtime.md)
owns that provisioning boundary. An abandoned Agent-starting flow may therefore
leave an empty personal Team; preserving a Team-backed solo OAuth entry is
preferred to creating an authenticated Team-less entry mode.

Self-service Team creation by a user with an active membership creates an
additional Team. Invitation redemption always acts on its existing Team and
does not add a duplicate personal Team. A user who already has an active
membership also acts in an existing Team. Ordinary Agent creation remains an
organization-scoped action.

This is a solo OAuth entry invariant, not an unconditional authenticated-account
lifecycle invariant. Final-membership loss, Team deletion or reactivation, and
unexpected zero-membership states can leave a user without an active
membership; refresh then fails closed, and ordinary self-service Team creation
does not become a hidden first-Team or repair authority. A later eligible solo
OAuth entry may establish a personal Team, while an invitation-only deployment
requires invitation authority. Normal Team-scoped navigation never treats
account identity alone as membership.

A deployment may require OIDC for account sign-in while retaining separately
configured GitHub and GitLab integrations as platform capabilities. OIDC
identities resolve by their exact issuer and subject rather than email
similarity. Sign-in with an existing issuer and subject reuses that identity's
current global user; attempting to attach it to another global user fails
without merging accounts or transferring memberships. Capability callbacks
remain anchored to the authenticated user and do not replace the OIDC session
or gain authority over Team selection, membership, or roles.

## Team Naming

A Team carries a user-facing display name and an internal slug. The display
name is the only naming input the product surface asks a user for, and it is
deliberately not unique: two Teams may share one, whether or not the same
person owns both.

The slug is unique across the whole deployment rather than scoped to a tenant.
The Server allocates it from a seed of its own choosing and disambiguates
collisions silently: additional-Team self-service creation seeds the slug from
the display name, while a personal Team minted by solo OAuth seeds it from that
account's username. On neither surface does the user pick the slug,
and the self-service rename affordance moves only the display name. A
client-chosen slug here would convert a deployment-global constraint into a
user-visible naming conflict over an identifier the user never chose, letting
one tenant's team name
block every other tenant's with no user action able to release it.

A Team's slug is fixed once the organization exists. There is no update path
for it on any surface, because an update path is how one tenant would claim or
probe another tenant's slug across the deployment-global namespace, and Team
admin is a product role held by every member who owns a Team rather than an
operator privilege.

Provisioning callers are the deliberate exception, and only at creation: they
name an organization explicitly, and a slug already in use is reported to them
as a conflict, because a caller that chose an exact slug needs to learn the
name was taken rather than silently receive a different one.

## Code Mapping

The code-level mapping is intentionally thin:

- `organizations` is the tenant row behind a Team.
- `users` is the global account record.
- `members` connects a user to one organization and carries role, status, and
  the member's human agent id.
- `agents` stores both human mirrors and non-human agents; non-human agents are
  managed by a member.

Agent names, lifecycle, visibility, and runtime binding remain owned by the
[agents](../agents/NODE.md) domain.

## Access Constraints

- Team-scoped authority requires both an active global account and a current
  active membership. Authentication, a previously issued token, a cached Team
  selection, or an open realtime transport cannot substitute for either fact.
- Token refresh, authoritative account reads, Team writes, and realtime
  admission and delivery fail closed when account or membership authority is
  absent. Web Team state and caches must be rebuilt when that authority is
  lost rather than continuing from a stale snapshot.
- Org-scoped HTTP routes take the organization from the URL path, then require
  an active membership for the authenticated user in that organization.
- Admin authority is the current membership role. It is not inferred from a
  cached token claim or from the selected organization in the Web client.
- Agent visibility and manageability are separate from membership. A member can
  belong to the team without being able to discover every private agent.
- Runtime binds must re-check the current user/member/agent relationship before
  turning an agent identity into an active local slot.

The practical invariant is: the URL declares the target organization, the
database declares the caller's current role, and the agent manager link declares
who can manage a non-human agent.

## Member Lifecycle

Joining a team creates or reactivates a membership and ensures the user has a
human agent mirror for that organization. Leaving is a membership transition,
not a deletion of the global user.

The member lifecycle owns the human identity mirror. An active membership must
point at an active human mirror with a resolvable name. Leaving or admin removal
preserves that mirror as a suspended identity with its name intact so historical
mentions, chat membership, authorship, and audit trails remain resolvable.
Restoring membership reactivates the same member and mirror instead of creating
a replacement identity.

Admin member routes protect org governance actions such as role changes and
member removal. Self-service leave uses a soft `left` state so historical
relationships can remain resolvable and future invite redemption can reactivate
the same membership. Reactivation after self-service leave applies the role
authorized by the current invitation rather than restoring a historical role.
An admin-removed membership is a separate state and can be restored only by an
admin-authorized action, never by ordinary invite redemption.

Leaving and admin removal handle the member's **managed non-human agents**
identically: those agents are reassigned to another active admin in the same
organization and returned to the unpinned state. Reassignment is required
because manageability depends on an active manager — an agent whose only
manager has departed would otherwise be unreachable — and unpinning keeps a
departing member's computer from being held by agents they no longer own, which
would otherwise block the member from retiring that computer. When the member
manages non-human agents and no other active admin exists to inherit them, the
departure is refused with an actionable error (add another admin, or remove the
agents first) rather than stranding the agents or destroying them; agent records
are never auto-deleted by a departure. Agents the same user still manages
through other active memberships are untouched, and the human mirror is never
reassigned — it follows the suspension rule above.

Display-name edits must keep the global user label and the member's human agent
label aligned. Role changes stay on the admin member route; self-service profile
edits cannot promote the caller.

## External Integration Identities

An external SCM username is a provider-specific, organization-local routing
identity, not an account login or permission grant. For GitLab, only a current
Team admin may bind a membership to an exact normalized username. Within the
current connection, one membership has at most one current username and one
normalized username belongs to at most one current binding; suspension retains
that reservation until reconfirmation or removal.

Provider identity lifecycle follows Team authority. Member leave or admin
removal suspends the current active binding in the same lifecycle transition.
Restoring the membership does not restore it automatically; an admin must
explicitly reconfirm the binding. Removing a binding deletes it. Connection
replacement or deletion deletes current links instead of transferring them to
the replacement connection.

The link resolves a provider actor or personnel target to the member's current
human mirror and eligible delegate. It does not prove provider project access,
grant chat membership, or make the human mirror a runtime target. Identity-owned
routing stops when the link is suspended or removed, while historical messages,
chat membership, and independently declared follows remain intact. Work already
accepted into the Inbox retains the generic at-least-once delivery boundary.

## Team Deletion

Admin team deletion is a tenant-level shutdown, not a physical data erasure.
The action may proceed while the team still has active members or agents, but
the product surface must disclose that deletion removes active member access,
archives agents, and retains historical collaboration data.

Retaining historical chats, messages, settings, and resource relationships keeps
audit and cross-table references intact. Hard erasure, retention expiry, or
privacy-driven data deletion is a separate data-lifecycle concern and should not
be folded into ordinary admin team deletion.

External integrations are detached from a deleted Team so upstream events do not
continue to target an inactive tenant. The integration record may remain for
recovery or re-binding, but deleted Teams are no longer active delivery targets.

## Boundaries

- Chat participation and watcher state belong to [chat](../chat/NODE.md).
- Agent identity, visibility, lifecycle, and resources belong to
  [agents](../agents/NODE.md).
- Local Client ownership, runtime provider selection, and bind/session behavior
  belong to [runtime](../runtime/NODE.md).
- First-run team creation belongs to [onboarding.md](../onboarding.md).
