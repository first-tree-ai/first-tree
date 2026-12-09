---
title: "GitHub App: Hub's user-auth + webhook surface"
description: "GitHub App authentication, installation binding, token permissions, and webhook ingress."
soft_links: [/system/cloud/agents/resources.md, /system/cloud/agents/runtime-binding.md, /system/cloud/release/hosted-service.md, /system/cloud/github/context-tree-pr-reviewer.md, /system/cloud/onboarding.md]
---

# GitHub App: Hub's user-auth + webhook surface

Hub's GitHub integration is a single GitHub App per Hub deployment. In standard
authentication mode it powers GitHub user sign-in; independently of account
sign-in mode, it powers installation-token minting, webhook ingress, and other
GitHub-specific capabilities.

Context Tree setup does not generally require this App. The current setup chat
uses the initiating admin's host GitHub credentials through agent-driven
`first-tree tree init`. App installation remains capability-specific: it powers
installation-backed GitHub repository discovery, private-tree snapshot
mirroring, webhook and Context Reviewer workflows, and the supported
compatibility Cloud initializer.

## Rationale

A generic OAuth App + per-repo webhook setup would force two separate operator workflows: sign-in through a Hub-wide OAuth App, and webhook routing requiring each org admin to create a per-repo webhook in GitHub Settings and paste a Hub-generated secret back. Two configurations, two secrets per org, no unified install dialog. A GitHub App collapses that into one click — install once, get user identity + repo access + webhook delivery from a single grant.

## Storage layering

Three scopes, three storage locations — plus one credential that's intentionally never persisted:

| Scope | Stored where | What |
|---|---|---|
| Hub-global | 6 env vars (see [Operator surface](#operator-surface-env-vars)) | App credentials — single GitHub App per Hub deployment |
| Per-user | `auth_identities.metadata` (`provider='github'`) | encrypted user access token + refresh token + both expiries |
| Per-org | `github_app_installations` (`hub_organization_id` UNIQUE) | installation metadata, permissions snapshot, events list, suspended state |
| **Not stored** | — | Installation token (~1h TTL) — re-minted on demand from the App JWT |

Hub never persists installation tokens because it can mint a fresh token from
an App JWT when needed. The private key signs the App JWT used for token
issuance; installation tokens have their own GitHub-issued expiry and explicit
revocation path. Do not treat private-key rotation as proof that previously
issued installation tokens have been revoked.

## Decisions

| ID | Decision | Where it lives in code |
|----|----------|------------------------|
| **D0a** | In standard authentication mode, Hub uses a GitHub App, not an OAuth App, for GitHub sign-in. Deployment-required OIDC disables GitHub as an account sign-in provider while retaining capability-specific GitHub flows anchored to the authenticated user. | sign-in flow |
| **D0b** | Permissions are declared once on the App's GitHub Settings page; Hub never asks for `scope=` in the authorize URL | `services/github-app.ts:buildAppAuthorizeUrl` |
| **D1** | OAuth sign-in owns account authentication and the solo personal-Team bootstrap, but never binds an installation. The signed `installation.created` webhook **records** installations unbound (with their GitHub-authenticated requester/installer ids); binding happens only as an explicit admin action on the team-Settings connect panel; the browser-supplied URL `installation_id` is never a binding authority | `api/auth/github.ts`, `api/webhooks/github-app.ts`, `api/orgs/github-app.ts`, `services/github-app-installations.ts` |
| **D2** | Each Hub org binds 1:1 to a single GitHub installation (UNIQUE INDEX on `hub_organization_id` enforces it) | migration `0037_github_app_installations.sql` |
| **D3** | No compatibility window between legacy OAuth App + per-org webhook and the GitHub App — the App is the only surface | enforced in the sign-in flow and the webhook route |
| **D4** | The supported compatibility Cloud Context Tree initializer — which has no current onboarding, `/context`, or Settings setup entry — requires live installation-token checks for `administration: write`, `contents: write`, and `workflows: write` before Cloud persists a tree binding. Selected-repository installations may attempt that initializer and fail only on live create/access/write denial. These permissions do not gate agent-driven Context Tree setup. | declared on the App's GitHub Settings page; enforced only by the Cloud initializer path |
| **D5** | Except for verified terminal task-reply self-output, each normalized supported Issue or pull-request event may mint a Server-authored ordinary task whose exact recipient receives one terminal App reply to the originating GitHub entity. Cloud resolves the repository and entity from the run, mints a repository-scoped installation token only at publication time, reconciles uncertain writes by run marker, and never exposes the token or a caller-selected destination. | generic GitHub task publisher |

## Token model

Three token types live in the new flow, each with a distinct lifetime and signing key:

| Token | Lifetime | Signed by | Used for |
|-------|----------|-----------|----------|
| **App JWT** | ~9 min (signed for `9m`; GitHub's max is 10), with `iat` back-dated 60s for clock skew | Hub's App private key (RS256) | Authenticating Hub-as-the-App to GitHub's `/app/installations` and `/app/installations/<id>/access_tokens` endpoints |
| **Installation token** | ~1 hour | GitHub (returned by exchanging an App JWT) | Hub-as-the-installation calling GitHub APIs scoped to one org's permissions |
| **User access token** | ~8 hours | GitHub (returned by exchanging the OAuth `code`) | Hub-as-the-signed-in-user calling user-scoped endpoints (`/user`, `/user/installations`) |

Installation tokens have a second consumer beyond the REST surface: the per-org Context Tree snapshot mirror uses them as the git basic-auth password when fetching a GitHub-hosted private tree (see [context-tab.md](../context-tree/context-tab.md)). Same `mintInstallationToken` path, same "never cached" rule — the difference is the transport (git smart-HTTP rather than the REST API).

The user access token has an 8-hour TTL by design — Hub's "Expire user authorization tokens" setting on the App is on, so a refresh token (~6mo TTL, rotated by GitHub on every refresh) is issued alongside and persisted in `auth_identities.metadata`. The refresh path is wired in `api/me.ts:/me/github/repos`: when the stored `accessTokenExpiresAt` is within a **60-second** buffer of expiring (`expiresAt - 60_000 <= Date.now()`), `services/github-app.ts:refreshAppUserToken` trades the persisted refresh token for a new access+refresh pair. Both tokens are AES-256-GCM encrypted at rest via the `GithubTokenBundle` shape in `services/auth-identity.ts`. Legacy rows without expiry fields fall through unchanged — the never-expiring OAuth-App token still works.

## Installation binding

A Hub org and a GitHub account form a 1:1 binding. The `github_app_installations` table:

- `installation_id` UNIQUE — a row per GitHub-side installation
- `hub_organization_id` UNIQUE NULLable — a row per Hub org once bound
- `account_type` CHECK ∈ `{User, Organization}` — both kinds of GitHub accounts can install
- `ON DELETE SET NULL` on `hub_organization_id` — deleting a Hub org doesn't tombstone the GitHub-side install

Unbound rows (NULL `hub_organization_id`) are installations recorded but not connected to a Hub org — and unbound is every row's **default state**: fresh installs, owner-approval installs, and disconnected installations all sit unbound until a team admin explicitly connects them. There is **no** auto-bind of any kind and no sign-in-time orphan auto-reclaim.

The bound installation summary is member-readable in Settings because the
GitHub connection is team context, not only an admin control surface. Members
may inspect which GitHub account the team is connected to, the installed
account type, and permissions/events metadata. The team's repository catalog
is a separate provider-neutral Agent Resource shown under Settings →
Repositories; it does not depend on this connection. Member read access
to the connection or Team repository catalog does not imply GitHub-side repo
catalog access: listing the installation's granted repositories from GitHub,
changing install scope, binding, and unbinding remain admin-only operations.

**The webhook records; the connect panel binds.** The browser-supplied URL `installation_id` on the OAuth callback is unsigned and forgeable, so it is never a binding authority. The target Hub org is unknowable at webhook time anyway (most sharply in the approval flow, where GitHub exposes no correlation between an approval and whatever prompted it) — so no webhook-time correlation is attempted at all. The flow:

1. `GET /install-url` (admin-gated) mints a signed state carrying the kickoff org + admin (+ a cookie nonce). The state only routes the browser back to that org's panel afterwards — it carries no binding intent, and there is no DB write.
2. The HMAC-signed `installation.created` webhook records the installation **unbound**, with two GitHub-authenticated identity anchors: `installer_github_id` (the webhook `sender` — GitHub only lets a user install on an account they administer) and `requester_github_id` (the top-level `requester` on owner-approval installs, where the `sender` is the approving owner, not the initiator).
3. The team-Settings **connect panel** lists the team's own bound installation (always visible to any team admin — the binding is the team's resource, and its Disconnect must not depend on who installed it) plus installations whose recorded requester or installer equals the signed-in caller's GitHub id, labeled relative to the panel's team: `connectable`, `connected-here`, or `connected-elsewhere` (naming the holding team). Naming the holding team is a **deliberate cross-team disclosure**, scoped to callers who are that installation's own requester/installer: they need to know where their installation went to resolve a 1:1 conflict (find the other team's admin, or disconnect there first) — an unexplained "unavailable" would dead-end them. The open panel polls, so an approval-flow install appears whenever the owner gets around to approving.
4. **Connect** binds an installation to the team whose panel the caller is on — the click itself picks the target org, which is why no server-side intent record or correlation heuristic exists. Authorization: the caller is a Hub admin of that team (route) **and** their GitHub id equals the row's requester or installer (service). The whole panel surface makes zero GitHub API calls.
5. **Disconnect** clears only the Hub-side binding — it never uninstalls the GitHub App. The row stays unbound with its identity anchors and is reconnectable from any panel. Uninstalling on GitHub (`installation.deleted`) deletes the row outright; Settings then shows the team as not connected, and reconnecting requires a fresh install.

The trust chain: HMAC-signed webhook + GitHub-authenticated `sender`/`requester` ids + the signed-in caller's own GitHub identity + Hub's admin check on the target team. Binding trusts only data Hub already holds, so the GitHub org-admin probe is gone from every binding and recovery path — `members: read` survives only in the Context Tree repo provisioner.

**The approval flow is first-class, with no ambiguity.** A non-owner Hub admin initiates the install; GitHub records a request and redirects back with `setup_action=request` (no OAuth `code`, no `installation_id` yet), which the callback answers by landing the browser back on the kickoff panel. When an owner approves, the webhook records the row with the initiator as `requester`; it then shows up on the initiator's panel as connectable. Concurrent requests by the same initiator are harmless: every installation is connected by hand, so no timing coincidence can route one to the wrong org.

**Trust boundary: approving an install is not choosing its binding target.** The GitHub org owner's approval consents to the App installation and its repo scope on the GitHub side; which Hub team the event stream feeds is a separate decision, made by the installation's GitHub-verified requester/installer through the panel — and they may bind it to **any** Hub team they administer, then disconnect and rebind to another. This asymmetry is deliberate: it is what lets a non-owner member onboard their org under owner approval with zero GitHub permissions on the binding path, and it replaces the auto-bind designs whose webhook-time target-org guessing risked cross-tenant mis-binding. The bound blast radius is the requester/installer's own Hub-admin teams; a GitHub owner who wants binding gone revokes at the root by uninstalling the App (the row is deleted outright).

The `bindInstallationToOrg` operation is race-safe — concurrent connects for the same installation (or two installations racing for the same team) can't corrupt the 1:1 binding. The mechanism: a conditional UPDATE that only succeeds when `hub_organization_id IS NULL` (or already equals the target), plus catch-and-rethrow on Postgres `23505` UNIQUE violations from the `hub_organization_id` index (surfaced to the panel as a 409).

## Onboarding paths

**Critical upstream constraint:** GitHub enforces **one GitHub account ↔ one App installation**. To connect a second Hub org, the admin must install the App on a *different* GitHub account (another user account or a different GitHub org they can administer). GitHub will not let the same account install the same App twice — this saves a lot of "why won't GitHub let me install again" debugging.

Four user-facing paths land in the same `api/auth/github.ts:completeOauthFlow` reconciler. The reconciler resolves which Hub org the **session** lands in (membership + org pinning — never a binding) by walking this priority list:

| Priority | Source | Trigger | Notes |
|---|---|---|---|
| 1 | Invite redemption | `next` matches `/invite/<token>` | Joins the inviter's org with `inv.role`; `next` resets to `/` |
| 2 | Signed `targetOrganizationId` | Install initiated from Settings (D1 admin path) | Pins the browser back onto the kickoff org so the user lands on the panel they started from — nothing binds in the callback. Identity mismatch (OAuth resolves a different GitHub account than the kickoff admin's) → SPA error surface, never a silent session swap |
| 3 | Existing primary membership | User has any active membership | Most-recently joined wins; preserves caller's `next` |
| 4 | No active membership | None of the above | Establishes and selects the solo user's personal Team, preserves the exact known landing-campaign destination, and otherwise continues in that Team |

The four paths in narrative form:

1. **New user, no invite.** First sign-in establishes the global account,
   personal Team, Admin membership, and human identity mirror. A known
   landing-campaign destination survives authentication exactly, and the
   campaign starts its trial Agent in that Team. Any installation made along the way is recorded unbound like
   every other installation and can be connected from the Team's Settings.
2. **Invite, new user.** Priority 1 wins — the invite governs membership, not the App install. **Invitees should not click through the install dialog for their host org** — that's the admin's job. If an invitee installs anyway, the row sits unbound; the connect panel offers it only to the invitee themselves (requester/installer match) and only once they are a team admin, so the practical recovery is: the invitee uninstalls on GitHub, and the admin installs fresh.
3. **Invite, returning user.** No install dialog (the App is already authorized for that user). Just OAuth + a membership join from the invite redemption.
4. **Returning user, new Hub org.** Admin opens Settings → GitHub & GitLab → GitHub in the new team, enters the connect panel, clicks "Install on GitHub" → frontend calls `GET /orgs/:orgId/github-app-installation/install-url` (mints a state JWT carrying `targetOrganizationId` + `kickoffUserId` + sets a cookie nonce) → 302 to GitHub → admin picks **a different GitHub account** to install on (per the one-account-one-installation constraint above) → the webhook records the installation → the still-open panel surfaces it as connectable and the admin clicks Connect.

The callback also absorbs GitHub's non-OAuth landings instead of failing schema validation: a **stateless setup landing** (an org owner approving or reconfiguring the App from GitHub's own settings UI — `setup_action` + `installation_id`, no Hub state) redirects to the SPA, and a **request landing** (`setup_action=request`, no OAuth `code`) returns the initiator to the panel they started from. The identity-mismatch guard is unchanged: when the browser's github.com session resolves to a different GitHub account than the kickoff admin's, the callback surfaces `install-not-verified` rather than silently signing the browser in as the foreign identity.

## Role capability matrix

GitHub App surface area splits cleanly between read-only team awareness and
admin-owned management — this is *not* a future polish item, it's the actual
access model:

Current onboarding has no GitHub-connect or repo-selection step, does not
register source resources, and does not create or bind a Context Tree. Settings
→ Repositories owns the provider-neutral Team repository catalog, while the
separate Settings → Context Tree entry owns binding and tree-specific
configuration. Settings → GitHub & GitLab → GitHub owns both the App connection
and **Automatic handling**. Automatic handling names the ordinary repository
role **GitHub Task Agent** and explains in user language that Issue and
pull-request activity is sent to it automatically: members may read the
configured Agent, while organization Admins may change the assignment. The
permanent Getting Started readiness summary exposes the
provider entry as **GitHub & GitLab** and routes into the owning integration
surface rather than duplicating those controls. Settings → Resources owns
prompt, skill, and MCP resources. A member reaches a working agent before
making those team-wide choices.

| Capability | Member | Org admin (Class B) |
|---|---|---|
| Sign in with GitHub (standard authentication mode) | ✓ | ✓ |
| Settings → Repositories Team code catalog (GitHub, GitLab, or another Git server) | read-only | ✓ |
| Settings → GitHub & GitLab → GitHub connection summary (connected account, account type, and permissions/events metadata) | read-only | ✓ |
| Settings → GitHub & GitLab → GitHub Automatic handling (configured GitHub Task Agent) | read-only | assign |
| "Install on GitHub" CTA / change install scope | no entry point | ✓ |
| Connect panel — list the team's bound installation plus installations tied to the caller's GitHub id (as webhook-recorded requester or installer); connect requires the id match, disconnect only team admin. No GitHub API involvement | hidden | ✓ |
| Installation-backed GitHub repo catalog (live list from the App grant) | hidden | ✓ |

## Operator surface (env vars)

Six env vars configure the App, all under the `oauth.githubApp` config block. The boot guard (`server/boot-guards.ts`) refuses startup on half-config or malformed PEM:

| Env var | Source | Notes |
|---------|--------|-------|
| `FIRST_TREE_GITHUB_APP_ID` | App detail page | numeric |
| `FIRST_TREE_GITHUB_APP_CLIENT_ID` | App detail page | `Iv1.xxx` format |
| `FIRST_TREE_GITHUB_APP_CLIENT_SECRET` | App detail page → "Generate a new client secret" | shown once |
| `FIRST_TREE_GITHUB_APP_PRIVATE_KEY` | App detail page → "Generate a private key" | **PKCS#8 PEM** (operator must convert from GitHub's PKCS#1 default) |
| `FIRST_TREE_GITHUB_APP_WEBHOOK_SECRET` | Operator-generated, set on the App + Cloud side | HMAC key for webhook signature verification |
| `FIRST_TREE_GITHUB_APP_SLUG` | App URL slug (last path segment of `https://github.com/apps/<slug>`) | optional within the block, but required to configure automatic task routing, identify App-authored self-output, and publish task replies — when missing, the Settings "Install on GitHub" CTA and provider-task delegation fail closed; sign-in, webhook ingress, admin API, repository automation, and Automatic Review remain unaffected |

A staging and a prod App are recommended — one per environment, configured independently and pointed at the matching Hub deployment.

## GitHub-side setup

The six env vars only cover Hub's side. The App itself is configured at `https://github.com/settings/apps/new` (or the org-equivalent settings page). Without these matching settings on the GitHub side, the env vars don't help.

**Permissions** (Repository / Organization tabs):

- `administration: write` — create and administer the Context Tree repository when the compatibility Cloud initializer is called
- `contents: write` — create the initial `NODE.md` bootstrap file for that initializer and support other Hub-as-the-installation repository writes
- `workflows: write` — create `.github/workflows/validate-tree.yml` for that initializer
- `pull_requests: write` — publish commit-bound Context Reviewer reviews from
  Cloud
- `issues: write` — observe Issue and pull-request conversation events and
  publish recipient-bound App task replies on those supported entities
- `metadata: read` — required by GitHub for any App
- `members: read` (Organization permission) — consumed only by the Context Tree repo provisioner (`verifyUserCanAdministerInstallation`, the caller's user-to-server token reading `/user/memberships/orgs/{org}`). No binding or recovery path uses it — the connect panel authorizes on webhook-recorded ids — so it can be dropped from the App as soon as the provisioner stops needing it

The compatibility Cloud initializer must check the live permissions returned for the
minted installation token, not just rely on the configured App manifest. If
`administration: write`, `contents: write`, or `workflows: write` is missing,
Cloud fails that initialization before writing `context_tree` so the
organization is not left with a binding to an incomplete tree repository.

Context Reviewer separately requires the bound installation to cover the
Context Tree repository and expose live `pull_requests: write`. Cloud mints a
repository-scoped installation token only when publishing one trusted review
outcome, resolves the live pull request head, and creates a commit-bound review
for that commit. Repair and merge use the Reviewer's local identity rather than
the installation token, which is never stored or delivered to the client.
Raising an App registration from read-only to write does not upgrade existing
installations automatically: the GitHub account owner must accept the new
permission before Context Reviewer can be enabled or publish a review.

Ordinary App-task publication separately requires the installation to cover
the task's exact repository and expose the write permission for the originating
reply surface. Cloud mints a repository-scoped token only after an active exact
recipient claims the Server-authored run, and the reply target is derived from
that run rather than CLI input. Unsupported entities or missing permission
fail closed; the Agent may not substitute a human-authored terminal comment.
This capability publishes a task response only and cannot create a Context
Review approval, request changes, or merge.

Repository selection is evaluated by GitHub at the operation boundary. A
selected-repository installation may still create and initialize the team's new
Context Tree repository when GitHub grants the App access to that repository.
The compatibility initializer therefore does not treat `selected` selection as
unsupported by itself; it attempts bootstrap and maps create, access, or write
denial for the tree repo to a recoverable unavailable-repository state before
any binding is written.

**Events to subscribe**: `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `discussion`, `discussion_comment`, `commit_comment`, `installation`, `installation_repositories`. (Hub's normalize layer returns `null` for `push` and `member` events — they remain subscribable for future use, but currently produce no fanout.)

**Two checkboxes that gate the whole flow:**

- ☑ "Request user authorization (OAuth) during installation" — D1's single-redirect sign-in + install depends on this. Without it, install becomes a separate second redirect.
- ☑ "Expire user authorization tokens" — the 8h + refresh token model depends on this. Without it, GitHub omits `expires_in` / `refresh_token` from the OAuth response, and Hub's boot guard treats that as a 500 (deployment misconfig — fail loudly rather than persist a row that lies about its TTL).

**URLs to set on the App settings page:**

- Callback URL = `https://<hub-host>/api/v1/auth/github/callback`
- Webhook URL = `https://<hub-host>/api/v1/webhooks/github-app`.

**Webhook Secret** is operator-generated (NOT minted by GitHub — generate any random high-entropy string yourself). Whatever you set on the App settings page must equal `FIRST_TREE_GITHUB_APP_WEBHOOK_SECRET` byte-for-byte; mismatch → HMAC verification fails → 401 on every delivery.

**Private key — convert to PKCS#8 before use.** GitHub generates RSA private keys in PKCS#1 format by default; Hub's boot guard rejects PKCS#1 (its PEM header check looks for `-----BEGIN PRIVATE KEY-----`, which is PKCS#8). One-line conversion:

```sh
openssl pkcs8 -topk8 -nocrypt -in app-key.pem -out app-key-pkcs8.pem
```

Use the converted file's contents for `FIRST_TREE_GITHUB_APP_PRIVATE_KEY` (multi-line — quote it appropriately for your env loader).

## Current webhook routing

App webhook deliveries route to `/api/v1/webhooks/github-app`. The endpoint runs a three-stage normalize → audience → deliver pipeline and uses persistent subscription via `github_entity_chat_mappings` rather than mention-driven routing. The legacy `/webhooks/github/:orgId` route and the `github_integration` namespace are not part of the schema. The `webhookSecretCipher` JSONB key is intentionally still defined on the relevant column as emergency rollback safety per DP12 — dropping the column is deferred until the App-only path has soaked further.

## Known Gaps

- **`/user/installations` is not an admin check** — it surfaces installs a user merely has read access to. No binding or recovery path relies on it (the connect panel matches webhook-recorded ids). Latent only if a future path reintroduces the weaker signal.
- **`upsertInstallationFromMetadata` lifecycle ordering.** Stale `created` events can wipe suspension or resurrect deleted rows; a `last_lifecycle_event_at` schema column is needed. P1.
- **`processed_events` leak when the dedup claim succeeds but the post-claim handler crashes.** Needs a design pass. P1.
- **`/user/installations` pagination cap at 500.** Hit when a user belongs to many GitHub orgs.
- **Webhook tests bypass real `bindInstallationToOrg`.** Test quality follow-up.
- **UI / routing nits.** Several small surface-level fixes batched together.

## Relationship to other Hub nodes

This node documents Hub's *own* GitHub integration — how Hub authenticates users and how it talks to GitHub's API. [runtime-binding.md](../agents/runtime-binding.md) covers what happens *after* sign-in completes — agent identity and the unified-user-token model. [hosted-service.md](../release/hosted-service.md) records the managed-service boundary instead of duplicating this env surface.
