---
title: "Target Account Authentication and Platform Connections"
description: "Product intent for Google, GitHub, and deployment-required OIDC account authentication plus explicit platform capability connections."
soft_links:
  - /product/NODE.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/automation/gitlab-integration.md
  - /system/cloud/github/github-app.md
  - /system/cloud/web-console.md
---

# Target Account Authentication and Platform Connections

## Decision

First Tree's target account authentication supports Google, including Gmail
accounts, and GitHub as independent providers. A user can sign in with either
provider, use core Cloud collaboration, and join or create additional Teams.
For a solo OAuth entry with no active membership, authentication establishes or
reuses the global user and immediately ensures a personal Team, Admin
membership, and human identity mirror. Returning users keep their existing
memberships, while invite redemption joins the existing Team named by the
invitation instead of creating a duplicate personal Team. Google sign-in does
not require GitHub authorization or GitHub App installation.

An enterprise private deployment may require a deployment-wide OIDC provider
for account sign-in. Requiring OIDC changes which credential authenticates the
global user; it does not make the deployment or the user single-Team. After
authentication, users keep the same product ability to create, join, switch,
and leave multiple Teams.

GitHub OAuth serves both GitHub account authentication and optional user
connection for GitHub-specific actions. GitHub App installation is a separate,
team-scoped capability grant for actions that need installation-backed
organization, repository, webhook, or Context Tree access. Personal Settings is
the target account-scoped surface for showing and managing Google/Gmail and
GitHub connections; team installation binding remains owned by the team GitHub
Settings surface.

## Rationale

GitHub installation access is a capability boundary, not a prerequisite for an
account or an organization. Separating account authentication from GitHub App
grants lets a user reach core collaboration without granting repository,
webhook, or installation permissions that are not needed yet.

Authentication and Team governance remain separate authority boundaries beyond
the narrow solo OAuth bootstrap. OIDC can establish which global user is
present, but allowing identity-provider claims to control existing Team
membership or roles would collapse First Tree's multi-Team model into
deployment identity configuration. Keeping those boundaries separate lets a
private deployment require centralized sign-in without coupling repository
capabilities to the authentication provider.

## Constraints

- GitHub OAuth is used for GitHub account authentication or when a user action
  needs a GitHub identity or user-scoped GitHub API access. GitHub App
  installation is requested only when a user action needs installation-backed
  capabilities; Google sign-in, organization creation, and ordinary Cloud
  navigation must not trigger an App installation.
- Successful solo OAuth with no active membership must establish the personal
  Team, Admin membership, and human identity mirror before the destination
  continues. Invitation and known landing-campaign destinations remain exact:
  an invite joins its named Team without a duplicate personal Team, while a
  campaign continues inside the OAuth-created or already-selected Team.
- Existing GitHub-only accounts remain attached to their current authenticated
  global user while Google migration is in progress. A user links Google only
  from an authenticated account-link flow; the link binds to that current user,
  preserves its stable global user ID, and never uses email similarity as an
  automatic merge key.
- Each provider identity is unique by the pair `(provider,
  provider_subject_id)`. Google `sub` values and GitHub user IDs are distinct
  provider-scoped namespaces; neither provider subject nor the global user ID
  may be replaced by an email address.
- An OIDC identity is unique by `(issuer, sub)` and attaches to the global user,
  not to a Team. Just-in-time OIDC handling may create or link that account
  identity, but it must reuse the ordinary post-authentication product flow;
  it does not introduce an OIDC-specific Team or membership bootstrap.
- OIDC claims, including organization, group, and role claims, are not
  authority to create or synchronize Teams, memberships, or Team roles.
  Membership changes remain explicit product actions such as Team creation,
  invitation redemption, role administration, leaving, and removal.
- Losing access at the identity provider prevents future authentication
  through that provider but does not silently remove, transfer, or rewrite the
  user's Team memberships. Team membership lifecycle remains owned by First
  Tree.
- A provider identity that is already attached to another global user causes
  the link to fail without merging accounts, moving memberships, or changing
  either account. The flow must not create a duplicate account or silently
  transfer ownership to resolve a collision.
- Provider callbacks and account-link or unlink mutations require the global
  account to still be active when the identity change is committed. A stale
  authenticated session or an in-flight provider callback cannot modify a
  suspended account.
- Linking a replacement provider completes and verifies before the existing
  authentication-capable provider can be removed. Re-authentication for
  linking or unlinking uses an existing provider credential; an email match
  alone is not account recovery.
- At least one usable authentication or recovery credential must remain on the
  account. Google or GitHub cannot be unlinked while it is the sole usable
  authentication provider; unlinking the last authentication-capable identity
  is rejected.
- Provider unlinking changes only that provider connection. It does not create,
  remove, or transfer the global account, organization memberships, or
  team-owned GitHub installation.
- Requiring OIDC for sign-in does not disable separately configured GitHub or
  GitLab connections used for repository, installation, webhook, or other
  platform capabilities.

## Cross-Domain

This node records product intent rather than implementation detail. Current
authentication, route, capability, and Team-authority facts remain in
[GitHub App](../../system/cloud/github/github-app.md), [GitLab Self-Managed
Integration](../../system/cloud/automation/gitlab-integration.md), [Web Console
Information Architecture](../../system/cloud/web-console.md), and [Team Tenancy
and Identity](../../system/cloud/team/tenancy-and-identity.md). Those system
nodes are reconciled from shipped source rather than duplicating their detail
here.
