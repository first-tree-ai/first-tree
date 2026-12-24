---
title: "Web Console Information Architecture"
description: "Global Web Console information architecture; feature contracts stay with their functional domains."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/team/NODE.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/context-tree/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/release/NODE.md
  - /system/cloud/github/NODE.md
  - /system/cloud/automation/NODE.md
  - /product/surfaces/mobile-surface.md
---

# Web Console Information Architecture

The Web Console is the browser shell for First Tree Cloud. It is not a separate
functional domain: page-specific contracts live with the capability they change
or display. Team-scoped authenticated routes use the selected-Team shell;
account management remains account-scoped, while solo OAuth ensures a personal
Team before Agent entry. This root node only records the global route map,
shell boundaries, and where Web page facts belong.

---

## Route Map

Team-scoped authenticated routes share the selected-Team layout shell. The
current top-level navigation is Workspace, Context, Team, and Settings; agent
detail pages are deep-linked from Team, Workspace, notifications, and
command-palette results.

| Route | Primary surface | Durable owner |
| --- | --- | --- |
| `/` | Workspace chat, conversation list, composer, session context panel | [chat/](chat/NODE.md) and [runtime/](runtime/NODE.md) |
| `/context` | selected team's Context Tree snapshot and usage/freshness view | [context-tree/context-tab.md](context-tree/context-tab.md) |
| `/context/docs` and `/context/docs/:slug` | document review (docloop) library and reading view — deployment-flagged, sharing the Context tab because the library is the raw layer of shared memory | [document-review.md](document-review.md) |
| `/team` | humans and agents identity directory | [team/team-page.md](team/team-page.md) plus [agents/](agents/NODE.md) |
| `/agents/:uuid/*` | agent profile with conditional responsibility provenance, plus runtime, instructions, tools & skills, repositories, and usage tabs | [agents/](agents/NODE.md) and [runtime/](runtime/NODE.md) |
| `/templates` and `/templates/:slug` | public Template discovery plus authenticated Agent creation in the selected Team; browsing is non-provisioning | [Team And Agent Model](../../product/surfaces/team-and-agent-model.md) and [onboarding.md](onboarding.md) |
| `/quickstart` | known landing-campaign handoff and tenant-local trial chat; the exact landing-campaign destination survives authentication | [runtime/landing-campaign-trial-runtime.md](runtime/landing-campaign-trial-runtime.md) and [onboarding.md](onboarding.md) |
| `/settings/account` | personal Google and GitHub authentication-provider connections; remains account-scoped independently of Team selection and provides the account/sign-out escape hatch | [Account Authentication](../../product/foundations/account-authentication.md) |
| `/settings/computers` | connected computers, connect-token dialog, disconnect/retire | [runtime/computer-disconnect.md](runtime/computer-disconnect.md) |
| `/settings/data` | export and import of the member's own chats and agents, and of team documents and skills | [data-transfer.md](data-transfer.md) |
| `/announcements/shutdown` | public shutdown announcement; redirects to `/` when the deployment has no shutdown time | [data-transfer.md](data-transfer.md) |
| `/settings/setup` | permanent selected-team readiness summary for the current member; capability facts are shared across roles while actions link to their owning Settings surfaces | [onboarding.md](onboarding.md) plus the capability owners below |
| `/settings/repositories` | provider-neutral Team code repository catalog | [agents/resources.md](agents/resources.md) |
| `/settings/context` | persistent **Context Tree** Settings entry for binding, automatic review, and coding-agent access | [context-tree/binding.md](context-tree/binding.md) |
| `/settings/resources` | prompt, skill, and MCP resource catalog | [agents/resources.md](agents/resources.md) |
| `/settings/integrations/*` shared frame | persistent **GitHub & GitLab** Settings entry with separate provider tabs for webhook, identity, and event routing | [github/github-app.md](github/github-app.md) and [automation/](automation/NODE.md) |
| `/settings/integrations/github` | GitHub App connection followed by Automatic handling, which sends Issue and pull-request activity to the configured repository-scoped Agent role | [github/github-app.md](github/github-app.md) and [automation/github-webhook-routing.md](automation/github-webhook-routing.md) |
| `/settings/integrations/gitlab` | GitLab connection, inbound health, one-time bearer, and exact account bindings | [automation/gitlab-integration.md](automation/gitlab-integration.md) |
| `/m/chat`, `/m/team`, `/m/me` | phone-first Chat, Team, and Me surfaces | [Mobile Surface](../../product/surfaces/mobile-surface.md) |
| `/onboarding` | standalone selected-Team setup flow; a confirmed Member is redirected to `/team` | [onboarding.md](onboarding.md) |
| `/login`, `/invite/:token`, `/auth/complete`, `/auth/github/complete` | provider-aware authentication, invite, and capability-completion entrypoints | [Account Authentication](../../product/foundations/account-authentication.md), [onboarding.md](onboarding.md), [team/invitations.md](team/invitations.md), and [github/github-app.md](github/github-app.md) |

The `/settings/integrations` section index opens its canonical GitHub tab.
Retired browser paths and fragment-based entrypoints are not compatibility
redirects; current callers use the canonical routes in this map. Unmatched
authenticated `/m/*` visits follow the [Mobile Surface recovery
contract](../../product/surfaces/mobile-surface.md): they open `/m/chat` when the
mobile surface is available and otherwise recover to the desktop root, so a
mobile URL never becomes a dead end.

## Shell-Wide Contracts

- **Organization scope.** Pages that display team data use the currently
  selected organization. A user's primary/default organization may seed the
  initial selection, but it is not a backend data-scope fallback after the user
  switches teams.
- **OAuth-created-Team routing.** A solo OAuth completion with no active
  membership establishes and selects the personal Team before any Team-scoped
  destination mounts. Known Quickstart and Template-use destinations survive
  the OAuth round trip exactly. Account
  management and sign out remain account-scoped rather than depending on the
  selected-Team shell.
- **PWA identity.** The installed Web app keeps the stable manifest identity
  `/m/now` while its canonical launch path is `/m/chat`. Manifest identity and
  navigation are separate concerns: retaining the identity preserves an
  existing installation and does not restore `/m/now` as a browser route.
- **Top bar.** The global shell owns navigation tabs, notification bell, theme
  toggle, compact command-palette entry, user menu, and the header-left TeamSwitcher
  for active-team selection plus admin display-name editing. Feature-specific
  notification semantics live in the producing domain: chat mention dots in
  [messaging.md](chat/messaging.md), computer disconnect signals in
  [computer-disconnect.md](runtime/computer-disconnect.md), GitHub events in
  [github/](github/NODE.md).
- **Topbar status affordances.** Shell-wide status prompts that belong to the
  current browser session, including computer disconnect and web update
  availability, live with the right-side topbar controls rather than the
  brand/team identity cluster. Wide layouts may show readable copy; below wide,
  status prompts stay available as compact controls so they do not crowd the
  centered navigation. The web update prompt copy is `Update available`.
- **Command palette.** The palette is a jump surface for live sessions and
  teammate profiles. Static shell routes remain owned by the top bar and are
  not duplicated as command rows. Palette destinations must link to
  domain-owned pages rather than becoming a separate command model. Its topbar
  affordance is a compact search/`⌘K` capsule, not a long search field.
- **Web/API boundary.** Web consumes the authenticated Admin API and Admin
  WebSocket. It does not infer product semantics by parsing local workspaces,
  Git diffs, or Context Tree files client-side.

## Where To Put Page Facts

Use this routing rule for future Web documentation:

| If the fact is about... | Put it in... |
| --- | --- |
| Workspace conversation layout, composer, source badges, unread state, read cache | [chat/](chat/NODE.md) |
| Agent detail/profile/settings, naming, visibility, runtime-provider binding | [agents/](agents/NODE.md) and [runtime/](runtime/NODE.md) |
| Team repository catalog, effective resource membership, and clone-access boundary | [agents/resources.md](agents/resources.md) |
| Context Tree binding, automatic-review configuration, and coding-agent access | [context-tree/binding.md](context-tree/binding.md) |
| Team roster, member visibility, roles, invitations | [team/](team/NODE.md) |
| Computers page, daemon status, disconnect/reconnect, runtime capabilities | [runtime/](runtime/NODE.md) |
| Context tab snapshot/freshness/usage | [context-tree/](context-tree/NODE.md) |
| Provider integration settings and webhook/entity/personnel routing | [automation/](automation/NODE.md), with GitHub App authority in [github/](github/NODE.md) |
| Permanent Getting Started readiness summary, first-run guide, connect-token copy, agent creation handoff | [onboarding.md](onboarding.md) |
| Hosted service boundary, release channels, e2e boundaries | [release/](release/NODE.md) |

Do not create a first-level `web/` directory unless the Web Console itself gains
durable product invariants that cannot be routed by capability.
