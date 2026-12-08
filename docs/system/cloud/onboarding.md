---
title: "Cloud Onboarding"
description: "OAuth-created personal Team, invitation entry, the standalone selected-Team setup journey, kickoff finalization, and the permanent selected-Team readiness summary"
decisionLocksCode: true
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/web-console.md
  - /system/cloud/agents/visibility-and-membership.md
  - /system/cloud/agents/resources.md
  - /system/cloud/chat/inbox-delivery.md
  - /system/cloud/context-tree/binding.md
  - /system/cloud/github/github-app.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/runtime/landing-campaign-trial-runtime.md
  - /system/cloud/runtime/runtime-auth.md
  - /system/context-management/external-byo-context.md
---

# Cloud Onboarding

Onboarding turns an authenticated user into a useful First Tree Cloud
teammate. Every solo OAuth success leaves the user with a Team immediately: it
establishes a personal Team when no active membership exists and otherwise
preserves the user's current memberships. When entry comes from an invitation,
it preserves the named existing Team and lands the member on that Team's page.
The setup journey is **value-first** — it gets the member to a working agent as
fast as possible. GitHub App installation,
repository authorization, and Context Tree setup are **not** onboarding steps;
they are platform capabilities deferred off the critical path, reached from
Settings or when a concrete task needs them.

It is not a CLI catalog. CLI commands appear here only when they are part of the
Web-to-terminal handoff; durable command semantics live with the domain whose
state they change.

---

## Decision

**Solo OAuth always leaves the user with a Team, establishing the personal Team
when needed. An invitation joins the named existing Team. The standalone
`/onboarding` flow is the selected-Team setup journey; a confirmed Member is
sent to the Team page instead of entering it.**

A solo OAuth completion establishes the personal Team, Admin membership, and
human identity mirror before any Agent setup. The Admin then follows the
standalone journey: confirm or rename the Team, connect a Computer, create the
Agent, and start the first chat. Admins configure the team's shared setup.

A member who redeems an invitation joins the named Team and lands on its Team
page (`/team`); invite redemption never creates a duplicate personal Team, and a
confirmed Member who opens `/onboarding` is redirected to `/team`. The invitee
step sequence remains only for the unresolved-role recovery state and the
onboarding preview. Its `get-started` screen recommends the personal-Agent
journey first; only after the member explicitly chooses **Continue without my
own agent** does it offer Team-agent quick start with an eligible
organization-visible Team Agent, or the external Context access entry. Invitees
may join a Team that already has code and Context Tree decisions, so no invitee
entry offers the same team-wide writes or prompts them to create duplicate
trees.

| Path | Sequence | Product boundary |
| --- | --- | --- |
| Admin setup | `create-team` -> `connect-computer` -> `create-agent` -> `start-chat` | Runs in the selected Team, including the personal Team that solo OAuth just created. May rename the Team and create the agent. Provider connections, Team repo resources, and Context Tree bootstrap are not steps in this sequence; the default first chat starts with no connected repo. |
| Invited Member | redeem invite -> join named Team -> `/team` | Invite redemption joins the named existing Team without creating a duplicate personal Team. A confirmed Member does not enter the `/onboarding` wizard. |
| Invitee setup | `get-started` -> `connect-computer` -> `create-agent` -> `start-chat`, or **Continue without my own agent** -> Team-agent quick start | Reachable only from the unresolved-role recovery state and the onboarding preview. Recommends the personal-Agent journey first; Team-agent quick start and external Context access appear only after the explicit continue-without choice. |

A known landing-campaign Quickstart (`/quickstart`) preserves its exact
destination through OAuth. A solo OAuth completion establishes the personal
Team before returning there. Starting the trial then requires the caller's
Admin membership in the selected or current Team and establishes the service
member and landing-campaign trial Agent inside that Team; retryable resource and chat bootstrap continues only
after that tenant-local Agent exists. A returning user acts in the explicitly
selected or current Team and does not receive another personal Team.

External BYO Context is an optional setup or invite continuation, not an
onboarding milestone. Once the selected Team has a usable Context Tree,
Settings → Context Tree or the invitee setup's external Context access entry may provide an
exact-Team handoff for a connected computer. The coding agent shows global,
directory, and session-only authorization choices using the provider's real
local project identity; the user chooses in that provider conversation.
Completing this scoped authorization does not complete onboarding: the
standalone personal-Agent journey remains optionally available, and the
provider conversation remains independent of First Tree Chat.

There is deliberately no provider-connect or repo-selection step in either
sequence. Settings → Repositories owns Team resources in **Code repositories**,
while the separate top-level Settings → Context Tree entry owns tree binding,
automatic review, and coding-agent access. Settings → GitHub & GitLab owns
provider connections, while Settings → Resources continues to own prompt,
skill, and MCP resources. This separation lets a member reach a working agent
before making a team-wide connection, resource, or tree decision.

Settings → Getting Started is the permanent post-entry readiness summary for the current
member in the selected team; it is not another name for the standalone
onboarding flow or a second configuration surface. Admins and members see the
same capability facts, while each action links to the setting that owns the
change and remains gated by role. A usable organization-visible Team agent
counts as work access even when the member has not connected a personal
computer or created a personal agent. Repository, Context Tree, and provider
gaps remain optional setup facts, not completion requirements or blockers for
work.
The provider capability and its persistent Settings navigation entry are
labeled **GitHub & GitLab**; the shared page keeps separate GitHub and GitLab
provider tabs. GitHub App connection and **GitHub Task Agent** assignment remain
owned by the GitHub provider tab's Automatic handling section, where members
can read the configured automatic event route and organization Admins can
change it; Getting Started links into the owning provider surface instead of
duplicating the assignment control.
Suppressed-but-incomplete setup remains resumable from this summary; resuming
restores the standalone journey rather than treating suppression as completion.
The overview also preserves the owning capability's health boundary. A
Context Tree `Connected` status describes a structurally valid binding, not
proof that Cloud can read its content; Web-preview availability belongs to the
Context consumption surface. A failed status read remains unknown rather than
proving the capability unavailable.

The progress indicator tracks only hands-on configuration work. The standalone
Admin setup path has three milestones: `create-team`,
`connect-computer`, and `create-agent`. Invitee setup progress
appears on the personal-Agent branch and has two: `connect-computer` and
`create-agent`; `get-started` is a path-selection screen, not a configuration
milestone. Team-agent and external Context branches do
not invent additional progress steps. The final `start-chat` is the
payoff/launch screen after standalone setup, not another configuration chore.

## Step Ownership

| Step | Owns | Boundary |
| --- | --- | --- |
| Create team / Get started | Establish the user's role-specific path and selected organization context. Admin setup keeps its Team step, where the Admin confirms or renames the Team. Invitee `get-started` confirms the named Team already joined, recommends the personal-Agent journey, and reveals Team-agent quick start and external Context access only after the member continues without a personal Agent. | Organization, role, membership, and invite semantics live in [team/](team/NODE.md). |
| Start landing-campaign trial | Preserve the exact known landing-campaign return destination. OAuth ensures a solo caller already has a personal Team; trial start creates the tenant-local trial Agent there. A returning caller acts only as an Admin of the explicitly selected or current Team. | Trial-agent identity, service membership, runtime, and chat constraints live in [runtime/landing-campaign-trial-runtime.md](runtime/landing-campaign-trial-runtime.md). |
| Connect computer | Mint a short-lived connect code and display/copy the channel-correct bootstrap command returned by the server. The same command contract is used by standalone onboarding, Computers / New Connection, and no-computer agent setup. For published channels, the command presents the portable installer and the full-path local channel binary's `login <code>` as two independent readable commands with no shell-level transaction guard between them; npm is existing-client update compatibility, not a public onboarding fallback/operator route. Because hosted bootstrap bundles the supported Node runtime, onboarding should not offer Node.js installation as the first recovery path for this command. The Web UI polls for a connected client and reads runtime capabilities, which report artifact and platform execution support but not authentication. Authenticating a runtime provider is not a step here: a credential failure is recovered from the affected chat, through in-product browser OAuth for Claude Code, Codex, Cursor, and Grok Build or provider-owned host-local guidance for Amp, Kimi, OpenCode, and Pi. | Code exchange, credentials, daemon lifecycle, `client.yaml`, and recovery belong to [runtime/](runtime/NODE.md); the authentication boundary is [runtime/runtime-auth.md](runtime/runtime-auth.md). |
| Create agent | Create a non-human agent for the selected organization and pin it to the connected client with the member JWT. | Agent identity lives in [agents/](agents/NODE.md); creation-time runtime preference and bind authorization live in [agent runtime binding](agents/runtime-binding.md). |
| Start chat | Create the value-first first chat, open it with a member-voice bootstrap, and finish onboarding. Current Web entry shows an optional inline product orientation before the first agent wake; the member can view a chapter, skip immediately, or write directly, and that visible continuation starts the existing task guidance. With no concrete task, the agent briefly states readiness and asks once for the outcome the member wants first, without asking for a repository, path, URL, binding, or setup. A concrete task that does not need existing code is completed directly from the available conversation and local inputs. Only when the current task genuinely needs existing code and none is readable does the agent ask for the minimum source input, such as pasted or attached content, a local project folder, or a Git repository URL. Once a project is readable, the agent takes a bounded read, gives a two-sentence access receipt grounded in repository evidence, and offers one or two single-select microtasks plus free input. At least one option is read-only, and a local mutation is eligible only when its exact target, change surface, and focused check are already clear. The selected microtask is completed in this chat, yielding one reviewable result followed by exactly one directly related next-step question. The first menu does not include pull-request or merge-request work, GitHub App, Context Tree setup, a multi-select bundle, or child-chat fan-out. | The orientation is a soft, immediately skippable explanation, not a setup milestone or a requirement to begin work. A completed minimal diff may bridge only to pull-request or merge-request consent. Context Tree work is never offered from a first result; only an explicit member request routes to the matching dedicated setup, read, or write workflow. GitHub App installation remains a delayed, contextual, role-gated capability. Context Tree authoring stays Git-native; Cloud records resources and bindings. GitHub App authentication, installation state, and repo grants live in [github/github-app.md](github/github-app.md); Team repository catalog ownership lives in [agents/resources.md](agents/resources.md). |

The connect-computer command is server-authored rather than Web-authored. The
server knows the active release channel and returns the right installer, binary
path, and `login <code>` command. The connect code is only for the local CLI
login step; onboarding must not encode it into installer URLs or other
download-plane fields. When the server's public URL is not the CLI channel's
default URL, the server-authored command carries an explicit
`FIRST_TREE_SERVER_URL` assignment so the bare code is exchanged against the
minting deployment. The UI may wrap the command in copy that helps a user paste
it to an existing coding agent, but the command block itself remains the server
response. The hosted command prioritizes readable independent install and login
steps rather than a shell-enforced success boundary: pasting both commands does
not guarantee that an install failure prevents the login command from running.
Web surfaces must preserve that server-authored contract rather than adding or
removing shell guards locally.

## Code And Context Tree Handoff

Code connection and Context Tree setup are deferred platform capabilities, not
onboarding steps:

- Code access is the provider-neutral Team catalog in the **Code repositories**
  section of Settings → Repositories; provider connections are configured
  separately under Settings → GitHub & GitLab and do not supply clone
  credentials.
- Settings → Context Tree owns the organization setting named `context_tree`,
  automatic review, and coding-agent access. Settings → Getting Started only summarizes
  their readiness and links there.

Neither is a prerequisite for the first chat. The default flow connects no repo
and creates no tree, and onboarding never blocks a member from reaching a
working agent on a GitHub authorization or a tree write. A GitHub App bridge is
eligible only after a GitHub pull request exists and live CI, review, or merge
tracking is needed and unavailable. Context Tree work is never offered merely
because the tree is absent or because a result exposed a durable decision. Only
an explicit member request opens the matching dedicated setup, read, or write
workflow. Neither capability appears in the first microtask menu, and
start-chat never auto-starts tree setup.

When a handoff does run, its mechanics live in the owning domains. The Context
Tree setup chat reads the actual tree and source manifest. A non-empty manifest
is authoritative and every declared clone must be readable; a missing declared
clone is a blocking half-provisioned workspace and cannot be bypassed with an
ad hoc source. Only an empty or absent manifest falls back to asking for a local
Git project or Git repository URL. GitHub App installation and Team repository
resources remain optional platform capabilities, but their ownership is
separate: the App connection belongs to
[github/github-app.md](github/github-app.md), while the provider-neutral catalog
belongs to [agents/resources.md](agents/resources.md). Neither is a prerequisite
for opening or progressing that chat. Creating or adopting the tree repository
and the binding are owned by [context-tree binding](context-tree/binding.md). A
binding alone does not prove the tree has content, and any setup failure remains
recoverable debt that never blocks the member's first chat.

## Kickoff Finalization

Kickoff finalization is an idempotent, resumable server-side operation per
kickoff kind, not a browser-built chat/send sequence. It creates-or-reuses the
member's kickoff chat for that kind, sends the bootstrap message only into an
empty chat, and can stamp completion after the user-facing chat exists.
Completion is therefore server-authoritative for onboarding entry: the stamp
reflects a real first chat, never a best-effort client write that could land
while chat creation or the bootstrap silently failed.

Landing campaign trials are not onboarding kickoff kinds. They may reuse the
public quickstart handoff surface, but the actual start is a separate
feature-gated landing-campaign flow that creates a service-managed single-run
trial chat; onboarding kickoff must not silently absorb landing-campaign starts
as another ordinary kickoff variant.

The kickoff bootstrap is server-authored, member-voice context for the
originally selected agent, but a current Web client does not present it as
attributed chat speech or render its body verbatim. Instead, trusted
presentation metadata replaces that row with a full-width, senderless
Orientation. The first visible attributed message is therefore a human
continuation: copy the member wrote, or a short start message sent by an
explicit Start or Skip action. This avoids presenting product-authored copy as
the member's own words and avoids inventing a synthetic "First Tree" speaker.

The stored bootstrap remains the original agent's replayable preceding context
for the first wake. It may establish a welcome-and-get-started frame, while a
specific organic continuation may be handled immediately instead of forcing a
welcome menu; that value-first branch is intentional. The bootstrap must stay
clean, member-appropriate prose with no skill names or operational jargon. It
is the one server-owned kickoff context, not permission for the client to
inject agent-only instructions from presentation metadata or other hidden
directives. Onboarding metadata controls presentation and lifecycle only and
never becomes prompt text.

For an ordinary kickoff from a current Web client, the server stores the
bootstrap as silent, replayable context and attaches trusted presentation
metadata from which Web renders the optional inline orientation. Selecting a
chapter does not advance the conversation by itself. An explicit Start or Skip,
or a normal composer message, creates the first visible human continuation
addressed to the originally selected agent; only that agent owns the first wake
and receives the bootstrap as preceding context. A message addressed only to a
participant added later does not consume the handoff. When the continuation
addresses multiple participants, the ordinary visible turn may reach each of
them, but exceptional bootstrap replay remains exclusive to the original
target. A chat-scoped server lifecycle is authoritative for both Web completion
and Inbox replay: once the continuation is recorded, the senderless orientation
remains compact, replayable history and the bootstrap loses its exceptional
replay treatment, including for participants added later. The introduction
never blocks the composer.

Clients that do not advertise this orientation capability keep the immediate
bootstrap wake. If such a legacy client retries a still-pending current kickoff,
the same chat and immutable bootstrap are reused, and the server serializes the
legacy wake against any concurrent visible continuation so user content is not
lost and one pending trigger owns the handoff.

Because it is idempotent, recovery reuses it directly — a reopened tab, a
network retry, or an explicit Context Tree setup entry re-runs the same
operation and converges on the initiating admin and selected private agent's
chat instead of leaving an orphan chat, a duplicate bootstrap, or a completion
stamp decoupled from reality.

The explicit Context Tree setup entry is organization-scoped and admin-only;
opening or reusing it never changes onboarding completion state. The server,
not the browser, owns the canonical setup topic and bootstrap. Although setup
debt is org-level, the resulting task chat is keyed to the initiating human and
selected private agent so one administrator cannot be joined to, or receive an
ID for, another administrator's private-agent chat.
An older organization-keyed setup chat is adopted only when its complete
participant boundary is exactly that initiating human and selected agent. This
preserves safe same-chat Phase 1 history without carrying another
administrator's private chat across the migration; a mismatch leaves the old
chat untouched and opens the current administrator's scoped setup chat.

Tree setup recovery is org-level and keyed to the tree kickoff bootstrap, not
merely the `context_tree` binding or the currently signed-in admin's onboarding
completion. Admins in the same org see the same recovery debt. The Context tab
sends any admin-facing unavailable snapshot, including a missing binding or an
unreadable bound tree, to Settings → Context Tree rather than presenting
configuration inline, and it must not show a setup card above a live synced
tree merely because no `tree-setup` kickoff message exists. From Settings, an
empty idempotency-keyed tree chat is still recoverable when that same
human-agent pair retries kickoff finalization: the retry reuses that chat and
sends the missing bootstrap. Another administrator may open their own safe
setup chat against the same org-level debt. Older adopted bindings are not
treated as unfinished just because they predate the onboarding tree chat lane.

Returning to an unreadable bound tree is a fresh recovery turn, not navigation
to stale setup history. The server resolves the current binding and snapshot
diagnosis, appends that diagnosis to the human-agent setup chat, and addresses
the selected agent only after the message is durable. An immediately repeated
identical diagnosis is deduplicated, while a participant reply reopens the
conversation boundary so the same underlying failure can be raised again if it
still needs work.

Kickoff kind is part of the idempotency key, so distinct intents stay separate
for the same member and agent and one chat never absorbs another's run:

- **onboarding** — the default value-first first chat, keyed per member and
  agent. It may open with no connected repo or with code already connected
  (for example, repos carried over from Settings). Without a concrete task, the
  agent asks once for the member's first desired outcome rather than asking for
  a repository. A concrete task that does not need existing code is completed
  directly; only a code-dependent task with no readable source triggers the
  minimum source-input ask. Either way the chat may stamp onboarding completion
  before any tree setup finishes. A readable project receives a bounded read,
  a two-sentence evidence-grounded access receipt, and one or two single-select
  microtasks plus free input; at least one task is read-only. The selected task
  is completed in the onboarding chat and ends with one reviewable result plus
  exactly one directly related next-step question. The first menu does not
  contain setup, pull-request or merge-request work, bundled selection, or
  child-chat fan-out.
  Independent task chats remain available only after an explicit later request
  for multiple larger tasks.
- **tree-setup** — the heavier Context Tree setup/update chat, keyed per
  initiating human and selected agent within the organization. In first-run
  onboarding it starts only when the member explicitly requests Context Tree
  setup; start-chat and post-result guidance never offer or auto-start the
  workflow. A failure to
  create/bind the tree leaves recoverable setup debt rather than blocking the
  first chat. In the explicit Context Tree setup entry, it is the primary chat
  because the user explicitly entered to build the tree.
- **scan-fix** — the production-readiness-scan fix launcher, keyed per member
  and target repo so one fix link never spawns two launchers. It carries a
  pre-selected fix task drawn from a completed scan — never a re-scan — and is
  reachable both from the not-yet-onboarded kickoff path and from the
  already-onboarded direct chat path.

Collapsing these intents would let an earlier onboarding chat absorb a later
Context Tree setup run and skip the tree-seeding task, or make the first
user-facing chat carry the heavy tree setup instead of immediate code value.

## State Model

The auto-entry gate combines account-level capability with membership-level
intent:

- `/me.onboardingStep` remains a coarse account fact for the client step:
  no connected client, connected client but no usable agent anywhere, or
  completed.
- `currentOrgHasPersonalAgent` is the selected-membership readiness bit for the
  standalone personal-Agent setup journey. It is true only when this membership
  manages an active non-human agent in the selected team.
- `currentOrgHasUsableAgent` remains the selected-org product-availability
  signal: it can include org-visible agents owned by another member and is the
  readiness condition for Team-agent quick start. It satisfies the member's
  immediate work access, but does not mark the separate personal-Agent setup
  journey complete.
- `members.onboarding_suppressed_at` is the only redirect suppressor. It is
  scoped to the selected membership, so finishing or hiding onboarding in one
  team cannot hide setup for a newly created or newly joined team.
- `members.onboarding_suppressed_reason` records why auto-open is suppressed:
  `finish_later`, `completed`, or `invitee_skip`. It is non-null iff
  `members.onboarding_suppressed_at` is non-null.
- `members.onboarding_completed_at` is the per-membership completion fact. The
  standalone start-chat completion path writes it in the same transaction as
  `members.onboarding_suppressed_at(reason='completed')`. The auto-entry gate reads
  the suppress stamp, not completion, as its suppress source — but the standalone
  bounce-out guard requires this completion stamp, so selected-org readiness
  alone never ejects a member who has not finished start-chat. Creating an agent
  does not write it.
- Reactivating a previously-left membership clears
  `members.onboarding_suppressed_at`, `members.onboarding_suppressed_reason`,
  and `members.onboarding_completed_at`. Rejoin is a fresh membership
  lifecycle, so stale finish-later or completion stamps must not suppress
  onboarding for the rejoined membership.

The workspace root's standalone setup gate auto-enters onboarding only when
`/me` has loaded, the selected membership has no suppress stamp, and the
account lacks a client or the selected membership lacks a personal agent. A
confirmed Member who reaches `/onboarding` is redirected to the Team page
rather than entering the invitee wizard. GitHub access, start-chat, tree
recovery, and role-specific admin setup are not auto-entry predicates; they are
explicit onboarding or Settings surfaces.

**Fresh standalone onboarding entry always lands on the opening step**
(`create-team` for admin, `get-started` for a member who chose personal setup),
regardless of how ready the server reports the account or membership to be.
Server readiness decides only whether to *enter* standalone onboarding at all;
it never decides *where* to land. A returning member is carried forward only
by same-tab persisted per-org progress (a Continue click, an OAuth round-trip,
a reload) — never by an account-level readiness inference that would skip the
prominent setup journey straight to a later step.

Onboarding state is per-membership only. There are no account-level onboarding
stamps: the membership suppress stamp is the sole auto-entry redirect source of
truth, and the completion stamp is per-membership too, so cross-team routing
decisions are never made from an account-wide flag.

Fine-grained progress such as "finished create-agent" is local to the
standalone flow. Cloud does not infer it by inspecting local workspaces or
Context Tree files.

Whether to bounce a user back out of the flow is an entry guard decided
**once, when `/me` first loads**, not a live leash re-evaluated every render.
Both admin and invitee setup paths have `start-chat` after
create-agent, and creating the agent flips `currentOrgHasPersonalAgent` true
the moment it comes online; a per-render re-check would eject an
actively-onboarding member the instant they make their agent, skipping that
step.

The bounce-out also requires the membership completion stamp
(`members.onboarding_completed_at`), not selected-org readiness alone. A full
page reload is itself a fresh entry that recomputes the guard, and right after
create-agent the server already reports the account step `completed` and the
membership ready — so a guard keyed on readiness alone would re-eject during the
window before `start-chat` runs. Within this standalone journey, only the
start-chat completion path writes the completion stamp, so gating the bounce-out
on it keeps a reloaded member in the flow until setup is genuinely finished;
they leave via start-chat's completion or an explicit finish-later.

## Invitee Setup Guardrails

Invitees who enter the invitee setup must not see the
admin setup surface, and they never select repositories: a joining member's
personal Agent automatically inherits the team's `recommended` repo resources,
so there is nothing to pick. Their start-chat resolves to one of two states:

| Team state | Invitee behavior |
| --- | --- |
| Context Tree binding and provider-specific Cloud snapshot access both available | Automatic inherited Cloud context is ready: launch straight into the value-first first chat. The agent receives the team's recommended repository resources from the shared catalog and the available tree snapshot, gets oriented, and guides the invitee into a useful first task. Repository cloning still uses the member's host Git credentials. |
| Either missing — no tree binding, or bound tree content is unavailable to Cloud under the provider-specific access boundary | Automatic inherited Cloud context is not ready: a single screen leads with meeting the agent now in a no-repo first chat and advances to the inherited-context launch if the admin later enables those capabilities. This state does not prevent the chat from using the member's host Git credentials or a local path/Git repository URL, and it does not block an admin from progressing tree setup in the dedicated setup chat. |

The two not-ready causes are deliberately not split into separate screens. The
invitee cannot act on either (both are the admin's to finish), so distinguishing
them buys nothing; one screen covers both and leads with the action — meet the
agent now — rather than an open-ended wait. Under the default flow an admin may
finish without ever connecting a repo, so the team may never gain a tree; the
not-ready screen must therefore offer a real path forward now, not promise a
tree that may never arrive.

This avoids two failure modes: every invitee creating a duplicate Context Tree
because they saw the admin setup UI, and a repo-selection step that changed
nothing — the agent's repos come from the team's `recommended` resources, not
from an onboarding pick.

A joining member's agent reaches a team repo only with that member's own host
git credentials; no org token is injected (see
[runtime/client-runtime.md](runtime/client-runtime.md)). So onboarding does not
promise a member access to private team repos they cannot already reach — the
ready screen speaks to the team's repos in general, never named repos.

## Team-Agent Quick Start

After an explicit **Continue without my own agent**, the invitee setup lists
eligible organization-visible Team Agents. Each one discloses who manages it
and that it runs on that owner's connected computer and coding plan. Starting
with a Team Agent opens a First Tree Chat without connecting the member's
computer or creating a personal agent. When no eligible Team Agent exists, the
screen says so without exposing an Admin setup action, and the recommended
personal-Agent journey stays resumable.

Team-agent quick start uses the ordinary kickoff operation, not a parallel chat
shape: the same per-(human, agent) idempotency key, the same dual-reader
bootstrap and the same current-or-legacy wake boundary. Its only differences are
the target (a teammate's org-visible agent) and the stamp — it writes the
membership suppressor with reason `invitee_skip` and **never** writes
completion. "Onboarding complete" therefore still means the member completed
the personal setup (connected Computer + personal Agent + first chat). The
member may resume that journey later from Settings → Getting Started, where the
pause affordance ("finish later") remains available.

The chosen agent runs on its owner's computer and plan; the disclosure rule
for that consequence is owned by
[agent visibility](agents/visibility-and-membership.md). Trust stays
tenant-local: any member could already wake an org-visible agent from an
ordinary chat — quick start only opens a front door to the same capability.

## Product Boundary

Cloud onboarding may create chats and create/pin agents. Connecting provider
integrations, managing Team repository resources, and writing org-level Context
Tree bindings are platform capabilities reached only through explicit Settings
or consent-gated surfaces — not default steps of the flow. Settings →
Repositories owns Team repository resources, Settings → Context Tree owns
binding, automatic review, and coding-agent access, Settings → GitHub & GitLab
owns provider connections, and Settings → Resources owns prompt, skill, and MCP
resources. The Context Tree settings surface creates and binds a tree through
the agent-driven `tree init` path. The
Cloud initializer is a supported compatibility API for explicit callers, with
no current onboarding, `/context`, or Settings entry; when called directly it
remains App-gated and fail-stop, but its requirements do not apply to Context
Tree setup generally. Onboarding must not become the long-term Context Tree
authoring system.

After that bootstrap, Context Tree writes continue through Git-native
workflows: repo changes, pull requests or merge requests, Tree ownership and
review routing, provider-specific review controls, and First Tree
skills. A bound GitHub Context Tree with an enabled, valid, routable Context
Reviewer and usable App coverage uses the App-backed current approval contract.
A bound GitLab Context Tree with a valid Reviewer and matching current
connection dispatches the trusted MR run; the Reviewer uses local `git`/`glab`
for notes, repair, push, and exact-head merge without synthetic approval or a
ruleset. A disabled or unconfigured Reviewer leaves the ordinary provider
workflow in place, while configured-but-degraded authority fails closed on
either provider rather than using a local-user fallback. Context Reviewer
automation is a follow-on workflow after the first chat has started, not an
onboarding step; optional validation and provider governance likewise remain
post-onboarding concerns.
